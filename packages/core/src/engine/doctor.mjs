/**
 * doctor：一眼看清"哪里坏了、怎么修"。
 *
 * 维护的主入口。dsh 升级后跑一次，回答：
 *   宿主还行不行 / 配置层还在不在 / 每个能力走哪层 / 姿态生效没 / 技能插件有没有断
 */
import path from 'node:path'
import os from 'node:os'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { isDir, readJson } from '../util/json.mjs'
import { discoverRoots } from '../registry/roots.mjs'
import { listProfiles, managedSurfaces, surfaceOf } from '../registry/profiles.mjs'
import { loadLayers, mergedRows } from './probe.mjs'
import { resolveAll } from './contract.mjs'
import { effectiveBlocks, readPosture, postureFile, MANAGED_START } from './posture.mjs'
import { configValues, extractBlocks } from './blocks.mjs'
import { list as listPatches } from './patch.mjs'
import { dumpConfigSmoke } from './smoke.mjs'

/** 读文本，失败返回空串。 */
function readText(file) {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

/** 技能目录体检：数量 + 断链。 */
export function checkSkills({ dshHome }) {
  const dir = path.join(dshHome, 'skills')
  if (!isDir(dir)) return { count: 0, broken: [], missing: true }
  const broken = []
  let count = 0
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.')) continue          // .gitkeep / .DS_Store 不算技能
    const full = path.join(dir, entry)
    try {
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(full)
        const resolved = path.isAbsolute(target) ? target : path.resolve(dir, target)
        if (!existsSync(resolved)) broken.push({ name: entry, target })
      }
      count += 1
    } catch { broken.push({ name: entry, target: '(读不到)' }) }
  }
  return { count, broken, missing: false }
}

/** 插件体检：装了没、bundle patch 在不在。 */
export function checkPlugins({ dshHome, profiles }) {
  const rows = []
  for (const profile of profiles) {
    for (const name of profile.plugins) {
      const dir = path.join(dshHome, 'profiles', profile.name, 'node_modules', name)
      const manifest = readJson(path.join(dir, 'package.json'))
      const patch = manifest?.dsh?.bundle?.patch
      rows.push({
        profile: profile.name,
        name,
        installed: Boolean(manifest),
        version: String(manifest?.version || ''),
        bundlePatch: patch ? String(patch) : '',
        bundlePatchExists: patch ? existsSync(path.join(dir, patch)) : null,
      })
    }
  }
  return rows
}

/**
 * 给宿主组装告警分类：
 *   optional —— 该 id 存在于某个**未启用**的可选 bundle 里（上游行为，可忽略）
 *   missing  —— 本机任何 bundle 都没有这个 id（上游版本差异，等升级）
 */
export function classifyComposeWarnings({ warnings = [], aiScope = '', profileBundles = [], dshHome = '', profile = '' } = {}) {
  // 每个 id 在 bundle patch 里长什么样：是"插一行插件"（有 name）还是"只关掉它"（disabled: true）
  const blocks = new Map()                                   // id → [{ bundle, hasName }]
  // 三个地方都可能有 bundle 的 patch：全局 aiScope、profile 自己的 node_modules（dsh-tui 这种前端包在这）
  const patchFiles = []
  if (isDir(aiScope)) {
    for (const entry of readdirSync(aiScope)) {
      const file = path.join(aiScope, entry, 'cordis.patch.yml')
      if (existsSync(file)) patchFiles.push({ bundle: entry, file })
    }
  }
  if (dshHome && profile) {
    for (const bundle of profileBundles) {
      const file = path.join(dshHome, 'profiles', profile, 'node_modules', bundle, 'cordis.patch.yml')
      if (existsSync(file)) patchFiles.push({ bundle: String(bundle).split('/').pop(), file })
    }
  }
  {
    for (const { bundle, file } of patchFiles) {
      const patchFile = file
      const entry = bundle
      const lines = readText(patchFile).split('\n')
      let current = null
      const flush = () => {
        if (!current) return
        const list = blocks.get(current.id) || []
        list.push({ bundle: entry, hasName: current.hasName })
        blocks.set(current.id, list)
        current = null
      }
      for (const line of lines) {
        const idMatch = /^\s*-\s*id:\s*([\w.@/-]+)\s*$/.exec(line)
        if (idMatch) { flush(); current = { id: idMatch[1], hasName: false }; continue }
        if (current && /^\s*name:\s*\S/.test(line)) current.hasName = true
      }
      flush()
    }
  }
  const enabled = new Set((profileBundles || []).map(name => String(name).split('/').pop()))

  const rows = []
  for (const line of warnings) {
    const match = /patch: entry "([^"]+)" not found/.exec(line)
    if (!match) { rows.push({ kind: 'other', id: '', detail: line }); continue }
    const id = match[1]
    const sources = blocks.get(id) || []
    const inserts = sources.filter(item => item.hasName)
    const usedByEnabled = inserts.some(item => enabled.has(item.bundle))
    // 只被"disabled: true"引用、而本版本根本没有这个条目 → 关了也不存在，纯无害
    const kind = sources.length === 0 ? 'missing'
      : inserts.length === 0 ? 'harmless'
        : usedByEnabled ? 'missing' : 'optional'
    rows.push({ kind, id, bundles: sources.map(item => item.bundle), detail: line })
  }
  const pick = kind => rows.filter(row => row.kind === kind).map(row => row.id || row.detail)
  return {
    rows,
    optional: pick('optional'),
    harmless: pick('harmless'),
    missing: pick('missing'),
  }
}

