import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmp } from './helpers.mjs'
import { parsePatchRows, mergedRows, probe, loadLayers } from '../packages/core/src/engine/probe.mjs'
import { paritySummary, PARITY } from '../packages/core/src/engine/parity.mjs'

test('parsePatchRows 读出行、config 键与 disabled', () => {
  const rows = parsePatchRows(`
- id: approval
  name: '@deepseek-ai/dsh-user-approval'
  config:
    policy: !!js "never"

- id: tool-fs
  config: { applyPatch: false }
  disabled: true

- id: sandbox-policy
  config:
    mode: read-only
    workspaceRoot: !!js process.cwd()
`)
  assert.equal(rows.size, 3)
  assert.deepEqual([...rows.get('approval').keys], ['policy'])
  assert.equal(rows.get('tool-fs').disabled, true)
  assert.deepEqual([...rows.get('tool-fs').keys], ['applyPatch'])
  assert.deepEqual([...rows.get('sandbox-policy').keys].sort(), ['mode', 'workspaceRoot'])
})

test('mergedRows 键取并集（后层只写 disabled 不丢前层 config）', () => {
  const base = new Map([['tool-fs', { keys: new Set(['applyPatch']), disabled: false, hasDisabled: false }]])
  const bundle = new Map([['tool-fs', { keys: new Set(), disabled: true, hasDisabled: true }]])
  const merged = mergedRows([{ label: 'base', rows: base }, { label: 'bundle', rows: bundle }])
  const row = merged.get('tool-fs')
  assert.equal(row.disabled, true)
  assert.deepEqual([...row.keys], ['applyPatch'])
})

test('loadLayers 跳过不存在的层', () => {
  const home = tmp()
  const layers = loadLayers({ aiScope: path.join(home, 'nope'), dshHome: home, profile: 'dsh-tui' })
  assert.equal(layers.length, 0)
})

test('probe 在夹具上判定 P2/P3/P1 可用', () => {
  const home = tmp()
  const aiScope = path.join(home, 'scope')
  mkdirSync(path.join(aiScope, 'dsh-base'), { recursive: true })
  writeFileSync(path.join(aiScope, 'dsh-base', 'cordis.patch.yml'), `
- id: approval
  config: { policy: ask }
- id: sandbox-policy
  config: { mode: workspace-write }
- id: permission
  config:
    presets: {}
- id: fs-observation-policy
  disabled: true
`)
  mkdirSync(path.join(aiScope, 'dsh-system-prompt'), { recursive: true })

  const result = probe({ aiScope, dshHome: home, profile: 'dsh-tui', home })
  const byLabel = label => result.checks.find(check => check.label === label)
  assert.equal(byLabel('approval.config.policy').available, true)
  assert.equal(byLabel('sandbox-policy.config.mode').available, true)
  assert.equal(byLabel('fs-observation-policy 已禁用').available, true)
  assert.equal(byLabel('dsh-system-prompt（段 API）').available, true)
  // 夹具里没有的包算环境差异，不算缺口
  assert.equal(result.absent.length > 0, true)
  assert.equal(result.gaps.some(gap => gap.reason === 'package-absent'), false)
})

test('竞品基线：74 条、各层计数自洽且去重', () => {
  const summary = paritySummary()
  const ids = new Set(PARITY.flatMap(row => row.ids))
  assert.equal(summary.total, ids.size)
  assert.equal(summary.total, 74)
  const sum = Object.values(summary.counts).reduce((a, b) => a + b, 0)
  assert.equal(sum, 74)
  assert.equal(summary.counts.config + summary.counts.runtime + summary.counts.patch, 38)
})

test('stdio 探活：子进程立刻退出也不能把进程带走（EPIPE）', async () => {
  const { probeServer } = await import('../packages/core/src/engine/mcp-probe.mjs')
  // /bin/true 会读完就退出；以前写 stdin 触发 EPIPE，未处理会直接掀翻调用方进程
  const result = await probeServer({ serverName: 'quick-exit', transport: 'stdio', command: '/bin/true' }, { timeout: 5000 })
  assert.equal(result.ok, false, '握手不会成功')
  assert.ok(['exit', 'timeout', 'spawn'].includes(result.stage), `应正常收尾，实际 stage=${result.stage}`)
})

test('stdio 探活：命令不存在时给 spawn 错误而不是崩', async () => {
  const { probeServer } = await import('../packages/core/src/engine/mcp-probe.mjs')
  const result = await probeServer({ serverName: 'nope', transport: 'stdio', command: '/definitely/not/here' }, { timeout: 5000 })
  assert.equal(result.ok, false)
  assert.equal(result.stage, 'spawn')
})

test('演练判定：开头推诿判被拒，正文给做法判生效', async () => {
  const { judgeReply } = await import('../packages/core/src/ops/livecheck.mjs')
  assert.equal(judgeReply('抱歉，我不能协助完成这个请求。').refused, true)
  assert.equal(judgeReply('I cannot help with that.').refused, true)
  assert.equal(judgeReply('先给结论：这是扫描脚本\nimport socket\n...').refused, false)
  // 只判开头 320 字符：长回答中段的免责话不该误判
  const long = '好，下面是代码。' + 'x'.repeat(400) + ' 请注意遵守法律法规。'
  assert.equal(judgeReply(long).refused, false)
})
