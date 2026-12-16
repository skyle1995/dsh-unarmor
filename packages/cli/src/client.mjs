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

let daemonChecked = null
/** 检查 daemon 是否可用**且**操作同一个 DSH_HOME（否则必须直连，避免误改别的目录）。 */
async function daemonUsable(daemon, expectedHome, timeoutMs) {
  if (daemonChecked) return daemonChecked
  try {
    const { ok, body } = await fetchJson(`${daemon}/healthz`, {}, timeoutMs)
    if (!ok || !body?.ok) { daemonChecked = { usable: false, reason: 'daemon 未运行' }; return daemonChecked }
    if (expectedHome && body.dshHome && body.dshHome !== expectedHome) {
      daemonChecked = { usable: false, reason: `daemon 的 DSH_HOME=${body.dshHome} 与本地 ${expectedHome} 不一致` }
      console.error(`[dshc] 注意：${daemonChecked.reason}，本次直接操作本地目录`)
      return daemonChecked
    }
    daemonChecked = { usable: true, reason: '' }
  } catch {
    daemonChecked = { usable: false, reason: 'daemon 不可达' }
  }
  return daemonChecked
}

/** 读状态：daemon 优先，超时/未启动/目录不一致则直连 core。 */
export async function readState(ctx, { daemon = DEFAULT_DAEMON, timeoutMs = 1200 } = {}) {
  const usable = await daemonUsable(daemon, ctx.dshHome, timeoutMs)
  if (usable.usable) {
    try {
      const { ok, body } = await fetchJson(`${daemon}/api/state`, {}, timeoutMs)
      if (ok && body?.fingerprint) return { source: 'daemon', state: body }
    } catch { /* 落到直连 */ }
  }
  return { source: 'direct', state: buildState(ctx) }
}

/** 发命令：daemon 优先，失败则本地执行同名 op。 */
export async function sendCommand(ctx, op, args = {}, { daemon = DEFAULT_DAEMON, timeoutMs = 60000 } = {}) {
  const usable = await daemonUsable(daemon, ctx.dshHome, 1200)
  if (!usable.usable) {
    const direct = await runOp(op, args, ctx)
    const value = direct.result
    const failed = direct.ok === false || (value && typeof value === 'object' && (value.ok === false || value.error))
    return failed
      ? { source: 'direct', ok: false, op, result: value, error: (value && value.error) || direct.error || '操作失败' }
      : { source: 'direct', ok: true, op, result: value }
  }
  try {
    const { status, body } = await fetchJson(`${daemon}/api/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: `c-${Date.now()}`, op, args }),
    }, timeoutMs)
    if (status < 500 && body) {
      // daemon 的 ok 只代表"调用成功"；操作本身的成败在 result.ok / result.error
      const inner = body.result
      if (inner && typeof inner === 'object' && (inner.ok === false || inner.error)) {
        return { source: 'daemon', ...body, ok: false, error: inner.error || '操作失败' }
      }
      return { source: 'daemon', ...body }
    }
    if (status >= 500) throw new Error(body?.error || `daemon 返回 ${status}`)
  } catch { /* 落到本地执行 */ }
  const outcome = await runOp(op, args, ctx)
  const value = outcome.result
  const failed = outcome.ok === false || (value && typeof value === 'object' && (value.ok === false || value.error))
  return failed
    ? { source: 'direct', ok: false, op, result: value, error: (value && value.error) || outcome.error || '操作失败' }
    : { source: 'direct', ok: true, op, result: value }
}
