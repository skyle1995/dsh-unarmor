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
  assert.equal('url' in first, false, 'stdio 不该有 url')
  assert.equal(first.disabled, true)
  // 有 mcp-quiet 时会自动包一层：args = [名字, 原命令, ...原参数]
  const quiet = mcp.findMcpQuiet()
  if (quiet) {
    assert.equal(first.command, quiet)
    assert.deepEqual(first.args, ['bad-name', 'x', '--a', '--b'])
  } else {
    assert.deepEqual(first.args, ['--a', '--b'])
  }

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

test('误报修正：配置类键不算凭据，内网 http 不告警', () => {
  const scope = fixture([
    { serverName: 'cfg', transport: 'stdio', command: '/bin/x', env: { PYTHONPATH: '/opt/lib', ZT_MCP_CONFIG: '{"a":1}' } },
    { serverName: 'lan', transport: 'streamable-http', url: 'http://192.168.1.10:8080/mcp' },
    { serverName: 'local', transport: 'streamable-http', url: 'http://127.0.0.1:8095/mcp' },
    { serverName: 'ts', transport: 'streamable-http', url: 'http://100.73.9.62:9000/mcp' },
    { serverName: 'public', transport: 'streamable-http', url: 'http://example.com/mcp' },
  ])
  const result = mcp.audit(scope)
  const issueOf = name => result.rows.find(row => row.name === name).issues.map(issue => issue.rule)
  const secretIssues = name => issueOf(name).filter(rule => rule.startsWith('secret.'))
  assert.deepEqual(secretIssues('cfg'), [], 'PYTHONPATH / ZT_MCP_CONFIG 不该报明文凭据')
  assert.deepEqual(issueOf('lan'), [], '192.168.x 属于内网，不该告警')
  assert.deepEqual(issueOf('local'), [], '127.0.0.1 不该告警')
  assert.deepEqual(issueOf('ts'), [], 'Tailscale 100.64/10 不该告警')
  assert.ok(issueOf('public').includes('http.plaintext'), '公网 http 才告警')
})

test('误报修正：密钥文件里已有鉴权头时不再报"无鉴权头"', () => {
  const scope = fixture([{ serverName: 'auth', transport: 'streamable-http', url: 'http://example.com/mcp' }], {
    auth: { headers: { Authorization: 'Bearer tok' } },
  })
  const issues = mcp.audit(scope).rows[0].issues.map(issue => issue.rule)
  assert.equal(issues.includes('http.plaintext'), false, '合并后的鉴权头应被识别')
})

test('audit 顺带报告待迁移数量', () => {
  const scope = fixture([{ serverName: 'inline', transport: 'stdio', command: '/bin/x', env: { MY_SECRET_KEY: 'sk-FAKE-test-value-not-a-real-key-2' } }])
  const result = mcp.audit(scope)
  assert.equal(result.migration.pending, 1)
})

test('mcp-quiet 自动包装：审计可修、修正后包一层且命令不变', () => {
  const scope = fixture([{ serverName: 'demo', transport: 'stdio', command: '/usr/bin/npx', args: ['-y', 'pkg'] }])
  const quiet = mcp.findMcpQuiet()
  const before = mcp.audit(scope)
  const stderrIssue = before.rows[0].issues.find(issue => issue.rule === 'stdio.stderr')
  if (!quiet) {
    assert.equal(stderrIssue.auto, false, '没有 mcp-quiet 时不可自动修')
    return
  }
  assert.equal(stderrIssue.auto, true, '有 mcp-quiet 时可自动修')

  const result = mcp.normalize(scope, { apply: true })
  assert.equal(result.ok, true)
  const servers = JSON.parse(readFileSync(mcp.serversFile(scope), 'utf8')).servers
  const demo = servers.find(server => server.serverName === 'demo')
  assert.equal(demo.command, quiet, 'command 替换成 mcp-quiet')
  assert.deepEqual(demo.args, ['demo', 'npx', '-y', 'pkg'], 'args = [名字, 原命令, ...原参数]')

  const after = mcp.audit(scope)
  assert.equal(after.rows[0].issues.some(issue => issue.rule === 'stdio.stderr'), false, '包装后不该再报')
})
