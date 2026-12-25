/**
 * posture 相关 op：读姿态、出计划、落盘、回滚、复核。
 * 写操作只有 apply / revert，且都带备份。
 *
 * 按出口落地：姿态文件是同一份意图，不传 profile 时一次写到全部受管出口（tui + web），
 * 某一端写后冒烟失败只回滚那一端、不拖累另一端；传了 profile 就只看那一端（调试 / 单端）。
 */
import { discoverRoots } from '../registry/roots.mjs'
import { surfaceOf, managedSurfaces } from '../registry/profiles.mjs'
import { dumpConfigSmoke } from '../engine/smoke.mjs'
import { getSchema } from '../engine/schema.mjs'
import {
  planPosture, applyPlan, revertPlan, verifyPosture, currentPosture,
  readPosture, writePosture, defaultPosture, postureFile,
} from '../engine/posture.mjs'

function context(ctx, profile) {
  const roots = discoverRoots({ env: ctx.env, home: ctx.home })
  return { aiScope: roots[0]?.aiScope || '', dshHome: ctx.dshHome, profile }
}

function withPosture(ctx, args) {
  const base = readPosture({ dshHome: ctx.dshHome })
  return args.posture ? { ...base, ...args.posture, prompt: { ...base.prompt, ...(args.posture.prompt || {}) } } : base
}

/**
 * 本次操作要落地的目标：指定了 profile 就只看它，否则遍历全部受管出口（只取 profile 目录存在的）。
 * @returns {{ surface: string, profile: string }[]}
 */
export function postureTargets(ctx, args = {}) {
  if (args.profile) return [{ surface: surfaceOf(args.profile), profile: args.profile }]
  return managedSurfaces({ dshHome: ctx.dshHome })
    .filter(item => item.exists)
    .map(({ surface, profile }) => ({ surface, profile }))
}

function showOne(ctx, profile) {
  return currentPosture(context(ctx, profile))
}

/** 单端：出写入计划（顺带校验 schema）。 */
function planOne(ctx, profile, posture) {
  const scope = context(ctx, profile)
  const loaded = getSchema({ dshHome: ctx.dshHome, profile })
  const plan = planPosture({ posture, ...scope, schema: loaded.ok ? loaded.schema : null })
  return { plan, schemaChecked: loaded.ok }
}

/**
 * 单端：落盘 + 写后冒烟。配置组装失败就自动回滚，绝不把宿主留在坏状态。
 * @returns {{ ok: boolean, surface: string, profile: string, file: string, rows: string[], warnings: string[], error?: string }}
 */
function applyOne(ctx, profile, posture, { dryRun = false } = {}) {
  const { plan, schemaChecked } = planOne(ctx, profile, posture)
  const base = { surface: surfaceOf(profile), profile, file: plan.file, schemaChecked, warnings: plan.warnings }
  if (!plan.rows.length) return { ...base, ok: false, error: '没有可写入的行', rows: [] }
  // 干跑：只出计划，不落盘
  if (dryRun) return { ...base, ok: true, dryRun: true, rows: plan.rows.map(row => row.row), changes: plan.rows }

  const written = applyPlan(plan)
  const smoke = dumpConfigSmoke({ dshHome: ctx.dshHome, profile })
  if (!smoke.ok) {
    const rolledBack = revertPlan({ dshHome: ctx.dshHome, profile })
    return {
      ...base,
      ok: false,
      error: `写入后 dump-config 失败，已自动回滚：${smoke.stderr || smoke.error || '未知错误'}`,
      smoke,
      rolledBack,
      rows: [],
    }
  }
  return { ...base, ok: true, ...written, rows: plan.rows.map(row => row.row), smoke }
}

/** 把分端结果收成 { profile: result }，并把第一端平铺到顶层（兼容只认单端形状的调用方）。 */
function bySurface(targets, results) {
  const surfaces = Object.fromEntries(results.map((result, index) => [targets[index].profile, result]))
  return { surfaces, head: results[0] }
}

const NO_TARGET = { ok: false, error: '没有可落地的出口：profiles/ 下既没有 dsh-tui 也没有 web', rows: [], warnings: [] }

