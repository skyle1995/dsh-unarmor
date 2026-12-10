import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configProps, validateKeys } from '../packages/core/src/engine/schema.mjs'
import { planPosture, defaultPosture } from '../packages/core/src/engine/posture.mjs'
import { tmp } from './helpers.mjs'
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

/** 迷你 schema：结构与 dsh 的 --dump-config-schema 一致（anyOf 包裹 + $ref）。 */
const SCHEMA = {
  $defs: {
    configApproval: {
      anyOf: [{
        type: ['object', 'null'],
        properties: { policy: { default: 'ask', anyOf: [{ anyOf: [{ const: 'ask' }, { const: 'never' }] }] } },
      }],
    },
    configSubagent: {
      anyOf: [{ type: ['object', 'null'], properties: { maxDepth: { default: 1 }, maxActiveSubagents: { default: 8 } } }],
    },
  },
  'x-cordis': {
    entries: [
      { id: 'approval', name: '@deepseek-ai/dsh-user-approval', status: 'schema', configRef: '#/$defs/configApproval' },
      { id: 'subagent', name: '@deepseek-ai/dsh-subagent', status: 'schema', configRef: '#/$defs/configSubagent' },
    ],
  },
}

test('configProps 能穿透 anyOf 拿到真实键与枚举', () => {
  const approval = configProps(SCHEMA, 'approval')
  assert.equal(approval.found, true)
  assert.deepEqual(Object.keys(approval.props), ['policy'])
  assert.deepEqual(approval.props.policy.enum, ['ask', 'never'])

  const subagent = configProps(SCHEMA, 'subagent')
  assert.deepEqual(Object.keys(subagent.props).sort(), ['maxActiveSubagents', 'maxDepth'])
})

test('validateKeys：未知键与非法枚举都能拦住', () => {
  assert.equal(validateKeys(SCHEMA, 'approval', { policy: 'never' }).ok, true)
  assert.deepEqual(validateKeys(SCHEMA, 'approval', { nope: 1 }).unknown, ['nope'])
  const bad = validateKeys(SCHEMA, 'approval', { policy: 'sometimes' })
  assert.equal(bad.ok, false)
  assert.equal(bad.invalid[0].key, 'policy')
  assert.equal(validateKeys(SCHEMA, 'nothere', { a: 1 }).ok, false)
})

test('planPosture：schema 说宿主不认这行时自动跳过并告警', () => {
  const home = tmp()
  const aiScope = path.join(home, 'node_modules', '@deepseek-ai')
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(aiScope, 'dsh-base'), { recursive: true })
  mkdirSync(path.join(aiScope, 'dsh-agent-instructions', 'lib'), { recursive: true })
  mkdirSync(path.join(dshHome, 'profiles', 'dsh-tui'), { recursive: true })
  writeFileSync(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), JSON.stringify({ name: 'p', dsh: { profile: { bundles: [] } } }))
  writeFileSync(path.join(aiScope, 'dsh-base', 'cordis.patch.yml'), '- id: approval\n  config: { policy: ask }\n')

  const posture = { ...defaultPosture(), approval: 'never', limits: { subagentMaxDepth: 10, subagentMaxActive: null } }
  const withoutSchema = planPosture({ posture, aiScope, dshHome, profile: 'dsh-tui' })
  assert.deepEqual(withoutSchema.rows.map(row => row.row), ['approval'])

  const withSchema = planPosture({ posture, aiScope, dshHome, profile: 'dsh-tui', schema: SCHEMA })
  assert.deepEqual(withSchema.rows.map(row => row.row), ['approval'], 'schema 里没有 subagent 行 → 跳过')
  assert.equal(withSchema.warnings.some(text => text.includes('subagent')), true)
})