/** 从生效行块里读一个键的当前值。 */
export function readEffectiveValue(effective, row, key) {
  const block = effective.get(row)
  if (!block) return undefined
  const text = String(block.text || '')
  const parsed = extractBlocks(text).get(row)
  if (!parsed) return undefined
  const values = configValues(text.split(/\r?\n/), parsed)
  if (values.__expr) {
    const match = new RegExp(`"${key}"\\s*:\\s*("([^"]*)"|true|false|[0-9]+)`).exec(text)
    return match ? match[1].replace(/^"|"$/g, '') : '(在表达式里)'
  }
  return values[key]
}

/**
 * 单端体检：对一个 profile 跑完整检查表（宿主 / 配置层 / 能力 / 姿态 / 技能 / 插件 / 补丁引擎）。
 * 宿主级信息（scope / dshVersion / profiles）由外层算好传入，多端时不重复探测。
 * @param {{ aiScope?:string, dshHome:string, profile?:string, home?:string, env?:object, scope?:string, dshVersion?:string, profiles?:object[] }} options
 */
export function doctorSurface({ aiScope, dshHome, profile = 'dsh-tui', home = os.homedir(), env = process.env, scope: knownScope, dshVersion: knownVersion, profiles: knownProfiles } = {}) {
  const roots = knownScope === undefined ? discoverRoots({ env, home }) : []
  const scope = knownScope ?? (aiScope || roots[0]?.aiScope || '')
  const dshVersion = knownVersion ?? (roots[0]?.dshVersion || String(readJson(path.join(scope, 'dsh', 'package.json'))?.version || ''))

  const layers = loadLayers({ aiScope: scope, dshHome, profile })
  const rows = mergedRows(layers)
  const packages = new Set(scope && isDir(scope) ? readdirSync(scope) : [])
  const profiles = knownProfiles ?? listProfiles({ dshHome })
  const checks = []
  const push = (id, title, lvl, detail, fix = '') => checks.push({ id, title, level: lvl, detail, fix })

  // 0 dshHome
  push('host.dshHome', '数据目录', isDir(dshHome) ? 'ok' : 'error',
    dshHome, isDir(dshHome) ? '' : 'DSH_HOME 指向的目录不存在')

  // 1 宿主与作用域
  push('host.dsh', '宿主 dsh', dshVersion ? 'ok' : 'error',
    dshVersion ? `版本 ${dshVersion}` : '没找到 npm 全局安装的 dsh',
    dshVersion ? '' : 'npm i -g @deepseek-ai/dsh')
  push('host.scope', '补丁作用域', scope && isDir(scope) ? 'ok' : 'error',
    scope || '缺失：解甲无法落地', scope ? '' : '检查 DSH_BASE 或重装 dsh')

  // 2 配置层
  push('config.layers', '配置层', layers.length ? 'ok' : 'warn',
    layers.map(layer => `${layer.label}:${layer.rows.size} 行`).join(' → ') || '没读到任何 patch 层',
    layers.length ? '' : '确认 profile 与 bundle 已安装')

  // 3 能力（四层降级链）
  const patchRows = listPatches({ aiScope: scope })
  const appliedPatches = new Set(patchRows.filter(item => item.state === 'applied').map(item => item.id))
  const capabilities = resolveAll({ rows, packages, patches: appliedPatches })
  for (const capability of capabilities) {
    // 权衡项（如 P7 关运行时上下文代价太大）：按设计保留时报 ok 并写明原因，不当缺口；其余 partial 仍是 warn
    const byDesign = capability.tradeoff === true && capability.level === 'partial' && capability.available
    const level = capability.level === 'full' || byDesign ? 'ok' : 'warn'
    push(`capability.${capability.id}`, `${capability.effect} ${capability.title}`, level,
      capability.available
        ? `走 ${capability.layer}（${capability.level}）：${capability.reason}${byDesign ? ` —— 按设计：${capability.note}` : ''}`
        : `不可用：${capability.reason}`,
      capability.available ? '' : '等 D5 补丁引擎，或换实现层')
  }

  // 3.5 宿主配置组装告警：分「未启用可选 bundle」与「真缺包」两类
  const smoke = dumpConfigSmoke({ dshHome, profile })
  const classified = classifyComposeWarnings({
    warnings: smoke.warnings || [],
    aiScope: scope,
    profileBundles: profiles.find(item => item.name === profile)?.bundles || [],
    dshHome,
    profile,
  })
  const composeLevel = !smoke.ok ? 'error' : classified.missing.length ? 'warn' : 'ok'
  const composeDetail = !smoke.ok
    ? `dump-config 失败：${smoke.stderr || smoke.error}`
    : classified.missing.length
      ? `真缺包 ${classified.missing.length} 个：${classified.missing.slice(0, 3).join(', ')}（上游版本差异，等任一侧发版）`
      : classified.harmless.length
        ? `${classified.harmless.length} 条是上游 bundle 关掉本版本没有的条目（${classified.harmless.slice(0, 3).join(', ')}），无实际影响`
        : classified.optional.length
          ? `仅 ${classified.optional.length} 条指向未启用的可选 bundle：${classified.optional.slice(0, 3).join(', ')}（可忽略）`
          : '无告警'
  push('host.compose', '宿主配置组装', composeLevel, composeDetail,
    classified.missing.length ? 'dsh-tui 与 dsh 版本差异，升级任一侧后消失' : '')

  // 4 姿态
  const posture = readPosture({ dshHome })
  const postureFilePath = postureFile({ dshHome })
  const patchFile = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  const patchText = readText(patchFile)
  const applied = patchText.includes(MANAGED_START)
  push('posture.file', '姿态文件', existsSync(postureFilePath) ? 'ok' : 'warn',
    existsSync(postureFilePath) ? postureFilePath : '还没设置过姿态',
    existsSync(postureFilePath) ? '' : 'dshc posture set approval=never sandbox=danger-full-access')
  push('posture.applied', '姿态已写入 profile', applied ? 'ok' : 'warn',
    applied ? patchFile : '托管段不存在', applied ? '' : 'dshc posture apply')

  const effective = effectiveBlocks({ aiScope: scope, dshHome, profile })
  const actualApproval = String(readEffectiveValue(effective, 'approval', 'policy') || '')
  const literal = /^'?([a-z-]+)'?$/.exec(actualApproval.trim())
  const matches = literal ? literal[1] === posture.approval : null
  push('posture.matches', '当前配置符合姿态', matches === true ? 'ok' : 'warn',
    literal
      ? `期望 approval=${posture.approval}，实际 ${literal[1]}`
      : `期望 approval=${posture.approval}，实际是表达式（由运行时决定）→ 用 dshc posture verify 复核`,
    matches === true ? '' : 'dshc posture apply（或 verify）')

  // 5 技能
  const skills = checkSkills({ dshHome })
  push('skills.dir', '技能目录', skills.missing || skills.broken.length ? 'warn' : 'ok',
    skills.missing ? '没有 skills 目录' : `${skills.count} 个技能${skills.broken.length ? `，断链 ${skills.broken.length} 个` : ''}`,
    skills.broken.length ? `断链：${skills.broken.slice(0, 3).map(item => item.name).join(', ')}` : '')

  // 6 插件
  const plugins = checkPlugins({ dshHome, profiles })
  const notInstalled = plugins.filter(item => !item.installed)
  const badPatch = plugins.filter(item => item.installed && item.bundlePatch && item.bundlePatchExists === false)
  push('plugins.health', '插件装载', notInstalled.length || badPatch.length ? 'warn' : 'ok',
    `${plugins.length} 条依赖${notInstalled.length ? `，未装 ${notInstalled.length}` : ''}${badPatch.length ? `，bundle patch 缺失 ${badPatch.length}` : ''}`,
    notInstalled.length ? 'dsh plugin --profile <p> add <包>' : badPatch.length ? '重装对应插件' : '')

  // 7 补丁引擎
  const readyCount = patchRows.filter(item => item.state === 'ready').length
  const drifted = patchRows.filter(item => item.state === 'drifted' || item.state === 'ambiguous')
  push('engine.patch', 'L4 补丁引擎',
    drifted.length ? 'warn' : 'ok',
    `${patchRows.length} 条声明补丁：已应用 ${appliedPatches.size} · 可打 ${readyCount}${drifted.length ? ` · 需处理 ${drifted.length}` : ''}`,
    drifted.length ? `检查：${drifted.map(item => item.id).join(', ')}` : '')

  const summary = {
    ok: checks.filter(check => check.level === 'ok').length,
    warn: checks.filter(check => check.level === 'warn').length,
    error: checks.filter(check => check.level === 'error').length,
    info: checks.filter(check => check.level === 'info').length,
    capabilities: {
      full: capabilities.filter(item => item.level === 'full').length,
      partial: capabilities.filter(item => item.level === 'partial').length,
      none: capabilities.filter(item => item.level === 'none').length,
    },
  }
  return {
    ok: summary.error === 0,
    generatedAt: new Date().toISOString(),
    host: { dshVersion, aiScope: scope, dshHome, profile },
    checks,
    summary,
    capabilities,
  }
}

