/**
 * dshc-tui 官方会话桥：把运行中 dsh 宿主里的官方会话管理服务暴露给本机 dshc daemon。
 *
 * 设计：
 *   · 只监听 127.0.0.1 随机端口，请求必须带随机 token（握手文件 0600）；
 *   · 所有写操作直接调用宿主官方服务：workspaceRegistry / workspaceController /
 *     sessionController / sessionTitle / sessionProjectionCache；
 *   · 删除会话是面板补充能力（官方无删除 API），这里按官方安全顺序做：
 *     拒绝挂载中/运行中的会话 → 从 live store 摘除空闲会话 → 清归档/固定/工作区记账 → 删目录与投影缓存；
 *   · 握手文件：$DSH_HOME/dshc/session-bridge.json，由 daemon 读取并校验 pid 存活。
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, mkdirSync,
} from 'node:fs'

export const BRIDGE_API_VERSION = 1
const MAX_BODY_BYTES = 64 * 1024
const LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** 解析 DSH_HOME：优先环境变量，其次 ~/.dsh。 */
export function resolveDshHome() {
  const home = process.env.DSH_HOME?.trim()
  return home !== undefined && home !== '' ? home : path.join(os.homedir(), '.dsh')
}

/** TUI 数据目录：官方固定在 ~/.dsh-tui（测试可注入覆盖）。 */
export function resolveTuiDataDir() {
  return process.env.DSH_TUI_DATA_DIR || path.join(os.homedir(), '.dsh-tui')
}

function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try { process.kill(n, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function atomicWrite(file, text, mode = 0o600) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    writeFileSync(temp, text, { encoding: 'utf8', mode })
    renameSync(temp, file)
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch { /* 清理失败不影响主错误 */ }
    throw error
  }
}

function safeService(getService, key) {
  try {
    const value = getService(key)
    return value === undefined || value === null ? undefined : value
  } catch { return undefined }
}

/** 官方错误 → 稳定 code + 中文说明。 */
function errorResult(error, fallbackCode = 'bridge-failure') {
  const name = String(error?.name || '')
  const message = String(error?.message || error || '操作失败')
  if (name === 'WorkspaceActiveSessionError' || (error?.sessionId !== undefined && Array.isArray(error?.activity))) {
    return {
      ok: false,
      code: 'session-active',
      error: '会话正在运行，不能直接归档；请先停止它，或确认停止并归档',
      ...(Array.isArray(error?.activity) ? { activity: error.activity } : {}),
    }
  }
  if (name === 'WorkspaceUnknownSessionError') return { ok: false, code: 'not-found', error: '官方会话存储里没有这个会话' }
  if (name === 'WorkspaceArchivedSessionPinError') return { ok: false, code: 'archived-pin', error: '归档的会话不能固定，先还原再固定' }
  const code = typeof error?.code === 'string' && error.code ? error.code : fallbackCode
  return { ok: false, code, error: message }
}

/** 读 TUI 会话挂载账本（~/.dsh-tui/session-mounts.json），返回占用该会话的存活 pid。 */
export function mountedPidOf(sessionId, tuiDataDir = resolveTuiDataDir()) {
  let doc
  try { doc = JSON.parse(readFileSync(path.join(tuiDataDir, 'session-mounts.json'), 'utf8')) } catch { return null }
  if (!doc || doc.version !== 1 || !Array.isArray(doc.owners)) return null
  for (const owner of doc.owners) {
    if (!owner || !pidAlive(owner.pid) || !Array.isArray(owner.sessionIds)) continue
    if (owner.sessionIds.includes(sessionId)) return Number(owner.pid)
  }
  return null
}

/** 在 sessions 根下按 id 找会话目录（官方布局 <编码 cwd>/<sessionId>/）。 */
function findSessionDirs(sessionsDir, sessionId) {
  const dirs = []
  if (!existsSync(sessionsDir)) return dirs
  for (const slug of readdirSync(sessionsDir)) {
    const dir = path.join(sessionsDir, slug, sessionId)
    if (!existsSync(dir)) continue
    try {
      const hasLog = readdirSync(dir).some(name => LOG_RE.test(name))
      if (hasLog) dirs.push(dir)
    } catch { /* 刚被删掉 */ }
  }
  return dirs
}

