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
    } else if (event.type === 'assistant/attempt') {
      const chunks = event.data?.stream || []
      const text = chunks.map(chunk => chunk?.chunk?.text || chunk?.chunk?.delta?.text || '').join('').trim()
      if (text) out.push({ role: 'assistant', text, time: event.time || 0 })
    } else if (event.type === 'turn/end' && event.data?.reason?.kind === 'error') {
      out.push({ role: 'error', text: String(event.data.reason.error?.message || '出错'), time: event.time || 0 })
    }
  }
  return out
}

/** 扫描所有会话（含归档区），返回扁平列表。 */
export function list({ dshHome } = {}) {
  const meta = readMeta({ dshHome })
  const rows = []

  const walk = (root, archived) => {
    if (!existsSync(root)) return
    for (const projectSlug of readdirSync(root)) {
      const projectDir = path.join(root, projectSlug)
      let entries = []
      try { entries = readdirSync(projectDir) } catch { continue }
      for (const entry of entries) {
        if (!entry.startsWith('session-')) continue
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
          archived,
          cwd: String(header?.cwd || decodeSegment(projectSlug)),
          createdAt: Number(header?.createdAt || 0),
          updatedAt: stat.mtimeMs,
          bytes: stat.size,
          title: meta[id]?.title || projection.title || String(titleEvent?.data?.title || ''),
          turns: projection.turns || parsed?.events?.filter(event => event.type === 'turn/start').length || 0,
          lastPromptAt: projection.lastPromptAt,
          locked: isLive(path.join(dir, LOCK_FILE)),
          unreadable: parsed === null,
        })
      }
    }
  }

  walk(sessionsRoot({ dshHome }), false)
  walk(archiveRoot({ dshHome }), true)
  rows.sort((a, b) => (b.lastPromptAt || b.updatedAt) - (a.lastPromptAt || a.updatedAt))
  return { total: rows.length, active: rows.filter(row => !row.archived).length, archived: rows.filter(row => row.archived).length, sessions: rows }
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

/** 归档：把会话目录挪到我们的归档区（dsh 就看不见了）。 */
export function archive({ dshHome } = {}, { id } = {}) {
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (row.archived) return { ok: false, error: '这个会话已经在归档里了' }
  if (row.locked) return { ok: false, error: '该会话可能正在使用（有 session.lock），先在 dsh 里关掉它' }
  const to = path.join(archiveRoot({ dshHome }), path.basename(path.dirname(row.dir)), path.basename(row.dir))
  mkdirSync(path.dirname(to), { recursive: true })
  try { renameSync(row.dir, to) } catch (error) { return { ok: false, error: `移动失败：${error?.message || error}` } }
  return { ok: true, id: row.id, to }
}

/** 还原：从归档区挪回原项目目录。 */
export function restore({ dshHome } = {}, { id } = {}) {
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (!row.archived) return { ok: false, error: '这个会话不在归档里' }
  const from = row.dir
  const to = path.join(sessionsRoot({ dshHome }), path.basename(path.dirname(from)), path.basename(from))
  if (existsSync(to)) return { ok: false, error: `目标位置已有同名会话：${to}` }
  mkdirSync(path.dirname(to), { recursive: true })
  try { renameSync(from, to) } catch (error) { return { ok: false, error: `移动失败：${error?.message || error}` } }
  return { ok: true, id: row.id, to }
}

/** 删除：真删目录 + 投影缓存。 */
export function remove({ dshHome } = {}, { id } = {}) {
  const row = locate({ dshHome, id })
  if (!row) return { ok: false, error: `没有这个会话：${id}` }
  if (row.locked) return { ok: false, error: '该会话可能正在使用（有 session.lock），先在 dsh 里关掉它' }
  try { rmSync(row.dir, { recursive: true, force: true }) } catch (error) { return { ok: false, error: `删除失败：${error?.message || error}` } }
  try { rmSync(path.join(projcacheDir({ dshHome }), `${row.id}.json`), { force: true }) } catch { /* 缓存没有就算了 */ }
  const meta = readMeta({ dshHome })
  if (meta[row.id]) { delete meta[row.id]; writeMeta({ dshHome }, meta) }
  return { ok: true, id: row.id, removed: row.dir, warn: 'dsh 的 workspace 记账里可能留一条空记录（宿主侧才清得掉）' }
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
