import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmp, writeJson } from './helpers.mjs'

/** 每个用例用独立目录，通过 DSHC_CATALOG_DIR 指过去。 */
async function withCatalog(entries, run) {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const catalog = path.join(home, 'catalog')
  const skillsRoot = path.join(home, 'skills-src')
  mkdirSync(catalog, { recursive: true })
  mkdirSync(skillsRoot, { recursive: true })

  writeJson(path.join(catalog, 'mcp.json'), {
    version: 1,
    servers: [
      { name: 'alpha', category: 'data', transport: 'stdio', purpose: '测试用', creds: '无',
        config: { serverName: 'alpha', transport: 'stdio', command: '/bin/alpha' } },
      { name: 'beta', category: 'web', transport: 'streamable-http', purpose: '远端', creds: '需要 token',
        config: { serverName: 'beta', transport: 'streamable-http', url: 'https://b/mcp' } },
      { name: 'manual', category: 'web', transport: 'stdio', purpose: '需手工', creds: '需要 key', config: null },
    ],
  })
  // 技能源
  for (const name of ['skill-a', 'skill-b']) {
    mkdirSync(path.join(skillsRoot, name), { recursive: true })
    writeFileSync(path.join(skillsRoot, name, 'SKILL.md'), `---\nname: ${name}\ndescription: 说明 ${name}\n---\n`)
  }
  writeJson(path.join(catalog, 'skills.json'), {
    version: 1,
    skills: [
      { name: 'skill-a', dir: 'skill-a', path: path.join(skillsRoot, 'skill-a'), description: '说明 skill-a' },
      { name: 'skill-b', dir: 'skill-b', path: path.join(skillsRoot, 'skill-b'), description: '说明 skill-b' },
      { name: 'gone', dir: 'gone', path: path.join(skillsRoot, 'gone'), description: '源已删除' },
    ],
  })
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), {
    version: 1,
    servers: [{ serverName: 'beta', transport: 'streamable-http', url: 'https://b/mcp' }],
  })
  mkdirSync(path.join(dshHome, 'skills'), { recursive: true })
  process.env.DSHC_CATALOG_DIR = catalog
  try { await run({ home, dshHome, catalog, skillsRoot, profile: 'dsh-tui' }) }
  finally { delete process.env.DSHC_CATALOG_DIR }
}

test('catalog 读 MCP 目录：分类、可安装性、已装状态', async () => {
  await withCatalog({}, async ({ dshHome, profile }) => {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const result = catalog.listMcp({ dshHome, profile })
    assert.equal(result.ok, true)
    assert.equal(result.total, 3)
    assert.equal(result.installed, 1, 'beta 已装')
    assert.deepEqual(result.categories, ['data', 'web'])
    const manual = result.entries.find(entry => entry.name === 'manual')
    assert.equal(manual.installable, false)
  })
})

test('catalog 安装 MCP：写入配置；重复安装被拒；force 可覆盖', async () => {
  await withCatalog({}, async ({ dshHome, profile }) => {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const installed = catalog.installMcp({ dshHome, profile }, { name: 'alpha' })
    assert.equal(installed.ok, true)
    const servers = JSON.parse(readFileSync(path.join(dshHome, 'profiles', profile, 'mcp-servers.json'), 'utf8')).servers
    assert.ok(servers.some(server => server.serverName === 'alpha'))

    assert.equal(catalog.installMcp({ dshHome, profile }, { name: 'alpha' }).ok, false, '重复安装应被拒')
    assert.equal(catalog.installMcp({ dshHome, profile }, { name: 'alpha', force: true }).ok, true)
    assert.equal(catalog.installMcp({ dshHome, profile }, { name: 'manual' }).ok, false, '无模板不可装')
    assert.equal(catalog.installMcp({ dshHome, profile }, { name: 'nope' }).ok, false)
  })
})

test('catalog 技能目录：已装/未装/源缺失三态', async () => {
  await withCatalog({}, async ({ dshHome }) => {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const result = catalog.listSkills({ dshHome })
    assert.equal(result.total, 3)
    assert.equal(result.installed, 0)
    const gone = result.entries.find(entry => entry.name === 'gone')
    assert.equal(gone.sourceExists, false)
  })
})

test('catalog 安装技能：链接进共享目录后可见', async () => {
  await withCatalog({}, async ({ dshHome }) => {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const skills = await import('../packages/core/src/ops/skills.mjs')
    assert.equal(catalog.installSkill({ dshHome }, { name: 'skill-a' }).ok, true)
    assert.ok(existsSync(path.join(dshHome, 'skills', 'skill-a')))
    assert.equal(skills.list({ dshHome }).length, 1)
    assert.equal(catalog.installSkill({ dshHome }, { name: 'gone' }).ok, false, '源缺失要报错')
  })
})
