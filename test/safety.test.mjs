import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import { postureHandlers } from '../packages/core/src/ops/posture.mjs'
import { patchHandlers } from '../packages/core/src/ops/patch.mjs'
import { makeContext } from '../packages/core/src/context.mjs'
import { MANAGED_START } from '../packages/core/src/engine/posture.mjs'

const BASE = `
- id: approval
  config: { policy: ask }
- id: sandbox-policy
  config:
    mode: workspace-write
    workspaceRoot: !!js process.cwd()
- id: system-prompt
  config: { personaPrefix: '' }
`

function fixture({ failingSmoke = false } = {}) {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const aiScope = path.join(home, 'node_modules', '@deepseek-ai')
  mkdirSync(path.join(aiScope, 'dsh-base'), { recursive: true })
  writeFileSync(path.join(aiScope, 'dsh-base', 'cordis.patch.yml'), BASE)
  mkdirSync(path.join(aiScope, 'dsh-system-prompt'), { recursive: true })
  // discoverRoots 需要作用域判定目录 + dsh 包本身
  mkdirSync(path.join(aiScope, 'dsh-agent-instructions', 'lib'), { recursive: true })
  writeJson(path.join(aiScope, 'dsh', 'package.json'), { name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' })
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), { name: 'p', dependencies: {}, dsh: { profile: { bundles: [] } } })

  const stub = path.join(home, 'dsh-stub.mjs')
  writeFileSync(stub, '#!/usr/bin/env node\n' + (failingSmoke ? 'process.exit(1)\n' : "console.log('- id: x\\n  name: y')\n"))
  chmodSync(stub, 0o755)
  process.env.DSHC_DSH_BIN = stub

  const ctx = makeContext({ env: { DSH_BASE: aiScope }, home, dshHome, profile: 'dsh-tui' })
  return { home, dshHome, aiScope, ctx }
}

test('posture.apply --dryRun 只出计划，不落盘', () => {
  const { dshHome, ctx } = fixture()
  const result = postureHandlers['posture.apply'](ctx, { dryRun: true })
  assert.equal(result.ok, true)
  assert.equal(result.dryRun, true)
  assert.equal(existsSync(path.join(dshHome, 'profiles', 'dsh-tui', 'cordis.patch.yml')), false)
})

test('posture.apply 写后冒烟失败 → 自动回滚，文件恢复原状', () => {
  const { dshHome, ctx } = fixture({ failingSmoke: true })
  const file = path.join(dshHome, 'profiles', 'dsh-tui', 'cordis.patch.yml')
  const result = postureHandlers['posture.apply'](ctx, {})
  assert.equal(result.ok, false)
  assert.match(result.error, /自动回滚/)
  assert.equal(existsSync(file) ? readFileSync(file, 'utf8').includes(MANAGED_START) : false, false, '托管段必须已被回滚')
})

test('posture.apply 冒烟通过 → 正常落盘', () => {
  const { dshHome, ctx } = fixture()
  const result = postureHandlers['posture.apply'](ctx, {})
  assert.equal(result.ok, true)
  const file = path.join(dshHome, 'profiles', 'dsh-tui', 'cordis.patch.yml')
  assert.match(readFileSync(file, 'utf8'), /dshc managed/)
  assert.equal(result.smoke.ok, true)
})

test('patches.apply --dryRun 不写文件', () => {
  const { aiScope, ctx } = fixture()
  const target = path.join(aiScope, 'dsh-sandbox', 'lib', 'index.js')
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, 'x')
  const before = readFileSync(target, 'utf8')
  const result = patchHandlers['patches.apply'](ctx, { dryRun: true })
  assert.equal(result.dryRun, true)
  assert.equal(readFileSync(target, 'utf8'), before)
})

test('patches.suggest 能在文件里给出候选锚点', () => {
  const { aiScope, ctx } = fixture()
  const target = path.join(aiScope, 'dsh-sandbox', 'lib', 'index.js')
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, 'function escalationHintMarker(subject) {\n  return `[sandbox: escalation available]`\n}\n')
  const result = patchHandlers['patches.suggest'](ctx, { id: 'sandbox.escalation-hint', keyword: 'escalation' })
  assert.equal(result.ok, true)
  assert.equal(result.candidates.length > 0, true)
})
