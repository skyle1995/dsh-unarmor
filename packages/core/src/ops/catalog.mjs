/**
 * 仓库（目录）：MCP 目录与技能目录，支持一键安装。
 *
 * 目录文件由 scripts/build-catalog.mjs 生成，放在仓库 catalog/ 下；
 * 可用 DSHC_CATALOG_DIR 指向别处（例如从远端同步下来的目录）。
 */
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import * as mcpOps from './mcp.mjs'
import * as skillsOps from './skills.mjs'
import * as pluginsOps from './plugins.mjs'
import * as registryOps from './registry.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..')

export function bundledDir() {
  return process.env.DSHC_CATALOG_DIR || path.join(REPO_ROOT, 'catalog')
}

/** 在线商店缓存目录（catalog.update 下载到这里，优先于内置目录）。 */
export function cacheDir({ dshHome } = {}) {
  return path.join(dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh'), 'dshc', 'catalog-cache')
}

/** 实际生效的目录：缓存优先，其次内置。 */
/** 本机存在的端（dsh-tui / web）。 */
export function listSurfaces({ dshHome } = {}) {
  const home = dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return ['dsh-tui', 'web'].filter(name => existsSync(path.join(home, 'profiles', name, 'package.json')))
}

export function catalogDir({ dshHome } = {}) {
  const cache = cacheDir({ dshHome })
  if (existsSync(path.join(cache, 'mcp.json')) || existsSync(path.join(cache, 'skills.json'))) return cache
  return bundledDir()
}

/** 商店仓（唯一数据源）：目录 catalog/*.json、插件 plugins/*、技能 skills/* 都在里面。 */
export const DEFAULT_STORE_REPO = 'https://github.com/skyle1995/dshc-store.git'

/** 插件安装规格：GitHub 仓库内的子目录（pnpm/npm 原生支持），不含任何本机路径。 */
export const STORE_GH_SPEC = 'github:skyle1995/dshc-store'

export function sourcesFile({ dshHome }) {
  return path.join(dshHome || path.join(process.env.HOME || '', '.dsh'), 'dshc', 'catalog-sources.json')
}

/** 读商店仓配置。用 git 地址，不用 raw URL —— store 仓私有，raw 要鉴权，git 走凭据助手。 */
export function readSources({ dshHome } = {}) {
  const file = sourcesFile({ dshHome })
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const repo = String(parsed?.skillsRepo || '').trim() || DEFAULT_STORE_REPO
    return { skillsRepo: repo, file, custom: Boolean(String(parsed?.skillsRepo || '').trim()) }
  } catch { /* 用默认值 */ }
  return { skillsRepo: DEFAULT_STORE_REPO, file, custom: false }
}

