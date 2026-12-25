/**
 * web 出口的进程管理：启动 / 停止 / 重启 `dsh web`（对应 PLAN 里 [surfaces.web] restart = "process"）。
 *
 * 两种来路都认：
 *   · 面板起的 —— pid 记在 $DSH_HOME/dshc/web.pid，日志落 $DSH_HOME/dshc/logs/web.log
 *   · 终端手动起的 —— 没有 pid 文件，按监听端口找（lsof）
 * 停止前核对命令行同时含 dsh 与 web：端口被别的进程占着就拒绝，不误杀。
 */
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'

export const DEFAULT_WEB_PORT = 3080
const START_TIMEOUT_MS = 20000
const TERM_GRACE_MS = 4000

const dshcDir = ({ dshHome }) => path.join(dshHome, 'dshc')
const pidFile = ctx => path.join(dshcDir(ctx), 'web.pid')
/** web 日志文件位置。 */
export const webLogFile = ctx => path.join(dshcDir(ctx), 'logs', 'web.log')

function readPid(ctx) {
  try {
    const pid = Number(readFileSync(pidFile(ctx), 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : 0
  } catch { return 0 }
}

/** 进程是否还活着（别的用户的进程 kill(0) 会报 EPERM，也算活着）。 */
function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

/** 进程命令行：macOS 走 ps，Linux 读 /proc。 */
function commandLine(pid) {
  try {
    if (process.platform === 'linux') return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim()
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch { return '' }
}

/** 只有命令行同时含 dsh 与 web 才认（防端口被别的进程占着时误杀）。 */
export const isDshWeb = command => /\bdsh\b/.test(String(command || '')) && /\bweb\b/.test(String(command || ''))

/** 监听端口的进程 pid（找不到返回 0）。结果缓存 3 秒：状态刷新时不反复起 lsof。 */
let listenerCache = { key: '', at: 0, pid: 0 }
function listenerPid(port) {
  const now = Date.now()
  if (listenerCache.key === String(port) && now - listenerCache.at < 3000) return listenerCache.pid
  let pid = 0
  for (const bin of ['lsof', '/usr/sbin/lsof', '/usr/bin/lsof']) {
    try {
      const out = execFileSync(bin, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
      pid = Number((out.trim().split(/\r?\n/)[0] || '').trim()) || 0
      break
    } catch { /* 这个路径没有 lsof，或没人在听 */ }
  }
  listenerCache = { key: String(port), at: now, pid }
  return pid
}

function tail(file, lines = 20) {
  try { return readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-lines) } catch { return [] }
}

/**
 * 找 dsh 可执行文件：DSH_BIN > PATH 里的 dsh > 与当前 node 同目录的 dsh。
 * launchd 起 daemon 时 PATH 很短，所以最后兜底看 node 旁边（homebrew 两者同在 /opt/homebrew/bin）。
 */
export function resolveDshBin(env = process.env) {
  if (env.DSH_BIN && existsSync(env.DSH_BIN)) return env.DSH_BIN
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, 'dsh')
    if (dir && existsSync(candidate)) return candidate
  }
  const sibling = path.join(path.dirname(process.execPath), 'dsh')
  return existsSync(sibling) ? sibling : 'dsh'
}

/**
 * 当前状态。面板起的按 pid 认；终端手动起的按端口找。
 * @param {{ dshHome: string }} ctx
 * @param {{ port?: number }} [options]
 */
export function status(ctx, { port = DEFAULT_WEB_PORT } = {}) {
  let pid = readPid(ctx)
  const managed = pid > 0
  if (!alive(pid)) pid = 0
  if (!pid) {
    const candidate = listenerPid(port)
    if (candidate && isDshWeb(commandLine(candidate))) pid = candidate
  }
  return {
    running: pid > 0,
    pid,
    port,
    url: pid > 0 ? `http://127.0.0.1:${port}` : '',
    managed: managed && pid > 0,
    pidFile: pidFile(ctx),
    logFile: webLogFile(ctx),
    logTail: tail(webLogFile(ctx)),
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitListening(port, timeoutMs) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    listenerCache = { key: '', at: 0, pid: 0 }            // 等启动期间不吃缓存
    if (listenerPid(port)) return true
    await sleep(300)
  }
  return false
}

async function waitExit(pid, timeoutMs) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (!alive(pid)) return true
    await sleep(200)
  }
  return false
}

