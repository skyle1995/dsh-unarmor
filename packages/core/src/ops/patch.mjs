/**
 * 补丁相关 op：状态 / 应用 / 还原 / 迁移审计，以及旧引擎的 apply|revert。
 */
import { discoverRoots } from '../registry/roots.mjs'
import { dumpConfigSmoke } from '../engine/smoke.mjs'
import * as enginePatch from '../engine/patch.mjs'
import { findLegacyBin } from './legacy.mjs'
import { spawnSync } from 'node:child_process'

function scopeOf(ctx, args) {
  const roots = discoverRoots({ env: ctx.env, home: ctx.home })
  return { aiScope: args.aiScope || roots[0]?.aiScope || '', roots }
}

export const patchHandlers = {
  'patches.list': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    const overrides = enginePatch.readAnchors({ dshHome: ctx.dshHome })
    return { aiScope, patches: enginePatch.list({ aiScope, overrides }), legacy: enginePatch.audit({ aiScope, limit: 500 }) }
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

  'patches.audit': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    return enginePatch.audit({ aiScope, limit: args.limit || 500 })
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

  /** 旧引擎的 apply/revert：只用于迁移（先把它的补丁清干净再上我们的）。 */
  'legacy.run': (ctx, args = {}) => {
    const { aiScope } = scopeOf(ctx, args)
    const bin = findLegacyBin({ dshHome: ctx.dshHome, repoRoot: ctx.repoRoot, env: ctx.env })
    if (!bin) return { ok: false, error: '未找到旧引擎（dsh-purge-*）' }
    if (!aiScope) return { ok: false, error: '没有安装根' }
    const flag = args.action === 'revert' ? '--revert' : '--apply'
    const result = spawnSync(process.execPath, [bin, flag], {
      env: { ...process.env, DSH_BASE: aiScope, DSH_HOME: ctx.dshHome },
      encoding: 'utf8',
      timeout: 600000,
      windowsHide: true,
    })
    return {
      ok: result.status === 0,
      action: args.action || 'apply',
      code: result.status,
      stdout: String(result.stdout || '').slice(-2000),
      stderr: String(result.stderr || '').slice(-2000),
    }
  },
}