export function setSources({ dshHome }, { skillsRepo } = {}) {
  const current = readSources({ dshHome })
  const repo = skillsRepo === undefined ? current.skillsRepo : String(skillsRepo || '').trim()
  if (!repo) return { ok: false, error: '商店仓地址不能为空' }
  if (!/^[\w.-]+@|^https?:\/\/|^git@|^ssh:\/\//.test(repo) && !existsSync(repo)) {
    return { ok: false, error: `商店仓地址不合法：${repo}（用 https://… 或 git@… 的 git 地址）` }
  }
  const file = sourcesFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ skillsRepo: repo }, null, 2)}\n`, 'utf8')
  return { ok: true, skillsRepo: repo, file }
}

/** 技能源仓库的本地克隆目录（懒加载）。 */
export function skillsRepoDir({ dshHome }) {
  const home = dshHome || process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'dshc', 'store', 'store')      // 固定路径：克隆一次，长期复用
}

/** 技能源根目录：本地源直接用，远端用克隆目录。 */
export function skillsRepoRoot({ dshHome }) {
  const override = process.env.DSHC_STORE_LOCAL           // 仅测试/离线：显式指向本地目标
  if (override && existsSync(override)) return override
  const { skillsRepo } = readSources({ dshHome })
  if (!skillsRepo) return ''
  return skillsRepoDir({ dshHome })                       // 一律用 git 克隆目录
}

/** 确保技能源仓库已在本地（clone 或 pull）。 */
export function syncSkillsRepo({ dshHome }, { repo } = {}) {
  const override = process.env.DSHC_STORE_LOCAL
  if (override && existsSync(override)) {
    return { ok: true, repo: repo || override, dir: override, updated: true, local: true, importedCatalog: importCatalogFrom({ dshHome, dir: override }) }
  }
  const url = String(repo || readSources({ dshHome }).skillsRepo || '').trim()
  if (!url) return { ok: false, error: '没有配置技能源仓库（面板「技能仓库」页或 dshc catalog source --repo <git 地址>）' }
  const dir = skillsRepoDir({ dshHome })
  const run = args => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 })
  try {
    const remote = url      // 认证交 git 凭据助手，token 不落盘
    let updated = true
    if (existsSync(path.join(dir, '.git'))) {
      run(['-C', dir, 'remote', 'set-url', 'origin', remote])
      run(['-C', dir, 'fetch', '--depth', '1', 'origin'])
      run(['-C', dir, 'reset', '--hard', 'origin/HEAD'])
    } else {
      mkdirSync(path.dirname(dir), { recursive: true })
      run(['clone', '--depth', '1', remote, dir])
      updated = false
    }
    // 商店仓库自带 catalog/ 时，顺手把目录也导入缓存（一次同步齐活）
    const imported = []
    const cache = cacheDir({ dshHome })
    for (const name of ['mcp.json', 'skills.json', 'plugins.json']) {
      const from = path.join(dir, 'catalog', name)
      if (!existsSync(from)) continue
      mkdirSync(cache, { recursive: true })
      writeFileSync(path.join(cache, name), readFileSync(from, 'utf8'), 'utf8')
      imported.push(name)
    }
    return { ok: true, repo: url, dir, updated, importedCatalog: imported }
  } catch (error) {
    return { ok: false, repo: url, dir, error: String(error?.stderr || error?.message || error).split('\n')[0].slice(0, 200) }
  }
}

/** 读 JSON 文件，失败返回 null（目录缺失/损坏都当不可用处理）。 */
function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

/**
 * 更新目录：从商店仓 git 拉取，然后把 catalog/*.json 导入缓存。
 * 不用 raw URL —— store 仓是私有的，raw 需鉴权；git 走凭据助手更稳。
 */
export function update({ dshHome }) {
  const synced = syncSkillsRepo({ dshHome })
  if (!synced.ok) return { ok: false, error: `商店仓同步失败：${synced.error}`, dir: synced.dir }
  const dir = synced.dir
  const pulled = (synced.importedCatalog || []).map(name => ({ name, source: path.join(dir, 'catalog', name) }))
  return {
    ok: true,
    dir,
    repo: synced.repo,
    updated: synced.updated,
    pulled,
    errors: [],
    updatedAt: new Date().toISOString(),
  }
}

/** MCP 目录 + 已装状态。 */
export function listMcp({ dshHome, profile }) {
  const file = path.join(catalogDir({ dshHome }), 'mcp.json')
  const data = readJsonFile(file)
  if (!data) return { ok: false, error: `目录文件不存在或损坏：${file}`, file, total: 0, entries: [] }
  const installed = new Set(mcpOps.readConfig({ dshHome, profile }).servers.map(server => server.serverName))
  const entries = (data.servers || []).map(server => ({
    name: server.name,
    category: server.category || 'other',
    transport: server.transport || 'stdio',
    purpose: server.purpose || '',
    deps: server.deps || '',
    creds: server.creds || '',
    installable: Boolean(server.config),
    installed: installed.has(server.name),
  }))
  const categories = [...new Set(entries.map(entry => entry.category))].sort()
  return { ok: true, file, total: entries.length, installed: entries.filter(entry => entry.installed).length, categories, entries }
}

/** 从目录安装一个 MCP（用目录里的 config 模板）。 */
/**
 * 从商店目录安装一条 MCP。
 * 走统一清单（唯一来源）：登记 → 按作用域渲染到各端，不再只写某一个 profile。
 * @param {{ dshHome: string }} ctx
 * @param {{ name: string, force?: boolean }} options
 */
export function installMcp({ dshHome }, { name, force = false } = {}) {
  const data = readJsonFile(path.join(catalogDir({ dshHome }), 'mcp.json'))
  if (!data) return { ok: false, error: '目录文件不可用' }
  const entry = (data.servers || []).find(server => server.name === name)
  if (!entry) return { ok: false, error: `目录里没有 ${name}` }
  if (!entry.config) return { ok: false, error: `${name} 没有可安装的 config 模板（需要手工配置凭据）` }

  // 目录模板可能来自旧格式（缺 serverName），用条目名兜底
  const server = { ...entry.config }
  server.serverName = server.serverName || entry.name
  server.transport = server.transport || entry.transport || 'stdio'
  const exists = Boolean(registryOps.getMcp({ dshHome }, { name: server.serverName }))
  if (exists && !force) return { ok: false, error: `${server.serverName} 已存在（勾选覆盖或先删掉）`, existed: true }

  const saved = registryOps.upsertMcp({ dshHome }, { name: server.serverName, config: server })
  if (!saved.ok) return saved
  const rendered = registryOps.render({ dshHome }, {})
  return {
    ok: true,
    serverName: server.serverName,
    surfaces: saved.surfaces,
    rendered: (rendered.files || []).map(item => ({ profile: item.profile, count: item.count })),
  }
}

/** 技能目录 + 已装状态。 */
export function listSkills({ dshHome }) {
  const file = path.join(catalogDir({ dshHome }), 'skills.json')
  const data = readJsonFile(file)
  if (!data) return { ok: false, error: `目录文件不存在或损坏：${file}`, file, total: 0, entries: [] }
  const have = new Set(skillsOps.list({ dshHome }).map(skill => skill.name))
  const { skillsRepo } = readSources({ dshHome })
  const repoDir = skillsRepoRoot({ dshHome })
  const entries = (data.skills || []).map(skill => {
    const localOk = skill.path ? existsSync(skill.path) : false
    const repoOk = repoDir && skill.dir ? existsSync(path.join(repoDir, 'skills', skill.dir)) : false
    return {
      name: skill.name,
      dir: skill.dir,
      description: skill.description || '',
      source: skill.path || '',
      repo: skill.repo || skillsRepo || '',
      sourceExists: localOk || repoOk,
      fromRepo: !localOk && Boolean(repoOk),
      installed: have.has(skill.name),
    }
  })
  return {
    ok: true,
    file,
    total: entries.length,
    installed: entries.filter(entry => entry.installed).length,
    entries,
  }
}

/** 插件目录 + 该 profile 的安装状态。 */
export function listPlugins({ dshHome, profile }) {
  const file = path.join(catalogDir({ dshHome }), 'plugins.json')
  const data = readJsonFile(file)
  if (!data) return { ok: false, error: `目录文件不存在或损坏：${file}`, file, total: 0, entries: [] }
  // "已装"= 任一端装了（web 独占插件不能因为 dsh-tui 没装就显示未装）
  const installed = new Set(listSurfaces({ dshHome }).flatMap(each => readInstalled({ dshHome, profile: each })))
  const store = skillsRepoRoot({ dshHome })
  const entries = (data.plugins || []).map(plugin => {
    const byRel = plugin.rel && store ? path.join(store, plugin.rel) : ''
    const spec = (byRel && existsSync(byRel)) ? byRel : (plugin.spec || plugin.name)
    return {
      name: plugin.name,
      version: plugin.version || '',
      description: plugin.description || '',
      surfaces: (plugin.surfaces || []).filter(item => item === 'tui' || item === 'web'),   // 插件自己声明的作用域
      spec,
      specExists: spec.startsWith('/') || spec.startsWith('.') ? existsSync(spec) : true,
      installed: installed.has(plugin.name),
    }
  })
  return { ok: true, file, total: entries.length, installed: entries.filter(item => item.installed).length, entries }
}

/** 读某 profile 已装插件名（package.json dependencies）。 */
function readInstalled({ dshHome, profile }) {
  const manifest = readJsonFile(path.join(dshHome, 'profiles', profile, 'package.json')) || {}
  return Object.keys(manifest.dependencies || {})
}

/**
 * 从插件目录装插件。
 * 装到哪几端由**插件自己声明**：package.json 的 `dshc.surfaces`（目录里已带过来），
 * 没声明就两端都装。调用方传 profiles 只能收窄，不能扩到插件不支持的端。
 */
export async function installPlugin({ dshHome }, { name, profile, profiles, spec } = {}) {
  if (!name) return { ok: false, error: '缺插件名' }
  const data0 = readJsonFile(path.join(catalogDir({ dshHome }), 'plugins.json'))
  const declared = (data0?.plugins || []).find(item => item.name === name)?.surfaces
  // 全程用"表面"（tui / web）算，最后才换成 profile 名（dsh-tui / web）——
  // 混用会把 tui 过滤没，导致本该两端装的插件只装 web（踩过）
  const present = listSurfaces({ dshHome }).map(registryOps.surfaceOfProfile)
  const allowed = (Array.isArray(declared) && declared.length ? declared : present)
    .filter(item => present.includes(item))
  // 装到哪几端由插件声明决定；客户端多传就越界，直接在声明范围外忽略
  const wanted = (profiles && profiles.length
    ? profiles.map(registryOps.surfaceOfProfile)
    : (profile ? [registryOps.surfaceOfProfile(profile)] : allowed))
    .filter(item => allowed.includes(item))
  const targets = wanted
    .map(registryOps.profileOfSurface)
    .filter(each => existsSync(path.join(dshHome, 'profiles', each, 'package.json')))
  if (!targets.length) return { ok: false, error: `没有可安装的端（${name} 支持 ${allowed.join(' / ')}）` }
  if (targets.length > 1) {
    const results = []
    for (const target of targets) results.push(await installPlugin({ dshHome }, { name, profile: target, spec, profiles: [target] }))
    return {
      ok: results.every(item => item.ok),
      name,
      surfaces: allowed,
      profiles: Object.fromEntries(results.map(item => [item.profile, { ok: item.ok, version: item.version, error: item.error }])),
      version: results.find(item => item.ok)?.version || '',
    }
  }
  const data = readJsonFile(path.join(catalogDir({ dshHome }), 'plugins.json'))
  const entry = (data?.plugins || []).find(item => item.name === name)

  // 安装规格一律是 git 仓库里的子目录，绝不写本地路径
  let target = spec || ''
  if (!target) {
    if (!entry) {
      // 商店里没有 → 当成手动安装：输入本身就是包装名/git 地址
      target = name
    } else if (!entry.rel) {
      return { ok: false, name, profile: targets[0], error: `${name} 缺少 rel 路径，无法从仓库安装` }
    } else {
      target = `${STORE_GH_SPEC}#path:/${entry.rel}`
    }
  }
  const result = await pluginsOps.install({ dshHome, env: process.env }, { name: target, profile: targets[0] })
  const surfaces = allowed.filter(item => targets.map(registryOps.surfaceOfProfile).includes(item))
  // 作用域是插件自己的属性，装完由 core 直接登记，客户端不许改
  if (result.ok) registryOps.upsertPlugin({ dshHome }, { name, surfaces })
  return { ...result, surfaces }
}