/**
 * 启动：已在跑就直接返回现状；否则 detached 起 `dsh --profile web --no-open --port N`，记 pid、等端口就绪。
 * 不自动开浏览器——面板给链接，用户自己点。
 * @param {{ dshHome: string }} ctx
 * @param {{ port?: number, bin?: string, args?: string[], env?: object }} [options]  bin/args 供测试替换
 */
export async function start(ctx, { port = DEFAULT_WEB_PORT, bin, args, env } = {}) {
  const current = status(ctx, { port })
  if (current.running) return { ok: true, already: true, ...current }
  const dshBin = bin || resolveDshBin(env || process.env)
  const argv = args || ['--profile', 'web', '--no-open', '--port', String(port)]
  mkdirSync(path.dirname(webLogFile(ctx)), { recursive: true })
  const out = openSync(webLogFile(ctx), 'a')
  const baseEnv = env || process.env
  // dsh 是 `#!/usr/bin/env node` 脚本：把 node 所在目录前置到 PATH，launchd 的短 PATH 也能起
  const childEnv = { ...baseEnv, DSH_HOME: ctx.dshHome, PATH: [path.dirname(process.execPath), baseEnv.PATH].filter(Boolean).join(path.delimiter) }
  const child = spawn(dshBin, argv, { detached: true, stdio: ['ignore', out, out], env: childEnv })
  let spawnError = null
  await new Promise(resolve => { child.once('spawn', resolve); child.once('error', error => { spawnError = error; resolve() }) })
  if (spawnError) return { ok: false, error: `启动失败：${spawnError.message}（${dshBin}）`, bin: dshBin }
  child.unref()
  appendFileSync(webLogFile(ctx), `\n[dshc] ${new Date().toISOString()} 启动 pid=${child.pid} ${dshBin} ${argv.join(' ')}\n`)
  writeFileSync(pidFile(ctx), `${child.pid}\n`)
  const listening = await waitListening(port, START_TIMEOUT_MS)
  if (!listening && !alive(child.pid)) {
    try { unlinkSync(pidFile(ctx)) } catch { /* 已清 */ }
    return { ok: false, error: `dsh web 启动后立即退出，看日志：${webLogFile(ctx)}`, logTail: tail(webLogFile(ctx)) }
  }
  listenerCache = { key: '', at: 0, pid: 0 }
  return { ok: true, listening, ...status(ctx, { port }) }
}

/**
 * 停止：优先 pid，没有就按端口找；命令行不是 dsh web 就拒绝。SIGTERM → 宽限期后 SIGKILL。
 * 会杀掉所有浏览器里的会话（含正在进行的），调用方（面板）负责先确认。
 * @param {{ dshHome: string }} ctx
 * @param {{ port?: number }} [options]
 */
export async function stop(ctx, { port = DEFAULT_WEB_PORT } = {}) {
  const current = status(ctx, { port })
  if (!current.running) {
    try { unlinkSync(pidFile(ctx)) } catch { /* 本来就没有 */ }
    return { ok: true, already: true, running: false }
  }
  const command = commandLine(current.pid)
  if (!isDshWeb(command)) {
    return { ok: false, error: `端口 ${port} 上的进程 ${current.pid} 不是 dsh web（${command.slice(0, 80) || '读不到命令行'}），拒绝停止`, pid: current.pid }
  }
  try { process.kill(current.pid, 'SIGTERM') } catch (error) {
    if (error.code !== 'ESRCH') return { ok: false, error: `停止失败：${error.message}` }
  }
  const exited = await waitExit(current.pid, TERM_GRACE_MS)
  if (!exited) {
    try { process.kill(current.pid, 'SIGKILL') } catch { /* 已经没了 */ }
    await waitExit(current.pid, 2000)
  }
  try { unlinkSync(pidFile(ctx)) } catch { /* 本来就没有 */ }
  listenerCache = { key: '', at: 0, pid: 0 }
  appendFileSync(webLogFile(ctx), `[dshc] ${new Date().toISOString()} 已停止 pid=${current.pid}${exited ? '' : '（SIGKILL）'}\n`)
  return { ok: true, stopped: current.pid, forced: !exited, running: false }
}

/** 重启 = 停止 + 启动（没在跑就只启动）。 */
export async function restart(ctx, options = {}) {
  const stopped = await stop(ctx, options)
  if (!stopped.ok) return stopped
  return start(ctx, options)
}
