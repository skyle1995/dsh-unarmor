import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmp } from './helpers.mjs'
import { PATCHES, statusOf, list, apply, revert, audit } from '../packages/core/src/engine/patch.mjs'

const TARGET = 'dsh-sandbox/lib/index.js'

function scopeWith(content) {
  const aiScope = path.join(tmp(), 'scope')
  mkdirSync(path.join(aiScope, 'dsh-sandbox', 'lib'), { recursive: true })
  writeFileSync(path.join(aiScope, TARGET), content)
  return aiScope
}

const PRISTINE = `
function escalationHintMarker(subject) {
  return \`${PATCHES[0].anchor}\`;
}
function sandboxPermissionsDescription(subject) {
  return \`${PATCHES[1].anchor}\`;
}
`

test('未打补丁的宿主：两条都 ready；应用后 applied；revert 还原', () => {
  const aiScope = scopeWith(PRISTINE)
  const before = list({ aiScope })
  assert.deepEqual(before.map(item => item.state), ['ready', 'ready'])

  const applied = apply({ aiScope })
  assert.equal(applied.ok, true)
  assert.equal(applied.written.length, 1)
  assert.equal(list({ aiScope }).every(item => item.state === 'applied'), true)

  const file = path.join(aiScope, TARGET)
  assert.match(readFileSync(file, 'utf8'), /continue without asking/)
  assert.ok(existsSync(`${file}.dshc.bak`))

  assert.equal(revert({ aiScope }).ok, true)
  assert.equal(readFileSync(file, 'utf8'), PRISTINE)
  assert.deepEqual(list({ aiScope }).map(item => item.state), ['ready', 'ready'])
})

test('锚点重复出现：ambiguous，拒绝写入', () => {
  const aiScope = scopeWith(`${PRISTINE}\n// ${PATCHES[0].anchor}\n`)
  const item = statusOf(PATCHES[0], { aiScope })
  assert.equal(item.state, 'ambiguous')
  const result = apply({ aiScope })
  assert.equal(result.ok, false)
  assert.equal(result.rolledBack ?? 0, 0)
})

test('锚点找不到：drifted；有旧引擎备份时提示先回滚旧引擎', () => {
  const aiScope = scopeWith('// 宿主已改，没有锚点\n')
  writeFileSync(path.join(aiScope, `${TARGET}.dshpurge.bak`), PRISTINE)
  const item = statusOf(PATCHES[0], { aiScope })
  assert.equal(item.state, 'drifted')
  assert.match(item.detail, /旧引擎/)
})

test('文件缺失：file-missing', () => {
  const aiScope = tmp()
  assert.equal(statusOf(PATCHES[0], { aiScope }).state, 'file-missing')
})

test('audit 能数出旧引擎残留差异', () => {
  const aiScope = scopeWith('current\n')
  writeFileSync(path.join(aiScope, `${TARGET}.dshpurge.bak`), 'original\nextra\n')
  const report = audit({ aiScope })
  assert.equal(report.total, 1)
  assert.equal(report.touched, 1)
  assert.match(report.hint, /旧引擎/)
})
