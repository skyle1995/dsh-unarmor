/**
 * MCP 探活（真握手）：spawn / POST 走一遍 initialize + tools/list，报工具数或真实失败原因。
 *
 * 与「规范校验」的区别：校验只看配置长相，探活看**能不能连上**。
 * stdio：spawn → initialize → notifications/initialized → tools/list → 杀掉
 * http ：POST initialize（Accept: application/json, text/event-stream）→ 取 Mcp-Session-Id
 *        → POST tools/list（带 MCP-Protocol-Version）
 */
import { spawn } from 'node:child_process'

const PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'dshc', version: '0.1.0' }

function rpc(id, method, params) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })
}

/** 从可能混着 SSE 的文本里抠出 JSON-RPC 响应。 */
function parseMessages(text) {
  const out = []
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const payload = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed
    if (!payload.startsWith('{')) continue
    try { out.push(JSON.parse(payload)) } catch { /* 半包，忽略 */ }
  }
  return out
}

/** stdio 探活。 */
function probeStdio({ command, args = [], env = {}, cwd, timeout }) {
  return new Promise(resolve => {
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let settled = false
    let child
    const finish = result => {
      if (settled) return
      settled = true
      // 必须连后代一起清掉：像 lldb-mcp 这类桥会再起一个常驻 lldb 服务，
      // 只杀直接子进程会把它变成孤儿，攒多了会让后续启动报 "too many MCP servers running"。
      try {
        if (child?.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
        else child?.kill('SIGKILL')
      } catch { /* 已退出或进程组不存在，忽略 */ }
      resolve({ durationMs: Date.now() - started, ...result })
    }
    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        // POSIX 下独立成进程组，收尾时可用负 PID 把整棵进程树一起杀掉
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      return finish({ ok: false, stage: 'spawn', error: String(error?.message || error) })
    }
    const timer = setTimeout(() => finish({ ok: false, stage: 'timeout', error: `${timeout}ms 内没有握手完成`, stderr: stderr.trim().slice(-300) }), timeout)

    // 子进程一写完就退出时，往 stdin 写会 EPIPE；不接住这个事件会掀翻整个 daemon
    // （服务端没人接手 → 'error' 事件 → 进程退出，踩过：探活一个 /bin/echo 就崩）
    const send = payload => {
      if (settled || !child?.stdin || child.stdin.destroyed || !child.stdin.writable) return
      try { child.stdin.write(payload) } catch { /* 进程已经没了，交给 exit 分支收尾 */ }
    }
    child.stdin?.on('error', () => { /* EPIPE / ECONNRESET：忽略，结果由 exit/timeout 决定 */ })
    child.on('error', error => { clearTimeout(timer); finish({ ok: false, stage: 'spawn', error: String(error?.message || error) }) })
    child.on('exit', code => { if (!settled) { clearTimeout(timer); finish({ ok: false, stage: 'exit', error: `进程退出（code ${code}）`, stderr: stderr.trim().slice(-300) }) } })
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.stdout.on('data', chunk => {
      stdout += chunk.toString()
      const messages = parseMessages(stdout)
      const initialized = messages.find(message => message.id === 1)
      if (initialized && !child.__sentTools) {
        child.__sentTools = true
        send(rpc(undefined, 'notifications/initialized') + '\n')
        send(rpc(2, 'tools/list') + '\n')
        return
      }
      const tools = messages.find(message => message.id === 2)
      if (tools) {
        clearTimeout(timer)
        const list = tools.result?.tools || []
        const serverInfo = messages.find(message => message.id === 1)?.result?.serverInfo || {}
        finish({ ok: true, tools: list.length, toolNames: list.slice(0, 8).map(item => item.name), serverInfo })
      }
    })
    send(rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO }) + '\n')
  })
}

/** streamable-http 探活。 */
async function probeHttp({ url, headers = {}, timeout }) {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const base = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...headers,
  }
  try {
    const init = await fetch(url, {
      method: 'POST',
      headers: base,
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
      }),
      signal: controller.signal,
    })
    const initText = await init.text()
    if (!init.ok) {
      clearTimeout(timer)
      return { ok: false, stage: 'initialize', status: init.status, error: `HTTP ${init.status} ${init.statusText}`, body: initText.slice(0, 200), durationMs: Date.now() - started }
    }
    const sessionId = init.headers.get('mcp-session-id') || ''
    const initMessages = parseMessages(initText)
    const initialized = initMessages.find(message => message.id === 1)
    if (!initialized) {
      clearTimeout(timer)
      return { ok: false, stage: 'initialize', error: '响应里没有 initialize 结果', body: initText.slice(0, 200), durationMs: Date.now() - started }
    }
    await fetch(url, {
      method: 'POST',
      headers: { ...base, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal: controller.signal,
    }).catch(() => {})

    const toolsResponse = await fetch(url, {
      method: 'POST',
      headers: {
        ...base,
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        'mcp-protocol-version': PROTOCOL_VERSION,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      signal: controller.signal,
    })
    const toolsText = await toolsResponse.text()
    clearTimeout(timer)
    const tools = parseMessages(toolsText).find(message => message.id === 2)
    if (!toolsResponse.ok || !tools) {
      return { ok: false, stage: 'tools/list', status: toolsResponse.status, error: `tools/list 失败（HTTP ${toolsResponse.status}）`, body: toolsText.slice(0, 200), durationMs: Date.now() - started }
    }
    const list = tools.result?.tools || []
    return {
      ok: true,
      tools: list.length,
      toolNames: list.slice(0, 8).map(item => item.name),
      serverInfo: initialized.result?.serverInfo || {},
      durationMs: Date.now() - started,
    }
  } catch (error) {
    clearTimeout(timer)
    const aborted = error?.name === 'AbortError'
    return { ok: false, stage: aborted ? 'timeout' : 'request', error: aborted ? `${timeout}ms 超时` : String(error?.message || error), durationMs: Date.now() - started }
  }
}

/** 探活单个服务器条目。 */
export async function probeServer(server, { timeout = 20000 } = {}) {
  const name = String(server?.serverName || '')
  const transport = String(server?.transport || '')
  if (transport === 'stdio') {
    if (!server?.command) return { name, transport, ok: false, stage: 'config', error: '缺少 command' }
    const result = await probeStdio({ command: server.command, args: server.args || [], env: server.env || {}, cwd: server.cwd, timeout })
    return { name, transport, ...result }
  }
  if (transport === 'streamable-http') {
    if (!server?.url) return { name, transport, ok: false, stage: 'config', error: '缺少 url' }
    const result = await probeHttp({ url: server.url, headers: server.headers || {}, timeout })
    return { name, transport, ...result }
  }
  return { name, transport, ok: false, stage: 'config', error: `不支持的传输 ${transport}` }
}
