/**
 * 统一清单（registry）：一份 MCP / 技能 / 插件，按「表面」派发到各 profile。
 *
 * 表面（surface）与 profile 的对应：
 *   tui → dsh-tui · web → web（headless 无界面，不在作用域里）
 *
 * 规则：
 *   · registry 是**唯一来源**；每个条目标注它能用在哪些表面
 *   · render 时按表面把 MCP 渲染进各 profile 的 mcp-servers.json（不再需要装两份）
 *   · 插件：多表面 = 各 profile 都要装（node_modules 只能按 profile 隔离），render 只报告缺口
 *   · 技能：dsh 的技能目录是全局的（$DSH_HOME/skills），本身就是一份；表面标签先记录不落盘
 */
import path from 'node:path'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readJson } from '../util/json.mjs'
import * as mcpOps from './mcp.mjs'
import * as skillsOps from './skills.mjs'

/** 作用域：只有两个端——tui（dsh-tui 终端）与 web（dsh web 浏览器端）。本工具不支持桌面版。 */
export const SURFACES = ['tui', 'web']

/** 各表面的「外壳 bundle」不是用户插件，不进统一清单。 */
const TEMPLATE_BUNDLES = new Set([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-sdk-minimal',
  '@deepseek-ai/dsh-acp-app',
  '@deepseek-harness-tui/dsh-tui',
])
export const surfaceOfProfile = name => (name === 'dsh-tui' ? 'tui' : String(name || ''))
export const profileOfSurface = surface => (surface === 'tui' ? 'dsh-tui' : String(surface || ''))

export function registryFile({ dshHome }) {
  return path.join(dshHome, 'dshc', 'registry.json')
}

const EMPTY = () => ({ version: 1, mcp: {}, skills: {}, plugins: {} })

export function read({ dshHome }) {
  const parsed = readJson(registryFile({ dshHome }))
  if (!parsed || typeof parsed !== 'object') return EMPTY()
  return {
    version: parsed.version || 1,
    mcp: parsed.mcp || {},
    skills: parsed.skills || {},
    plugins: parsed.plugins || {},
  }
}

export function write({ dshHome }, registry) {
  const file = registryFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  let backup = ''
  if (existsSync(file)) {
    backup = `${file}.bak-dshc-${Date.now()}`
    copyFileSync(file, backup)
  }
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
  return { file, backup }
}

/** 参与渲染的 profile：只有 tui 与 web 两个端。 */
function profilesPresent({ dshHome }) {
  return SURFACES.map(surface => ({ name: profileOfSurface(surface), surface }))
    .filter(profile => existsSync(path.join(dshHome, 'profiles', profile.name, 'package.json')))
}

/** 从现有各 profile 反向汇总成统一清单（第一次启用时用）。 */
export function absorb({ dshHome }) {
  const registry = EMPTY()
  const profiles = profilesPresent({ dshHome })

  for (const profile of profiles) {
    const servers = mcpOps.readConfig({ dshHome, profile: profile.name }).servers
    for (const server of servers) {
      const name = String(server.serverName || '')
      if (!name) continue
      const existing = registry.mcp[name]
      const declared = catalogSurfaces({ dshHome, name })      // 目录里写的适用端优先
      if (declared) {
        registry.mcp[name] = { surfaces: declared, config: existing?.config || server }
      } else {
        entriesAddSurface(registry.mcp, name, profile.surface, {
          config: existing?.config || server,
        })
      }
    }

    const manifest = readJson(path.join(dshHome, 'profiles', profile.name, 'package.json')) || {}
    const bundles = (manifest.dsh?.profile?.bundles) || []
    for (const bundle of bundles) {
      if (TEMPLATE_BUNDLES.has(bundle)) continue
      entriesAddSurface(registry.plugins, bundle, profile.surface, {})
    }
  }

  // 技能：内容全局共享；作用域看技能自己在 SKILL.md 里怎么写（没写=所有存在的端）
  const skillsDir = path.join(dshHome, 'skills')
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir)) {
      if (entry.startsWith('.')) continue
      const declared = skillsOps.readManifest(path.join(skillsDir, entry))?.surfaces || []
      registry.skills[entry] = {
        surfaces: (declared.length ? declared : profiles.map(profile => profile.surface))
          .filter(surface => SURFACES.includes(surface)),
      }
    }
  }
  return registry
}

