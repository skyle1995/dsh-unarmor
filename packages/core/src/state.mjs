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
import { findPurgeBin, status as purgeStatus } from './ops/purge.mjs'
import { list as listPlugins } from './ops/plugins.mjs'
import { readJson } from './util/json.mjs'

/** 读破甲内核版本（fork 版本号，便于判断补丁集是否对得上）。 */
function purgeFork(bin) {
  if (!bin) return ''
  const manifest = readJson(path.join(path.dirname(bin), '..', 'package.json'))
  return String(manifest?.version || '')
}

/**
 * 生成状态快照。
 * @param {{ env?: object, home?: string, dshHome: string, profile?: string, repoRoot?: string, withPurge?: boolean }} options
 */
export function buildState({ env = process.env, home = os.homedir(), dshHome, profile = 'dsh-tui', repoRoot = '', withPurge = true } = {}) {
  const hosts = discoverRoots({ env, home })
  const profiles = listProfiles({ dshHome })
  const bin = findPurgeBin({ dshHome, repoRoot, env })

  let purgeRoots = []
  if (withPurge) {
    try { purgeRoots = purgeStatus({ bin, roots: hosts, dshHome }) } catch (error) {
      purgeRoots = [{ ok: false, error: String(error?.message || error) }]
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
    purge: {
      available: Boolean(bin),
      bin,
      fork: purgeFork(bin),
      roots: purgeRoots,
    },
    plugins: listPlugins({ dshHome, profiles }),
    capabilities: capabilityTable(),
  }

  const generatedAt = new Date().toISOString()
  const fingerprint = createHash('sha1').update(JSON.stringify(state)).digest('hex').slice(0, 12)
  return { ...state, generatedAt, fingerprint }
}
