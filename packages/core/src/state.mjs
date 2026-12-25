/**
 * 状态快照：daemon 对外暴露的唯一真相。
 * 所有字段都是可 JSON 序列化的纯数据，前端不需要知道内部实现。
 */
import path from 'node:path'
import os from 'node:os'
import { readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { PROTOCOL_VERSION } from './protocol.mjs'
import { discoverRoots } from './registry/roots.mjs'
import { listProfiles, managedSurfaces } from './registry/profiles.mjs'
import { capabilityTable } from './registry/capabilities.mjs'
import { list as listPlugins } from './ops/plugins.mjs'
import * as webOps from './ops/web.mjs'
import { readJson } from './util/json.mjs'
import { loadLayers, mergedRows } from './engine/probe.mjs'
import { resolveAll } from './engine/contract.mjs'
import { list as listPatches, readAnchors } from './engine/patch.mjs'
import { MANAGED_START } from './engine/posture.mjs'

const summarize = effects => ({
  full: effects.filter(item => item.level === 'full').length,
  partial: effects.filter(item => item.level === 'partial').length,
  none: effects.filter(item => item.level === 'none').length,
  total: effects.length,
})

/** 读文本，失败返回空串。 */
function readText(file) {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

/**
 * 生成状态快照。
 * host / effects 仍是默认 profile（dsh-tui）的，兼容只认单端的调用方；分出口看 surfaces。
 * @param {{ env?: object, home?: string, dshHome: string, profile?: string, repoRoot?: string, withLegacy?: boolean }} options
 */
export function buildState({ env = process.env, home = os.homedir(), dshHome, profile = 'dsh-tui', repoRoot = '', } = {}) {
  const hosts = discoverRoots({ env, home })
  const profiles = listProfiles({ dshHome })
  const aiScope = hosts[0]?.aiScope || ''

  // 解甲效果：8 条契约按当前配置/补丁现状解析出各走哪层（不 spawn dsh，毫秒级）
  const packages = new Set(aiScope ? (() => {
    try { return readdirSync(aiScope) } catch { return [] }
  })() : [])
  const appliedPatches = new Set(listPatches({ aiScope, overrides: readAnchors({ dshHome }) })
    .filter(item => item.state === 'applied').map(item => item.id))
  const effectsOf = target => resolveAll({ rows: mergedRows(loadLayers({ aiScope, dshHome, profile: target })), packages, patches: appliedPatches })
  const effects = effectsOf(profile)

  // 每个受管出口（tui / web）各自的姿态与效果：面板按出口分栏展示，没有"选 profile"这回事
  const surfaces = managedSurfaces({ dshHome }).filter(item => item.exists).map(({ surface, profile: target }) => {
    const targetEffects = target === profile ? effects : effectsOf(target)
    return {
      surface,
      profile: target,
      postureApplied: readText(path.join(dshHome, 'profiles', target, 'cordis.patch.yml')).includes(MANAGED_START),
      effects: targetEffects,
      effectsSummary: summarize(targetEffects),
    }
  })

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
    surfaces,                                  // 各出口的姿态 / 效果（按出口分组展示）
    web: webOps.status({ dshHome }),           // web 出口进程（dsh web 跑没跑）
    plugins: listPlugins({ dshHome, profiles }),
    capabilities: capabilityTable(),          // 前端能力矩阵（每出口支持哪些操作）
    effects,                                   // 解甲效果（8 条契约各走哪层）
    effectsSummary: summarize(effects),
  }

  const generatedAt = new Date().toISOString()
  // 日志尾每刷新一次都在变，不进指纹（否则状态推送会被日志刷屏）
  const stable = { ...state, web: { ...state.web, logTail: undefined } }
  const fingerprint = createHash('sha1').update(JSON.stringify(stable)).digest('hex').slice(0, 12)
  return { ...state, generatedAt, fingerprint }
}