function entriesAddSurface(bucket, name, surface, extra = {}) {
  const current = bucket[name] || { surfaces: [], ...extra }
  if (!current.surfaces.includes(surface)) current.surfaces.push(surface)
  current.surfaces.sort()
  bucket[name] = { ...current, ...extra, surfaces: current.surfaces }
}

/** 改条目的表面。 */
export function setSurfaces({ dshHome }, { kind, name, surfaces } = {}) {
  if (!['mcp', 'skills', 'plugins'].includes(kind)) return { ok: false, error: 'kind 只能是 mcp / skills / plugins' }
  const registry = read({ dshHome })
  if (!registry[kind][name]) return { ok: false, error: `统一清单里没有 ${kind}/${name}` }
  const wanted = (Array.isArray(surfaces) ? surfaces : String(surfaces || '').split(/[\s,]+/))
    .map(item => String(item).trim()).filter(item => SURFACES.includes(item))
  if (!wanted.length) return { ok: false, error: '至少选一个表面' }
  // 守卫：条目自己声明的范围之外不许选（面板已置灰，这里再挡一层）
  const allowed = kind === 'plugins'
    ? (declaredSurfaces({ dshHome, name }) || [...SURFACES])
    : kind === 'mcp' ? supportBySurface({ dshHome }).mcp : [...SURFACES]
  const blocked = wanted.filter(surface => !allowed.includes(surface))
  if (blocked.length) {
    return { ok: false, error: `${name} 不支持 ${blocked.join(' / ')}（它支持 ${allowed.join(' / ')}）` }
  }
  registry[kind][name].surfaces = [...new Set(wanted)].sort()
  const written = write({ dshHome }, registry)
  return { ok: true, kind, name, surfaces: registry[kind][name].surfaces, ...written }
}

/** 清单里的一条 MCP（没有则 null）。 */
export function getMcp({ dshHome }, { name } = {}) {
  const entry = read({ dshHome }).mcp[name]
  if (!entry) return null
  return { name, surfaces: entry.surfaces || [], config: entry.config || {} }
}

/** 新增/整条替换一条 MCP（清单是唯一来源）。 */
export function upsertMcp({ dshHome }, { name, config, surfaces } = {}) {
  const target = String(name || config?.serverName || '').trim()
  if (!target) return { ok: false, error: '缺名称' }
  const registry = read({ dshHome })
  const serverName = String(config?.serverName || target)
  const fallback = registry.mcp[target]?.surfaces || catalogSurfaces({ dshHome, name: target }) || [...SURFACES]
  const wanted = (Array.isArray(surfaces) && surfaces.length ? surfaces : fallback)
    .filter(item => SURFACES.includes(item))
  registry.mcp[target] = {
    surfaces: wanted.length ? [...new Set(wanted)].sort() : [...SURFACES],
    config: { ...config, serverName },
  }
  const written = write({ dshHome }, registry)
  return { ok: true, name: target, surfaces: registry.mcp[target].surfaces, ...written }
}

/** 删除一条 MCP。 */
export function removeMcp({ dshHome }, { name } = {}) {
  const registry = read({ dshHome })
  if (!registry.mcp[name]) return { ok: false, error: `清单里没有 ${name}` }
  const surfaces = registry.mcp[name].surfaces
  delete registry.mcp[name]
  const written = write({ dshHome }, registry)
  return { ok: true, name, surfaces, ...written }
}