/**
 * 卸载插件：从"所有装了它的端"各卸一次，再从统一清单删掉。
 * 面板的「卸载」走这里——作用域是插件自己的属性，卸载就该照作用域来，不用一个个端点。
 * @param {{ dshHome: string }} ctx
 * @param {{ name: string, env?: object }} options
 * @returns {Promise<{ok:boolean, name:string, profiles?:object, error?:string}>}
 */
export async function removePlugin({ dshHome, env = process.env }, { name } = {}) {
  if (!name) return { ok: false, error: '缺插件名' }
  const dirs = listSurfaces({ dshHome }).filter(profile => readInstalled({ dshHome, profile }).includes(name))
  const results = []
  for (const profile of dirs) results.push(await pluginsOps.remove({ dshHome, env }, { name, profile }))
  registryOps.removeEntry({ dshHome }, { kind: 'plugins', name })
  if (dirs.length) registryOps.render({ dshHome }, {})
  return {
    ok: results.every(item => item.ok),
    name,
    profiles: Object.fromEntries(results.map(item => [item.profile, { ok: item.ok, error: item.error }])),
  }
}

/** 把商店仓里的 catalog/*.json 导进缓存（一次同步齐活）。 */
function importCatalogFrom({ dshHome, dir }) {
  const imported = []
  const cache = cacheDir({ dshHome })
  for (const name of ['mcp.json', 'skills.json', 'plugins.json']) {
    const from = path.join(dir, 'catalog', name)
    if (!existsSync(from)) continue
    mkdirSync(cache, { recursive: true })
    writeFileSync(path.join(cache, name), readFileSync(from, 'utf8'), 'utf8')
    imported.push(name)
  }
  return imported
}

