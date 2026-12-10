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

/* ── 凭据迁移：内联 → 密钥文件 ─────────────────────── */

function migrationFixture() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const dir = path.join(dshHome, 'profiles', 'dsh-tui')
  mkdirSync(dir, { recursive: true })
  writeJson(path.join(dir, 'mcp-servers.json'), {
    version: 1,
    servers: [
      // 重复：内联与密钥文件同值
      { serverName: 'dup', transport: 'streamable-http', url: 'https://d/mcp', headers: { Authorization: 'Bearer SAME_VALUE_123456' } },
      // 只在���联：应被迁移
      { serverName: 'inline-only', transport: 'stdio', command: '/bin/x', env: { MY_API_KEY: 'sk-FAKE-test-value-not-a-real-key' } },
      // 配置类键：永不迁移
      { serverName: 'config-keys', transport: 'stdio', command: '/bin/y', env: { PYTHONPATH: '/opt/lib', ZT_MCP_CONFIG: '{}' } },
      // 冲突：密钥文件已有不同值
      { serverName: 'conflict', transport: 'streamable-http', url: 'https://c/mcp', headers: { Authorization: 'Bearer INLINE_DIFFERENT_999' } },
      // 占位符：已迁移写法，不动
      { serverName: 'placeholder', transport: 'stdio', command: '/bin/z', env: { TOKEN: '${SOME_VAR}' } },
    ],
  })
  writeJson(path.join(dshHome, 'mcp-secrets.json'), {
    dup: { headers: { Authorization: 'Bearer SAME_VALUE_123456' } },
    conflict: { headers: { Authorization: 'Bearer SECRET_WINNER_777' } },
  })
  return { dshHome, profile: 'dsh-tui' }
}

test('迁移计划：分类正确（去重 / 迁移 / 保留 / 冲突 / 占位符不动）', () => {
  const scope = migrationFixture()
  const plan = mcp.planSecretMigration(scope)
  const kinds = Object.fromEntries(plan.actions.map(item => [`${item.server}.${item.key}`, item.kind]))
  assert.equal(kinds['dup.Authorization'], 'remove-duplicate')
  assert.equal(kinds['inline-only.MY_API_KEY'], 'move')
  assert.equal(kinds['config-keys.PYTHONPATH'], undefined, '配置键不该被迁')
  assert.equal(kinds['config-keys.ZT_MCP_CONFIG'], undefined)
  assert.equal(kinds['placeholder.TOKEN'], undefined, '占位符已是迁移写法')
  assert.equal(plan.conflicts.length, 1, '冲突只报告')
  assert.equal(plan.conflicts[0].server, 'conflict')
})

test('迁移执行：内联凭据消失，密钥文件补齐，配置键保留', () => {
  const scope = migrationFixture()
  const result = mcp.migrateSecrets(scope, { apply: true })
  assert.equal(result.applied, true)

  const servers = JSON.parse(readFileSync(path.join(scope.dshHome, 'profiles', scope.profile, 'mcp-servers.json'), 'utf8')).servers
  const secrets = JSON.parse(readFileSync(mcp.secretsFile(scope), 'utf8'))

  const inlineOnly = servers.find(server => server.serverName === 'inline-only')
  assert.equal(inlineOnly.env, undefined, '迁移后内联字段应清空')
  assert.equal(secrets['inline-only'].env.MY_API_KEY, 'sk-FAKE-test-value-not-a-real-key')

  const configKeys = servers.find(server => server.serverName === 'config-keys')
  assert.equal(configKeys.env.PYTHONPATH, '/opt/lib', '配置键必须留在内联')
  assert.equal(configKeys.env.ZT_MCP_CONFIG, '{}')

  const conflict = servers.find(server => server.serverName === 'conflict')
  assert.equal(conflict.headers.Authorization, 'Bearer INLINE_DIFFERENT_999', '冲突不自动覆盖')
  assert.equal(secrets.conflict.headers.Authorization, 'Bearer SECRET_WINNER_777')
})

test('迁移幂等：第二次没有可做的事', () => {
  const scope = migrationFixture()
  mcp.migrateSecrets(scope, { apply: true })
  const again = mcp.migrateSecrets(scope, { apply: true })
  assert.equal(again.actions.length, 0)
  assert.equal(again.changed, 0)
})

test('迁移后 credentials 仍能解析全部凭据（来源变为 secrets）', () => {
  const scope = migrationFixture()
  mcp.migrateSecrets(scope, { apply: true })
  const rows = mcp.credentials(scope).rows
  const inlineOnly = rows.find(row => row.name === 'inline-only')
  assert.equal(inlineOnly.merged.env[0].from, 'secrets')
  assert.equal(inlineOnly.merged.env[0].key, 'MY_API_KEY')
})

test('reveal=true 才返回明文，默认不回传', () => {
  const scope = migrationFixture()
  assert.equal(JSON.stringify(mcp.credentials(scope)).includes('SAME_VALUE_123456'), false)
  assert.equal(JSON.stringify(mcp.credentials(scope, { reveal: true })).includes('SAME_VALUE_123456'), true)
})
