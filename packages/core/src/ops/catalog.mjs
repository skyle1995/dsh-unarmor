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

/** 商店源地址（默认指向本项目的 GitHub raw）。 */
export const DEFAULT_SOURCES = ['https://raw.githubusercontent.com/skyle1995/dsh-unarmor/master/catalog/']

export function sourcesFile({ dshHome }) {
  return path.join(dshHome || path.join(process.env.HOME || '', '.dsh'), 'dshc', 'catalog-sources.json')
}

export function readSources({ dshHome } = {}) {
  const file = sourcesFile({ dshHome })
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const sources = Array.isArray(parsed?.sources) && parsed.sources.length ? parsed.sources : DEFAULT_SOURCES
    return { sources, skillsRepo: parsed?.skillsRepo || '', file, custom: Boolean(parsed?.skillsRepo || parsed?.sources) }
  } catch { /* 用默认值 */ }
  return { sources: DEFAULT_SOURCES, skillsRepo: '', file, custom: false }
}

export function setSources({ dshHome }, { sources, skillsRepo } = {}) {
  const current = readSources({ dshHome })
  const list = sources === undefined
    ? current.sources
    : (Array.isArray(sources) ? sources : String(sources || '').split(/[\s,]+/)).map(item => String(item).trim()).filter(Boolean)
  if (!list.length) return { ok: false, error: '至少要一个目录源地址' }
  const repo = skillsRepo === undefined ? current.skillsRepo : String(skillsRepo || '').trim()
  const file = sourcesFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ sources: list, skillsRepo: repo }, null, 2)}\n`, 'utf8')
  return { ok: true, sources: list, skillsRepo: repo, file }
}

/** 技能源仓库的本地克隆目录（懒加载）。 */
export function skillsRepoDir({ dshHome }) {
  const { skillsRepo } = readSources({ dshHome })
  const key = skillsRepo.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(-60) || 'default'
  return path.join(dshHome || path.join(process.env.HOME || '', '.dsh'), 'dshc', 'store', key)
}

/** 把源地址解析成本地目录（本地路径原样返回，远端返回克隆目录）。 */
function localRepoPath(url) {
  const text = String(url || '').trim()
  if (!text) return ''
  if (text.startsWith('file://')) return text.slice(7)
  return /^([/.]|[A-Za-z]:[\\/])/.test(text) ? text : ''
}

/** 技能源根目录：本地源直接用，远端用克隆目录。 */
export function skillsRepoRoot({ dshHome }) {
  const { skillsRepo } = readSources({ dshHome })
  if (!skillsRepo) return ''
  const local = localRepoPath(skillsRepo)
  if (local && existsSync(local)) return local
  return skillsRepoDir({ dshHome })
}

/** 确保技能源仓库已在本地（clone 或 pull）。 */
export function syncSkillsRepo({ dshHome }, { repo } = {}) {
  const url = String(repo || readSources({ dshHome }).skillsRepo || '').trim()
  if (!url) return { ok: false, error: '没有配置技能源仓库（面板「技能仓库」页或 dshc catalog source --repo <git 地址>）' }
  // 本地路径直接当内容源用（不复制一份 46MB 的克隆）
  const localPath = localRepoPath(url)
  if (localPath && existsSync(path.join(localPath, 'skills'))) {
    const imported = []
    const cache = cacheDir({ dshHome })
    for (const name of ['mcp.json', 'skills.json', 'plugins.json']) {
      const from = path.join(localPath, 'catalog', name)
      if (!existsSync(from)) continue
      mkdirSync(cache, { recursive: true })
      writeFileSync(path.join(cache, name), readFileSync(from, 'utf8'), 'utf8')
      imported.push(name)
    }
    return { ok: true, repo: url, dir: localPath, updated: true, local: true, importedCatalog: imported }
  }

  const dir = skillsRepoDir({ dshHome })
  const run = args => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 })
  try {
    let updated = true
    if (existsSync(path.join(dir, '.git'))) {
      run(['-C', dir, 'fetch', '--depth', '1', 'origin'])
      run(['-C', dir, 'reset', '--hard', 'origin/HEAD'])
    } else {
      mkdirSync(path.dirname(dir), { recursive: true })
      run(['clone', '--depth', '1', url, dir])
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

/** 取文本：支持 http(s) 与 file://，便于离线测试。 */
function fetchText(url, timeout = 20000) {
  if (url.startsWith('file://')) return readFileSync(url.slice(7), 'utf8')
  const result = execFileSync(process.execPath, ['-e', `
    const url = process.argv[1]
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), ${timeout})
    fetch(url, { signal: controller.signal })
      .then(async res => { clearTimeout(timer); if (!res.ok) { console.error('HTTP ' + res.status); process.exit(3) } process.stdout.write(await res.text()) })
      .catch(error => { clearTimeout(timer); console.error(String(error && error.message || error)); process.exit(4) })
  `, url], { encoding: 'utf8', timeout: timeout + 5000, stdio: ['ignore', 'pipe', 'pipe'] })
  return result
}

/** 从远端拉取目录，写入缓存。 */
export function update({ dshHome }) {
  const { sources, file } = readSources({ dshHome })
  const dir = cacheDir({ dshHome })
  mkdirSync(dir, { recursive: true })
  const pulled = []
  const errors = []
  for (const base of sources) {
    const root = base.endsWith('/') ? base : `${base}/`
    for (const name of ['mcp.json', 'skills.json', 'plugins.json']) {
      try {
        const text = fetchText(`${root}${name}`)
        JSON.parse(text)                                     // 先校验，坏数据不落盘
        writeFileSync(path.join(dir, name), text, 'utf8')
        pulled.push({ source: `${root}${name}`, name })
      } catch (error) {
        errors.push({ source: `${root}${name}`, error: String(error?.message || error).split('\n')[0].slice(0, 160) })
      }
    }
  }
  if (!pulled.length) return { ok: false, error: '所有源都失败', sources, errors, file }
  return {
    ok: true,
    dir,
    sources,
    sourcesFile: file,
    pulled,
    errors,
    updatedAt: new Date().toISOString(),
  }
}

function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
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
export function installMcp({ dshHome, profile }, { name, force = false } = {}) {
  const data = readJsonFile(path.join(catalogDir({ dshHome }), 'mcp.json'))
  if (!data) return { ok: false, error: '目录文件不可用' }
  const entry = (data.servers || []).find(server => server.name === name)
  if (!entry) return { ok: false, error: `目录里没有 ${name}` }
  if (!entry.config) return { ok: false, error: `${name} 没有可安装的 config 模板（需要手工配置凭据）` }

  // 目录模板可能来自旧格式（缺 serverName），用条目名兜底
  const server = { ...entry.config }
  server.serverName = server.serverName || entry.name
  server.transport = server.transport || entry.transport || 'stdio'
  const exists = mcpOps.readConfig({ dshHome, profile }).servers.some(item => item.serverName === server.serverName)
  if (exists && !force) return { ok: false, error: `${server.serverName} 已存在（勾选覆盖或先删掉）`, existed: true }

  const added = mcpOps.add({ dshHome, profile }, { server })
  return added.ok ? { ...added, serverName: server.serverName } : added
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
  const installed = new Set(readInstalled({ dshHome, profile }))
  const store = skillsRepoRoot({ dshHome })
  const entries = (data.plugins || []).map(plugin => {
    const byRel = plugin.rel && store ? path.join(store, plugin.rel) : ''
    const spec = (byRel && existsSync(byRel)) ? byRel : (plugin.spec || plugin.name)
    return {
      name: plugin.name,
      version: plugin.version || '',
      description: plugin.description || '',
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

/** 从插件目录装插件；不传 profiles 就装到所有存在的端（一份清单，两端可用）。 */
export function installPlugin({ dshHome }, { name, profile, profiles, spec } = {}) {
  if (!name) return { ok: false, error: '缺插件名' }
  const targets = (profiles && profiles.length ? profiles : (profile ? [profile] : listSurfaces()))
    .filter(item => existsSync(path.join(dshHome, 'profiles', item, 'package.json')))
  if (!targets.length) return { ok: false, error: '没有可安装的端' }
  if (targets.length > 1) {
    const results = targets.map(target => installPlugin({ dshHome }, { name, profile: target, spec }))
    return {
      ok: results.every(item => item.ok),
      name,
      profiles: Object.fromEntries(results.map(item => [item.profile, { ok: item.ok, version: item.version, error: item.error }])),
      version: results.find(item => item.ok)?.version || '',
    }
  }
  const onlyProfile = targets[0]
  const data = readJsonFile(path.join(catalogDir({ dshHome }), 'plugins.json'))
  const entry = (data?.plugins || []).find(item => item.name === name)
  let target = spec || ''
  if (!target && entry) {
    const store = skillsRepoRoot({ dshHome })
    const byRel = entry.rel && store ? path.join(store, entry.rel) : ''
    target = (byRel && existsSync(byRel)) ? byRel : (entry.spec || entry.name)
  }
  if (!target) target = name
  return pluginsOps.install({ dshHome, env: process.env }, { name: target, profile: onlyProfile })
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