/** 启用/停用（停用只是打 disabled，仍留在清单里）。 */
export function setMcpEnabled({ dshHome }, { name, enabled } = {}) {
  const registry = read({ dshHome })
  const entry = registry.mcp[name]
  if (!entry) return { ok: false, error: `清单里没有 ${name}` }
  if (enabled) delete entry.config.disabled
  else entry.config.disabled = true
  const written = write({ dshHome }, registry)
  return { ok: true, name, enabled: Boolean(enabled), ...written }
}

/** 技能：设置作用域（内容仍在全局技能目录，一份）。 */
export function upsertSkill({ dshHome }, { name, surfaces } = {}) {
  if (!name) return { ok: false, error: '缺名称' }
  const registry = read({ dshHome })
  const wanted = (Array.isArray(surfaces) && surfaces.length ? surfaces : registry.skills[name]?.surfaces || SURFACES)
    .filter(item => SURFACES.includes(item))
  registry.skills[name] = { surfaces: wanted.length ? [...new Set(wanted)].sort() : ['tui'] }
  const written = write({ dshHome }, registry)
  return { ok: true, name, surfaces: registry.skills[name].surfaces, ...written }
}

/** 插件：登记作用域（安装动作仍需按 profile 执行）。 */
export function upsertPlugin({ dshHome }, { name, surfaces } = {}) {
  if (!name) return { ok: false, error: '缺名称' }
  const registry = read({ dshHome })
  const wanted = (Array.isArray(surfaces) && surfaces.length ? surfaces : registry.plugins[name]?.surfaces || ['tui'])
    .filter(item => SURFACES.includes(item))
  registry.plugins[name] = { surfaces: wanted.length ? [...new Set(wanted)].sort() : ['tui'] }
  const written = write({ dshHome }, registry)
  return { ok: true, name, surfaces: registry.plugins[name].surfaces, ...written }
}

/** 从清单移除（技能/插件）。 */
export function removeEntry({ dshHome }, { kind, name } = {}) {
  if (!['skills', 'plugins', 'mcp'].includes(kind)) return { ok: false, error: 'kind 只能是 mcp/skills/plugins' }
  const registry = read({ dshHome })
  if (!registry[kind][name]) return { ok: false, error: `清单里没有 ${kind}/${name}` }
  delete registry[kind][name]
  const written = write({ dshHome }, registry)
  return { ok: true, kind, name, ...written }
}

/**
 * 目录里这条 MCP 的运行前提（"npx xxx" / "uvx xxx" / "本地服务 <主机>:54345"）。
 * 只从商店目录读，不猜；查不到返回空串。
 * @param {{ dshHome?: string, name: string }} options
 * @returns {string}
 */
/**
 * 技能自己声明的作用域（SKILL.md front-matter 里的 surfaces）；没写返回 null。
 * @param {{ dshHome?: string, name: string }} options
 * @returns {string[] | null}
 */
export function declaredSkillSurfaces({ dshHome, name }) {
  const dir = path.join(dshHome || path.join(process.env.HOME || '', '.dsh'), 'skills', name)
  const list = (skillsOps.readManifest(dir)?.surfaces || []).filter(item => SURFACES.includes(item))
  return list.length ? list : null
}

/**
 * 条目当前生效的作用域：一律以条目自己的声明为准，声明缺失才退回清单里记的值。
 * @param {{ dshHome?: string, kind: string, name: string, entry?: object }} options
 * @returns {string[]}
 */
export function effectiveSurfaces({ dshHome, kind, name, entry }) {
  const declared = kind === 'plugins'
    ? declaredSurfaces({ dshHome, name })
    : kind === 'mcp'
      ? catalogSurfaces({ dshHome, name })
      : kind === 'skills' ? declaredSkillSurfaces({ dshHome, name }) : null
  const stored = (entry?.surfaces || []).filter(item => SURFACES.includes(item))
  return [...new Set(declared || stored || SURFACES)].sort()
}

export function catalogSurfaces({ dshHome, name }) {
  const file = path.join(dshHome || path.join(process.env.HOME || '', '.dsh'), 'dshc', 'catalog-cache', 'mcp.json')
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const list = ((data?.servers || []).find(item => item.name === name)?.surfaces || []).filter(item => SURFACES.includes(item))
    return list.length ? list : null
  } catch { return null }
}

