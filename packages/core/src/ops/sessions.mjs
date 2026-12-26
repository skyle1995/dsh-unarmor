/**
 * 会话管理（按 dsh 官方会话管理语义）。
 *
 * 数据来源（只读官方存储，不另立覆盖表）：
 *   $DSH_HOME/sessions/<编码后的 cwd>/<sessionId>/session.v4.jsonl.zstd  ← 会话正文
 *   $DSH_HOME/storages/session_projcache/sessions/<sessionId>.json      ← 投影缓存：标题 / 轮数 / blank / lastPromptAt
 *   $DSH_HOME/storages/workspace.json                                   ← 工作区登记、归档集、固定集
 *
 * 官方语义：
 *   · 归档 / 还原只改 workspace.json 的 global.archivedSessionIds，不动会话文件，也不动工作区 sessionIds 槽位；
 *     归档会自动取消固定；归档的会话必须没有活动（或显式 stopActivity）。
 *   · 改名往会话日志追加一条 `session/title`（source.kind = user）事件，并同步投影缓存的 title 行。
 *   · 固定只改 global.pinnedSessionIds；归档的会话不能固定。
 *   · 移除工作区（官方 workspaceRegistry.delete）只删登记，目录与会话日志都保留，会话归入未登记分组。
 *   · 删除会话是面板补充能力（官方无删除 API）：拒绝正在使用/挂载的会话，其余先清官方记账再删目录与缓存。
 *
 * 运行中的 dsh 宿主（dsh-tui / web）是 workspace.json 与活会话的权威：
 *   daemon 优先把写操作交给宿主里的「官方会话桥」（dshc-tui 插件，见 session-bridge.js），
 *   没桥且宿主没跑时才走冷文件回退（原子写 + 备份 + 校验）。
 */
import path from 'node:path'
import os from 'node:os'
import {
  existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync,
  renameSync, rmSync, appendFileSync, realpathSync,
} from 'node:fs'
import { spawnSync, execFileSync } from 'node:child_process'
import { zstdDecompressSync, zstdCompressSync } from 'node:zlib'

const LOCK_FILE = 'session.lock'
const LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/
const BRIDGE_API_VERSION = 1

function homeOf(ctx = {}) {
  return ctx.dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
}

export function sessionsRoot(ctx = {}) {
  return path.join(homeOf(ctx), 'sessions')
}

export function projcacheDir(ctx = {}) {
  return path.join(homeOf(ctx), 'storages', 'session_projcache', 'sessions')
}

/** 旧版文件级归档区（只保留路径常量，供排查/迁移；新逻辑不再读写）。 */
export function archiveRoot(ctx = {}) {
  return path.join(homeOf(ctx), 'dshc', 'sessions-archive')
}

/** 旧版面板私有改名表（只保留路径常量，供清理；新逻辑不再读写）。 */
export function metaFile(ctx = {}) {
  return path.join(homeOf(ctx), 'dshc', 'session-meta.json')
}

export function workspaceFile(ctx = {}) {
  return path.join(homeOf(ctx), 'storages', 'workspace.json')
}

/** 运行中宿主写出的官方会话桥握手文件。 */
export function bridgeFile(ctx = {}) {
  return path.join(homeOf(ctx), 'dshc', 'session-bridge.json')
}

const tuiDataDir = (env = process.env) =>
  env.DSH_TUI_DATA_DIR || env.DSH_TUI_HOME || path.join(os.homedir(), '.dsh-tui')

