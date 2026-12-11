/**
 * 会话管理：列出 / 查看 / 改名 / 归档 / 还原 / 删除 / 导出。
 *
 * 数据从哪来（都是 dsh 自己的东西，我们只读不猜）：
 *   $DSH_HOME/sessions/<编码后的 cwd>/session-<id>/session.v4.jsonl.zstd   ← 会话正文（zstd 压缩的 JSONL）
 *   $DSH_HOME/storages/session_projcache/sessions/session-<id>.json        ← 投影缓存：标题、轮数、最后提问时间
 *
 * 边界（重要）：
 *   · 归档=把会话目录挪到 $DSH_HOME/dshc/sessions-archive/ 下，dsh 就看不见了；还原=挪回去。
 *     这是文件级操作，不依赖宿主内部 API，所以 daemon 也能做。
 *   · 删除=真删（目录 + 投影缓存）；dsh 的 workspace 记账里可能留一条空记录，
 *     这里会明确提示，不假装干净。
 *   · 改名只写我们自己的覆盖表（$DSH_HOME/dshc/session-meta.json），不改宿主缓存，
 *     免得宿主下次写缓存时被覆盖。
 */
import path from 'node:path'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { zstdDecompressSync } from 'node:zlib'

const SESSION_FILE = 'session.v4.jsonl.zstd'
const LOCK_FILE = 'session.lock'
/** 超过这个大小就不解析正文（列标题/轮数用缓存，不用解压）。 */
const PARSE_LIMIT = 12 * 1024 * 1024

export function sessionsRoot({ dshHome } = {}) {
  return path.join(dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh'), 'sessions')
}

export function projcacheDir({ dshHome } = {}) {
  const home = dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'storages', 'session_projcache', 'sessions')
}

/** 我们自己的归档区与改名覆盖表。 */
export function archiveRoot({ dshHome } = {}) {
  const home = dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'dshc', 'sessions-archive')
}

export function metaFile({ dshHome } = {}) {
  const home = dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'dshc', 'session-meta.json')
}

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

/** 读改名覆盖表 / 写改名覆盖表。 */
function readMeta({ dshHome } = {}) {
  try { return JSON.parse(readFileSync(metaFile({ dshHome }), 'utf8')) } catch { return {} }
}

function writeMeta({ dshHome } = {}, meta) {
  const file = metaFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
}

/** dsh 退出后不会删 session.lock，所以只看"锁文件是不是刚刚还在动"（2 分钟内）。 */
function isLive(lockFile) {
  try {
    const stat = statSync(lockFile)
    return Date.now() - stat.mtimeMs < 120_000
  } catch { return false }
}

/** 会话 id 归一：workspace 记账里有的带 session- 前缀、有的不带。 */
export function normalizeId(id) {
  return String(id || '').replace(/^session-/, '')
}

/**
 * workspace 记账文件（只读！）。
 *
 * 这是 dsh 自己的内部存储：`unit` 是表名/版本，`global.workspaceIds` 是**索引**，
 * `tables.workspaces` 是记录。两者必须一一对应 —— 删记录却不删索引会留下悬空 id，
 * dsh 加载时就崩（踩过：删空工作区后 TUI 直接起不来）。
 * 所以本项目**只读不写**这个文件。
 */
export function workspaceFile({ dshHome } = {}) {
  const home = dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'storages', 'workspace.json')
}

/**
 * 读 dsh 的工作区分组（workspaces 表：id → {path,title,sessionIds}）。
 * @param {{ dshHome?: string }} ctx
 * @returns {{ list: Array<{id:string,title:string,path:string,sessionIds:string[]}>, bySession: Map<string,string> }}
 */
export function readWorkspaces({ dshHome } = {}) {
  let doc = {}
  try { doc = JSON.parse(readFileSync(workspaceFile({ dshHome }), 'utf8')) || {} } catch { /* 没记过 */ }
  const table = doc?.tables?.workspaces || {}
  const list = []
  const bySession = new Map()
  for (const [id, record] of Object.entries(table)) {
    const sessionIds = (record?.sessionIds || []).map(String)
    list.push({ id, title: String(record?.title || ''), path: String(record?.path || ''), sessionIds })
    for (const sid of sessionIds) bySession.set(normalizeId(sid), id)
    // sessionIds 里可能留着已经不存在的会话，计数按"真的还在"的算
  }
  // dsh 自己的归档：只把 id 记进 global.archivedSessionIds，文件不动
  const archivedSessionIds = (doc?.global?.archivedSessionIds || []).map(String)
  return { list, bySession, archivedSessionIds, doc }
}