export function catalogDeps({ dshHome, name }) {
  const file = path.join(dshHome || path.join(process.env.HOME || '', '.dsh'), 'dshc', 'catalog-cache', 'mcp.json')
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return String((data?.servers || []).find(item => item.name === name)?.deps || '')
  } catch { return '' }
}

/** 让 MCP 真正生效的加载器插件：哪个端装了它，MCP 才能在那个端跑。 */
export const MCP_LOADER = '@local/dsh-mcp-bridge'

/**
 * 某个端当前支持哪些条目类型 —— 一律由代码/插件自己声明，不由用户选：
 *   · plugins：看插件 package.json 的 dshc.surfaces
 *   · mcp：看该端有没有装 MCP 加载器（dsh-mcp-bridge）
 *   · skills：技能目录本来就是全局共享，两端都支持
 * @param {{ dshHome?: string }} ctx
 * @returns {{ mcp: string[], plugins: (), skills: string[] }}
 */
export function supportBySurface({ dshHome }) {
  const profiles = profilesPresent({ dshHome })
  const hasLoader = new Set()
  for (const profile of profiles) {
    const manifest = readJson(path.join(dshHome, 'profiles', profile.name, 'package.json')) || {}
    if ((manifest.dependencies || {})[MCP_LOADER]) hasLoader.add(profile.surface)
  }
  return {
    mcp: SURFACES.filter(surface => hasLoader.has(surface)),
    skills: [...SURFACES],
    plugins: [...SURFACES],
  }
}

/**
 * 插件自己声明的支持范围：读商店目录里的 plugins.json。
 * 目录里查不到（比如手动装的）就返回 null，调用方按"两端都支持"处理。
 * @param {{ dshHome?: string, name: string }} options
 * @returns {string[] | null} 由 tui / web 组成的数组
 */
export function declaredSurfaces({ dshHome, name }) {
  const home = dshHome || path.join(process.env.HOME || '', '.dsh')
  // 1) 商店目录里带的声明
  try {
    const data = JSON.parse(readFileSync(path.join(home, 'dshc', 'catalog-cache', 'plugins.json'), 'utf8'))
    const list = ((data?.plugins || []).find(item => item.name === name)?.surfaces || []).filter(item => SURFACES.includes(item))
    if (list.length) return list
  } catch { /* 没目录就看装好的包 */ }
  // 2) 目录里没有（比如直接从代码仓装的）→ 读它自己装好的 package.json
  for (const profile of ['dsh-tui', 'web']) {
    const manifest = readJson(path.join(home, 'profiles', profile, 'node_modules', name, 'package.json'))
    const list = ((manifest?.dshc?.surfaces) || []).filter(item => SURFACES.includes(item))
    if (list.length) return list
  }
  return null
}

/**
 * 渲染到各 profile。
 * @returns {{ok:boolean, files:Array, gaps:Array, unchanged:number}}
 */
