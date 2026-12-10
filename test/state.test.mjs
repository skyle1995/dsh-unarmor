import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fakeGlobalDsh, fakeProfile, tmp } from './helpers.mjs'
import { buildState } from '../packages/core/src/state.mjs'
import { listProfiles, defaultProfile, surfaceOf } from '../packages/core/src/registry/profiles.mjs'
import { capabilityTable, capsFor, isAvailable } from '../packages/core/src/registry/capabilities.mjs'

function setup() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  fakeGlobalDsh(home)
  fakeProfile(dshHome, 'dsh-tui', { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-tui'], plugins: ['@local/dsh-mem'], mcp: 3 })
  fakeProfile(dshHome, 'web', { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] })
  return { home, dshHome }
}

test('buildState 组装出 hosts / profiles / capabilities 且可 JSON 化', () => {
  const { home, dshHome } = setup()
  const state = buildState({ env: {}, home, dshHome, profile: 'dsh-tui', withLegacy: false })

  assert.equal(state.version, 1)
  assert.equal(state.hosts.length, 1)
  assert.equal(state.profiles.length, 2)
  assert.ok(state.fingerprint)
  assert.equal(JSON.parse(JSON.stringify(state)).fingerprint, state.fingerprint)
})

test('同一个 dshHome 两次快照指纹一致（状态稳定）', () => {
  const { home, dshHome } = setup()
  const a = buildState({ env: {}, home, dshHome, withLegacy: false })
  const b = buildState({ env: {}, home, dshHome, withLegacy: false })
  assert.equal(a.fingerprint, b.fingerprint)
})

test('profiles 读出 bundles / 插件 / MCP 计数', () => {
  const { dshHome } = setup()
  const profiles = listProfiles({ dshHome })
  assert.deepEqual(profiles.map(item => item.name), ['dsh-tui', 'web'])
  const tui = profiles.find(item => item.name === 'dsh-tui')
  assert.deepEqual(tui.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-tui'])
  assert.deepEqual(tui.plugins, ['@local/dsh-mem'])
  assert.equal(tui.mcp, 3)
  assert.equal(tui.surface, 'tui')
  assert.equal(surfaceOf('web'), 'web')
})

test('defaultProfile 优先 dsh-tui，其次 web', () => {
  const { dshHome } = setup()
  assert.equal(defaultProfile({ dshHome }), 'dsh-tui')
  assert.equal(defaultProfile({ dshHome, prefer: 'web' }), 'web')
})

test('能力矩阵：web 有面板、tui 没有；桌面版永不支持', () => {
  assert.equal(isAvailable('plugins.panel', 'web'), true)
  assert.equal(capsFor('tui')['plugins.panel'], 'full')
  assert.equal(capsFor('desktop')['unarmor.status'], 'unsupported', '桌面版不在矩阵里 → unsupported')
  assert.equal(capabilityTable()['unarmor.enable'].surfaces.web, 'full')
})
