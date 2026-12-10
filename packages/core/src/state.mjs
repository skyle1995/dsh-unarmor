/**
 * 状态快照：daemon 对外暴露的唯一真相。
 * 所有字段都是可 JSON 序列化的纯数据，前端不需要知道内部实现。
 */
import path from 'node:path'
import os from 'node:os'
import { readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { PROTOCOL_VERSION } from './protocol.mjs'
import { discoverRoots } from './registry/roots.mjs'
import { listProfiles } from './registry/profiles.mjs'
import { capabilityTable } from './registry/capabilities.mjs'
import { findLegacyBin, status as legacyStatus } from './ops/legacy.mjs'
import { list as listPlugins } from './ops/plugins.mjs'
import { readJson } from './util/json.mjs'
import { loadLayers, mergedRows } from './engine/probe.mjs'
import { resolveAll } from './engine/contract.mjs'
import { list as listPatches, readAnchors } from './engine/patch.mjs'

/** 读旧引擎版本（fork 版本号，便于和它自己对齐）。 */
function legacyFork(bin) {
  if (!bin) return ''
  const manifest = readJson(path.join(path.dirname(bin), '..', 'package.json'))
  return String(manifest?.version || '')
}

/**
 * 生成状态快照。
 * @param {{ env?: object, home?: string, dshHome: string, profile?: string, repoRoot?: string, withLegacy?: boolean }} options
 */
export function buildState({ env = process.env, home = os.homedir(), dshHome, profile = 'dsh-tui', repoRoot = '', withLegacy = true } = {}) {
  const hosts = discoverRoots({ env, home })
  const profiles = listProfiles({ dshHome })
  const bin = findLegacyBin({ dshHome, repoRoot, env })

  let legacyRoots = []
  if (withLegacy) {
    try { legacyRoots = legacyStatus({ bin, roots: hosts, dshHome }) } catch (error) {
      legacyRoots = [{ ok: false, error: String(error?.message || error) }]
    }
  }

  // 解甲效果：8 条契约按当前配置/补丁现状解析出各走哪层（不 spawn dsh，毫秒级）
  const layers = loadLayers({ aiScope: hosts[0]?.aiScope || '', dshHome, profile })
  const rows = mergedRows(layers)
  const packages = new Set(hosts[0]?.aiScope ? (() => {
    try { return readdirSync(hosts[0].aiScope) } catch { return [] }
  })() : [])
  const appliedPatches = new Set(listPatches({ aiScope: hosts[0]?.aiScope || '', overrides: readAnchors({ dshHome }) })
    .filter(item => item.state === 'applied').map(item => item.id))
  const effects = resolveAll({ rows, packages, patches: appliedPatches })

  const state = {
    version: PROTOCOL_VERSION,
    host: {
      home,
      dshHome,
      profile,
      platform: process.platform,
      node: process.version,
    },
    hosts,
    profiles,
    legacy: {
      available: Boolean(bin),
      bin,
      fork: legacyFork(bin),
      roots: legacyRoots,
    },
    plugins: listPlugins({ dshHome, profiles }),
    capabilities: capabilityTable(),          // 前端能力矩阵（每出口支持哪些操作）
    effects,                                   // 解甲效果（8 条契约各走哪层）
    effectsSummary: {
      full: effects.filter(item => item.level === 'full').length,
      partial: effects.filter(item => item.level === 'partial').length,
      none: effects.filter(item => item.level === 'none').length,
      total: effects.length,
    },
  }

  const generatedAt = new Date().toISOString()
  const fingerprint = createHash('sha1').update(JSON.stringify(state)).digest('hex').slice(0, 12)
  return { ...state, generatedAt, fingerprint }
}
