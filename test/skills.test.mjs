import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs'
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

test('listAll 按名称排序：停用不会让行跑去最后', () => {
  const { dshHome } = fixture()
  // 停用一个在字母序中间偏前的技能
  skills.archive({ dshHome }, { name: 'no-front' })
  const rows = skills.listAll({ dshHome })
  const names = rows.map(row => row.name)
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)), '必须按名称有序')
  const index = names.indexOf('no-front')
  assert.ok(index > 0, '被停用的技能仍在原位，不在末尾')
  assert.equal(rows[index].enabled, false)
  assert.equal(rows[index].kind, 'archived')
})

test('listAll 同时返回启用与停用，且都带说明', () => {
  const { dshHome } = fixture()
  skills.archive({ dshHome }, { name: 'with-front' })
  const rows = skills.listAll({ dshHome })
  const disabled = rows.find(row => row.name === 'with-front')
  const enabled = rows.find(row => row.name === 'no-front')
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.description, '这是带 front-matter 的说明')
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.description, '这一段就是说明。')
})

test('skills.read / write：读正文、写回并备份', () => {
  const { dshHome } = fixture()
  const read = skills.read({ dshHome }, { name: 'with-front' })
  assert.equal(read.ok, true)
  assert.match(read.content, /这是带 front-matter 的说明/)
  assert.equal(read.archived, false)

  const written = skills.write({ dshHome }, { name: 'with-front', content: '---\nname: with-front\ndescription: 改过的说明\n---\n' })
  assert.equal(written.ok, true)
  assert.equal(written.description, '改过的说明')
  assert.ok(written.backup.includes('.bak-dshc-'), '写入前要备份')

  const after = skills.read({ dshHome }, { name: 'with-front' })
  assert.match(after.content, /改过的说明/)
})

test('skills.read：链接技能写到源目录', () => {
  const home = tmp()
  const source = path.join(home, 'src-skill')
  mkdirSync(source, { recursive: true })
  writeFileSync(path.join(source, 'SKILL.md'), '---\nname: linked\ndescription: 原始\n---\n')
  const dshHome = path.join(home, '.dsh')
  mkdirSync(path.join(dshHome, 'skills'), { recursive: true })
  symlinkSync(source, path.join(dshHome, 'skills', 'linked'))

  const result = skills.write({ dshHome }, { name: 'linked', content: '---\nname: linked\ndescription: 改过\n---\n' })
  assert.equal(result.ok, true)
  assert.equal(readFileSync(path.join(source, 'SKILL.md'), 'utf8').includes('改过'), true, '应写穿到源目录')
})

test('skills.read：没有 SKILL.md 的技能报错', () => {
  const { dshHome } = fixture()
  const result = skills.read({ dshHome }, { name: 'empty-skill' })
  assert.equal(result.ok, false)
  assert.match(result.error, /SKILL\.md/)
})

test('技能调用开关：写到 SKILL.md front-matter，模型可用/仅手动来回切', async () => {
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const dir = path.join(dshHome, 'skills', 'demo')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: demo\ndescription: 演示\n---\n\n正文\n')

  const before = skills.list({ dshHome }).find(row => row.name === 'demo')
  assert.equal(before.modelInvocable, true, '默认模型可用')

  const off = skills.setInvocation({ dshHome }, { name: 'demo', modelInvocable: false })
  assert.equal(off.ok, true, off.error)
  const text = readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
  assert.match(text, /disable-model-invocation: true/, '要落到 front-matter')
  assert.match(text, /正文/, '正文不能丢')
  assert.equal(skills.list({ dshHome }).find(row => row.name === 'demo').modelInvocable, false)

  const on = skills.setInvocation({ dshHome }, { name: 'demo', modelInvocable: true })
  assert.equal(on.ok, true)
  assert.equal(skills.list({ dshHome }).find(row => row.name === 'demo').modelInvocable, true)
  assert.match(readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), /disable-model-invocation: false/)
})

test('技能调用开关：没有 front-matter 时补一段，user-invocable 也能关', async () => {
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const dir = path.join(dshHome, 'skills', 'plain')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), '# 只有正文\n\n内容\n')

  const result = skills.setInvocation({ dshHome }, { name: 'plain', modelInvocable: false, userInvocable: false })
  assert.equal(result.ok, true, result.error)
  const text = readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
  assert.ok(text.startsWith('---\n'), '要补出 front-matter')
  assert.match(text, /disable-model-invocation: true/)
  assert.match(text, /user-invocable: false/)
  assert.match(text, /# 只有正文/, '正文保留')
})