export function render({ dshHome }, { dryRun = false } = {}) {
  const registry = read({ dshHome })
  const profiles = profilesPresent({ dshHome })
  const files = []
  const gaps = []
  let unchanged = 0

  for (const profile of profiles) {
    const wanted = Object.entries(registry.mcp)
      .filter(([name, entry]) => effectiveSurfaces({ dshHome, kind: 'mcp', name, entry }).includes(profile.surface))
      .map(([name, entry]) => ({ ...(entry.config || {}), serverName: entry.config?.serverName || name }))
    const file = mcpOps.serversFile({ dshHome, profile: profile.name })
    const exists = existsSync(file)
    // 该表面没有任何条目、且本来就没有配置文件 → 不凭空造一个空文件（但仍要检查插件缺口）
    const skipMcp = !wanted.length && !exists
    if (!skipMcp) {
    const current = exists ? readFileSync(file, 'utf8') : ''
    const nextServers = wanted
    const nextText = `${JSON.stringify({ version: 1, servers: nextServers }, null, 2)}\n`
    if (nextText === current) { unchanged += 1 }
    else if (!dryRun) {
      const written = mcpOps.writeConfig({ dshHome, profile: profile.name }, { version: 1, servers: nextServers })
      files.push({ profile: profile.name, surface: profile.surface, count: nextServers.length, file: written.file, backup: written.backup })
    } else {
      files.push({ profile: profile.name, surface: profile.surface, count: nextServers.length, dryRun: true })
    }
    }

    // 插件：只报告缺口（node_modules 必须各 profile 装一遍）
    const manifest = readJson(path.join(dshHome, 'profiles', profile.name, 'package.json')) || {}
    const bundles = new Set((manifest.dsh?.profile?.bundles) || [])
    for (const [name, entry] of Object.entries(registry.plugins)) {
      if (!(entry.surfaces || []).includes(profile.surface)) continue
      if (!bundles.has(name)) gaps.push({ kind: 'plugin', profile: profile.name, surface: profile.surface, name })
    }
  }

  return { ok: true, dryRun, files, gaps, unchanged, registryFile: registryFile({ dshHome }) }
}

/** 现状对比：registry 期望 vs 各 profile 实际。 */
export function status({ dshHome }, { env = process.env } = {}) {
  const registry = read({ dshHome })
  const render1 = render({ dshHome }, { dryRun: true })
  const support = supportBySurface({ dshHome })
  return {
    ok: true,
    registryFile: registryFile({ dshHome }),
    counts: {
      mcp: Object.keys(registry.mcp).length,
      skills: Object.keys(registry.skills).length,
      plugins: Object.keys(registry.plugins).length,
    },
    drifted: render1.files.filter(item => item.dryRun).length + render1.gaps.length,
    pending: render1.files.filter(item => item.dryRun && item.count >= 0).length,
    pluginGaps: render1.gaps,
    mcp: Object.entries(registry.mcp).map(([name, entry]) => ({
      name,
      surfaces: effectiveSurfaces({ dshHome, kind: 'mcp', name, entry }),
      supported: support.mcp,                     // 该端有没有 MCP 加载器
      deps: catalogDeps({ dshHome, name }),        // 目录里写的运行前提（npx / uvx / 本地服务…）
      binary: mcpOps.requiredBinary(entry.config || {}),
      binaryFound: mcpOps.hasBinary(mcpOps.requiredBinary(entry.config || {}), { env }),
      transport: entry.config?.transport || '',
      target: entry.config?.transport === 'stdio'
        ? [entry.config?.command, ...(entry.config?.args || [])].filter(Boolean).join(' ')
        : String(entry.config?.url || ''),
      enabled: entry.config?.disabled !== true,
      hasSecret: Boolean(entry.config?.headers || entry.config?.env),
    })),
    plugins: Object.entries(registry.plugins).map(([name, entry]) => {
      const installedIn = {}
      for (const profile of profilesPresent({ dshHome })) {
        const manifest = readJson(path.join(dshHome, 'profiles', profile.name, 'package.json')) || {}
        installedIn[profile.name] = Boolean((manifest.dependencies || {})[name])
      }
      // 支持哪些端由插件自己声明（商店目录里的 surfaces）；面板据此限制作用域开关
      return {
        name,
        surfaces: effectiveSurfaces({ dshHome, kind: 'plugins', name, entry }),
        supported: declaredSurfaces({ dshHome, name }) || [...SURFACES],
        installedIn,
        installed: Object.values(installedIn).some(Boolean),
        missingIn: Object.entries(installedIn).filter(([, ok]) => !ok).map(([profile]) => profile),
      }
    }),
    skills: Object.entries(registry.skills).map(([name, entry]) => ({
      name,
      surfaces: effectiveSurfaces({ dshHome, kind: 'skills', name, entry }),
      supported: support.skills,
    })),
  }
}
