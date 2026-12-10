import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import * as mcp from '../packages/core/src/ops/mcp.mjs'

function fixture(servers, secrets = {}) {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const dir = path.join(dshHome, 'profiles', 'dsh-tui')
  mkdirSync(dir, { recursive: true })
  writeJson(path.join(dir, 'mcp-servers.json'), { version: 1, servers })
  if (Object.keys(secrets).length) writeJson(path.join(dshHome, 'mcp-secrets.json'), secrets)
  return { dshHome, profile: 'dsh-tui' }
}

const DIRTY = [
  { serverName: 'Bad Name', transport: 'stdio', command: '/bin/x', args: '--a --b', url: 'http://nope', disabled: 'true' },
  { serverName: 'dup', transport: 'stdio', command: '/bin/d' },
  { serverName: 'dup', transport: 'streamable-http', url: ' http://h/sse ', command: '/bin/y' },
  { serverName: 'plain', transport: 'streamable-http', url: 'http://h/mcp' },
  { serverName: 'withsecret', transport: 'streamable-http', url: 'https://h/mcp', headers: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' }, weird: 1 },
]

test('audit 能识别规范问题（命名/混用字段/重名/旧 SSE/明文/未知字段）', () => {
  const scope = fixture(DIRTY, { withsecret: { headers: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' } } })
  const result = mcp.audit(scope)
  const rules = result.rows.flatMap(row => row.issues.map(issue => issue.rule))
  for (const expected of ['name.format', 'stdio.extra', 'stdio.args', 'disabled.type', 'name.duplicate', 'http.extra', 'http.legacy-sse', 'http.plaintext', 'secret.duplicate', 'field.unknown']) {
    assert.ok(rules.includes(expected), `未检出 ${expected}（实际：${rules.join(',')}）`)
  }
  assert.equal(result.counts.error > 0, true)
  assert.equal(result.counts.autoFixable > 0, true)
})

test('normalize 试运行不写盘', () => {
  const scope = fixture(DIRTY)
  const before = readFileSync(mcp.serversFile(scope), 'utf8')
  const plan = mcp.normalize(scope, { apply: false })
  assert.equal(plan.dryRun, true)
  assert.equal(plan.planned.length > 0, true)
  assert.equal(readFileSync(mcp.serversFile(scope), 'utf8'), before)
})

test('normalize 写入后：命名合法、重名去重、字段不混用、args 变数组、disabled 变布尔', () => {
  const scope = fixture(DIRTY)
  const result = mcp.normalize(scope, { apply: true })
  assert.equal(result.ok, true)
  assert.equal(result.applied, true)

  const servers = JSON.parse(readFileSync(mcp.serversFile(scope), 'utf8')).servers
  const names = servers.map(server => server.serverName)
  for (const name of names) assert.match(name, /^[a-z0-9-]+$/, `名称仍不规范：${name}`)
  assert.equal(new Set(names).size, names.length, '名称仍有重复')

  const first = servers.find(server => server.serverName === 'bad-name')
  assert.deepEqual(first.args, ['--a', '--b'])
  assert.equal('url' in first, false, 'stdio 不该有 url')
  assert.equal(first.disabled, true)

  const http = servers.find(server => server.transport === 'streamable-http' && server.serverName.startsWith('dup'))
  assert.equal('command' in http, false, 'streamable-http 不该有 command')
})

test('normalize 幂等：第二次没有可修项', () => {
  const scope = fixture(DIRTY)
  mcp.normalize(scope, { apply: true })
  const again = mcp.normalize(scope, { apply: true })
  assert.equal(again.planned.length, 0)
  assert.equal(again.ok, true)
})

test('get 返回整条原始配置（供面板编辑）', () => {
  const scope = fixture(DIRTY)
  const result = mcp.get(scope, { name: 'withsecret' })
  assert.equal(result.ok, true)
  assert.equal(result.server.headers.Authorization.startsWith('Bearer '), true)
})
