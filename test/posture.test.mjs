import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import { extractBlocks, setConfigKeys, configValues, setRowDisabled } from '../packages/core/src/engine/blocks.mjs'
import {
  planPosture, applyPlan, revertPlan, defaultPosture, readPosture, writePosture,
  stripManagedSection, renderManagedSection, validateManagedSection,
  MANAGED_START, MANAGED_END,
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
  const first = readFileSync(file, 'utf8')
  applyPlan(plan)
  const text = readFileSync(file, 'utf8')
  assert.equal(text, first, '重复 apply 应逐字节幂等')
  assert.equal(text.split(MANAGED_START).length - 1, 1, '托管段只应存在一份')
  assert.equal((text.match(/const __dshcBase = \(/g) || []).length, 1, '表达式包装不应叠加')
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

test('extractBlocks：!!js 块标量里的 - id: 不算新行', () => {
  const normal = [
    '- id: system-prompt',
    '  config: !!js >-',
    '    (() => {',
    "      const persona = 'x'",
    '    })()',
    '',
    '- id: repeat-tool-reminder',
    '  disabled: true',
  ].join('\n')
  assert.deepEqual([...extractBlocks(normal).keys()], ['system-prompt', 'repeat-tool-reminder'])

  // 被吞进表达式里的行（历史 bug 产物）也不能再被当成独立行
  const swallowed = [
    '- id: system-prompt',
    '  config: !!js >-',
    '    (() => {',
    '    })()',
    '    - id: bogus',
    '      disabled: true',
    '- id: real',
  ].join('\n')
  assert.deepEqual([...extractBlocks(swallowed).keys()], ['system-prompt', 'real'])
})

test('setConfigKeys：重复设置表达式配置不叠加 wrapper', () => {
  const lines = BASE_PATCH.split('\n')
  const once = setConfigKeys(lines, extractBlocks(BASE_PATCH).get('system-prompt'), { includeHarnessIdentity: false })
  const twice = setConfigKeys(once, extractBlocks(once.join('\n')).get('system-prompt'), { includeRuntimeContext: true })
  const text = twice.join('\n')
  assert.equal((text.match(/const __dshcBase = \(/g) || []).length, 1, '只应有一层包装')
  assert.match(text, /"?includeHarnessIdentity"?\s*:\s*false/)
  assert.match(text, /"?includeRuntimeContext"?\s*:\s*true/)
  assert.match(text, /personaPrefix: 'x'/, '最内层原表达式仍在')
})

test('planPosture：insert 列表里的行渲染时顶格，不会被 !!js 吞掉', () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const aiScope = path.join(home, 'scope')
  mkdirSync(path.join(aiScope, 'dsh-base'), { recursive: true })
  writeFileSync(path.join(aiScope, 'dsh-base', 'cordis.patch.yml'), [
    '- id: system-prompt',
    '  config: !!js >-',
    '    (() => {',
    "      return { personaPrefix: 'x' }",
    '    })()',
    '- insert:',
    '    - id: repeat-tool-reminder',
    "      name: '@deepseek-ai/dsh-repeat-tool-reminder'",
    '      config:',
    '        thresholds: [3, 5, 8]',
  ].join('\n'))
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), { name: 'p', dsh: { profile: { bundles: [] } } })
  const profile = 'dsh-tui'
  const posture = { ...defaultPosture(), approval: 'never', disableRows: ['repeat-tool-reminder'] }

  const plan = planPosture({ posture, aiScope, dshHome, profile })
  const section = renderManagedSection(plan)
  assert.match(section, /^- id: repeat-tool-reminder$/m, 'disable 行必须顶格')

  applyPlan(plan)
  const text = readFileSync(path.join(dshHome, 'profiles', profile, 'cordis.patch.yml'), 'utf8')
  assert.deepEqual(validateManagedSection(text), [])
  const row = text.slice(text.indexOf('- id: system-prompt'), text.indexOf('- id: repeat-tool-reminder'))
  const exprBody = row.slice(row.indexOf('\n') + 1)
  assert.equal(exprBody.includes('- id:'), false, '表达式里不应再混入行')
})

test('applyPlan：可以从被吞坏的托管段里恢复（不叠加 wrapper）', () => {
  const { dshHome, aiScope, profile } = fixture()
  const file = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  writeFileSync(file, [
    '- id: my-own-row',
    '  config:',
    '    a: 1',
    '',
    MANAGED_START,
    '- id: system-prompt',
    '  config: !!js >-',
    '    (() => {',
    '      const __dshcBase = (',
    '      (() => {',
    "        return { personaPrefix: 'x' }",
    '      })()',
    '      );',
    '      return Object.assign({}, __dshcBase || {}, { "includeHarnessIdentity": false });',
    '    })()',
    '    - id: repeat-tool-reminder',
    "      name: '@deepseek-ai/dsh-repeat-tool-reminder'",
    '      disabled: true',
    MANAGED_END,
    '',
  ].join('\n'))

  const posture = { ...defaultPosture(), approval: 'never', disableRows: ['repeat-tool-reminder'] }
  applyPlan(planPosture({ posture, aiScope, dshHome, profile }))
  const text = readFileSync(file, 'utf8')

  assert.match(text, /my-own-row/, '用户自己的行保留')
  assert.equal((text.match(/const __dshcBase = \(/g) || []).length, 1, '应恢复到单层包装')
  assert.match(text, /^- id: repeat-tool-reminder$/m, 'disable 行必须顶格')
  assert.deepEqual(validateManagedSection(text), [])
})
test('currentPosture：system-prompt 是整段 !!js 表达式时也能读出字面量（取最后一次覆盖）', async () => {
  const { literalFromExpression } = await import('../packages/core/src/engine/posture.mjs')
  const text = `- id: system-prompt
  config: !!js >-
    (() => {
      const __dshcBase = (() => ({ "includeHarnessIdentity": true, personaPrefix: "旧" }))()
      return Object.assign({}, __dshcBase || {}, { "includeHarnessIdentity": false, "personaPrefix": "", "includeRuntimeContext": true });
    })()`
  assert.equal(literalFromExpression(text, 'includeHarnessIdentity'), false, '最后一次出现才是最终值')
  assert.equal(literalFromExpression(text, 'includeRuntimeContext'), true)
  assert.equal(literalFromExpression(text, 'personaPrefix'), '')
  assert.equal(literalFromExpression(text, '没这个键'), undefined)
})

test('currentPosture：表达式配置读不到时不能静默返回空对象字段', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  // 造一个只有 !!js 表达式的 profile patch 层
  const profiles = path.join(dshHome, 'profiles', 'demo')
  mkdirSync(profiles, { recursive: true })
  writeFileSync(path.join(profiles, 'cordis.patch.yml'), `- id: system-prompt
  config: !!js >-
    (() => Object.assign({}, {}, { "includeHarnessIdentity": false, "includeRuntimeContext": true }))()
`)
  const posture = await import('../packages/core/src/engine/posture.mjs')
  const current = posture.currentPosture({ dshHome, profile: 'demo' })
  assert.equal(current.prompt.includeHarnessIdentity, false)
  assert.equal(current.prompt.includeRuntimeContext, true)
})
