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
 * 卸甲落地的出口：姿态写入与体检都按这份列表逐端进行，一处分管全部。
 * 与统一清单（ops/registry.mjs）同一组表面；桌面版永不在此列（asar + Electron 独管）。
 */
export const MANAGED_SURFACES = ['tui', 'web']

/**
 * 列出要管理的出口及其绑定的 profile（含 profile 目录是否存在的标记，调用方自行过滤）。
 * @param {{ dshHome: string }} options
 */
export function managedSurfaces({ dshHome }) {
  return MANAGED_SURFACES.map(surface => {
    const profile = profileOfSurface(surface)
    return { surface, profile, dir: path.join(dshHome, 'profiles', profile), exists: isDir(path.join(dshHome, 'profiles', profile)) }
  })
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
