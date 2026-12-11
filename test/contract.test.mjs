import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import { resolveCapability, resolveAll, CAPABILITY_CONTRACT } from '../packages/core/src/engine/contract.mjs'
import { doctor, checkSkills, classifyComposeWarnings } from '../packages/core/src/engine/doctor.mjs'
import { OPS_BY_NAME } from '../packages/core/src/protocol.mjs'

function rowsFrom(spec) {
  const rows = new Map()
  for (const [id, value] of Object.entries(spec)) {
    rows.set(id, { keys: new Set(value.keys || []), disabled: Boolean(value.disabled), layer: 'base' })
  }
  return rows
}

test('契约：行+键都在 → config full', () => {
  const capability = CAPABILITY_CONTRACT.find(item => item.id === 'approval.never')
  const result = resolveCapability(capability, { rows: rowsFrom({ approval: { keys: ['policy'] } }), packages: new Set(), patches: new Set() })
  assert.equal(result.layer, 'config')
  assert.equal(result.level, 'full')
})

test('契约：行在但键没写 → partial（可写，待 verify）', () => {
  const capability = CAPABILITY_CONTRACT.find(item => item.id === 'identity.strip')
  const result = resolveCapability(capability, { rows: rowsFrom({ 'system-prompt': { keys: ['personaPrefix'] } }), packages: new Set(), patches: new Set() })
  assert.equal(result.layer, 'config')
  assert.equal(result.level, 'partial')
})

test('契约：行不存在 → 落到下一层；全都没有 → none', () => {
  const capability = CAPABILITY_CONTRACT.find(item => item.id === 'identity.strip')
  const result = resolveCapability(capability, { rows: rowsFrom({}), packages: new Set(), patches: new Set() })
  assert.equal(result.available, false)
  assert.equal(result.level, 'none')

  const withPatch = resolveCapability(capability, { rows: rowsFrom({}), packages: new Set(), patches: new Set(['identity-text']) })
  assert.equal(withPatch.layer, 'patch')
  assert.equal(withPatch.level, 'full')
})

test('契约：运行时层按包存在性判定', () => {
  const capability = CAPABILITY_CONTRACT.find(item => item.id === 'runtime-context.trim')
  const without = resolveCapability(capability, { rows: rowsFrom({}), packages: new Set(), patches: new Set() })
  assert.equal(without.available, false)
  const withPkg = resolveCapability(capability, { rows: rowsFrom({}), packages: new Set(['dsh-system-prompt']), patches: new Set() })
  assert.equal(withPkg.layer, 'runtime')
})

test('契约：所有能力都有 id/title/层', () => {
  const all = resolveAll({ rows: rowsFrom({}), packages: new Set(), patches: new Set() })
  assert.equal(all.length, CAPABILITY_CONTRACT.length)
  for (const item of all) {
    assert.ok(item.id && item.title && item.effect)
    assert.ok(['full', 'partial', 'none'].includes(item.level))
  }
})

test('checkSkills 能发现断链', () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(dshHome, 'skills', 'ok-skill'), { recursive: true })
  symlinkSync(path.join(home, 'nowhere'), path.join(dshHome, 'skills', 'broken-skill'))
  const result = checkSkills({ dshHome })
  assert.equal(result.count, 2)
  assert.equal(result.broken.length, 1)
  assert.equal(result.broken[0].name, 'broken-skill')
})

test('doctor 在健康夹具上无 error，且能读到配置层', () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const aiScope = path.join(home, 'scope')
  mkdirSync(path.join(aiScope, 'dsh-base'), { recursive: true })
  mkdirSync(path.join(aiScope, 'dsh-system-prompt'), { recursive: true })
  writeJson(path.join(aiScope, 'dsh', 'package.json'), { name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' })
  writeFileSync(path.join(aiScope, 'dsh-base', 'cordis.patch.yml'), `
- id: approval
  config: { policy: ask }
- id: sandbox-policy
  config: { mode: workspace-write }
`)
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), { name: 'p', dependencies: {}, dsh: { profile: { bundles: [] } } })
  mkdirSync(path.join(dshHome, 'skills', 'some-skill'), { recursive: true })

  const report = doctor({ aiScope, dshHome, profile: 'dsh-tui', home })
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(c => c.level === 'error')))
  const layerCheck = report.checks.find(check => check.id === 'config.layers')
  assert.match(layerCheck.detail, /base:2 行/)
  const skills = report.checks.find(check => check.id === 'skills.dir')
  assert.match(skills.detail, /1 个技能/)
  assert.equal(report.summary.capabilities.full >= 2, true, 'approval/sandbox 应为 full')
})