/** dsh 的路径段编码：安全字符原样，其余 ~XXXX，"." / ".." 特殊处理。 */
export function encodeSegment(raw) {
  const text = String(raw)
  if (text === '.') return '~002E'
  if (text === '..') return '~002E~002E'
  let out = ''
  for (const ch of text) {
    if (/[A-Za-z0-9._-]/.test(ch)) out += ch
    else out += '~' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** 反过来：把目录名还原成 cwd。 */
export function decodeSegment(slug) {
  return String(slug).replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

/** 官方按精确 id 匹配；保留导出名兼容旧调用，不再剥 `session-` 前缀。 */
export function normalizeId(id) {
  return String(id || '')
}

const isSafeId = id => typeof id === 'string' && id.length > 0 && !/[/\\\0]/.test(id)

function safeRealpath(file) {
  try { return realpathSync(file) } catch { return path.resolve(file) }
}

function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try { process.kill(n, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function atomicWrite(file, text, mode = 0o600) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    writeFileSync(temp, text, { encoding: 'utf8', mode })
    renameSync(temp, file)
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch { /* 清理失败不影响主错误 */ }
    throw error
  }
}

function defaultWorkspaceDoc() {
  return {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: {} },
  }
}

function validateWorkspaceDoc(doc) {
  if (!doc || typeof doc !== 'object') return 'workspace.json 不是对象'
  if (!doc.unit || doc.unit.name !== 'workspace') return 'workspace.json 缺少 unit 头'
  if (!doc.global || typeof doc.global !== 'object') return 'workspace.json 缺少 global'
  if (!Array.isArray(doc.global.workspaceIds)) return 'workspace.json 缺少 workspaceIds 索引'
  if (!doc.tables || typeof doc.tables !== 'object' || typeof doc.tables.workspaces !== 'object' || doc.tables.workspaces === null) {
    return 'workspace.json 缺少 workspaces 表'
  }
  const tableIds = Object.keys(doc.tables.workspaces)
  const indexIds = doc.global.workspaceIds.map(String)
  const dangling = indexIds.filter(id => !tableIds.includes(id))
  const unlisted = tableIds.filter(id => !indexIds.includes(id))
  if (dangling.length || unlisted.length) {
    return `workspace.json 索引与记录不一致（悬空 ${dangling.join(',') || '-'} / 未入索引 ${unlisted.join(',') || '-'}）`
  }
  return null
}

function readWorkspaceDoc(ctx = {}) {
  const file = workspaceFile(ctx)
  if (!existsSync(file)) return { ok: true, file, doc: defaultWorkspaceDoc(), original: null }
  try {
    const original = readFileSync(file, 'utf8')
    const doc = JSON.parse(original) || {}
    const error = validateWorkspaceDoc(doc)
    if (error) return { ok: false, file, error }
    return { ok: true, file, doc, original }
  } catch (error) {
    return { ok: false, file, error: `workspace.json 解析不了：${String(error?.message || error)}` }
  }
}

/** 冷写 workspace.json：先校验，写前备份 .bak-dshc，原子替换。 */
function writeWorkspaceDoc({ file, doc, original }) {
  const error = validateWorkspaceDoc(doc)
  if (error) return { ok: false, error }
  const text = `${JSON.stringify(doc, null, 2)}\n`
  try {
    if (original !== null) {
      try { writeFileSync(`${file}.bak-dshc`, original, 'utf8') } catch { /* 备份失败不阻断，下面有原子写 */ }
    }
    atomicWrite(file, text, 0o600)
  } catch (writeError) {
    return { ok: false, error: `写不进 workspace.json：${String(writeError?.message || writeError)}` }
  }
  return { ok: true }
}

function mutateWorkspaceCold(ctx, mutate) {
  const opened = readWorkspaceDoc(ctx)
  if (!opened.ok) return { ok: false, error: opened.error }
  const { file, doc, original } = opened
  const before = JSON.stringify(doc)
  const outcome = mutate(doc) || {}
  if (outcome.ok === false) return outcome
  if (JSON.stringify(doc) === before) return { ok: true, unchanged: true }
  const written = writeWorkspaceDoc({ file, doc, original })
  if (!written.ok) return written
  return { ok: true, ...outcome }
}

/**
 * 读官方 workspace 登记：顺序按 global.workspaceIds，再补未入索引的记录（只读展示不崩）。
 * @returns {{list: Array<{id:string,title:string,path:string,sessionIds:string[]}>, bySession: Map<string,string>, archivedSessionIds: string[], pinnedSessionIds: string[], doc: object}}
 */
export function readWorkspaces(ctx = {}) {
  const file = workspaceFile(ctx)
  let doc = defaultWorkspaceDoc()
  try {
    if (existsSync(file)) doc = JSON.parse(readFileSync(file, 'utf8')) || defaultWorkspaceDoc()
  } catch { /* 损坏时按空登记展示，写操作会再拒绝 */ }
  const table = doc?.tables?.workspaces && typeof doc.tables.workspaces === 'object' ? doc.tables.workspaces : {}
  const ordered = []
  const seen = new Set()
  for (const id of Array.isArray(doc?.global?.workspaceIds) ? doc.global.workspaceIds.map(String) : []) {
    if (table[id] && !seen.has(id)) { seen.add(id); ordered.push(id) }
  }
  for (const id of Object.keys(table)) {
    if (!seen.has(id)) { seen.add(id); ordered.push(id) }
  }
  const list = []
  const bySession = new Map()
  for (const id of ordered) {
    const record = table[id] || {}
    const sessionIds = Array.isArray(record.sessionIds) ? record.sessionIds.map(String) : []
    list.push({
      id,
      title: String(record.title || ''),
      path: String(record.path || ''),
      sessionIds,
    })
    // 官方按精确 id 记账，不做前缀归一
    for (const sid of sessionIds) bySession.set(sid, id)
  }
  const archivedSessionIds = (Array.isArray(doc?.global?.archivedSessionIds) ? doc.global.archivedSessionIds : []).map(String)
  const pinnedSessionIds = (Array.isArray(doc?.global?.pinnedSessionIds) ? doc.global.pinnedSessionIds : []).map(String)
  return { list, bySession, archivedSessionIds, pinnedSessionIds, doc }
}

/** 读某会话的投影缓存（标题、轮数、blank、最后提问时间）。 */
function readProjection(ctx, id) {
  const file = isSafeId(id) ? path.join(projcacheDir(ctx), `${id}.json`) : null
  if (!file) return { title: '', turns: 0, lastPromptAt: 0, blank: true, createdAt: 0, cwd: '' }
  try {
    const record = JSON.parse(readFileSync(file, 'utf8'))?.record || {}
    const rows = record.rows || {}
    const identity = record.identity || {}
    const turnsRaw = rows.sessionStats?.val?.turns ?? rows.turnBoundary?.val?.lastTurn ?? 0
    const turns = Number.isFinite(Number(turnsRaw)) ? Number(turnsRaw) : 0
    const meta = rows.sessionListMetadata?.val
    const lastPromptAt = Number.isFinite(Number(meta?.lastPromptAt)) ? Number(meta.lastPromptAt) : 0
    const hasMetaBlank = typeof meta?.blank === 'boolean'
    const blank = hasMetaBlank ? meta.blank : (turns === 0 && !lastPromptAt)
    return {
      title: typeof rows.title?.val === 'string' ? rows.title.val : '',
      turns,
      lastPromptAt,
      blank,
      createdAt: Number.isFinite(Number(identity.createdAt)) ? Number(identity.createdAt) : 0,
      cwd: typeof identity.cwd === 'string' ? identity.cwd : '',
    }
  } catch {
    return { title: '', turns: 0, lastPromptAt: 0, blank: true, createdAt: 0, cwd: '' }
  }
}

/** 在会话目录里挑官方日志文件：优先最高版本号，其次压缩版。 */
function findLogFile(dir) {
  let names
  try { names = readdirSync(dir) } catch { return null }
  let best = null
  for (const name of names) {
    const match = LOG_RE.exec(name)
    if (!match) continue
    const version = Number(match[1] || 0)
    const compressed = Boolean(match[2])
    const score = version * 2 + (compressed ? 1 : 0)
    if (!best || score > best.score) {
      const file = path.join(dir, name)
      try {
        const stat = statSync(file)
        if (stat.isFile()) best = { path: file, version, compressed, stat, score }
      } catch { /* 刚被删掉 */ }
    }
  }
  return best
}

/** 解压并解析会话日志；损坏时返回 null。 */
function parseLogFile(file, compressed) {
  try {
    const raw = compressed
      ? zstdDecompressSync(readFileSync(file)).toString('utf8')
      : readFileSync(file, 'utf8')
    const events = []
    for (const line of raw.split('\n')) {
      const text = line.trim()
      if (!text) continue
      try { events.push(JSON.parse(text)) } catch { /* 忽略半包行 */ }
    }
    return events
  } catch { return null }
}

/** 从事件里抽消息（只保留真人输入与助手可见文本）。 */
export function messagesOf(events = []) {
  const out = []
  for (const event of events) {
    if (event.type === 'user/message') {
      const source = event.data?.source?.kind
      if (source && source !== 'user') continue                  // 跳过 system-reminder 之类的注入
      const text = (event.data?.content || []).map(part => part?.text || '').join('').trim()
      if (text) out.push({ role: 'user', text, time: event.time || 0 })
    } else if (event.type === 'assistant/message') {
      // 新版会话正文：data.message.content[]（text / reasoning 混排，只取 text）
      const parts = event.data?.message?.content || []
      const text = parts.filter(part => part?.type === 'text').map(part => part.text || '').join('').trim()
      if (text) out.push({ role: 'assistant', text, time: event.time || 0 })
    } else if (event.type === 'assistant/attempt') {
      // 旧版流式事件：data.stream[] 里的 text / delta.text
      const chunks = event.data?.stream || []
      const text = chunks.map(chunk => chunk?.chunk?.text || chunk?.chunk?.delta?.text || '').join('').trim()
      if (text) out.push({ role: 'assistant', text, time: event.time || 0 })
    } else if (event.type === 'turn/end' && event.data?.reason?.kind === 'error') {
      out.push({ role: 'error', text: String(event.data.reason.error?.message || '出错'), time: event.time || 0 })
    }
  }
  return out
}

/**
 * 一行 ps args 是不是"会持有会话状态的 dsh 宿主"。
 * 认三种：TUI 启动器（dsh-tui / host-entry.js）、带 `--profile dsh-tui|web` 的、终端直接 `dsh web` 起的。
 * headless 是一次性任务不是常驻宿主，不算（沿用原约定）。
 * 之前漏了第三种：终端 `dsh web` 起的宿主认不出 → 闸门误判没宿主在跑 → 允许冷写 → 可能被宿主内存里的旧状态覆盖。
 * @param {string} line
 */
export function isHostProcess(line) {
  const text = String(line || '').trim()
  if (!text || text.includes('grep')) return false
  return /(?:^|\/)(dsh-tui|dsh-tui\.js|host-entry\.js)\b/.test(text)
    || /--profile (?:dsh-tui|web)\b/.test(text)
    || /\bdsh\s+web(?:\s|$)/.test(text)
}

/**
* 有没有正在运行的 dsh 进程。
* 只在没有官方会话桥时用来兜底判断能不能冷写 workspace.json。
* @returns {{ running: boolean, processes: string[] }}
*/
export function runningHosts({ env = process.env } = {}) {
  if (env.DSHC_SKIP_HOST_GUARD === '1') return { running: false, processes: [] }   // 仅测试用
  try {
    // env 透传给子进程（默认带本机 PATH）：测试可注入假 ps，复现"终端 dsh web 在跑"的场景
    const out = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, ...env } })
    const processes = out.split('\n').map(line => line.trim())
      .filter(line => !line.includes('dshc-daemon'))
      .filter(isHostProcess)
    return { running: processes.length > 0, processes: processes.slice(0, 3) }
  } catch { return { running: false, processes: [] } }
}