/** 把某个 id 加进 / 移出 dsh 的归档清单（写前备份，写后自检）。 */
function setArchivedFlag({ dshHome } = {}, id, archived) {
  const file = workspaceFile({ dshHome })
  let doc
  if (!existsSync(file)) {
    // 没有就按 dsh 的最小结构建一个，别让归档功能因为文件不在就废掉
    doc = { unit: { name: 'workspace', version: 2 }, global: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] }, tables: { workspaces: {} } }
    mkdirSync(path.dirname(file), { recursive: true })
  } else {
    try { doc = JSON.parse(readFileSync(file, 'utf8')) } catch {
      return { ok: false, error: 'workspace.json 解析不了，不敢动归档清单' }
    }
  }
  doc.global = doc.global || {}
  const current = (doc.global.archivedSessionIds || []).map(String)
  const key = normalizeId(id)
  const next = archived
    ? [...new Set([...current, String(id)])]
    : current.filter(item => normalizeId(item) !== key)
  if (next.length === current.length && archived === current.includes(String(id))) {
    return { ok: true, unchanged: true }
  }
  doc.global.archivedSessionIds = next
  try {
    if (existsSync(file)) writeFileSync(`${file}.bak-dshc`, readFileSync(file, 'utf8'), 'utf8')
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, error: `写不进 workspace.json：${String(error?.message || error)}` }
  }
  // 写后自检：清单里得真的有这条
  const check = (() => { try { return new Set((JSON.parse(readFileSync(file, 'utf8')).global?.archivedSessionIds || []).map(normalizeId)) } catch { return new Set() } })()
  if (archived && !check.has(key)) return { ok: false, error: '写完自检不一致（归档清单里没有这条）' }
  return { ok: true }
}

/** 读某会话的投影缓存（标题、轮数、最后提问时间）。 */
function readProjection({ dshHome, id }) {
  const file = path.join(projcacheDir({ dshHome }), `${id}.json`)
  try {
    const rows = JSON.parse(readFileSync(file, 'utf8'))?.record?.rows || {}
    return {
      title: String(rows.title?.val || ''),
      turns: Number(rows.turnBoundary?.val?.lastTurn || 0),
      lastPromptAt: Number(rows.sessionListMetadata?.val?.lastPromptAt || 0),
      blank: rows.sessionListMetadata?.val?.blank === true,
    }
  } catch { return { title: '', turns: 0, lastPromptAt: 0, blank: false } }
}

