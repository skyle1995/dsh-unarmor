/**
 * dshc daemon：唯一状态源。
 *
 * 只做三件事：把 core 的状态聚合成 JSON、按 op 表执行命令、把状态变化推给订阅者。
 * 不做业务判断（业务全在 core），不直接碰宿主文件（那是 adapter 的事）。
 */
import http from 'node:http'
import { runOp } from '../../core/src/ops/index.mjs'
import { buildState } from '../../core/src/state.mjs'
import { describeProtocol, validateArgs } from '../../core/src/protocol.mjs'
import { createHash } from 'node:crypto'
import { PANEL_HTML } from './web/app.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** 面板脚本：读一次缓存，避免每次请求都读盘。 */
const PANEL_JS = (() => {
  try { return readFileSync(fileURLToPath(new URL('./web/panel.js', import.meta.url)), 'utf8') } catch { return '/* panel.js 读取失败 */' }
})()

/** 面板构建指纹：页面加载时记下，daemon 重启后变了就让页面自动刷新，免得一直跑旧 JS。 */
const PANEL_BUILD = createHash('sha256').update(`${PANEL_JS}\n${PANEL_HTML}`).digest('hex').slice(0, 10)

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])
const MAX_BODY = 256 * 1024

/** 读请求体（带大小上限，防止面板误传大文件）。 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) { reject(new Error('请求体过大')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/**
 * 创建服务。
 * @param {{ ctx: object, host?: string, port?: number, stateTtlMs?: number, refreshMs?: number, logger?: object }} options
 */
export function createDshcServer({
  ctx,
  host = '127.0.0.1',
  port = 7788,
  stateTtlMs = 15000,
  refreshMs = 5000,
  logger = console,
} = {}) {
  let cache = { at: 0, state: null }
  const subscribers = new Set()

  /** 带 TTL 的状态读取：多个客户端并发时只算一次。 */
  const getState = ({ force = false } = {}) => {
    const now = Date.now()
    if (!force && cache.state && now - cache.at < stateTtlMs) return cache.state
    const state = buildState({ ...ctx, withLegacy: true })
    cache = { at: now, state }
    return state
  }

  const broadcast = payload => {
    const frame = `event: state.changed\ndata: ${JSON.stringify(payload)}\n\n`
    for (const res of subscribers) {
      try { res.write(frame) } catch { subscribers.delete(res) }
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)

    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, pid: process.pid, dshHome: ctx.dshHome, build: PANEL_BUILD })

    if (url.pathname === '/panel.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(PANEL_JS)
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(PANEL_HTML.replace('<script src="/panel.js"></script>', `<script>window.__DSHC_BUILD__='${PANEL_BUILD}'</script>\n<script src="/panel.js"></script>`))
    }

    if (url.pathname === '/api/schema') return sendJson(res, 200, describeProtocol())

    if (url.pathname === '/api/state' && req.method === 'GET') {
      try {
        const state = getState({ force: url.searchParams.get('refresh') === '1' })
        return sendJson(res, 200, { ...state, build: PANEL_BUILD })
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: String(error?.message || error) })
      }
    }

    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      res.write(`event: hello\ndata: ${JSON.stringify({ version: describeProtocol().version })}\n\n`)
      subscribers.add(res)
      req.on('close', () => subscribers.delete(res))
      return
    }

    if (url.pathname === '/api/commands' && req.method === 'POST') {
      let payload
      try {
        const raw = await readBody(req)
        payload = raw ? JSON.parse(raw) : {}
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: `请求体不是合法 JSON: ${error.message}` })
      }
      const id = payload?.id ?? null
      const op = String(payload?.op || '')
      const args = payload?.args || {}
      const check = validateArgs(op, args)
      if (!check.ok) return sendJson(res, 400, { id, ok: false, error: check.error })

      const outcome = await runOp(op, args, ctx)
      if (!outcome.ok) return sendJson(res, 200, { id, op, ok: false, error: outcome.error })

      // 写操作完成后立刻刷新缓存并广播（M0 全是只读，这里提前留好通道）
      if (op !== 'state.get') cache = { at: 0, state: null }
      const state = getState()
      broadcast({ op, at: state.generatedAt })
      return sendJson(res, 200, { id, op, ok: true, result: outcome.result })
    }

    return sendJson(res, 404, { ok: false, error: `未知路径 ${url.pathname}` })
  })

  // 后台定时比对指纹：变了就推事件，客户端无需轮询
  const timer = setInterval(() => {
    if (subscribers.size === 0) return
    try {
      const previous = cache.state?.fingerprint
      const state = getState({ force: true })
      if (state.fingerprint !== previous) broadcast({ at: state.generatedAt, fingerprint: state.fingerprint })
    } catch { /* 探测失败不打扰订阅者 */ }
  }, refreshMs)
  timer.unref?.()

  server.on('listening', () => {
    const address = server.address()
    if (!LOOPBACK.has(host)) {
      logger.warn(`[dshc] 警告：监听在 ${host}，非本机地址；写操作默认只应开给 loopback`)
    }
    logger.log(`[dshc] daemon 已启动 http://${host}:${address.port}  dshHome=${ctx.dshHome}`)
  })

  return { server, getState, close: () => { clearInterval(timer); return new Promise(resolve => server.close(resolve)) } }
}
