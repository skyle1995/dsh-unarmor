import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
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
      { serverName: 'inline', transport: 'streamable-http', url: 'https://a/mcp', headers: { Authorization: 'Bearer INLINE_TOKEN_ABCDEF' } },
      { serverName: 'from-secrets', transport: 'streamable-http', url: 'https://b/mcp' },
      { serverName: 'placeholder', transport: 'stdio', command: '/bin/x', env: { TOKEN: '${MCP_DEMO_TOKEN}' } },
    ],
  })
  writeJson(path.join(dshHome, 'mcp-secrets.json'), {
    'from-secrets': { headers: { Authorization: 'Bearer SECRET_TOKEN_123456' } },
  })
  writeJson(path.join(dshHome, 'dsh-controller', 'mcp-bridge-status.json'), {
    updatedAt: '2026-12-11T00:00:00.000Z',
    total: 3,
    registered: [{ name: 'inline', transport: 'streamable-http', source: 'global' }],
    failed: [{ name: 'placeholder', error: '缺少环境变量 MCP_DEMO_TOKEN' }],
  })
  return { dshHome, profile: 'dsh-tui' }
}

test('credentials：三层来源（内联 / 密钥文件 / 占位符）+ 运行态', () => {
  const scope = fixture()
  delete process.env.MCP_DEMO_TOKEN
  const result = mcp.credentials(scope)
  assert.equal(result.ok, true)
  assert.equal(result.rows.length, 3)

  const inline = result.rows.find(row => row.name === 'inline')
  assert.equal(inline.merged.headers[0].from, 'inline')
  assert.equal(inline.runtime.registered, true)

  const fromSecrets = result.rows.find(row => row.name === 'from-secrets')
  assert.equal(fromSecrets.merged.headers[0].from, 'secrets', '密钥文件优先')
  assert.equal(fromSecrets.secrets.headers.length, 1)

  const placeholder = result.rows.find(row => row.name === 'placeholder')
  assert.equal(placeholder.placeholders.length, 1)
  assert.equal(placeholder.placeholders[0].variable, 'MCP_DEMO_TOKEN')
  assert.equal(placeholder.placeholders[0].set, false)
  assert.deepEqual(placeholder.missingVariables, ['MCP_DEMO_TOKEN'])
  assert.match(placeholder.runtime.error, /缺少环境变量/)
  assert.deepEqual(result.summary.missingVariables, ['MCP_DEMO_TOKEN'])
  assert.equal(result.summary.failed, 1)
})

test('credentials 全部打码，不回传明文', () => {
  const scope = fixture()
  const serialized = JSON.stringify(mcp.credentials(scope))
  assert.equal(serialized.includes('SECRET_TOKEN_123456'), false)
  assert.equal(serialized.includes('INLINE_TOKEN_ABCDEF'), false)
})

test('secretSet 写入 mcp-secrets.json 并可被 credentials 读到', () => {
  const scope = fixture()
  const written = mcp.secretSet(scope, { server: 'from-secrets', field: 'headers', key: 'x-api-key', value: 'ABC123' })
  assert.equal(written.ok, true)
  const data = JSON.parse(readFileSync(mcp.secretsFile(scope), 'utf8'))
  assert.equal(data['from-secrets'].headers['x-api-key'], 'ABC123')
  const row = mcp.credentials(scope).rows.find(item => item.name === 'from-secrets')
  assert.equal(row.secrets.headers.length, 2)
})

test('secretSet 参数校验；secretRemove 删除键与整条', () => {
  const scope = fixture()
  assert.equal(mcp.secretSet(scope, { server: 'from-secrets', field: 'nope', key: 'k', value: 'v' }).ok, false)
  assert.equal(mcp.secretSet(scope, { server: 'from-secrets', field: 'env', key: '', value: 'v' }).ok, false)
  assert.equal(mcp.secretSet(scope, { server: 'from-secrets', field: 'env', key: 'k', value: '  ' }).ok, false)

  assert.equal(mcp.secretRemove(scope, { server: 'from-secrets', field: 'headers', key: 'Authorization' }).ok, true)
  let data = JSON.parse(readFileSync(mcp.secretsFile(scope), 'utf8'))
  assert.equal(data['from-secrets'], undefined, '键删光后整条移除')

  mcp.secretSet(scope, { server: 'inline', field: 'env', key: 'A', value: '1' })
  assert.equal(mcp.secretRemove(scope, { server: 'inline' }).ok, true)
  data = JSON.parse(readFileSync(mcp.secretsFile(scope), 'utf8'))
  assert.equal(data.inline, undefined)
})

test('mcp.list 的凭据计数包含密钥文件，面板不会误报"无凭据"', () => {
  const scope = fixture()
  const row = mcp.list(scope).servers.find(item => item.name === 'from-secrets')
  assert.equal(row.headerCount, 1)
  assert.equal(row.hasSecret, true)
  assert.equal(row.secretCount, 1)
})
