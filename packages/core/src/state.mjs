/**
 * 状态快照：daemon 对外暴露的唯一真相。
 * 所有字段都是可 JSON 序列化的纯数据，前端不需要知道内部实现。
 */
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { PROTOCOL_VERSION } from './protocol.mjs'
import { discoverRoots } from './registry/roots.mjs'
import { listProfiles } from './registry/profiles.mjs'
import { capabilityTable } from './registry/capabilities.mjs'
import { findLegacyBin, status as legacyStatus } from './ops/legacy.mjs'
import { list as listPlugins } from './ops/plugins.mjs'
import { readJson } from './util/json.mjs'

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
    capabilities: capabilityTable(),
  }

  const generatedAt = new Date().toISOString()
  const fingerprint = createHash('sha1').update(JSON.stringify(state)).digest('hex').slice(0, 12)
  return { ...state, generatedAt, fingerprint }
}
