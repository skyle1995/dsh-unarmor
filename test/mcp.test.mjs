import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import * as mcp from '../packages/core/src/ops/mcp.mjs'

function fixture() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const dir = path.join(dshHome, 'profiles', 'dsh-tui')
  mkdirSync(dir, { recursive: true })
  writeJson(path.join(dir, 'mcp-servers.json'), {
    version: 1,
    servers: [
      { serverName: 'alpha', transport: 'stdio', command: '/bin/x', args: ['--y'], env: { TOKEN: 'super-secret' } },
      { serverName: 'beta', transport: 'streamable-http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer sekret' } },
      { serverName: 'gamma', transport: 'streamable-http', url: 'http://h/mcp', disabled: true },
    ],
  })
  return { home, dshHome, profile: 'dsh-tui' }
}

test('mcp.list 统计正确，且不泄露明文密钥', () => {
  const scope = fixture()
  const result = mcp.list(scope)
  assert.equal(result.total, 3)
  assert.equal(result.enabled, 2)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('super-secret'), false, '不得回传 env 明文')
  assert.equal(serialized.includes('Bearer sekret'), false, '不得回传 header 明文')
  const alpha = result.servers.find(row => row.name === 'alpha')
  assert.equal(alpha.target, '/bin/x --y')
  assert.equal(alpha.hasSecret, true)
  assert.equal(alpha.envCount, 1)
})

test('mcp.setEnabled 切换并写盘（带备份）', () => {
  const scope = fixture()
  const off = mcp.setEnabled(scope, { name: 'beta', enabled: false })
  assert.equal(off.ok, true)
  let rows = mcp.list(scope).servers
  assert.equal(rows.find(row => row.name === 'beta').enabled, false)
  const on = mcp.setEnabled(scope, { name: 'gamma', enabled: true })
  assert.equal(on.ok, true)
  rows = mcp.list(scope).servers
  assert.equal(rows.find(row => row.name === 'gamma').enabled, true)

  const dir = path.dirname(mcp.serversFile(scope))
  assert.ok(readdirSync(dir).some(name => name.startsWith('mcp-servers.json.bak-dshc-')), '应生成备份')
})

test('mcp.add 新增与覆盖；非法输入被拒', () => {
  const scope = fixture()
  assert.equal(mcp.add(scope, { server: { serverName: 'delta', transport: 'stdio', command: '/bin/z' } }).ok, true)
  assert.equal(mcp.add(scope, { server: { serverName: 'delta', transport: 'stdio', command: '/bin/z2' } }).replaced, true)
  assert.equal(mcp.list(scope).total, 4)

  assert.equal(mcp.add(scope, { server: { serverName: 'Bad Name', transport: 'stdio', command: '/x' } }).ok, false)
  assert.equal(mcp.add(scope, { server: { serverName: 'nourl', transport: 'streamable-http' } }).ok, false)
})

test('mcp.update 局部合并，值为 null 时删字段', () => {
  const scope = fixture()
  assert.equal(mcp.update(scope, { name: 'alpha', patch: { note: 'hi', args: null } }).ok, true)
  const alpha = mcp.list(scope).servers.find(row => row.name === 'alpha')
  assert.equal(alpha.note, 'hi')
  assert.equal(alpha.target, '/bin/x')
})

test('mcp.remove 删除；不存在时报错', () => {
  const scope = fixture()
  assert.equal(mcp.remove(scope, { name: 'beta' }).ok, true)
  assert.equal(mcp.list(scope).total, 2)
  assert.equal(mcp.remove(scope, { name: 'nope' }).ok, false)
})

test('写回后 JSON 仍可解析且保留 version', () => {
  const scope = fixture()
  mcp.setEnabled(scope, { name: 'alpha', enabled: false })
  const parsed = JSON.parse(readFileSync(mcp.serversFile(scope), 'utf8'))
  assert.equal(parsed.version, 1)
  assert.equal(parsed.servers.length, 3)
})

test('依赖体检：拆外壳找出真正要的可执行文件（含完整路径）', async () => {
  const { requiredBinary, hasBinary } = await import('../packages/core/src/ops/mcp.mjs')
  assert.equal(requiredBinary({ transport: 'stdio', command: 'npx', args: ['-y', 'x'] }), 'npx')
  assert.equal(requiredBinary({ transport: 'stdio', command: '/usr/local/bin/mcp-quiet', args: ['n', 'uvx', 'mcp'] }), 'uvx')
  assert.equal(requiredBinary({ transport: 'stdio', command: 'cmd', args: ['/c', 'docker', 'run'] }), 'docker')
  assert.equal(requiredBinary({ transport: 'stdio', command: 'wsl.exe', args: ['-d', 'U', '--', 'uv', 'run'] }), 'uv')
  // 写的是完整路径时原样返回，才能直接判断跨平台路径在不在
  assert.equal(requiredBinary({ transport: 'stdio', command: '/mnt/c/x/node.exe' }), '/mnt/c/x/node.exe')
  assert.equal(requiredBinary({ transport: 'streamable-http', url: 'https://x' }), '', 'http 不需要二进制')
  assert.equal(hasBinary('/definitely/not/here'), false)
  assert.equal(hasBinary('node'), true, 'node 一定在')
})
