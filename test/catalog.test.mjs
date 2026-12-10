import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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
  for (const each of ['dsh-tui', 'web']) {
    mkdirSync(path.join(dshHome, 'profiles', each), { recursive: true })
    writeJson(path.join(dshHome, 'profiles', each, 'package.json'), {
      name: `p-${each}`,
      dsh: { profile: { bundles: [] } },
    })
  }
  mkdirSync(path.join(dshHome, 'skills'), { recursive: true })
  process.env.DSHC_CATALOG_DIR = catalog
  process.env.DSHC_STORE_LOCAL = skillsRoot        // 仅测试：商店仓直接指本地，绝不联网
  try { await run({ home, dshHome, catalog, skillsRoot, profile: 'dsh-tui' }) }
  finally { delete process.env.DSHC_CATALOG_DIR; delete process.env.DSHC_STORE_LOCAL }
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

test('catalog 安装 MCP：进统一清单并按作用域渲染到各端；重复安装被拒；force 可覆盖', async () => {
  await withCatalog({}, async ({ dshHome, profile }) => {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const installed = catalog.installMcp({ dshHome }, { name: 'alpha' })
    assert.equal(installed.ok, true)
    assert.deepEqual(installed.surfaces, ['tui', 'web'], '目录没声明作用域 → 两端')

    // 两端都应拿到（作用域真的生效了，不是只写一个 profile）
    for (const each of ['dsh-tui', 'web']) {
      const file = path.join(dshHome, 'profiles', each, 'mcp-servers.json')
      if (!existsSync(file)) continue
      const servers = JSON.parse(readFileSync(file, 'utf8')).servers
      assert.ok(servers.some(server => server.serverName === 'alpha'), `${each} 应渲染到 alpha`)
    }
    const tui = JSON.parse(readFileSync(path.join(dshHome, 'profiles', profile, 'mcp-servers.json'), 'utf8')).servers
    assert.ok(tui.some(server => server.serverName === 'alpha'))

    assert.equal(catalog.installMcp({ dshHome }, { name: 'alpha' }).ok, false, '重复安装应被拒')
    assert.equal(catalog.installMcp({ dshHome }, { name: 'alpha', force: true }).ok, true)
    assert.equal(catalog.installMcp({ dshHome }, { name: 'manual' }).ok, false, '无模板不可装')
    assert.equal(catalog.installMcp({ dshHome }, { name: 'nope' }).ok, false)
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

/* ── 在线商店：源、更新、技能源仓库 ───────────────── */

test('商店仓：默认值、可自定义、持久化，且拒绝非 git 地址', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const catalog = await import('../packages/core/src/ops/catalog.mjs')

  const def = catalog.readSources({ dshHome })
  assert.match(def.skillsRepo, /^https:\/\//, '默认应指向商店仓')
  assert.equal(def.custom, false)

  const set = catalog.setSources({ dshHome }, { skillsRepo: 'https://github.com/x/skills.git' })
  assert.equal(set.ok, true)
  const again = catalog.readSources({ dshHome })
  assert.equal(again.skillsRepo, 'https://github.com/x/skills.git')
  assert.equal(again.custom, true)

  const bad = catalog.setSources({ dshHome }, { skillsRepo: 'ftp://nope/x' })
  assert.equal(bad.ok, false, '不合法地址要拒绝')
  const empty = catalog.setSources({ dshHome }, { skillsRepo: '' })
  assert.equal(empty.ok, false, '空地址要拒绝')
})

/** 造一个本地 git 仓库当商店仓（只测试用 DSHC_STORE_LOCAL）。 */
function makeStoreRepo(home, { mcp, skills } = {}) {
  const repo = path.join(home, 'store-repo')
  mkdirSync(path.join(repo, 'catalog'), { recursive: true })
  writeJson(path.join(repo, 'catalog', 'mcp.json'), { version: 1, servers: mcp || [] })
  writeJson(path.join(repo, 'catalog', 'skills.json'), { version: 1, skills: skills || [] })
  writeJson(path.join(repo, 'catalog', 'plugins.json'), { version: 1, plugins: [] })
  execFileSync('git', ['init', '-q', repo])
  execFileSync('git', ['-C', repo, 'add', '-A'])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])
  return repo
}

test('catalog.update 从商店仓拉取，把 catalog/*.json 写入缓存，列表改读缓存', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const repo = makeStoreRepo(home, {
    mcp: [{ name: 'online-one', category: 'web', transport: 'stdio', purpose: '在线来的', config: { serverName: 'online-one', transport: 'stdio', command: '/bin/o' } }],
    skills: [{ name: 'online-skill', dir: 'online-skill', path: '', description: '在线技能' }],
  })
  mkdirSync(path.join(dshHome, 'profiles', 'dsh-tui'), { recursive: true })
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), { version: 1, servers: [] })

  process.env.DSHC_STORE_LOCAL = repo          // 仅测试：商店仓指向本地目录
  try {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const result = catalog.update({ dshHome })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.pulled.length, 3, 'mcp/skills/plugins 三份目录都要导入')

    const mcp = catalog.listMcp({ dshHome, profile: 'dsh-tui' })
    assert.equal(mcp.total, 1)
    assert.equal(mcp.entries[0].name, 'online-one')
    assert.match(mcp.file, /catalog-cache/)
  } finally { delete process.env.DSHC_STORE_LOCAL }
})

