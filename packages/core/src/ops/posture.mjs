/**
 * posture 相关 op：读姿态、出计划、落盘、回滚、复核。
 * 写操作只有 apply / revert，且都带备份。
 */
import { discoverRoots } from '../registry/roots.mjs'
import { dumpConfigSmoke } from '../engine/smoke.mjs'
import { getSchema } from '../engine/schema.mjs'
import {
  planPosture, applyPlan, revertPlan, verifyPosture, currentPosture,
  readPosture, writePosture, defaultPosture, postureFile,
} from '../engine/posture.mjs'

function context(ctx) {
  const roots = discoverRoots({ env: ctx.env, home: ctx.home })
  return { aiScope: roots[0]?.aiScope || '', dshHome: ctx.dshHome, profile: ctx.profile }
}

function withPosture(ctx, args) {
  const base = readPosture({ dshHome: ctx.dshHome })
  return args.posture ? { ...base, ...args.posture, prompt: { ...base.prompt, ...(args.posture.prompt || {}) } } : base
}

export const postureHandlers = {
  'posture.show': (ctx, args = {}) => {
    const scope = context({ ...ctx, profile: args.profile || ctx.profile })
    return {
      file: postureFile({ dshHome: ctx.dshHome }),
      desired: withPosture(ctx, { posture: args.posture }),
      current: currentPosture(scope),
    }
  },

  'posture.diff': (ctx, args = {}) => {
    const scope = { ...context({ ...ctx, profile: args.profile || ctx.profile }) }
    const posture = withPosture(ctx, args)
    const loaded = getSchema({ dshHome: ctx.dshHome, profile: scope.profile })
    const plan = planPosture({ posture, ...scope, schema: loaded.ok ? loaded.schema : null })
    return { posture, schemaChecked: loaded.ok, ...plan }
  },

  'posture.apply': (ctx, args = {}) => {
    const scope = { ...context({ ...ctx, profile: args.profile || ctx.profile }) }
    const posture = withPosture(ctx, args)
    const loaded = getSchema({ dshHome: ctx.dshHome, profile: scope.profile })
    const plan = planPosture({ posture, ...scope, schema: loaded.ok ? loaded.schema : null })
    if (!plan.rows.length) return { ok: false, error: '没有可写入的行', warnings: plan.warnings }

    // 干跑：只出计划，不落盘
    if (args.dryRun) return { ok: true, dryRun: true, rows: plan.rows.map(row => row.row), changes: plan.rows, warnings: plan.warnings, file: plan.file }

    const written = applyPlan(plan)

    // 写后冒烟：配置组装失败就自动回滚，绝不把宿主留在坏状态
    const smoke = dumpConfigSmoke({ dshHome: ctx.dshHome, profile: scope.profile })
    if (!smoke.ok) {
      const rolled = revertPlan({ dshHome: ctx.dshHome, profile: scope.profile })
      return {
        ok: false,
        error: `写入后 dump-config 失败，已自动回滚：${smoke.stderr || smoke.error || '未知错误'}`,
        smoke,
        rolledBack: rolled,
        file: plan.file,
      }
    }
    writePosture({ dshHome: ctx.dshHome }, posture)
    return { ok: true, posture, ...written, rows: plan.rows.map(row => row.row), warnings: plan.warnings, smoke }
  },

  'posture.revert': (ctx, args = {}) => {
    const profile = args.profile || ctx.profile
    return { ok: true, ...revertPlan({ dshHome: ctx.dshHome, profile }) }
  },

  'posture.verify': (ctx, args = {}) => {
    const scope = context({ ...ctx, profile: args.profile || ctx.profile })
    const posture = withPosture(ctx, args)
    return verifyPosture({ posture, dshHome: scope.dshHome, profile: scope.profile })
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
