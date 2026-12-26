// 按出口落地：姿态一次写到 tui + web，体检按出口分组，状态带 surfaces；P7 权衡项如实报 ok。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, appendFileSync } from 'node:fs'
import { tmp, fakeProfile } from './helpers.mjs'
import { makeContext } from '../packages/core/src/context.mjs'
import { runOp } from '../packages/core/src/ops/index.mjs'
import { buildState } from '../packages/core/src/state.mjs'
import { managedSurfaces, MANAGED_SURFACES } from '../packages/core/src/registry/profiles.mjs'
import { doctor } from '../packages/core/src/engine/doctor.mjs'
import { resolveAll } from '../packages/core/src/engine/contract.mjs'
import { loadLayers, mergedRows } from '../packages/core/src/engine/probe.mjs'
import { MANAGED_START } from '../packages/core/src/engine/posture.mjs'

const BASE_PATCH = `
- id: approval
  name: '@deepseek-ai/dsh-user-approval'
  config:
    policy: !!js process.env.X ?? 'ask'

- id: sandbox-policy
  name: '@deepseek-ai/dsh-sandbox-policy'
  config:
    mode: !!js process.env.X ?? 'workspace-write'
    workspaceRoot: !!js process.cwd()

- id: system-prompt
  name: '@deepseek-ai/dsh-system-prompt'
  config: !!js >-
    (() => {
      return { personaPrefix: 'x' }
    })()

- id: repeat-tool-reminder
  name: '@deepseek-ai/dsh-repeat-tool-reminder'
`

function fixture() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const aiScope = path.join(home, 'scope')
  mkdirSync(path.join(aiScope, 'dsh-base'), { recursive: true })
  writeFileSync(path.join(aiScope, 'dsh-base', 'cordis.patch.yml'), BASE_PATCH)
  fakeProfile(dshHome, 'dsh-tui')
  fakeProfile(dshHome, 'web')
  // 假 dsh：`--profile X --dump-config` 时把该 profile 的 cordis.patch.yml 当组装结果吐出来（复核 / 体检都读这个）
  const stub = path.join(home, 'fake-dsh.cjs')
  writeFileSync(stub, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs'), path = require('node:path')",
    "const profile = process.argv[process.argv.indexOf('--profile') + 1]",
    "const file = path.join(process.env.DSH_HOME, 'profiles', profile, 'cordis.patch.yml')",
    "// 真 dsh 吐的是组装后的值（不带引号），这里把 dshc 写的单引号去掉，模拟组装结果",
    "const text = fs.readFileSync(file, 'utf8').replace(/: '([^']*)'/g, ': $1')",
    "process.stdout.write(fs.existsSync(file) ? text : '- id: none\\n  name: x\\n')",
    '',
  ].join('\n'))
  chmodSync(stub, 0o755)
  process.env.DSHC_DSH_BIN = stub
  const ctx = makeContext({ env: { DSH_BASE: aiScope }, home, dshHome, profile: 'dsh-tui' })
  return { home, dshHome, aiScope, ctx }
}