/** 解析会话正文；失败返回 null（文件损坏不该让整个列表挂掉）。 */
function parseSessionFile(file) {
  try {
    const stat = statSync(file)
    if (stat.size > PARSE_LIMIT) return { tooBig: true, bytes: stat.size, events: [] }
    const raw = zstdDecompressSync(readFileSync(file)).toString('utf8')
    const events = []
    for (const line of raw.split('\n')) {
      const text = line.trim()
      if (!text) continue
      try { events.push(JSON.parse(text)) } catch { /* 半包 */ }
    }
    return { tooBig: false, bytes: stat.size, events }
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
 * 有没有正在运行的 dsh 进程。
 * 为什么要查：会话仓归正在跑的宿主所有。我们在它眼皮底下挪目录，
 * 它会把"对不上账"的目录当垃圾清掉——真发生过：归档再还原，20 条被它删了。
 * @returns {{ running: boolean, processes: string[] }}
 */
export function runningHosts({ env = process.env } = {}) {
  if (env.DSHC_SKIP_HOST_GUARD === '1') return { running: false, processes: [] }   // 仅测试用
  try {
    const out = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const processes = out.split('\n').map(line => line.trim())
      .filter(line => line && !line.includes('dshc-daemon') && !line.includes('grep'))
      .filter(line => /(?:^|\/)(dsh-tui|dsh-tui\.js|host-entry\.js)\b/.test(line) || /--profile (?:dsh-tui|web)\b/.test(line))
    return { running: processes.length > 0, processes: processes.slice(0, 3) }
  } catch { return { running: false, processes: [] } }
}

/**
 * 动会话前的闸门：有 dsh 在跑就直接拒绝。
 * @returns {{ ok: boolean, error?: string }}
 */
function guardHosts(env, force = false) {
  if (force) return { ok: true }                    // 用户已知情并明确要求强制移动
  const hosts = runningHosts({ env })
  if (!hosts.running) return { ok: true }
  return {
    ok: false,
    needsQuiet: true,
    error: '有 dsh 正在运行，会话仓归它管：先关掉 dsh（TUI / Web）再来归档或删除，否则文件会被它清掉',
  }
}

/**
 * 删除一个**空**工作区。
 *
 * 关键：workspace.json 里有两份数据必须同时改 ——
 *   tables.workspaces（记录） 和 global.workspaceIds（索引）。
 * 只删记录不删索引 → 留下悬空 id，dsh 加载时就崩（这个坑踩过）。
 * 所以这里改完会自检：索引与记录仍一一对应，否则回滚备份。
 *
 * @param {{ dshHome?: string, env?: object }} ctx
 * @param {{ id: string, force?: boolean }} args
 */
export function removeWorkspace({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const gate = guardHosts(env, force)
  if (!gate.ok) return { ok: false, error: gate.error }
  const file = workspaceFile({ dshHome })
  let data
  try { data = JSON.parse(readFileSync(file, 'utf8')) } catch { return { ok: false, error: '读不到 workspace.json' } }
  const table = data?.tables?.workspaces || {}
  const record = table[id]
  if (!record) return { ok: false, error: '没有这个工作区' }

  // 只认磁盘上真的还活着的会话：记账里常留着早已删掉的 id
  const liveIds = new Set(list({ dshHome }).sessions.map(row => normalizeId(row.id)))
  const live = (record.sessionIds || []).filter(Boolean).filter(sid => liveIds.has(normalizeId(sid)))
  if (live.length) return { ok: false, error: `这个工作区里还有 ${live.length} 条会话，先把它们移走或删掉再来删工作区` }

  const backup = `${file}.bak-${Date.now()}`
  const original = readFileSync(file, 'utf8')
  try { writeFileSync(backup, original) } catch { /* 备份失败也继续，下面有自检 */ }

  delete table[id]
  data.tables = { ...(data.tables || {}), workspaces: table }
  if (data.global && Array.isArray(data.global.workspaceIds)) {
    data.global.workspaceIds = data.global.workspaceIds.filter(item => item !== id)   // ← 索引也要删
  }
  const next = `${JSON.stringify(data, null, 2)}\n`
  try { writeFileSync(file, next, 'utf8') } catch (error) {
    try { writeFileSync(file, original, 'utf8') } catch { /* 尽力回滚 */ }
    return { ok: false, error: `写回 workspace.json 失败：${error?.message || error}` }
  }

  // 自检：索引与记录必须一一对应，否则回滚
  const check = (() => {
    try {
      const after = JSON.parse(readFileSync(file, 'utf8'))
      const ids = Object.keys(after?.tables?.workspaces || {})
      const index = after?.global?.workspaceIds
      if (!Array.isArray(index)) return { ok: true }
      const dangling = index.filter(item => !ids.includes(item))
      const unlisted = ids.filter(item => !index.includes(item))
      return { ok: dangling.length === 0 && unlisted.length === 0, dangling, unlisted }
    } catch { return { ok: false } }
  })()
  if (!check.ok) {
    try { writeFileSync(file, original, 'utf8') } catch { /* 尽力 */ }
    return { ok: false, error: `改完后自检不一致（悬空 ${check.dangling?.join(',') || '?'}），已回滚`, backup }
  }
  return { ok: true, id, removed: String(record.title || ''), backup }
}

/** 扫描所有会话（含归档区），返回扁平列表。 */
export function list({ dshHome } = {}) {
  const meta = readMeta({ dshHome })
  const workspaces = readWorkspaces({ dshHome })
  const workspaceById = new Map(workspaces.list.map(item => [item.id, item]))
  const archivedIds = new Set((workspaces.archivedSessionIds || []).map(normalizeId))
  const rows = []

  const walk = (root, archived) => {
    if (!existsSync(root)) return
    for (const projectSlug of readdirSync(root)) {
      const projectDir = path.join(root, projectSlug)
      let entries = []
      try { entries = readdirSync(projectDir) } catch { continue }
      for (const entry of entries) {
        // 目录名两种都见过：session-<uuid> 和裸 <uuid>；认有正文文件的那种
        const dir = path.join(projectDir, entry)
        const file = path.join(dir, SESSION_FILE)
        if (!existsSync(file)) continue
        let stat
        try { stat = statSync(file) } catch { continue }
        const parsed = stat.size <= PARSE_LIMIT ? parseSessionFile(file) : null
        const header = parsed?.events?.find(event => event.type === 'session') || null
        const titleEvent = parsed?.events?.find(event => event.type === 'session/title') || null
        const projection = readProjection({ dshHome, id: entry })
        const id = String(header?.id || entry)
        rows.push({
          id,
          dir,
          // 两种归档都算：挪进归档区（我们） / 记进 archivedSessionIds（dsh web 端）
          archived: archived === 'archived' || archivedIds.has(normalizeId(id)),
          cwd: String(header?.cwd || decodeSegment(projectSlug)),
          createdAt: Number(header?.createdAt || 0),
          updatedAt: stat.mtimeMs,
          bytes: stat.size,
          title: meta[id]?.title || projection.title || String(titleEvent?.data?.title || ''),
          turns: projection.turns || parsed?.events?.filter(event => event.type === 'turn/start').length || 0,
          lastPromptAt: projection.lastPromptAt,
          locked: isLive(path.join(dir, LOCK_FILE)),
          unreadable: parsed === null,
          workspace: workspaceById.get(workspaces.bySession.get(normalizeId(id))) || null,
        })
      }
    }
  }

  walk(sessionsRoot({ dshHome }), false)
  walk(archiveRoot({ dshHome }), 'archived')
  // 回收站结构是 <时间戳>/<原目录>/<会话>，比别的多一层
  rows.sort((a, b) => (b.lastPromptAt || b.updatedAt) - (a.lastPromptAt || a.updatedAt))
  const liveIds = new Set(rows.map(row => normalizeId(row.id)))
  // 归档清单里记着、磁盘上却找不到的 id：dsh 那边还当它存在，面板得说出来
  const dangling = (workspaces.archivedSessionIds || []).filter(id => !liveIds.has(normalizeId(id)))
  return {
    dangling,
    total: rows.length,
    active: rows.filter(row => !row.archived).length,
    archived: rows.filter(row => row.archived).length,
    workspaces: workspaces.list.map(item => ({
      ...item,
      liveSessions: item.sessionIds.filter(sid => liveIds.has(normalizeId(sid))).length,
      empty: item.sessionIds.filter(sid => liveIds.has(normalizeId(sid))).length === 0,
    })),
    hosts: runningHosts(),          // 有 dsh 在跑时，归档/删除会被拒绝，面板要提示
    sessions: rows,
  }
}

/** 找某个会话的行（归档区与活跃区都找）。 */
function locate({ dshHome, id }) {
  return list({ dshHome }).sessions.find(row => row.id === id || path.basename(row.dir) === id) || null
}

/** 看内容。 */
export function read({ dshHome } = {}, { id, limit = 200 } = {}) {
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  const parsed = parseSessionFile(path.join(row.dir, SESSION_FILE))
  if (!parsed) return { ok: false, error: '会话文件读不出来（可能损坏）' }
  if (parsed.tooBig) return { ok: false, error: `会话太大（${Math.round(parsed.bytes / 1024 / 1024)}MB），先导出再看` }
  const messages = messagesOf(parsed.events)
  return {
    ok: true,
    session: { ...row, messages: messages.length },
    messages: messages.slice(-limit),
    truncated: messages.length > limit,
  }
}

/** 改名：只写我们的覆盖表，不动宿主缓存。 */
export function rename({ dshHome } = {}, { id, title } = {}) {
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  const wanted = String(title || '').trim()
  if (!wanted) return { ok: false, error: '标题不能为空' }
  const meta = readMeta({ dshHome })
  meta[row.id] = { ...(meta[row.id] || {}), title: wanted }
  writeMeta({ dshHome }, meta)
  return { ok: true, id: row.id, title: wanted }
}

/**
 * 归档：优先用 dsh 自己的方式——只把 id 记进 workspace.json 的 archivedSessionIds，文件不动。
 * 为什么不再挪目录：宿主在跑时会把"对不上账"的目录当垃圾清掉，真把归档内容清空过。
 * 已经在归档区（老数据）的会话，标记一下即可。
 */
export function archive({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const gate = guardHosts(env, force)
  if (!gate.ok) return { ok: false, error: gate.error }
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (row.archived) return { ok: false, error: '这个会话已经在归档里了' }
  if (row.locked) return { ok: false, error: '该会话可能正在使用（有 session.lock），先在 dsh 里关掉它' }
  const flag = setArchivedFlag({ dshHome }, row.id, true)
  if (!flag.ok) return { ok: false, error: flag.error }
  return { ok: true, id: row.id, mode: 'flag', dir: row.dir }
}

/** 还原：标记归档的就把标记去掉（文件从没动过）；老数据在归档区的才挪回来。 */
export function restore({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const gate = guardHosts(env, force)
  if (!gate.ok) return { ok: false, error: gate.error }
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (!row.archived) return { ok: false, error: '这个会话不在归档里' }
  const inArchiveArea = row.dir.startsWith(archiveRoot({ dshHome }))
  if (!inArchiveArea) {
    const flag = setArchivedFlag({ dshHome }, row.id, false)
    return flag.ok ? { ok: true, id: row.id, mode: 'flag' } : { ok: false, error: flag.error }
  }
  const from = row.dir
  const slug = path.basename(path.dirname(from))
  const to = path.join(sessionsRoot({ dshHome }), slug, path.basename(from))
  if (existsSync(to)) return { ok: false, error: `目标位置已有同名会话：${to}` }
  mkdirSync(path.dirname(to), { recursive: true })
  try { renameSync(from, to) } catch (error) { return { ok: false, error: `移动失败：${error?.message || error}` } }
  if (!existsSync(path.join(to, SESSION_FILE))) {
    try { renameSync(to, from) } catch { /* 回滚失败就把现场留在错误里 */ }
    return { ok: false, error: '还原后目标位置没有正文文件，已回滚' }
  }
  setArchivedFlag({ dshHome }, row.id, false)
  return { ok: true, id: row.id, mode: 'move', to }
}

/** 删除：真删目录 + 投影缓存。 */
export function remove({ dshHome, env = process.env } = {}, { id, force = false } = {}) {
  const gate = guardHosts(env, force)
  if (!gate.ok) return { ok: false, error: gate.error }
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (row.locked) return { ok: false, error: '该会话可能正在使用（有 session.lock），先在 dsh 里关掉它' }
  // 删除=彻底删（不留回收站）：目录 + 投影缓存 + 我们自己的改名记录
  try { rmSync(row.dir, { recursive: true, force: true }) } catch (error) {
    return { ok: false, error: `删除失败：${error?.message || error}` }
  }
  try { rmSync(path.join(projcacheDir({ dshHome }), `${row.id}.json`), { force: true }) } catch { /* 没缓存 */ }
  const meta = readMeta({ dshHome })
  if (meta[row.id]) { delete meta[row.id]; writeMeta({ dshHome }, meta) }
  setArchivedFlag({ dshHome }, row.id, false)   // 归档清单里也别留悬空 id
  return { ok: true, id: row.id, removed: row.dir, warn: 'dsh 的 workspace 记账里可能留一条空记录（宿主侧才清得掉）' }
}

/**
 * 批量：激活 / 归档 / 删除。
 * @param {{ dshHome?: string, env?: object }} ctx
 * @param {{ action: 'archive'|'restore'|'remove', ids: string[], force?: boolean }} args
 */
export function batch(ctx, { action, ids, force = false, includeArchived = false } = {}) {
  const wanted = Array.isArray(ids) ? ids.map(String).filter(Boolean) : []
  if (!wanted.length) return { ok: false, action, done: [], failed: [], error: '没有选中任何会话' }
  // 批量删除默认跳过归档行：面板勾选容易连归档一起勾上，一次删掉整批（真发生过）
  let skipped = []
  let idList = wanted
  if (action === 'remove' && !includeArchived) {
    const archived = new Set(list({ dshHome: ctx.dshHome }).sessions.filter(row => row.archived).map(row => row.id))
    idList = wanted.filter(id => !archived.has(id))
    skipped = wanted.filter(id => archived.has(id))
    if (!idList.length) {
      return {
        ok: false, action, done: [], failed: [], skipped,
        error: `选中的 ${wanted.length} 条都在归档里：批量删除默认不动归档，请对单条点「删除」，或带 includeArchived=true`,
      }
    }
  }
  const runner = action === 'archive' ? archive : action === 'restore' ? restore : action === 'remove' ? remove : null
  if (!runner) return { ok: false, action, done: [], failed: [], error: `不支持的批量操作：${action}` }
  const done = []
  const failed = []
  for (const id of idList) {
    const result = runner({ dshHome: ctx.dshHome, env: ctx.env }, { id, force })
    if (result.ok) done.push(id)
    else failed.push({ id, error: result.error })
  }
  return { ok: failed.length === 0, action, done, failed, skipped }
}

/** 导出成 Markdown（贴给别人看/存档）。 */
export function exportMarkdown({ dshHome } = {}, { id } = {}) {
  const result = read({ dshHome }, { id, limit: 5000 })
  if (!result.ok) return result
  const s = result.session
  const lines = [
    `# ${s.title || '(无标题)'}`,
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
