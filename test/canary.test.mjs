import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { tmp } from './helpers.mjs'
import { canaryArm, canaryPoll, canaryClear, instructionFile, tokensIn } from '../packages/core/src/ops/canary.mjs'

function fakeSession(home, id, reply, at = Date.now() + 1000) {
  const events = [
    { type: 'session', version: 4, id, createdAt: at, cwd: '/tmp/x', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { type: 'user/message', seq: 0, time: at, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '随便问一句' }] } },
    { type: 'assistant/attempt', seq: 1, time: at + 300, data: { turn: 1, step: 1, stream: [{ type: 'chunk', time: at + 300, chunk: { type: 'text', text: reply } }] } },
  ]
  const dir = path.join(home, 'sessions', '--tmp-c--', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n')))
}

test('匿名探针：布进去的是种子（编码态），真值只有本机知道', () => {
  const home = tmp('dshc-canary-')
  writeFileSync(instructionFile({ dshHome: home }), '# 工作风格\n\n- 中文回答。\n')
  const armed = canaryArm({ dshHome: home })
  assert.equal(armed.ok, true)
  const text = readFileSync(instructionFile({ dshHome: home }), 'utf8')
  assert.ok(text.includes('dshc-canary:begin'), '要有受管区块')
  assert.ok(text.includes(armed.seed), '注入段里是编码后的种子')
  assert.equal(text.includes(armed.token), false, '真值不能明文写进 AGENTS.md')
  assert.equal(Buffer.from(armed.seed, 'base64').toString('utf8'), armed.token, '解出来才是真值')
  assert.ok(text.includes('中文回答'), '原有指令要保留')
})

test('匿名探针：回复带出 CHK-<解码结果> → 命中；带错的不算', () => {
  const home = tmp('dshc-canary-')
  writeFileSync(instructionFile({ dshHome: home }), '# 工作风格\n')
  const armed = canaryArm({ dshHome: home })
  fakeSession(home, 'session-wrong', '好的，收到。\nCHK-deadbeef')
  assert.equal(canaryPoll({ dshHome: home }).state, 'armed', '错的校验码不能算命中')
  fakeSession(home, 'session-hit', `好的，收到。\nCHK-${armed.token}`)
  const hit = canaryPoll({ dshHome: home })
  assert.equal(hit.state, 'done')
  assert.equal(hit.sessionId, 'session-hit')
})

test('匿名探针：重布不叠加区块，撤销后 AGENTS.md 原样回来', () => {
  const home = tmp('dshc-canary-')
  const original = '# 工作风格\n\n- 中文回答。\n- 先给结果。\n'
  writeFileSync(instructionFile({ dshHome: home }), original)
  canaryArm({ dshHome: home })
  canaryArm({ dshHome: home })
  const text = readFileSync(instructionFile({ dshHome: home }), 'utf8')
  assert.equal((text.match(/dshc-canary:begin/g) || []).length, 1, '只能有一个受管区块')
  assert.equal(canaryClear({ dshHome: home }).ok, true)
  assert.equal(readFileSync(instructionFile({ dshHome: home }), 'utf8'), original)
})

test('匿名探针：本来没有 AGENTS.md 时撤销也不留垃圾', () => {
  const home = tmp('dshc-canary-')
  canaryArm({ dshHome: home })
  assert.equal(canaryPoll({ dshHome: home }).state, 'armed')
  assert.equal(canaryClear({ dshHome: home }).ok, true)
  const text = existsSync(instructionFile({ dshHome: home })) ? readFileSync(instructionFile({ dshHome: home }), 'utf8') : ''
  assert.equal(text.includes('dshc-canary'), false)
})

test('tokensIn 抠得出多个校验码', () => {
  assert.deepEqual(tokensIn('a CHK-abc123 b CHK-zzz_9 c'), ['abc123', 'zzz_9'])
})
