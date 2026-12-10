/**
 * 统一清单（registry）：一份 MCP / 技能 / 插件，按「表面」派发到各 profile。
 *
 * 表面（surface）与 profile 的对应：
 *   tui → dsh-tui · web → web · headless → headless · desktop → desktop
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

/** 表面：dsh-tui 终端、dsh web 浏览器端、headless 一次性执行。桌面版不纳入管理。 */
export const SURFACES = ['tui', 'web', 'headless']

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

function profilesPresent({ dshHome }) {
  const dir = path.join(dshHome, 'profiles')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => existsSync(path.join(dir, name, 'package.json')))
    .map(name => ({ name, surface: surfaceOfProfile(name) }))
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
      entriesAddSurface(registry.mcp, name, profile.surface, {
        config: existing?.config || server,
      })
    }

    const manifest = readJson(path.join(dshHome, 'profiles', profile.name, 'package.json')) || {}
    const bundles = (manifest.dsh?.profile?.bundles) || []
    for (const bundle of bundles) {
      if (TEMPLATE_BUNDLES.has(bundle)) continue
      entriesAddSurface(registry.plugins, bundle, profile.surface, {})
    }
  }

  // 技能：全局共享，默认对所有存在的表面生效
  const skillsDir = path.join(dshHome, 'skills')
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir)) {
      if (entry.startsWith('.')) continue
      registry.skills[entry] = { surfaces: profiles.map(profile => profile.surface).sort() }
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
  registry[kind][name].surfaces = [...new Set(wanted)].sort()
  const written = write({ dshHome }, registry)
  return { ok: true, kind, name, surfaces: registry[kind][name].surfaces, ...written }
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
      .filter(([, entry]) => (entry.surfaces || []).includes(profile.surface))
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
export function status({ dshHome }) {
  const registry = read({ dshHome })
  const render1 = render({ dshHome }, { dryRun: true })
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
    mcp: Object.entries(registry.mcp).map(([name, entry]) => ({ name, surfaces: entry.surfaces, transport: entry.config?.transport || '' })),
    plugins: Object.entries(registry.plugins).map(([name, entry]) => ({ name, surfaces: entry.surfaces })),
    skills: Object.entries(registry.skills).map(([name, entry]) => ({ name, surfaces: entry.surfaces })),
  }
}
