// web 出口进程管理：用假的 dsh web（一个监听端口的 node 进程）真实走一遍启停，不碰真的 dsh。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmp } from './helpers.mjs'
import { status, start, stop, isDshWeb, resolveDshBin, webLogFile } from '../packages/core/src/ops/web.mjs'

function freePort() {
  return new Promise(resolve => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)) })
  })
}

const FAKE_WEB = "require('net').createServer().listen(Number(process.argv[1]), '127.0.0.1', () => setInterval(() => {}, 1000))"

test('isDshWeb：命令行同时含 dsh 与 web 才认', () => {
  assert.ok(isDshWeb('node /opt/homebrew/bin/dsh web'))
  assert.ok(isDshWeb('dsh --profile web --port 3080'))
  assert.ok(!isDshWeb('node server.js web'))
  assert.ok(!isDshWeb('/opt/homebrew/bin/dsh headless x'))
})

test('status：没有 pid 文件、端口没人听 → 未运行', async () => {
  const ctx = { dshHome: path.join(tmp(), '.dsh') }
  const port = await freePort()
  const current = status(ctx, { port })
  assert.equal(current.running, false)
  assert.equal(current.url, '')
  assert.deepEqual(current.logTail, [])
})

test('start → 托管运行 → 再 start 返回现状 → stop 优雅退出', async () => {
  const ctx = { dshHome: path.join(tmp(), '.dsh') }
  const port = await freePort()
  const started = await start(ctx, { port, bin: process.execPath, args: ['-e', FAKE_WEB, String(port), 'dsh-web'], env: process.env })
  assert.ok(started.ok, started.error)
  assert.equal(started.listening, true)
  assert.equal(started.already, undefined)
  const running = status(ctx, { port })
  assert.equal(running.running, true)
  assert.equal(running.managed, true, 'pid 文件指向的进程应是面板托管的')
  assert.equal(running.url, `http://127.0.0.1:${port}`)
  assert.equal(readFileSync(running.pidFile, 'utf8').trim(), String(running.pid))
  assert.ok(readFileSync(webLogFile(ctx), 'utf8').includes('启动 pid='), '日志里应记一笔启动')
  const again = await start(ctx, { port, bin: process.execPath, args: ['-e', FAKE_WEB], env: process.env })
  assert.equal(again.already, true)
  const stopped = await stop(ctx, { port })
  assert.ok(stopped.ok, stopped.error)
  assert.equal(stopped.forced, false, '假进程收到 SIGTERM 就该退出，不该走到 SIGKILL')
  assert.equal(status(ctx, { port }).running, false)
})

test('stop：pid 文件指向的进程不是 dsh web → 拒绝，不误杀', async () => {
  const ctx = { dshHome: path.join(tmp(), '.dsh') }
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  await new Promise(resolve => child.once('spawn', resolve))
  mkdirSync(path.join(ctx.dshHome, 'dshc'), { recursive: true })
  writeFileSync(path.join(ctx.dshHome, 'dshc', 'web.pid'), String(child.pid))
  try {
    const result = await stop(ctx, { port: 1 })
    assert.equal(result.ok, false)
    assert.match(result.error, /不是 dsh web/)
    assert.equal(child.exitCode, null, '进程不该被杀')
  } finally { child.kill('SIGKILL') }
})

test('resolveDshBin：DSH_BIN 优先，其次 PATH 里的 dsh', () => {
  const home = tmp()
  const fake = path.join(home, 'dsh')
  writeFileSync(fake, '')
  assert.equal(resolveDshBin({ DSH_BIN: fake }), fake)
  assert.equal(resolveDshBin({ PATH: home }), fake)
})
