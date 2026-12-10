/**
 * 插件清单：按 profile 汇总，并给出「每个出口能不能用」。
 *
 * 声明来自插件自己的 package.json `dshc.surfaces`（纯增量字段，不影响 dsh 加载）：
 *   "dshc": { "surfaces": { "tui": { "load": true }, "web": { "load": true, "contributes": {...} } } }
 * 没声明时按 tui+web 推定（assumed），前端显示为「推定」而不是「支持」。
 */
import path from 'node:path'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { readJson } from '../util/json.mjs'
import { installedVersion, readProfile } from '../registry/profiles.mjs'
import { extractBlocks } from '../engine/blocks.mjs'
import { readFileSync } from 'node:fs'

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


/** 调 dsh 自己的插件命令（安装/卸载），返回输出。 */
export function runDshPlugin({ profile, args, timeout = 300000, env = process.env }) {
  const result = spawnSync('dsh', ['plugin', '--profile', profile, ...args], {
    encoding: 'utf8',
    timeout,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  return {
    ok: result.status === 0,
    code: result.status ?? -1,
    stdout: String(result.stdout || '').trim(),
    stderr: String(result.stderr || '').trim(),
  }
}

/** 安装插件到指定 profile。 */
export function install({ dshHome, env }, { name, profile } = {}) {
  if (!name || !profile) return { ok: false, error: '需要 name 与 profile' }
  const result = runDshPlugin({ profile, args: ['add', name], env })
  const version = installedVersion({ dshHome, profile, name })
  return { ok: result.ok, name, profile, version, ...result }
}

/** 卸载插件。 */
export function remove({ env }, { name, profile } = {}) {
  if (!name || !profile) return { ok: false, error: '需要 name 与 profile' }
  return { name, profile, ...runDshPlugin({ profile, args: ['remove', name], env }) }
}

/**
 * 三查（D4）：依赖装了没 / bundle patch 在不在 / insert 行有没有进配置。
 * 这三件事是竞品最常翻车的地方（"装了但没加载"）。
 */
export function verify({ dshHome, profile } = {}) {
  const profileInfo = readProfile({ dshHome, name: profile })
  const patchFile = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  const patchText = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : ''
  const insertIds = new Set()
  for (const [id] of extractBlocks(patchText)) insertIds.add(id)

  const rows = []
  for (const name of profileInfo.plugins) {
    const dir = path.join(dshHome, 'profiles', profile, 'node_modules', name)
    const manifest = readJson(path.join(dir, 'package.json'))
    const bundlePatch = manifest?.dsh?.bundle?.patch
    rows.push({
      name,
      installed: Boolean(manifest),
      version: String(manifest?.version || ''),
      bundlePatch: bundlePatch ? String(bundlePatch) : '',
      bundlePatchExists: bundlePatch ? existsSync(path.join(dir, bundlePatch)) : null,
      // 插件自己声明的 insert 行（从它的 cordis.patch.yml 里读）
      insertRows: bundlePatch && existsSync(path.join(dir, bundlePatch))
        ? [...extractBlocks(readFileSync(path.join(dir, bundlePatch), 'utf8'))].map(([id]) => id)
        : [],
      insertPresent: null,
    })
    const row = rows[rows.length - 1]
    if (row.insertRows.length) row.insertPresent = row.insertRows.every(id => insertIds.has(id))
  }

  const problems = rows.filter(row => !row.installed || row.bundlePatchExists === false)
  return {
    profile,
    ok: problems.length === 0,
    total: rows.length,
    problems,
    rows,
  }
}