export const postureHandlers = {
  'posture.show': (ctx, args = {}) => {
    const desired = withPosture(ctx, { posture: args.posture })
    const targets = postureTargets(ctx, args)
    const { surfaces, head } = bySurface(targets, targets.map(({ surface, profile }) => ({ surface, profile, current: showOne(ctx, profile) })))
    return { file: postureFile({ dshHome: ctx.dshHome }), desired, current: head ? head.current : {}, surfaces }
  },

  'posture.diff': (ctx, args = {}) => {
    const posture = withPosture(ctx, args)
    const targets = postureTargets(ctx, args)
    const { surfaces, head } = bySurface(targets, targets.map(({ surface, profile }) => {
      const { plan, schemaChecked } = planOne(ctx, profile, posture)
      return { surface, profile, rows: plan.rows.map(row => row.row), changes: plan.rows, warnings: plan.warnings, file: plan.file, schemaChecked }
    }))
    const flat = head ? { rows: head.rows, changes: head.changes, warnings: head.warnings, file: head.file, schemaChecked: head.schemaChecked } : { rows: [], changes: [], warnings: [], schemaChecked: false }
    return { posture, ...flat, surfaces }
  },

  'posture.apply': (ctx, args = {}) => {
    const posture = withPosture(ctx, args)
    const targets = postureTargets(ctx, args)
    if (!targets.length) return { ok: false, posture, ...NO_TARGET, surfaces: {} }
    const results = targets.map(({ profile }) => applyOne(ctx, profile, posture, { dryRun: args.dryRun === true }))
    const { surfaces, head } = bySurface(targets, results)
    const failures = results.filter(result => !result.ok).map(result => ({ profile: result.profile, error: result.error, rolledBack: result.rolledBack }))
    // 姿态文件记的是意图：至少一端写成功才更新；干跑不动文件
    if (!args.dryRun && results.some(result => result.ok)) writePosture({ dshHome: ctx.dshHome }, posture)
    return { ok: failures.length === 0, posture, ...head, surfaces, failures }
  },

  'posture.revert': (ctx, args = {}) => {
    const targets = postureTargets(ctx, args)
    if (!targets.length) return { ok: true, removed: false, surfaces: {} }
    const results = targets.map(({ surface, profile }) => ({ surface, profile, ...revertPlan({ dshHome: ctx.dshHome, profile }) }))
    const { surfaces, head } = bySurface(targets, results)
    return { ok: true, ...head, removed: results.some(result => result.removed), surfaces }
  },

  'posture.verify': (ctx, args = {}) => {
    const posture = withPosture(ctx, args)
    const targets = postureTargets(ctx, args)
    const results = targets.map(({ surface, profile }) => ({ surface, profile, ...verifyPosture({ posture, dshHome: ctx.dshHome, profile }) }))
    const { surfaces, head } = bySurface(targets, results)
    const flat = head ? { checks: head.checks, error: head.error } : { checks: [], error: NO_TARGET.error }
    return { ok: results.length > 0 && results.every(result => result.ok !== false), posture, ...flat, surfaces }
  },

  'posture.set': (ctx, args = {}) => {
    const posture = withPosture(ctx, {})
    for (const [key, value] of Object.entries(args.set || {})) {
      if (key === 'approval' || key === 'sandbox') posture[key] = value
      else if (key === 'includeHarnessIdentity') posture.prompt.includeHarnessIdentity = value === true || value === 'true'
      else if (key === 'includeRuntimeContext') posture.prompt.includeRuntimeContext = value === true || value === 'true'
      else if (key === 'personaPrefix') posture.prompt.personaPrefix = String(value)
      else if (key === 'disableRows') posture.disableRows = Array.isArray(value) ? value : String(value).split(',').filter(Boolean)
      else if (key === 'subagentMaxDepth') posture.limits = { ...posture.limits, subagentMaxDepth: Number(value) }
      else if (key === 'subagentMaxActive') posture.limits = { ...posture.limits, subagentMaxActive: Number(value) }
      else return { ok: false, error: `未知姿态键 ${key}` }
    }
    const file = writePosture({ dshHome: ctx.dshHome }, posture)
    return { ok: true, file, posture, defaults: defaultPosture() }
  },
}
