/**
 * 客户端：优先走 daemon（唯一状态源），不可达时降级直连 core。
 * 这样 daemon 挂了也不耽误单机排查。
 */
import { buildState } from '../../core/src/state.mjs'
import { runOp } from '../../core/src/ops/index.mjs'

export const DEFAULT_DAEMON = process.env.DSHC_DAEMON || 'http://127.0.0.1:7788'

async function fetchJson(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...options, signal: controller.signal })
    const text = await response.text()
    return { ok: response.ok, status: response.status, body: text ? JSON.parse(text) : null }
  } finally {
    clearTimeout(timer)
  }
}

/** 读状态：daemon 优先，超时/未启动则直连 core。 */
export async function readState(ctx, { daemon = DEFAULT_DAEMON, timeoutMs = 1200 } = {}) {
  try {
    const { ok, body } = await fetchJson(`${daemon}/api/state`, {}, timeoutMs)
    if (ok && body?.fingerprint) return { source: 'daemon', state: body }
  } catch { /* 落到直连 */ }
  return { source: 'direct', state: buildState(ctx) }
}

/** 发命令：daemon 优先，失败则本地执行同名 op。 */
export async function sendCommand(ctx, op, args = {}, { daemon = DEFAULT_DAEMON, timeoutMs = 60000 } = {}) {
  try {
    const { status, body } = await fetchJson(`${daemon}/api/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: `c-${Date.now()}`, op, args }),
    }, timeoutMs)
    if (status < 500 && body) return { source: 'daemon', ...body }
    if (status >= 500) throw new Error(body?.error || `daemon 返回 ${status}`)
  } catch { /* 落到本地执行 */ }
  const outcome = runOp(op, args, ctx)
  return outcome.ok ? { source: 'direct', ok: true, op, result: outcome.result } : { source: 'direct', ok: false, op, error: outcome.error }
}
