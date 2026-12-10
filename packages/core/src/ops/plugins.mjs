/**
 * 插件清单：按 profile 汇总，并给出「每个出口能不能用」。
 *
 * 声明来自插件自己的 package.json `dshc.surfaces`（纯增量字段，不影响 dsh 加载）：
 *   "dshc": { "surfaces": { "tui": { "load": true }, "web": { "load": true, "contributes": {...} } } }
 * 没声明时按 tui+web 推定（assumed），前端显示为「推定」而不是「支持」。
 */
import path from 'node:path'
import { readJson } from '../util/json.mjs'
import { installedVersion } from '../registry/profiles.mjs'

export const SURFACES = ['tui', 'web', 'headless']

/** 读插件声明的出口；找不到声明返回 null。 */
function declarationOf({ dshHome, profiles, name }) {
  for (const profile of profiles) {
    const manifest = readJson(path.join(dshHome, 'profiles', profile.name, 'node_modules', name, 'package.json'))
    if (manifest?.dshc?.surfaces) return manifest.dshc.surfaces
  }
  return null
}

/**
 * 列插件。
 * @param {{ dshHome:string, profiles:object[], surface?:string }} options
 */
export function list({ dshHome, profiles, surface }) {
  const byName = new Map()

  for (const profile of profiles) {
    for (const name of profile.plugins) {
      const entry = byName.get(name) || { name, version: '', installed: {}, surfaces: {}, declared: false }
      const version = installedVersion({ dshHome, profile: profile.name, name })
      entry.installed[profile.name] = version || null
      if (version) entry.version = version
      byName.set(name, entry)
    }
  }

  for (const entry of byName.values()) {
    const declared = declarationOf({ dshHome, profiles, name: entry.name })
    entry.declared = Boolean(declared)
    const surfaces = {}
    for (const target of SURFACES) {
      const want = declared ? Boolean(declared[target] && declared[target].load !== false) : target !== 'headless'
      const profileName = target === 'tui' ? 'dsh-tui' : target
      const installedHere = Boolean(entry.installed[profileName])
      surfaces[target] = !want ? 'unsupported' : installedHere ? 'installed' : 'available'
    }
    entry.surfaces = surfaces
    entry.contributes = declared
      ? Object.fromEntries(SURFACES
        .filter(target => declared[target]?.contributes)
        .map(target => [target, Object.keys(declared[target].contributes)]))
      : {}
  }

  let rows = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
  if (surface) rows = rows.filter(row => row.surfaces[surface] !== 'unsupported')
  return rows
}