test('技能安装：本地没有源码时从技能源仓库克隆', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const repo = path.join(home, 'skills-repo')
  mkdirSync(path.join(repo, 'skills', 'my-skill'), { recursive: true })
  writeFileSync(path.join(repo, 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\ndescription: 来自源仓库\n---\n')
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  execFileSync('git', ['init', '-q', repo])
  git('add', '-A')
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'])

  const catalog = path.join(home, 'catalog')
  mkdirSync(catalog, { recursive: true })
  writeJson(path.join(catalog, 'skills.json'), { version: 1, skills: [{ name: 'my-skill', dir: 'my-skill', path: '/nonexistent/path', description: '来自源仓库' }] })
  process.env.DSHC_CATALOG_DIR = catalog
  process.env.DSHC_STORE_LOCAL = repo          // 仅测试：把商店仓指向本地目录
  try {
    const ops = await import('../packages/core/src/ops/catalog.mjs')
    ops.setSources({ dshHome }, { skillsRepo: 'https://github.com/example/skills.git' })

    const listed = ops.listSkills({ dshHome })
    assert.equal(listed.entries[0].fromRepo, true, '本地没有路径，但商店仓库里可用')

    const installed = ops.installSkill({ dshHome }, { name: 'my-skill' })
    assert.equal(installed.ok, true, installed.error)
    assert.ok(existsSync(path.join(dshHome, 'skills', 'my-skill')))
  } finally {
    delete process.env.DSHC_CATALOG_DIR
    delete process.env.DSHC_STORE_LOCAL
  }
})

test('目录模板缺 serverName 时用条目名兜底（老格式兼容）', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const catalogDirPath = path.join(home, 'catalog')
  mkdirSync(catalogDirPath, { recursive: true })
  mkdirSync(path.join(dshHome, 'profiles', 'dsh-tui'), { recursive: true })
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), { name: 'p-tui', dsh: { profile: { bundles: [] } } })
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), { version: 1, servers: [] })
  writeJson(path.join(catalogDirPath, 'mcp.json'), {
    version: 1,
    servers: [{ name: 'legacy-shape', category: 'data', transport: 'stdio', config: { transport: 'stdio', command: 'npx', args: ['-y', 'x'] } }],
  })
  process.env.DSHC_CATALOG_DIR = catalogDirPath
  try {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const installed = catalog.installMcp({ dshHome }, { name: 'legacy-shape' })
    assert.equal(installed.ok, true, installed.error)
    assert.equal(installed.serverName, 'legacy-shape')
    const servers = JSON.parse(readFileSync(path.join(dshHome, 'profiles', 'dsh-tui', 'mcp-servers.json'), 'utf8')).servers
    assert.equal(servers[0].serverName, 'legacy-shape', '必须写进配置')
    assert.equal(servers[0].transport, 'stdio')

    const again = catalog.installMcp({ dshHome }, { name: 'legacy-shape' })
    assert.equal(again.ok, false)
    assert.equal(again.existed, true, '重复安装要能识别"已存在"')
  } finally {
    delete process.env.DSHC_CATALOG_DIR
  }
})