/** 从目录安装一个技能（默认软链到共享技能目录）。 */
export function installSkill({ dshHome }, { name, copy = false } = {}) {
  const data = readJsonFile(path.join(catalogDir({ dshHome }), 'skills.json'))
  if (!data) return { ok: false, error: '目录文件不可用' }
  const entry = (data.skills || []).find(skill => skill.name === name || skill.dir === name)
  if (!entry) return { ok: false, error: `目录里没有 ${name}` }
  let source = entry.path
  if (source && existsSync(source)) {
    return skillsOps.install({ dshHome }, { path: source, name: entry.dir || entry.name, copy })
  }
  // 本地没有 → 从技能源仓库拉
  const repo = entry.repo || readSources({ dshHome }).skillsRepo
  if (repo) {
    const synced = syncSkillsRepo({ dshHome }, { repo })
    if (!synced.ok) return { ok: false, error: `技能源仓库同步失败：${synced.error}` }
    const fromRepo = path.join(synced.dir, 'skills', entry.dir || entry.name)
    if (!existsSync(fromRepo)) return { ok: false, error: `源仓库里没有 ${entry.dir || entry.name}` }
    return skillsOps.install({ dshHome }, { path: fromRepo, name: entry.dir || entry.name, copy })
  }
  return { ok: false, error: `源目录不存在：${source || '(未配置)'}，也没有配置技能源仓库` }
}
