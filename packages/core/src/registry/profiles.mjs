/**
 * 轴 B：Profile（配置与插件装载面）。
 *
 * profile 是 dsh 自己的概念：$DSH_HOME/profiles/<name>/{package.json,cordis.patch.yml,mcp-servers.json}。
 * 本模块只读，用于给前端展示「每个出口装了什么、缺什么」。
 */
import path from 'node:path'
import { readdirSync } from 'node:fs'
import { byName, isDir, isFile, readJson } from '../util/json.mjs'

/** profile 名 → 出口名。自定义 profile 原样返回。 */
export function surfaceOf(profile) {
  if (profile === 'dsh-tui') return 'tui'
  return String(profile || '')
}

/** 出口名 → 约定的 profile 名。 */
export function profileOfSurface(surface) {
  if (surface === 'tui') return 'dsh-tui'
  return String(surface || '')
}

/**
 * 列出一个 profile 的装载信息。
 * @param {{ dshHome: string, name: string }} options
 */
export function readProfile({ dshHome, name }) {
  const dir = path.join(dshHome, 'profiles', name)
  const manifest = readJson(path.join(dir, 'package.json')) || {}
  const dsh = manifest.dsh || {}
  const bundles = Array.isArray(dsh.profile?.bundles) ? dsh.profile.bundles : []
  const dependencies = Object.keys(manifest.dependencies || {})
  const mcpConfig = readJson(path.join(dir, 'mcp-servers.json'))
  const servers = Array.isArray(mcpConfig?.servers) ? mcpConfig.servers : []

  return {
    name,
    surface: surfaceOf(name),
    dir,
    exists: isDir(dir),
    bundles,
    plugins: dependencies.sort(),
    mcp: servers.length,
    mcpEnabled: servers.filter(server => server?.disabled !== true).length,
    hasPatch: isFile(path.join(dir, 'cordis.patch.yml')),
  }
}

/**
 * 列出全部 profile。
 * @param {{ dshHome: string }} options
 */
export function listProfiles({ dshHome }) {
  const root = path.join(dshHome, 'profiles')
  if (!isDir(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => readProfile({ dshHome, name: entry.name }))
    .sort(byName)
}

/**
 * 默认 profile：优先 prefer，其次 web / dsh-tui / headless，最后任意一个。
 * @param {{ dshHome: string, prefer?: string }} options
 */
export function defaultProfile({ dshHome, prefer = 'dsh-tui' }) {
  const names = listProfiles({ dshHome }).map(profile => profile.name)
  for (const candidate of [prefer, 'web', 'dsh-tui', 'headless']) {
    if (names.includes(candidate)) return candidate
  }
  return names[0] || prefer
}

/**
 * 某个 profile 是否已装某插件（读 node_modules 里的真实版本）。
 * @param {{ dshHome: string, profile: string, name: string }} options
 */
export function installedVersion({ dshHome, profile, name }) {
  const manifest = readJson(path.join(dshHome, 'profiles', profile, 'node_modules', name, 'package.json'))
  return manifest ? String(manifest.version || '') : ''
}