/**
 * 冷写闸门：有 dsh 在跑但没连上官方会话桥时拒绝（force 可显式放行）。
 * @returns {{ ok: boolean, error?: string, warning?: string }}
 */
function guardHosts(env = process.env, force = false) {
  if (env.DSHC_SKIP_HOST_GUARD === '1') return { ok: true }
  const hosts = runningHosts({ env })
  if (!hosts.running) return { ok: true }
  const warning = 'dsh 正在运行但没连上官方会话桥，已直接改文件；宿主内存里的旧状态之后可能覆盖这次改动，建议重启 dsh 让桥生效'
  if (force) return { ok: true, warning }
  return {
    ok: false,
    needsQuiet: true,
    code: 'host-running-no-bridge',
    error: '有 dsh 正在运行，但没连上官方会话桥：dsh-tui 重启后桥会自动加载；web 会话请直接在 Web GUI 里改名 / 归档；或确认风险后强制操作',
  }
}

/** 读运行中宿主写出的会话桥握手信息；pid 已死视为无桥。 */
export function readBridgeInfo(ctx = {}) {
  const file = bridgeFile(ctx)
  try {
    const info = JSON.parse(readFileSync(file, 'utf8'))
    if (!info || info.apiVersion !== BRIDGE_API_VERSION) return null
    if (!Number.isInteger(info.port) || typeof info.token !== 'string' || !info.token) return null
    if (!pidAlive(info.pid)) return null
    return info
  } catch { return null }
}