/** 改名后立刻刷一次官方投影缓存，让面板马上读到新标题。 */
async function checkpointTitle(getService, sessionId) {
  const cache = safeService(getService, 'sessionProjectionCache')
  const sessions = safeService(getService, 'sessions')
  const live = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
  if (!cache || typeof cache.write !== 'function' || !live) return
  try { await cache.write(live) } catch { /* 缓存 fail-soft，不阻断改名 */ }
}

/**
 * 生成桥的路由处理函数（不依赖 HTTP，方便单测）。
 * @param {{ getService: (key: string) => any, dshHome: string, tuiDataDir: string, profile?: string }} options
 * @returns {(route: string, body?: any) => Promise<object>}
 */
export function createBridgeHandler({ getService, dshHome = resolveDshHome(), tuiDataDir = resolveTuiDataDir(), profile = '' }) {
  const sessionsDir = path.join(dshHome, 'sessions')
  const projcacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions')

  return async function handle(route, body = {}) {
    const input = body && typeof body === 'object' ? body : {}
    if (route === '/health') {
      const services = {}
      for (const key of ['workspaceRegistry', 'sessionController', 'sessionTitle', 'sessions', 'agents', 'sessionProjectionCache']) {
        services[key] = Boolean(safeService(getService, key))
      }
      return { ok: true, apiVersion: BRIDGE_API_VERSION, pid: process.pid, profile, services }
    }

    const id = typeof input.id === 'string' ? input.id : ''
    if (route !== '/health' && !id) return { ok: false, code: 'bad-request', error: '缺少会话/工作区 id' }

    if (route === '/archive') {
      const registry = safeService(getService, 'workspaceRegistry')
      if (!registry || typeof registry.archiveSession !== 'function') {
        return { ok: false, code: 'service-missing', error: '宿主没有 workspaceRegistry 服务' }
      }
      try {
        await registry.archiveSession(id, { stopActivity: input.stopActivity === true })
        return { ok: true, mode: 'bridge' }
      } catch (error) { return errorResult(error, 'archive-failed') }
    }

    if (route === '/restore') {
      const registry = safeService(getService, 'workspaceRegistry')
      if (!registry || typeof registry.unarchiveSession !== 'function') {
        return { ok: false, code: 'service-missing', error: '宿主没有 workspaceRegistry 服务' }
      }
      try {
        await registry.unarchiveSession(id)
        return { ok: true, mode: 'bridge' }
      } catch (error) { return errorResult(error, 'restore-failed') }
    }

    if (route === '/pin') {
      const registry = safeService(getService, 'workspaceRegistry')
      if (!registry) return { ok: false, code: 'service-missing', error: '宿主没有 workspaceRegistry 服务' }
      const wantPinned = input.pinned !== false
      try {
        if (wantPinned) {
          if (typeof registry.pinSession !== 'function') return { ok: false, code: 'service-missing', error: '宿主不支持固定会话' }
          await registry.pinSession(id)
        } else {
          if (typeof registry.unpinSession !== 'function') return { ok: false, code: 'service-missing', error: '宿主不支持固定会话' }
          await registry.unpinSession(id)
        }
        return { ok: true, pinned: wantPinned, mode: 'bridge' }
      } catch (error) { return errorResult(error, 'pin-failed') }
    }

    if (route === '/rename') {
      const title = String(input.title ?? '').trim()
      if (!title) return { ok: false, code: 'bad-request', error: '标题不能为空' }
      const controller = safeService(getService, 'sessionController')
      if (controller && typeof controller.rename === 'function') {
        try {
          const accepted = await controller.rename({ sessionId: id, title })
          await checkpointTitle(getService, id)
          return { ok: true, title: String(accepted?.title ?? title), seq: accepted?.seq, mode: 'bridge' }
        } catch (error) { return errorResult(error, 'rename-failed') }
      }
      const sessions = safeService(getService, 'sessions')
      const titles = safeService(getService, 'sessionTitle')
      const live = sessions && typeof sessions.get === 'function' ? sessions.get(id) : undefined
      if (live && titles && typeof titles.rename === 'function') {
        try {
          const accepted = titles.rename(live, title)
          await checkpointTitle(getService, id)
          return {
            ok: true,
            title: String(accepted?.title ?? title),
            seq: accepted?.eventSeq ?? accepted?.seq,
            mode: 'bridge',
          }
        } catch (error) { return errorResult(error, 'rename-failed') }
      }
      return { ok: false, code: 'unsupported', error: '宿主没有可用的改名服务' }
    }

    if (route === '/remove') {
      const mountedPid = mountedPidOf(id, tuiDataDir)
      if (mountedPid !== null) {
        return {
          ok: false,
          code: 'session-mounted',
          error: `会话正在 dsh 窗口里打开（pid ${mountedPid}），先切走或关闭它再删除`,
        }
      }
      const liveSessions = safeService(getService, 'sessions')
      const agents = safeService(getService, 'agents')
      const live = liveSessions && typeof liveSessions.get === 'function' ? liveSessions.get(id) : undefined
      if (live !== undefined) {
        const agent = agents && typeof agents.get === 'function' ? agents.get(id) : undefined
        if (agent && agent.status === 'running') {
          return { ok: false, code: 'session-running', error: '该会话正在运行，无法删除；请先停止会话' }
        }
        try {
          if (typeof liveSessions.liveEntryFor === 'function' && typeof liveSessions.detachEntered === 'function') {
            const entry = liveSessions.liveEntryFor(live)
            liveSessions.detachEntered(entry)
          } else if (typeof liveSessions.detach === 'function') {
            liveSessions.detach(live)
          } else {
            throw new Error('宿主未暴露会话摘除能力')
          }
        } catch (error) {
          return { ok: false, code: 'detach-failed', error: `无法从宿主会话存储摘除：${String(error?.message || error)}` }
        }
      }
      const dirs = findSessionDirs(sessionsDir, id)
      if (!dirs.length) return { ok: false, code: 'not-found', error: '磁盘上找不到这个会话' }

      // 先清官方记账（归档 / 固定 / 工作区 slot），再删文件
      const registry = safeService(getService, 'workspaceRegistry')
      if (registry) {
        try {
          const archived = Array.isArray(registry.archivedSessionIds) ? registry.archivedSessionIds : []
          if (archived.includes(id) && typeof registry.unarchiveSession === 'function') await registry.unarchiveSession(id)
        } catch { /* 尽力清账；下面是硬删除 */ }
        try {
          const pinned = Array.isArray(registry.pinnedSessionIds) ? registry.pinnedSessionIds : []
          if (pinned.includes(id) && typeof registry.unpinSession === 'function') await registry.unpinSession(id)
        } catch { /* 同上 */ }
        try {
          const workspaces = typeof registry.list === 'function' ? registry.list() || [] : []
          for (const workspace of workspaces) {
            if (Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(id) && typeof workspace.detachSession === 'function') {
              await workspace.detachSession(id)
            }
          }
        } catch { /* 同上 */ }
      }

      for (const dir of dirs) {
        try { rmSync(dir, { recursive: true, force: true }) } catch (error) {
          return { ok: false, code: 'remove-failed', error: `删除会话目录失败：${String(error?.message || error)}` }
        }
      }
      try { rmSync(path.join(projcacheDir, `${id}.json`), { force: true }) } catch { /* 没缓存 */ }
      return { ok: true, removed: dirs, mode: 'bridge' }
    }

    if (route === '/remove-workspace') {
      const registry = safeService(getService, 'workspaceRegistry')
      if (!registry || typeof registry.delete !== 'function') {
        return { ok: false, code: 'service-missing', error: '宿主没有 workspaceRegistry 服务' }
      }
      try {
        const removed = await registry.delete(id)
        if (removed === false) return { ok: false, code: 'not-found', error: '没有这个工作区' }
        return { ok: true, mode: 'bridge' }
      } catch (error) { return errorResult(error, 'remove-workspace-failed') }
    }

    return { ok: false, code: 'unknown-route', error: `未知操作：${route}` }
  }
}

