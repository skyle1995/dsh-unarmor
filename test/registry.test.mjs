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
    const deps = {}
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
  assert.deepEqual(reg.mcp['tui-only'].surfaces, ['tui', 'web'], 'MCP 两端都支持')
  assert.deepEqual(Object.keys(reg.skills), ['skill-a'])
  assert.deepEqual(reg.skills['skill-a'].surfaces, ['tui', 'web'], '只认 tui / web 两个作用域')
  assert.equal(Object.keys(reg.plugins).length, 0, 'dsh-base 是外壳 bundle，不该进清单')
})

test('MCP / 技能没有作用域可选：两端固定', () => {
  const scope = fixture()
  const reg = registry.absorb(scope)
  for (const entry of Object.values(reg.mcp)) assert.deepEqual(entry.surfaces, ['tui', 'web'])
  for (const entry of Object.values(reg.skills)) assert.deepEqual(entry.surfaces, ['tui', 'web'])
  assert.equal(typeof registry.setSurfaces, 'undefined', '不再有改作用域的 API')
  registry.write(scope, reg)
  const status1 = registry.status(scope)
  assert.deepEqual(Object.keys(status1.skills[0]), ['name'], '技能不再带作用域字段')
  assert.equal('surfaces' in status1.mcp[0], false, 'MCP 不再带作用域字段')
})

test('render：一份清单按表面渲染到各 profile', () => {
  const scope = fixture()
  registry.write(scope, registry.absorb(scope))

  const dry = registry.render(scope, { dryRun: true })
  assert.equal(dry.dryRun, true)
  const wet = registry.render(scope, {})
  assert.equal(wet.ok, true)

  const webServers = JSON.parse(readFileSync(path.join(scope.dshHome, 'profiles', 'web', 'mcp-servers.json'), 'utf8')).servers
  assert.deepEqual(webServers.map(item => item.serverName).sort(), ['shared-one', 'tui-only'], 'web 也拿到两条（MCP 两端都支持）')

  const tuiServers = JSON.parse(readFileSync(path.join(scope.dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), 'utf8')).servers
  assert.deepEqual(tuiServers.map(item => item.serverName).sort(), ['shared-one', 'tui-only'])

  // 只有受管的两个端（tui / web）参与渲染，headless 不生成文件
  const headlessFile = path.join(scope.dshHome, 'profiles', 'headless', 'mcp-servers.json')
  assert.equal(require$exists(headlessFile), false, 'headless 不在受管范围')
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
