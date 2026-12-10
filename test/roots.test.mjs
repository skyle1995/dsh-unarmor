import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeGlobalDsh, tmp } from './helpers.mjs'
import { discoverRoots, locateDsh, isAiScope, aiScopeOf } from '../packages/core/src/registry/roots.mjs'

test('discoverRoots 能从 fnm 布局里找到安装根并带上元数据', () => {
  const home = tmp()
  const pkgRoot = fakeGlobalDsh(home)
  const roots = discoverRoots({ home, env: {} })

  assert.equal(roots.length, 1)
  const root = roots[0]
  assert.equal(root.kind, 'npm-global')
  assert.equal(root.path, pkgRoot)
  assert.equal(root.dshVersion, '0.2.2-rc.5')
  assert.equal(root.id, 'npm-global:0.2.2-rc.5')
  assert.ok(root.aiScope, '应推导出作用域目录')
  assert.ok(isAiScope(root.aiScope))
  assert.deepEqual(root.surfaces, ['tui', 'web', 'headless'])
  assert.equal(root.editable, true)
})

test('同一个根重复出现只算一次（realpath 去重）', () => {
  const home = tmp()
  const pkgRoot = fakeGlobalDsh(home)
  const roots = discoverRoots({ home, env: {}, extra: [pkgRoot, pkgRoot] })
  assert.equal(roots.length, 1)
})

test('显式 DSH_BASE 优先，并且仍能推出包根', () => {
  const home = tmp()
  const pkgRoot = fakeGlobalDsh(home)
  const scope = aiScopeOf(pkgRoot)
  const roots = discoverRoots({ home, env: { DSH_BASE: scope } })
  assert.equal(roots.length, 1)
  assert.equal(roots[0].path, pkgRoot)
  assert.equal(roots[0].source, 'env')
})

test('locateDsh 兼容旧接口', () => {
  const home = tmp()
  fakeGlobalDsh(home)
  const found = locateDsh({ home, env: {} })
  assert.equal(found.ok, true)
  assert.equal(found.version, '0.2.2-rc.5')
})

test('没有安装时返回空列表而不是抛错', () => {
  const home = tmp()
  assert.deepEqual(discoverRoots({ home, env: {} }), [])
  assert.equal(locateDsh({ home, env: {} }).ok, false)
})