async function callBridge(ctx = {}, route, body = {}) {
  const env = ctx.env || process.env
  if (env.DSHC_DISABLE_BRIDGE === '1' || process.env.DSHC_DISABLE_BRIDGE === '1') return { available: false }
  const info = readBridgeInfo(ctx)
  if (!info) return { available: false }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const response = await fetch(`http://127.0.0.1:${info.port}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dshc-token': info.token },
      body: JSON.stringify(body || {}),
      signal: controller.signal,
    })
    const text = await response.text()
    let data
    try { data = JSON.parse(text) } catch { data = null }
    if (!data || typeof data !== 'object') {
      return { available: true, ok: false, code: `bridge-http-${response.status}`, error: `会话桥返回了非法响应（HTTP ${response.status}）` }
    }
    if (!response.ok && data.ok !== false) {
      return { available: true, ok: false, code: `bridge-http-${response.status}`, error: data.error || `会话桥返回 HTTP ${response.status}` }
    }
    return { available: true, ...data }
  } catch (error) {
    // 连不上（宿主刚退 / 握手文件过期）→ 交给调用方按无桥冷回退；宿主仍在跑时闸门会拦住
    return { available: false, error: String(error?.message || error) }
  } finally {
    clearTimeout(timer)
  }
}

function bridgeFailure(result) {
  const out = { ok: false, error: String(result?.error || '会话桥操作失败') }
  if (result?.code) out.code = String(result.code)
  if (Array.isArray(result?.activity)) out.activity = result.activity
  return out
}

function readMountLedger(env = process.env) {
  const file = path.join(tuiDataDir(env), 'session-mounts.json')
  const map = new Map()
  let doc
  try { doc = JSON.parse(readFileSync(file, 'utf8')) } catch { return map }
  if (!doc || doc.version !== 1 || !Array.isArray(doc.owners)) return map
  for (const owner of doc.owners) {
    if (!owner || !pidAlive(owner.pid) || !Array.isArray(owner.sessionIds)) continue
    const startedAt = Number(owner.startedAt || 0)
    for (const sid of owner.sessionIds) {
      if (typeof sid !== 'string' || !sid) continue
      const existing = map.get(sid)
      if (!existing || existing.startedAt < startedAt) map.set(sid, { pid: owner.pid, startedAt })
    }
  }
  return map
}

/** 用 lsof 查 session.lock 的真实持有者（官方 flock 占用）。 */
function readLockHolders(lockFiles) {
  const map = new Map()
  if (!lockFiles.length) return map
  const result = spawnSync('lsof', ['-F', 'pn', ...lockFiles], {
    encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (!result?.stdout) return map
  let pid = null
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid > 0) {
      const at = line.slice(1)
      map.set(safeRealpath(at), pid)
    }
  }
  return map
}

function emptyOccupancy() {
  return { mounts: new Map(), lockByReal: new Map() }
}

function detectOccupancy(ctx, rows) {
  const env = ctx.env || process.env
  const mounts = readMountLedger(env)
  if (env.DSHC_SKIP_HOST_GUARD === '1') return { mounts, lockByReal: new Map() }
  const lockPairs = []
  const lockFiles = []
  for (const row of rows) {
    const lockFile = path.join(row.dir, LOCK_FILE)
    if (!existsSync(lockFile)) continue
    const real = safeRealpath(lockFile)
    lockPairs.push([row.id, real])
    lockFiles.push(lockFile)
  }
  const lockByReal = readLockHolders(lockFiles)
  return { mounts, lockByReal, lockPairs }
}

function applyOccupancy(rows, occupancy) {
  const { mounts, lockByReal, lockPairs = [] } = occupancy
  const lockById = new Map()
  for (const [id, real] of lockPairs) {
    if (lockByReal.has(real)) lockById.set(id, lockByReal.get(real))
  }
  for (const row of rows) {
    const lockPid = lockById.get(row.id)
    const mount = mounts.get(row.id)
    row.lockPid = lockPid || mount?.pid || null
    row.mounted = Boolean(mount)
    row.locked = Boolean(lockPid || mount)
  }
}

/** 扫描所有会话，返回扁平列表（只读投影缓存，不解压正文）。 */
export function list({ dshHome, env = process.env } = {}) {
  const ctx = { dshHome, env }
  const workspaces = readWorkspaces(ctx)
  const workspaceById = new Map(workspaces.list.map(item => [item.id, item]))
  const archivedSet = new Set(workspaces.archivedSessionIds)
  const pinnedSet = new Set(workspaces.pinnedSessionIds)
  const rows = []
  const root = sessionsRoot(ctx)
  if (existsSync(root)) {
    for (const projectSlug of readdirSync(root)) {
      const projectDir = path.join(root, projectSlug)
      let entries = []
      try { entries = readdirSync(projectDir) } catch { continue }
      for (const entry of entries) {
        const dir = path.join(projectDir, entry)
        const log = findLogFile(dir)
        if (!log) continue
        const id = String(entry)
        const projection = readProjection(ctx, id)
        const createdAt = projection.createdAt || 0
        const wsId = workspaces.bySession.get(id)
        const workspace = wsId
          ? { id: wsId, title: workspaceById.get(wsId)?.title || '', path: workspaceById.get(wsId)?.path || '' }
          : null
        rows.push({
          id,
          dir,
          bytes: log.stat.size,
          cwd: projection.cwd || decodeSegment(projectSlug),
          createdAt,
          updatedAt: log.stat.mtimeMs,
          title: projection.title,
          turns: projection.turns,
          lastPromptAt: projection.lastPromptAt,
          blank: projection.blank,
          pinned: pinnedSet.has(id),
          archived: archivedSet.has(id),
          locked: false,
          lockPid: null,
          mounted: false,
          workspace,
          unregistered: !workspace,
        })
      }
    }
  }
  const occupancy = detectOccupancy(ctx, rows)
  applyOccupancy(rows, occupancy || emptyOccupancy())
  // 固定在前；其余按最近活动排（与官方 pin 前置、活动倒序一致）
  rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    const at = a.lastPromptAt || a.updatedAt
    const bt = b.lastPromptAt || b.updatedAt
    return bt - at || String(a.id).localeCompare(String(b.id))
  })
  const liveIds = new Set(rows.map(row => row.id))
  const dangling = workspaces.archivedSessionIds.filter(id => !liveIds.has(id))
  const workspacesOut = workspaces.list.map(item => {
    const liveSessions = item.sessionIds.filter(sid => liveIds.has(sid)).length
    return { ...item, liveSessions, empty: liveSessions === 0 }
  })
  const bridge = readBridgeInfo(ctx)
  return {
    dangling,
    total: rows.length,
    active: rows.filter(row => !row.archived).length,
    archived: rows.filter(row => row.archived).length,
    workspaces: workspacesOut,
    hosts: runningHosts({ env }),
    bridge: bridge ? { available: true, pid: bridge.pid, profile: bridge.profile || '' } : { available: false },
    sessions: rows,
  }
}

/** 找某个会话的行（精确 id 优先，兼容按目录名找）。 */
function locate({ dshHome, env = process.env, id } = {}) {
  const wanted = String(id ?? '')
  const result = list({ dshHome, env })
  return result.sessions.find(row => row.id === wanted)
    || result.sessions.find(row => path.basename(row.dir) === wanted)
    || null
}

/** 看内容（这里才解压日志正文）。 */
export function read({ dshHome } = {}, { id, limit = 200 } = {}) {
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  const log = findLogFile(row.dir)
  if (!log) return { ok: false, error: '会话文件读不出来（可能损坏）' }
  const events = parseLogFile(log.path, log.compressed)
  if (!events) return { ok: false, error: '会话文件读不出来（可能损坏）' }
  const messages = messagesOf(events)
  return {
    ok: true,
    session: { ...row, messages: messages.length },
    messages: messages.slice(-limit),
    truncated: messages.length > limit,
  }
}

/** 往会话日志追加官方 `session/title` 事件，并同步投影缓存的 title 行。 */
function appendTitleEvent(ctx, row, title) {
  const log = findLogFile(row.dir)
  if (!log) return { ok: false, error: '会话文件不存在或已损坏' }
  const events = parseLogFile(log.path, log.compressed)
  if (!events) return { ok: false, error: '会话文件读不出来，不敢追加标题' }
  let maxSeq = -1
  for (const event of events) {
    if (typeof event?.seq === 'number' && event.seq > maxSeq) maxSeq = event.seq
  }
  const seq = maxSeq + 1
  const time = Date.now()
  const event = {
    type: 'session/title',
    seq,
    time,
    data: { title, messageSeqs: [], source: { kind: 'user' } },
  }
  try {
    if (log.compressed) {
      const frame = zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`, 'utf8'))
      appendFileSync(log.path, frame)
    } else {
      appendFileSync(log.path, `${JSON.stringify(event)}\n`, 'utf8')
    }
  } catch (error) {
    return { ok: false, error: `追加会话标题事件失败：${String(error?.message || error)}` }
  }
  // 投影缓存同步改 title 行（其他行留给宿主下次 fold 刷新）
  const cacheFile = isSafeId(row.id) ? path.join(projcacheDir(ctx), `${row.id}.json`) : null
  if (cacheFile && existsSync(cacheFile)) {
    try {
      const doc = JSON.parse(readFileSync(cacheFile, 'utf8'))
      if (doc?.record?.rows && typeof doc.record.rows === 'object') {
        const previous = doc.record.rows.title || {}
        doc.record.rows.title = { ...previous, ver: previous.ver ?? 1, seq, val: title }
        atomicWrite(cacheFile, JSON.stringify(doc), 0o600)
      }
    } catch { /* 缓存更新失败不让改名失败；日志事件才是正本 */ }
  }
  return { ok: true, seq }
}

