import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, symlinkSync, readdirSync, existsSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'
import * as skills from '../packages/core/src/ops/skills.mjs'
import * as plugins from '../packages/core/src/ops/plugins.mjs'

function fixture() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(dshHome, 'skills'), { recursive: true })
  return { home, dshHome }
}

test('技能：安装（链接）→ 列表 → 归档 → 恢复 → 删除', () => {
  const { home, dshHome } = fixture()
  const src = path.join(home, 'my-skill')
  mkdirSync(src, { recursive: true })
  writeFileSync(path.join(src, 'SKILL.md'), '# hi\n')

  const installed = skills.install({ dshHome }, { path: src })
  assert.equal(installed.ok, true)
  assert.equal(installed.mode, 'link')

  const rows = skills.list({ dshHome })
  assert.deepEqual(rows.map(row => row.name), ['my-skill'])
  assert.equal(rows[0].kind, 'link')
  assert.equal(rows[0].broken, false)

  assert.equal(skills.archive({ dshHome }, { name: 'my-skill' }).ok, true)
  assert.equal(skills.list({ dshHome }).length, 0)
  assert.equal(skills.listArchive({ dshHome }).length, 1)

  assert.equal(skills.restore({ dshHome }, { name: 'my-skill' }).ok, true)
  assert.equal(skills.list({ dshHome }).length, 1)

  assert.equal(skills.remove({ dshHome }, { name: 'my-skill', hard: true }).ok, true)
  assert.equal(skills.list({ dshHome }).length, 0)
})

test('技能：重复安装被拒绝；断链能被 doctor 发现', () => {
  const { home, dshHome } = fixture()
  const src = path.join(home, 'dup')
  mkdirSync(src, { recursive: true })
  assert.equal(skills.install({ dshHome }, { path: src, name: 'dup' }).ok, true)
  assert.equal(skills.install({ dshHome }, { path: src, name: 'dup' }).ok, false)

  symlinkSync(path.join(home, 'gone'), path.join(dshHome, 'skills', 'broken'))
  const report = skills.doctor({ dshHome })
  assert.equal(report.broken.length, 1)
  assert.equal(report.broken[0].name, 'broken')
})

test('插件三查：缺依赖报出来、bundle patch 缺失报出来', () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const profileDir = path.join(dshHome, 'profiles', 'dsh-tui')
  writeJson(path.join(profileDir, 'package.json'), {
    name: 'p',
    dependencies: { '@local/ok': '1.0.0', '@local/missing': '1.0.0' },
    dsh: { profile: { bundles: [] } },
  })
  // 一个装好的插件（带 bundle patch）
  writeJson(path.join(profileDir, 'node_modules', '@local', 'ok', 'package.json'), {
    name: '@local/ok', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } },
  })
  writeFileSync(path.join(profileDir, 'node_modules', '@local', 'ok', 'cordis.patch.yml'), '- insert:\n    - id: ok-row\n      name: x\n')

  const result = plugins.verify({ dshHome, profile: 'dsh-tui' })
  assert.equal(result.total, 2)
  assert.equal(result.problems.length, 1)
  assert.equal(result.problems[0].name, '@local/missing')
  const ok = result.rows.find(row => row.name === '@local/ok')
  assert.equal(ok.installed, true)
  assert.equal(ok.bundlePatchExists, true)
})