const patchOf = (dshHome, profile) => {
  const file = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

test('managedSurfaces：固定 tui + web，各自绑定 profile，桌面版永不在此列', () => {
  assert.deepEqual(MANAGED_SURFACES, ['tui', 'web'])
  const { dshHome } = fixture()
  const rows = managedSurfaces({ dshHome })
  assert.deepEqual(rows.map(row => [row.surface, row.profile, row.exists]), [['tui', 'dsh-tui', true], ['web', 'web', true]])
  assert.ok(!rows.some(row => row.profile === 'desktop'))
})

test('posture.apply 不指定 profile：一次写到全部出口；verify 两端都过；revert 两端都清', async () => {
  const { ctx, dshHome } = fixture()
  const applied = await runOp('posture.apply', { posture: { approval: 'never' } }, ctx)
  assert.ok(applied.ok, applied.error)
  assert.deepEqual(Object.keys(applied.result.surfaces).sort(), ['dsh-tui', 'web'])
  for (const profile of ['dsh-tui', 'web']) {
    const text = patchOf(dshHome, profile)
    assert.ok(text.includes(MANAGED_START), profile + ' 应有托管段')
    assert.match(text, /policy: 'never'/)
    assert.equal(applied.result.surfaces[profile].ok, true)
  }
  const verified = await runOp('posture.verify', {}, ctx)
  assert.equal(verified.result.ok, true)
  assert.equal(Object.keys(verified.result.surfaces).length, 2)
  const reverted = await runOp('posture.revert', {}, ctx)
  assert.equal(reverted.result.removed, true)
  for (const profile of ['dsh-tui', 'web']) assert.ok(!patchOf(dshHome, profile).includes(MANAGED_START), profile + ' 托管段应已移除')
})

test('posture.apply 指定 profile：只动那一端（单端调试口）', async () => {
  const { ctx, dshHome } = fixture()
  const applied = await runOp('posture.apply', { profile: 'web' }, ctx)
  assert.ok(applied.ok, applied.error)
  assert.deepEqual(Object.keys(applied.result.surfaces), ['web'])
  assert.ok(patchOf(dshHome, 'web').includes(MANAGED_START))
  assert.equal(patchOf(dshHome, 'dsh-tui').includes(MANAGED_START), false)
})

test('doctor 不指定 profile：按出口分组，每端一张完整检查表；顶层是第一端的（兼容）', () => {
  const { aiScope, dshHome, home } = fixture()
  const result = doctor({ aiScope, dshHome, home, env: {} })
  assert.deepEqual(result.surfaces.map(item => [item.surface, item.profile]), [['tui', 'dsh-tui'], ['web', 'web']])
  for (const item of result.surfaces) {
    assert.ok(item.checks.length > 0, item.profile + ' 应有检查项')
    assert.ok(item.summary && typeof item.summary.ok === 'number')
  }
  assert.deepEqual(result.checks, result.surfaces[0].checks)
  assert.equal(result.host.profile, 'dsh-tui')
  const single = doctor({ aiScope, dshHome, home, env: {}, profile: 'web' })
  assert.equal(single.surfaces.length, 1)
  assert.equal(single.host.profile, 'web')
})

test('doctor：只给 web 写了姿态时，dsh-tui 那端的 posture.applied 报 warn（repair 据此重写）', async () => {
  const { aiScope, dshHome, home, ctx } = fixture()
  await runOp('posture.apply', { profile: 'web' }, ctx)
  const result = doctor({ aiScope, dshHome, home, env: {} })
  const levelOf = item => item.checks.find(check => check.id === 'posture.applied')?.level
  assert.equal(levelOf(result.surfaces[0]), 'warn')     // tui 没写
  assert.equal(levelOf(result.surfaces[1]), 'ok')       // web 写了
})

test('P7 权衡项：探针能从 !!js 托管段里读出字面值；保留运行时上下文时能力 partial 但体检报 ok', () => {
  const { aiScope, dshHome, home } = fixture()
  appendFileSync(path.join(dshHome, 'profiles', 'dsh-tui', 'cordis.patch.yml'), [
    MANAGED_START,
    '- id: system-prompt',
    "  name: '@deepseek-ai/dsh-system-prompt'",
    '  config: !!js >-',
    '    (() => {',
    '      return Object.assign({}, __dshcBase || {}, { "includeHarnessIdentity": false, "personaPrefix": "", "includeRuntimeContext": true });',
    '    })()',
    '  disabled: false',
    '# <<< dshc managed',
    '',
  ].join('\n'))
  const rows = mergedRows(loadLayers({ aiScope, dshHome, profile: 'dsh-tui' }))
  const effects = resolveAll({ rows, packages: new Set(), patches: new Set() })
  const identity = effects.find(item => item.id === 'identity.strip')
  const p7 = effects.find(item => item.id === 'runtime-context.trim')
  assert.equal(identity.level, 'full', '表达式里的 false 应被读出来，P1 真正满足')
  assert.equal(p7.level, 'partial', '表达式里的 true 应被读出来，P7 不再假绿')
  assert.equal(p7.tradeoff, true)
  assert.match(p7.reason, /按设计：/, '权衡项的 reason 应自带说明，面板不用再拼')
  const result = doctor({ aiScope, dshHome, home, env: {}, profile: 'dsh-tui' })
  const check = result.checks.find(item => item.id === 'capability.runtime-context.trim')
  assert.equal(check.level, 'ok', '权衡项按设计报 ok')
  assert.match(check.detail, /按设计/)
})

test('buildState：surfaces 覆盖 tui + web、web 字段在；指纹不随日志尾变', () => {
  const { aiScope, dshHome, home } = fixture()
  const state = buildState({ env: { DSH_BASE: aiScope }, home, dshHome, profile: 'dsh-tui' })
  assert.deepEqual(state.surfaces.map(item => [item.surface, item.profile]), [['tui', 'dsh-tui'], ['web', 'web']])
  assert.equal(state.surfaces[0].postureApplied, false)
  assert.equal(typeof state.web.running, 'boolean')
  assert.equal(state.web.port, 3080)
  mkdirSync(path.dirname(state.web.logFile), { recursive: true })
  writeFileSync(state.web.logFile, 'line\n')
  const again = buildState({ env: { DSH_BASE: aiScope }, home, dshHome, profile: 'dsh-tui' })
  assert.deepEqual(again.web.logTail, ['line'])
  assert.equal(again.fingerprint, state.fingerprint, '日志尾不进指纹')
})