/**
 * 改名（官方语义）：写操作优先走运行中宿主的 sessionController.rename；
 * 没桥时冷追加官方 `session/title` 事件并同步投影缓存。
 */
export async function rename({ dshHome, env = process.env } = {}, { id, title } = {}) {
  const scope = { dshHome, env }
  const row = locate({ ...scope, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  const wanted = String(title || '').trim()
  if (!wanted) return { ok: false, error: '标题不能为空' }
  if (row.title === wanted) return { ok: true, id: row.id, title: wanted, unchanged: true }

  const bridge = await callBridge(scope, '/rename', { id: row.id, title: wanted })
  if (bridge.available && bridge.code !== 'unsupported') {
    if (!bridge.ok) return bridgeFailure(bridge)
    return { ok: true, id: row.id, title: String(bridge.title || wanted), mode: 'bridge', seq: bridge.seq }
  }
  if (row.locked) {
    return {
      ok: false, code: 'session-locked',
      error: `该会话正在被 dsh 使用（pid ${row.lockPid || '?'}），先切走或关闭它再改名`,
    }
  }
  const appended = appendTitleEvent(scope, row, wanted)
  if (!appended.ok) return appended
  return { ok: true, id: row.id, title: wanted, mode: 'event', seq: appended.seq }
}

/** 归档（官方语义）：只写 archivedSessionIds，保留 workspace 槽位，并取消固定。 */
export async function archive({ dshHome, env = process.env } = {}, { id, force = false, stopActivity = false } = {}) {
  const scope = { dshHome, env }
  const row = locate({ ...scope, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (row.archived) return { ok: false, error: '这个会话已经在归档里了' }

  const bridge = await callBridge(scope, '/archive', { id: row.id, stopActivity: stopActivity === true })
  if (bridge.available) {
    if (!bridge.ok) return bridgeFailure(bridge)
    return { ok: true, id: row.id, mode: 'bridge' }
  }
  const gate = guardHosts(env, force)
  if (!gate.ok) return gate
  if (row.locked) {
    return {
      ok: false, code: 'session-locked',
      error: `该会话正在被 dsh 使用（pid ${row.lockPid || '?'}），先在 dsh 里停止/关闭它再归档`,
    }
  }
  const result = mutateWorkspaceCold(scope, doc => {
    const global = doc.global
    const archived = Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds.map(String) : []
    if (!archived.includes(row.id)) global.archivedSessionIds = [...archived, row.id]
    else global.archivedSessionIds = archived
    const pinned = Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds.map(String) : []
    global.pinnedSessionIds = pinned.filter(item => item !== row.id)
    return { ok: true }
  })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, id: row.id, mode: 'flag', ...(gate.warning ? { warning: gate.warning } : {}) }
}

/** 还原归档（官方语义）：只从 archivedSessionIds 移除。 */
export async function restore({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const scope = { dshHome, env }
  const row = locate({ ...scope, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (!row.archived) return { ok: false, error: '这个会话不在归档里' }

  const bridge = await callBridge(scope, '/restore', { id: row.id })
  if (bridge.available) {
    if (!bridge.ok) return bridgeFailure(bridge)
    return { ok: true, id: row.id, mode: 'bridge' }
  }
  const gate = guardHosts(env, force)
  if (!gate.ok) return gate
  const result = mutateWorkspaceCold(scope, doc => {
    const global = doc.global
    global.archivedSessionIds = (Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : [])
      .map(String).filter(item => item !== row.id)
    return { ok: true }
  })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, id: row.id, mode: 'flag', ...(gate.warning ? { warning: gate.warning } : {}) }
}

/** 固定 / 取消固定（官方 workspace pinnedSessionIds；归档会话不能固定）。 */
export async function pin({ dshHome, env = process.env } = {}, { id, pinned = true, force = false } = {}) {
  const scope = { dshHome, env }
  const row = locate({ ...scope, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  const wantPinned = pinned !== false
  if (wantPinned && row.archived) return { ok: false, error: '归档的会话不能固定，先还原再固定' }
  if (row.pinned === wantPinned) return { ok: true, id: row.id, pinned: wantPinned, unchanged: true }

  const bridge = await callBridge(scope, '/pin', { id: row.id, pinned: wantPinned })
  if (bridge.available) {
    if (!bridge.ok) return bridgeFailure(bridge)
    return { ok: true, id: row.id, pinned: wantPinned, mode: 'bridge' }
  }
  const gate = guardHosts(env, force)
  if (!gate.ok) return gate
  const result = mutateWorkspaceCold(scope, doc => {
    const global = doc.global
    const current = (Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds : []).map(String)
    global.pinnedSessionIds = wantPinned
      ? [row.id, ...current.filter(item => item !== row.id)]
      : current.filter(item => item !== row.id)
    return { ok: true }
  })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, id: row.id, pinned: wantPinned, mode: 'cold', ...(gate.warning ? { warning: gate.warning } : {}) }
}

function cleanLegacyMeta(ctx, id) {
  const file = metaFile(ctx)
  if (!existsSync(file)) return
  try {
    const meta = JSON.parse(readFileSync(file, 'utf8'))
    if (meta && typeof meta === 'object' && Object.prototype.hasOwnProperty.call(meta, id)) {
      delete meta[id]
      atomicWrite(file, `${JSON.stringify(meta, null, 2)}\n`, 0o600)
    }
  } catch { /* 旧表损坏不影响删除 */ }
}

/**
 * 删除会话（面板补充能力，官方没有删除 API）：
 * 拒绝正在使用/挂载的会话；其余清理目录 + 投影缓存，并从归档/固定/所有工作区记账里摘除。
 */
export async function remove({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const scope = { dshHome, env }
  const row = locate({ ...scope, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }

  const bridge = await callBridge(scope, '/remove', { id: row.id })
  if (bridge.available) {
    if (!bridge.ok) return bridgeFailure(bridge)
    return { ok: true, id: row.id, mode: 'bridge', removed: row.dir }
  }
  const gate = guardHosts(env, force)
  if (!gate.ok) return gate
  if (row.locked) {
    return {
      ok: false, code: 'session-locked',
      error: `该会话正在被 dsh 使用（pid ${row.lockPid || '?'}），先在 dsh 里关闭/切走它再删除`,
    }
  }
  try { rmSync(row.dir, { recursive: true, force: true }) } catch (error) {
    return { ok: false, error: `删除会话目录失败：${String(error?.message || error)}` }
  }
  const cacheFile = isSafeId(row.id) ? path.join(projcacheDir(scope), `${row.id}.json`) : null
  if (cacheFile) {
    try { rmSync(cacheFile, { force: true }) } catch { /* 没缓存 */ }
  }
  cleanLegacyMeta(scope, row.id)
  const result = mutateWorkspaceCold(scope, doc => {
    const global = doc.global
    global.archivedSessionIds = (Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : [])
      .map(String).filter(item => item !== row.id)
    global.pinnedSessionIds = (Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds : [])
      .map(String).filter(item => item !== row.id)
    for (const record of Object.values(doc.tables.workspaces)) {
      if (record && Array.isArray(record.sessionIds)) {
        record.sessionIds = record.sessionIds.map(String).filter(item => item !== row.id)
      }
    }
    return { ok: true }
  })
  if (!result.ok) return { ok: false, error: result.error, removedFiles: true }
  return { ok: true, id: row.id, mode: 'cold', removed: row.dir, ...(gate.warning ? { warning: gate.warning } : {}) }
}

/**
 * 移除工作区登记（官方 workspaceRegistry.delete 语义）：
 * 只删 tables.workspaces 记录与 global.workspaceIds 索引；目录与会话日志保留，会话归未登记分组。
 */
export async function removeWorkspace({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const scope = { dshHome, env }
  const opened = readWorkspaceDoc(scope)
  if (!opened.ok) return { ok: false, error: opened.error }
  const record = opened.doc.tables.workspaces[id]
  if (!record) return { ok: false, error: '没有这个工作区' }
  const label = String(record.title || id)

  const bridge = await callBridge(scope, '/remove-workspace', { id })
  if (bridge.available) {
    if (!bridge.ok) return bridgeFailure(bridge)
    return { ok: true, id, removed: label, mode: 'bridge' }
  }
  const gate = guardHosts(env, force)
  if (!gate.ok) return gate
  const result = mutateWorkspaceCold(scope, doc => {
    delete doc.tables.workspaces[id]
    doc.global.workspaceIds = (Array.isArray(doc.global.workspaceIds) ? doc.global.workspaceIds : [])
      .map(String).filter(item => item !== id)
    return { ok: true, removed: label }
  })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, id, removed: label, mode: 'cold', ...(gate.warning ? { warning: gate.warning } : {}) }
}

/**
 * 批量：归档 / 还原 / 删除。
 * 批量删除默认跳过归档行（防手滑），要删归档必须在 includeArchived=true 时显式点名。
 */
export async function batch(ctx = {}, { action, ids, force = false, includeArchived = false, stopActivity = false } = {}) {
  const wanted = Array.isArray(ids) ? ids.map(String).filter(Boolean) : []
  if (!wanted.length) return { ok: false, action, done: [], failed: [], skipped: [], error: '没有选中任何会话' }
  let skipped = []
  let idList = wanted
  if (action === 'remove' && !includeArchived) {
    const archived = new Set(list({ dshHome: ctx.dshHome, env: ctx.env }).sessions.filter(row => row.archived).map(row => row.id))
    idList = wanted.filter(id => !archived.has(id))
    skipped = wanted.filter(id => archived.has(id))
    if (!idList.length) {
      return {
        ok: false, action, done: [], failed: [], skipped,
        error: `选中的 ${wanted.length} 条都在归档里：批量删除默认不动归档，请对单条点「删除」，或带 includeArchived=true`,
      }
    }
  }
  const runners = {
    archive: args => archive(ctx, { ...args, stopActivity }),
    restore: args => restore(ctx, args),
    remove: args => remove(ctx, args),
  }
  const runner = runners[action]
  if (!runner) return { ok: false, action, done: [], failed: [], skipped: [], error: `不支持的批量操作：${action}` }
  const done = []
  const failed = []
  for (const id of idList) {
    const result = await runner({ id, force })
    if (result.ok) done.push(id)
    else failed.push({ id, error: result.error, ...(result.code ? { code: result.code } : {}) })
  }
  return { ok: failed.length === 0, action, done, failed, skipped }
}

/** 导出成 Markdown（贴给别人看/存档）。 */
export function exportMarkdown({ dshHome } = {}, { id } = {}) {
  const result = read({ dshHome }, { id, limit: 5000 })
  if (!result.ok) return result
  const s = result.session
  const lines = [
    `# ${s.title || (s.blank ? '（空白会话）' : '(无标题)')}`,
    '',
    `- 会话：\`${s.id}\``,
    `- 目录：\`${s.cwd}\``,
    `- 创建：${s.createdAt ? new Date(s.createdAt).toLocaleString() : '未知'}`,
    `- 轮数：${s.turns} · 消息：${s.messages}`,
    '',
    '---',
    '',
  ]
  for (const message of result.messages) {
    if (message.role === 'error') { lines.push(`> ⚠️ ${message.text}`, ''); continue }
    lines.push(`## ${message.role === 'user' ? '用户' : '助手'}`, '', message.text, '')
  }
  return { ok: true, id: s.id, title: s.title, markdown: lines.join('\n') }
}
