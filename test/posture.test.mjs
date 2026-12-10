import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import { extractBlocks, setConfigKeys, configValues, setRowDisabled } from '../packages/core/src/engine/blocks.mjs'
import {
  planPosture, applyPlan, revertPlan, defaultPosture, readPosture, writePosture,
  stripManagedSection, MANAGED_START, MANAGED_END,
} from '../packages/core/src/engine/posture.mjs'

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

# 节标题注释应该切断行块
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
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), { name: 'p', dsh: { profile: { bundles: [] } } })
  return { home, dshHome, aiScope, profile: 'dsh-tui' }
}

test('extractBlocks：顶层注释切断行块', () => {
  const blocks = extractBlocks(BASE_PATCH)
  assert.deepEqual([...blocks.keys()], ['approval', 'sandbox-policy', 'system-prompt', 'repeat-tool-reminder'])
  const lines = BASE_PATCH.split('\n')
  const sandbox = blocks.get('sandbox-policy')
  assert.equal(lines.slice(sandbox.start, sandbox.end).join('\n').includes('节标题注释'), false)
})

test('setConfigKeys：只改目标键，其它键（含 !!js）原样保留', () => {
  const blocks = extractBlocks(BASE_PATCH)
  const lines = BASE_PATCH.split('\n')
  const block = blocks.get('sandbox-policy')
  const next = setConfigKeys(lines, block, { mode: 'danger-full-access' })
  const values = configValues(next, extractBlocks(next.join('\n')).get('sandbox-policy'))
  assert.equal(values.mode, "'danger-full-access'")
  assert.match(values.workspaceRoot, /process\.cwd/)
})

test('setConfigKeys：整段 !!js 表达式被包一层并保留原逻辑', () => {
  const blocks = extractBlocks(BASE_PATCH)
  const lines = BASE_PATCH.split('\n')
  const next = setConfigKeys(lines, blocks.get('system-prompt'), { includeHarnessIdentity: false })
  const text = next.join('\n')
  assert.match(text, /Object\.assign/)
  assert.match(text, /includeHarnessIdentity/)
  assert.match(text, /personaPrefix: 'x'/)   // 原表达式还在
})

test('setRowDisabled 写入行级 disabled', () => {
  const blocks = extractBlocks(BASE_PATCH)
  const lines = BASE_PATCH.split('\n')
  const next = setRowDisabled(lines, blocks.get('repeat-tool-reminder'), true)
  const outLines = next.join('\n').split('\n')
  const at = outLines.findIndex(line => line.includes('- id: repeat-tool-reminder'))
  assert.ok(at >= 0, '行应存在')
  assert.deepEqual(outLines.slice(at, at + 3).map(line => line.trim()), ['- id: repeat-tool-reminder', "name: '@deepseek-ai/dsh-repeat-tool-reminder'", 'disabled: true'])
})

test('planPosture 产出目标行与变更项', () => {
  const { dshHome, aiScope, profile } = fixture()
  const posture = { ...defaultPosture(), approval: 'never', sandbox: 'danger-full-access', prompt: { ...defaultPosture().prompt, includeHarnessIdentity: false } }
  const plan = planPosture({ posture, aiScope, dshHome, profile })
  assert.deepEqual(plan.rows.map(row => row.row), ['approval', 'sandbox-policy', 'system-prompt'])
  assert.equal(plan.rows[0].changes[0].to, 'never')
  assert.equal(plan.file, path.join(dshHome, 'profiles', profile, 'cordis.patch.yml'))
})

test('applyPlan 写托管段；重复 apply 不叠加；revert 只删托管段', () => {
  const { dshHome, aiScope, profile } = fixture()
  const file = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  writeFileSync(file, '- id: my-own-row\n  config:\n    a: 1\n')
  const posture = { ...defaultPosture(), approval: 'never' }
  const plan = planPosture({ posture, aiScope, dshHome, profile })

  applyPlan(plan)
  applyPlan(plan)
  const text = readFileSync(file, 'utf8')
  assert.equal(text.split(MANAGED_START).length - 1, 1, '托管段只应存在一份')
  assert.match(text, /my-own-row/, '用户自己的行要保留')
  assert.match(text, /policy: 'never'/)

  const reverted = revertPlan({ dshHome, profile })
  assert.equal(reverted.removed, true)
  const after = readFileSync(file, 'utf8')
  assert.equal(after.includes(MANAGED_START), false)
  assert.match(after, /my-own-row/)
  assert.ok(existsSync(reverted.backup))
})

test('stripManagedSection 幂等', () => {
  const text = `- id: a\n  config:\n    x: 1\n\n${MANAGED_START}\n- id: b\n${MANAGED_END}\n`
  const once = stripManagedSection(text)
  assert.equal(once.includes(MANAGED_START), false)
  assert.equal(stripManagedSection(once), once)
})

test('姿态文件读写与默认值合并', () => {
  const { dshHome } = fixture()
  assert.deepEqual(readPosture({ dshHome }), defaultPosture())
  const file = writePosture({ dshHome }, { ...defaultPosture(), approval: 'never', prompt: { includeHarnessIdentity: false } })
  assert.ok(existsSync(file))
  const read = readPosture({ dshHome })
  assert.equal(read.approval, 'never')
  assert.equal(read.prompt.includeHarnessIdentity, false)
  assert.equal(read.prompt.includeRuntimeContext, true, '未写的键取默认')
})
