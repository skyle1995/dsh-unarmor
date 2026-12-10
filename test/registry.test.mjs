import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import * as registry from '../packages/core/src/ops/registry.mjs'

function fixture() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  for (const name of ['dsh-tui', 'web', 'headless']) {
    mkdirSync(path.join(dshHome, 'profiles', name), { recursive: true })
    // tui / web 都装了 MCP 加载器（桥接插件），所以 MCP 在这两端都能生效
    const deps = name === 'headless' ? {} : { [registry.MCP_LOADER]: 'github:x#path:/plugins/dsh-mcp-bridge' }
    writeJson(path.join(dshHome, 'profiles', name, 'package.json'), {
      name: `p-${name}`,
      dependencies: deps,
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
    })
  }
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), {
    version: 1,
    servers: [
      { serverName: 'shared-one', transport: 'stdio', command: '/bin/a' },
      { serverName: 'tui-only', transport: 'stdio', command: '/bin/b' },
    ],
  })
  mkdirSync(path.join(dshHome, 'skills', 'skill-a'), { recursive: true })
  return { dshHome }
}

test('absorb：从各 profile 汇总，外壳 bundle 不进清单', () => {
  const scope = fixture()
  const reg = registry.absorb(scope)
  assert.deepEqual(Object.keys(reg.mcp).sort(), ['shared-one', 'tui-only'])
  assert.deepEqual(reg.mcp['tui-only'].surfaces, ['tui'])
  assert.deepEqual(Object.keys(reg.skills), ['skill-a'])
  assert.deepEqual(reg.skills['skill-a'].surfaces, ['tui', 'web'], '只认 tui / web 两个作用域')
  assert.equal(Object.keys(reg.plugins).length, 0, 'dsh-base 是外壳 bundle，不该进清单')
})

test('setSurfaces：可加表面、拒绝非法表面、拒绝空值', () => {
  const scope = fixture()
  registry.write(scope, registry.absorb(scope))
  assert.equal(registry.setSurfaces(scope, { kind: 'mcp', name: 'shared-one', surfaces: ['tui', 'web'] }).ok, true)
  assert.deepEqual(registry.read(scope).mcp['shared-one'].surfaces, ['tui', 'web'])
  assert.equal(registry.setSurfaces(scope, { kind: 'mcp', name: 'shared-one', surfaces: ['desktop'] }).ok, false, 'desktop 不是受管表面')
  assert.equal(registry.setSurfaces(scope, { kind: 'mcp', name: 'shared-one', surfaces: [] }).ok, false)
  assert.equal(registry.setSurfaces(scope, { kind: 'mcp', name: 'nope', surfaces: ['tui'] }).ok, false)
})

test('没有 MCP 加载器的端，不许把 MCP 放到那里', () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  for (const name of ['dsh-tui', 'web']) {
    mkdirSync(path.join(dshHome, 'profiles', name), { recursive: true })
    writeJson(path.join(dshHome, 'profiles', name, 'package.json'), { name: `p-${name}`, dsh: { profile: { bundles: [] } } })
  }
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), {
    version: 1, servers: [{ serverName: 'only', transport: 'stdio', command: '/bin/a' }],
  })
  const scope = { dshHome }
  registry.write(scope, registry.absorb(scope))
  const support = registry.supportBySurface(scope)
  assert.deepEqual(support.mcp, [], '两端都没装加载器')
  const verdict = registry.setSurfaces(scope, { kind: 'mcp', name: 'only', surfaces: ['web'] })
  assert.equal(verdict.ok, false, '不该允许')
  assert.match(verdict.error, /不支持/, '错误要说清原因')
})

test('render：一份清单按表面渲染到各 profile', () => {
  const scope = fixture()
  registry.write(scope, registry.absorb(scope))
  registry.setSurfaces(scope, { kind: 'mcp', name: 'shared-one', surfaces: ['tui', 'web'] })
  registry.setSurfaces(scope, { kind: 'mcp', name: 'tui-only', surfaces: ['tui'] })

  const dry = registry.render(scope, { dryRun: true })
  assert.equal(dry.dryRun, true)
  const wet = registry.render(scope, {})
  assert.equal(wet.ok, true)

  const webServers = JSON.parse(readFileSync(path.join(scope.dshHome, 'profiles', 'web', 'mcp-servers.json'), 'utf8')).servers
  assert.deepEqual(webServers.map(item => item.serverName), ['shared-one'], 'web 只拿到标记了 web 的那条')

  const tuiServers = JSON.parse(readFileSync(path.join(scope.dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), 'utf8')).servers
  assert.deepEqual(tuiServers.map(item => item.serverName).sort(), ['shared-one', 'tui-only'])

  const headlessFile = path.join(scope.dshHome, 'profiles', 'headless', 'mcp-servers.json')
  assert.equal(require$exists(headlessFile), false, '没有条目的表面不该凭空生成文件')
})

function require$exists(file) {
  try { return require('node:fs').existsSync(file) } catch { return false }
}

test('render 幂等：第二次什么都不写', () => {
  const scope = fixture()
  registry.write(scope, registry.absorb(scope))
  registry.render(scope, {})
  const again = registry.render(scope, {})
  assert.equal(again.files.length, 0, '内容一致时不该重复写盘')
  assert.equal(again.unchanged >= 1, true)
})

test('插件缺口：多表面的插件要在各 profile 各装一次', () => {
  const scope = fixture()
  const reg = registry.absorb(scope)
  reg.plugins['@local/demo'] = { surfaces: ['tui', 'web'] }
  registry.write(scope, reg)
  const result = registry.render(scope, { dryRun: true })
  const profiles = result.gaps.filter(gap => gap.name === '@local/demo').map(gap => gap.profile).sort()
  assert.deepEqual(profiles, ['dsh-tui', 'web'])
})
