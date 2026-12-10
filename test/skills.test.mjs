import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmp } from './helpers.mjs'
import * as skills from '../packages/core/src/ops/skills.mjs'

function fixture() {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const dir = path.join(dshHome, 'skills')
  mkdirSync(dir, { recursive: true })

  // 1) 标准 front-matter
  mkdirSync(path.join(dir, 'with-front'))
  writeFileSync(path.join(dir, 'with-front', 'SKILL.md'), '---\nname: with-front\ndescription: 这是带 front-matter 的说明\n---\n# 标题\n正文\n')

  // 2) 没有 front-matter：取第一段正文
  mkdirSync(path.join(dir, 'no-front'))
  writeFileSync(path.join(dir, 'no-front', 'SKILL.md'), '# 标题\n\n这一段就是说明。\n\n第二段。\n')

  // 3) 没有任何清单
  mkdirSync(path.join(dir, 'empty-skill'))

  // 4) 断链
  symlinkSync('/nonexistent/path', path.join(dir, 'broken-link'))
  return { dshHome, dir }
}

test('skills.list 读出 SKILL.md 的说明（front-matter 优先，其次首段）', () => {
  const { dshHome } = fixture()
  const rows = skills.list({ dshHome })
  const byName = Object.fromEntries(rows.map(row => [row.name, row]))

  assert.equal(byName['with-front'].description, '这是带 front-matter 的说明')
  assert.equal(byName['with-front'].manifest, 'SKILL.md')
  assert.equal(byName['no-front'].description, '这一段就是说明。')
  assert.equal(byName['empty-skill'].description, '')
  assert.equal(byName['broken-link'].broken, true)
  assert.equal(byName['broken-link'].description, '')
})

test('skills.list 链接技能也能读到说明', () => {
  const home = tmp()
  const source = path.join(home, 'source-skill')
  mkdirSync(source, { recursive: true })
  writeFileSync(path.join(source, 'SKILL.md'), '---\nname: linked\ndescription: 链接进来的技能\n---\n')
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(dshHome, 'skills'), { recursive: true })
  symlinkSync(source, path.join(dshHome, 'skills', 'linked'))

  const row = skills.list({ dshHome }).find(item => item.name === 'linked')
  assert.equal(row.kind, 'link')
  assert.equal(row.broken, false)
  assert.equal(row.description, '链接进来的技能')
})

test('归档列表也带说明', () => {
  const { dshHome } = fixture()
  assert.equal(skills.archive({ dshHome }, { name: 'with-front' }).ok, true)
  const archived = skills.listArchive({ dshHome })
  assert.equal(archived.length, 1)
  assert.equal(archived[0].name, 'with-front')
  assert.equal(archived[0].description, '这是带 front-matter 的说明')
})

test('说明过长时由面板截断（后端保留完整文本）', () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(dshHome, 'skills', 'long'), { recursive: true })
  const long = 'A'.repeat(600)
  writeFileSync(path.join(dshHome, 'skills', 'long', 'SKILL.md'), `---\ndescription: ${long}\n---\n`)
  const row = skills.list({ dshHome })[0]
  assert.equal(row.description.length, 600)
})