/**
 * 启动本机会话桥 HTTP 服务并写握手文件。
 * @param {object} ctx - Cordis 上下文（插件 apply 传入）。
 * @param {{ dshHome?: string, tuiDataDir?: string, profile?: string, logger?: object, handshakeFile?: string }} options
 * @returns {Promise<{port:number, token:string, handshakeFile:string, close:() => Promise<void>}>}
 */
export async function startSessionBridge(ctx, options = {}) {
  const dshHome = options.dshHome || resolveDshHome()
  const tuiDataDir = options.tuiDataDir || resolveTuiDataDir()
  const profile = options.profile ?? (process.env.DSH_PROFILE || '')
  const logger = options.logger || console
  const handshakeFile = options.handshakeFile || path.join(dshHome, 'dshc', 'session-bridge.json')
  const getService = key => {
    try { return typeof ctx?.get === 'function' ? ctx.get(key) : undefined } catch { return undefined }
  }
  const handle = createBridgeHandler({ getService, dshHome, tuiDataDir, profile })
  const token = randomBytes(32).toString('hex')

  const server = http.createServer((req, res) => {
    const send = (status, payload) => {
      try {
        const body = JSON.stringify(payload)
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
        res.end(body)
      } catch { /* 连接已断开 */ }
    }
    void (async () => {
      try {
        const headerToken = req.headers['x-dshc-token']
        if (typeof headerToken !== 'string' || headerToken.length !== token.length || headerToken !== token) {
          return send(401, { ok: false, code: 'unauthorized', error: '会话桥 token 不匹配' })
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        if (req.method === 'GET' && url.pathname === '/health') {
          return send(200, await handle('/health', {}))
        }
        if (req.method !== 'POST') return send(405, { ok: false, code: 'method-not-allowed', error: '只支持 GET /health 与 POST' })
        let size = 0
        const chunks = []
        for await (const chunk of req) {
          size += chunk.length
          if (size > MAX_BODY_BYTES) return send(413, { ok: false, code: 'body-too-large', error: '请求体太大' })
          chunks.push(chunk)
        }
        let body = {}
        if (size > 0) {
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
            return send(400, { ok: false, code: 'bad-json', error: '请求体不是合法 JSON' })
          }
        }
        const result = await handle(url.pathname, body)
        send(200, result)
      } catch (error) {
        send(500, { ok: false, code: 'bridge-internal', error: String(error?.message || error) })
      }
    })()
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const info = {
    apiVersion: BRIDGE_API_VERSION,
    pid: process.pid,
    port,
    token,
    profile,
    startedAt: Date.now(),
  }
  try {
    atomicWrite(handshakeFile, `${JSON.stringify(info, null, 2)}\n`, 0o600)
  } catch (error) {
    await new Promise(resolve => server.close(() => resolve()))
    throw error
  }
  logger.info?.(`[dshc-tui] 官方会话桥已启动：127.0.0.1:${port}（pid ${process.pid}）`)

  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    try {
      const current = JSON.parse(readFileSync(handshakeFile, 'utf8'))
      if (current?.pid === info.pid && current?.token === info.token) rmSync(handshakeFile, { force: true })
    } catch { /* 文件已被删/改 */ }
    await new Promise(resolve => {
      try { server.close(() => resolve()) } catch { resolve() }
      // 断开 keep-alive 连接，避免 close 等待
      try { server.closeAllConnections?.() } catch { /* 旧 Node 没有 */ }
    })
  }
  return { port, token, handshakeFile, info, close }
}