test('doctor 在 DSH_HOME 缺失时直接报 error', () => {
  const report = doctor({ aiScope: '', dshHome: path.join(tmp(), 'missing'), profile: 'dsh-tui', home: tmp() })
  assert.equal(report.ok, false)
  assert.equal(report.checks.find(check => check.id === 'host.dshHome').level, 'error')
})

test('组装告警分级：未启用可选 bundle 归 optional，真缺包归 missing', () => {
  const home = tmp()
  const aiScope = path.join(home, 'node_modules', '@deepseek-ai')
  mkdirSync(path.join(aiScope, 'dsh-experimental-ralph-bundle'), { recursive: true })
  writeFileSync(path.join(aiScope, 'dsh-experimental-ralph-bundle', 'cordis.patch.yml'), '- id: tool-ralph\n  name: x\n')
  const result = classifyComposeWarnings({
    warnings: [
      'dsh: [@deepseek-harness-tui/dsh-tui] patch: entry "tool-ralph" not found',
      'dsh: [@deepseek-harness-tui/dsh-tui] patch: entry "tool-ghost" not found',
    ],
    aiScope,
    profileBundles: ['@deepseek-ai/dsh-base', '@deepseek-harness-tui/dsh-tui'],
  })
  assert.deepEqual(result.optional, ['tool-ralph'])
  assert.deepEqual(result.missing, ['tool-ghost'])
})

test('TUI / Web 面板发的每个参数都已进协议（防"op 不接受参数"复发）', () => {
  const sources = {
    'plugins/dshc-tui/lib/scene.js': readFileSync(path.resolve(import.meta.dirname, '..', 'plugins/dshc-tui/lib/scene.js'), 'utf8'),
    'packages/daemon/src/web/panel.js': readFileSync(path.resolve(import.meta.dirname, '..', 'packages/daemon/src/web/panel.js'), 'utf8'),
  }
  const problems = []
  for (const [label, source] of Object.entries(sources)) {
    // 抓 api('op', { k: ... }) / api('op', { k }) 里的顶层键
    for (const match of source.matchAll(/api\('([a-zA-Z.]+)',\s*\{([^{}]*)\}/g)) {
      const [, op, raw] = match
      const declared = OPS_BY_NAME.get(op)
      if (!declared) { problems.push(`${label}: 协议里没有 op ${op}`); continue }
      const keys = [...raw.matchAll(/(?:^|,)\s*([a-zA-Z_$][\w$]*)\s*(?::|,|$)/g)].map(item => item[1])
      for (const key of keys) {
        if (!(key in declared.args)) problems.push(`${label}: ${op} 不接受参数 ${key}`)
      }
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'))
})

test('契约检查看值，不只看键在不在', () => {
  // 直接喂一个"键在但值不对"的 rows，确认降级成 partial 并且消息点出期望/实际
  const rows = new Map([
    ['system-prompt', { keys: new Set(['includeHarnessIdentity']), values: new Map([['includeHarnessIdentity', 'true']]), disabled: false, layer: 'base' }],
  ])
  const capability = CAPABILITY_CONTRACT.find(item => item.id === 'identity.strip')
  const result = resolveCapability(capability, { rows, patches: new Map(), layers: [] })
  assert.equal(result.level, 'partial', '值不符不该算 full')
  assert.match(result.reason, /值不符：期望 false，实际 true/)
})

test('组装告警分级：只"关掉"本版本没有的条目 = 无害，不算缺包', () => {
  const dshHome = path.join(tmp(), '.dsh')
  const profile = 'dsh-tui'
  const bundleDir = path.join(dshHome, 'profiles', profile, 'node_modules', '@x/tui')
  mkdirSync(bundleDir, { recursive: true })
  // bundle 里只有"关掉"、没有 name；另一个是真插入
  writeFileSync(path.join(bundleDir, 'cordis.patch.yml'), [
    '- id: tool-gone',
    '  disabled: true',
    '- id: tool-real',
    "  name: '@x/tool-real'",
    '',
  ].join('\n'))
  const result = classifyComposeWarnings({
    warnings: ['dsh: [@x/tui] patch: entry "tool-gone" not found', 'dsh: [@x/tui] patch: entry "tool-real" not found'],
    aiScope: '',
    profileBundles: ['@x/tui'],
    dshHome,
    profile,
  })
  assert.deepEqual(result.harmless, ['tool-gone'], '只有 disabled 的算无害')
  assert.deepEqual(result.missing, ['tool-real'], '真想插但插不进去的才算缺包')
})
