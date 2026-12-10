/**
 * 补丁相关 op：状态 / 应用 / 还原 / 重锚建议。
 */
import { discoverRoots } from '../registry/roots.mjs'
import { dumpConfigSmoke } from '../engine/smoke.mjs'
import * as enginePatch from '../engine/patch.mjs'
import { spawnSync } from 'node:child_process'

function scopeOf(ctx, args) {
  const roots = discoverRoots({ env: ctx.env, home: ctx.home })
  return { aiScope: args.aiScope || roots[0]?.aiScope || '', roots }
}

export const patchHandlers = {
  'patches.list': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    const overrides = enginePatch.readAnchors({ dshHome: ctx.dshHome })
    return { aiScope, patches: enginePatch.list({ aiScope, overrides }) }
  },

  /** 重锚：写入锚点覆盖（不改代码）。anchor 传空表示清除覆盖。 */
  'patches.anchor': (ctx, args = {}) => {
    if (!args.id) return { ok: false, error: '需要 id' }
    const overrides = enginePatch.readAnchors({ dshHome: ctx.dshHome })
    if (args.anchor) overrides[args.id] = { anchor: String(args.anchor) }
    else delete overrides[args.id]
    const file = enginePatch.writeAnchors({ dshHome: ctx.dshHome }, overrides)
    return { ok: true, file, overrides }
  },

  /** 重锚建议：列出目标文件里含关键词的唯一候选行。 */
  'patches.suggest': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    const patch = enginePatch.PATCHES.find(item => item.id === args.id)
    if (!patch) return { ok: false, error: `未知补丁: ${args.id}` }
    return enginePatch.suggestAnchors({ aiScope, patch, keyword: args.keyword })
  },

  'patches.apply': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    const overrides = enginePatch.readAnchors({ dshHome: ctx.dshHome })
    const plan = enginePatch.list({ aiScope, overrides })
    if (args.dryRun) return { ok: true, dryRun: true, plan }

    const result = enginePatch.apply({ aiScope, only: args.only, overrides })
    if (!result.ok) return result

    // 写后冒烟：启动组装失败自动回滚
    const profile = args.profile || ctx.profile
    const smoke = dumpConfigSmoke({ dshHome: ctx.dshHome, profile })
    if (!smoke.ok) {
      const rolled = enginePatch.revert({ aiScope })
      return { ok: false, error: `打完补丁后 dump-config 失败，已自动回滚：${smoke.stderr || smoke.error}`, smoke, rolledBack: rolled }
    }
    return { ...result, smoke }
  },

  'patches.revert': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    const overrides = enginePatch.readAnchors({ dshHome: ctx.dshHome })
    return enginePatch.revert({ aiScope, overrides })
  },
}