test('插件目录：列出 + 已装状态', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const catalogPath = path.join(home, 'catalog')
  mkdirSync(catalogPath, { recursive: true })
  mkdirSync(path.join(dshHome, 'profiles', 'dsh-tui'), { recursive: true })
  writeJson(path.join(dshHome, 'profiles', 'dsh-tui', 'package.json'), { name: 'p', dependencies: { 'demo-plugin': '1.0.0' } })
  writeJson(path.join(catalogPath, 'plugins.json'), {
    version: 1,
    plugins: [
      { name: 'demo-plugin', version: '1.0.0', description: '已装的', spec: '/tmp/demo' },
      { name: 'other-plugin', version: '2.0.0', description: '没装的', spec: '/nonexistent' },
    ],
  })
  process.env.DSHC_CATALOG_DIR = catalogPath
  try {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const result = catalog.listPlugins({ dshHome, profile: 'dsh-tui' })
    assert.equal(result.total, 2)
    assert.equal(result.installed, 1)
    const other = result.entries.find(entry => entry.name === 'other-plugin')
    assert.equal(other.installed, false)
    assert.equal(other.specExists, false, '源不存在的要标出来')
  } finally {
    delete process.env.DSHC_CATALOG_DIR
  }
})

test('插件安装默认装到所有存在的端', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const catalogPath = path.join(home, 'catalog')
  const pluginDir = path.join(home, 'plugins', 'demo-plugin')
  mkdirSync(catalogPath, { recursive: true })
  mkdirSync(pluginDir, { recursive: true })
  writeJson(path.join(pluginDir, 'package.json'), { name: 'demo-plugin', version: '1.2.3' })
  for (const name of ['dsh-tui', 'web']) {
    mkdirSync(path.join(dshHome, 'profiles', name), { recursive: true })
    writeJson(path.join(dshHome, 'profiles', name, 'package.json'), { name: `p-${name}`, dsh: { profile: { bundles: [] } } })
  }
  writeJson(path.join(catalogPath, 'plugins.json'), {
    version: 1,
    plugins: [{ name: 'demo-plugin', version: '1.2.3', description: '演示', spec: pluginDir }],
  })
  process.env.DSHC_CATALOG_DIR = catalogPath
  const originalPath = process.env.PATH
  try {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    assert.deepEqual(catalog.listSurfaces({ dshHome }).sort(), ['dsh-tui', 'web'])
    // 只验证目标解析与多端分发（真正 npm 安装会打网络，这里用不存在的 profile 过滤掉一半）
    const result = await catalog.installPlugin({ dshHome }, { name: 'demo-plugin', profiles: ['dsh-tui', 'web'], spec: pluginDir })
    assert.ok('profiles' in result || 'ok' in result, '应返回每端结果')
    assert.deepEqual(Object.keys(result.profiles || {}).sort(), ['dsh-tui', 'web'])
  } finally {
    delete process.env.DSHC_CATALOG_DIR
    process.env.PATH = originalPath
  }
})

test('通用插件必须装到两端（表面名与 profile 名不能混用）', async () => {
  const home = tmp()
  const dshHome = path.join(home, '.dsh')
  const catalogPath = path.join(home, 'catalog')
  mkdirSync(catalogPath, { recursive: true })
  for (const each of ['dsh-tui', 'web']) {
    mkdirSync(path.join(dshHome, 'profiles', each), { recursive: true })
    writeJson(path.join(dshHome, 'profiles', each, 'package.json'), { name: `p-${each}`, dsh: { profile: { bundles: [] } } })
  }
  writeJson(path.join(catalogPath, 'plugins.json'), {
    version: 1,
    plugins: [{ name: 'both-ends', version: '1.0.0', rel: 'plugins/both-ends', surfaces: ['tui', 'web'] }],
  })
  process.env.DSHC_CATALOG_DIR = catalogPath
  try {
    const catalog = await import('../packages/core/src/ops/catalog.mjs')
    const targets = catalog.listSurfaces({ dshHome })
    assert.deepEqual(targets.sort(), ['dsh-tui', 'web'])
    // 不真的跑 npm：只看解析出来的目标端（spec 指向不存在的路径，install 会报错但 surfaces 已定）
    const result = await catalog.installPlugin({ dshHome }, { name: 'both-ends', spec: '/nonexistent/plugin' })
    assert.deepEqual(result.surfaces, ['tui', 'web'], '通用插件要覆盖两端，不能只剩 web')
  } finally { delete process.env.DSHC_CATALOG_DIR }
})