/**
 * 体检（主入口）：按出口分组。指定 profile 就只看那一端；否则遍历全部受管出口（tui + web，见 MANAGED_SURFACES）。
 * 顶层 checks / summary / capabilities 是第一端（默认 tui）的，兼容只认单端形状的调用方；分端结果看 surfaces。
 * @param {{ aiScope?:string, dshHome:string, profile?:string, home?:string, env?:object }} options
 */
export function doctor({ aiScope, dshHome, profile, home = os.homedir(), env = process.env } = {}) {
  const roots = discoverRoots({ env, home })
  const scope = aiScope || roots[0]?.aiScope || ''
  const dshVersion = roots[0]?.dshVersion || String(readJson(path.join(scope, 'dsh', 'package.json'))?.version || '')
  const profiles = listProfiles({ dshHome })
  const targets = profile
    ? [{ surface: surfaceOf(profile), profile }]
    : managedSurfaces({ dshHome }).filter(item => item.exists)
  const shared = { aiScope, dshHome, home, env, scope, dshVersion, profiles }
  const surfaces = targets.map(({ surface, profile: target }) => {
    const result = doctorSurface({ ...shared, profile: target })
    return { name: surface, surface, profile: target, ok: result.ok, checks: result.checks, summary: result.summary, capabilities: result.capabilities }
  })
  const first = surfaces[0]
  return {
    ok: surfaces.length > 0 && surfaces.every(item => item.ok),
    generatedAt: new Date().toISOString(),
    host: { dshVersion, aiScope: scope, dshHome, profile: first?.profile || profile || 'dsh-tui' },
    checks: first ? first.checks : [],
    summary: first ? first.summary : { ok: 0, warn: 0, error: 1, info: 0, capabilities: { full: 0, partial: 0, none: 0 } },
    capabilities: first ? first.capabilities : [],
    surfaces,
  }
}
