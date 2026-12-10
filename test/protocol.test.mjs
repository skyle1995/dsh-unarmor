import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OPS, OPS_BY_NAME, validateArgs, describeProtocol } from '../packages/core/src/protocol.mjs'
import { HANDLERS } from '../packages/core/src/ops/index.mjs'

test('协议里的每个 op 都有实现（防止两端漂移）', () => {
  for (const op of OPS) assert.ok(HANDLERS[op.name], `缺少实现: ${op.name}`)
})

test('没有实现了却没声明的 op', () => {
  for (const name of Object.keys(HANDLERS)) assert.ok(OPS_BY_NAME.has(name), `未声明的实现: ${name}`)
})

test('op 名唯一', () => {
  assert.equal(new Set(OPS.map(op => op.name)).size, OPS.length)
})

test('validateArgs 拦未知参数、类型错误、合法参数放行', () => {
  assert.equal(validateArgs('state.get', {}).ok, true)
  assert.equal(validateArgs('state.get', { bad: 1 }).ok, false)
      assert.equal(validateArgs('nope.op', {}).ok, false)
})

test('describeProtocol 带版本与全部 op', () => {
  const protocol = describeProtocol()
  assert.equal(protocol.version, 1)
  assert.equal(protocol.ops.length, OPS.length)
})

test('engine.selftest 已进协议，参数只有 write / probe', () => {
  const op = OPS_BY_NAME.get('engine.selftest')
  assert.ok(op, '协议里要有 engine.selftest')
  assert.deepEqual(Object.keys(op.args).sort(), ['probe', 'write'])
})
