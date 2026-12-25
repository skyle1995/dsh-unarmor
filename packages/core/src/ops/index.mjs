/**
 * op 分发：协议里声明的每个 op 都必须在这里有实现（测试会强制校验）。
 */
import { discoverRoots } from '../registry/roots.mjs'
import { listProfiles } from '../registry/profiles.mjs'
import { capabilityTable } from '../registry/capabilities.mjs'
import { buildState } from '../state.mjs'
import * as pluginsOps from './plugins.mjs'
import * as skillsOps from './skills.mjs'
import * as mcpOps from './mcp.mjs'
import * as catalogOps from './catalog.mjs'
import { runSelftest } from './selftest.mjs'
import { livecheck } from './livecheck.mjs'
import * as livecheckOps from './livecheck.mjs'
import * as canaryOps from './canary.mjs'
import * as sessionsOps from './sessions.mjs'
import * as backupOps from './backup.mjs'
import * as registryOps from './registry.mjs'
import { list as listPlugins } from './plugins.mjs'
import { probe as probeEngine } from '../engine/probe.mjs'
import { doctor as runDoctor } from '../engine/doctor.mjs'
import { postureHandlers } from './posture.mjs'
import { patchHandlers } from './patch.mjs'
import * as webOps from './web.mjs'
import { discoverRoots as discoverRootsForProbe } from '../registry/roots.mjs'

/**
 * @param {object} ctx { env, home, dshHome, profile, repoRoot }
 */
export const HANDLERS = {
  ...postureHandlers,
  ...patchHandlers,
  'state.get': ctx => buildState(ctx),
  'hosts.list': ctx => ({ hosts: discoverRoots({ env: ctx.env, home: ctx.home }) }),
  'profiles.list': ctx => ({ profiles: listProfiles({ dshHome: ctx.dshHome }) }),
  'capabilities.get': () => ({ capabilities: capabilityTable() }),
  'sessions.list': ctx => sessionsOps.list({ dshHome: ctx.dshHome, env: ctx.env }),
  'sessions.read': (ctx, args = {}) => sessionsOps.read({ dshHome: ctx.dshHome }, args),
  'sessions.rename': (ctx, args = {}) => sessionsOps.rename({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'sessions.archive': (ctx, args = {}) => sessionsOps.archive({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'sessions.restore': (ctx, args = {}) => sessionsOps.restore({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'sessions.remove': (ctx, args = {}) => sessionsOps.remove({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'sessions.pin': (ctx, args = {}) => sessionsOps.pin({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'sessions.export': (ctx, args = {}) => sessionsOps.exportMarkdown({ dshHome: ctx.dshHome }, args),
  'sessions.batch': (ctx, args = {}) => sessionsOps.batch({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'sessions.removeWorkspace': (ctx, args = {}) => sessionsOps.removeWorkspace({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'engine.livecheck': (ctx, args = {}) => livecheckOps.livecheck(ctx, args),
  'engine.livecheckArm': (ctx, args = {}) => livecheckOps.livecheckArm({ dshHome: ctx.dshHome, port: ctx.port }, args),
  'engine.livecheckPoll': ctx => livecheckOps.livecheckPoll({ dshHome: ctx.dshHome }),
  'engine.livecheckClear': ctx => livecheckOps.livecheckClear({ dshHome: ctx.dshHome }),
  'engine.canaryArm': (ctx, args = {}) => canaryOps.canaryArm({ dshHome: ctx.dshHome }, args),
  'engine.canaryPoll': ctx => canaryOps.canaryPoll({ dshHome: ctx.dshHome }),
  'engine.canaryClear': ctx => canaryOps.canaryClear({ dshHome: ctx.dshHome }),
  'engine.selftest': (ctx, args = {}) => runSelftest(
    { dshHome: ctx.dshHome, profile: ctx.profile, env: ctx.env },
    { write: args.write === true, probe: args.probe === true },
  ),
  'engine.doctor': (ctx, args = {}) => {
    const roots = discoverRootsForProbe({ env: ctx.env, home: ctx.home })
    return runDoctor({
      aiScope: roots[0]?.aiScope || '',
      dshHome: ctx.dshHome,
      profile: args.profile,            // 不指定就按出口分组（tui + web）；指定了只看那一端
      home: ctx.home,
      env: ctx.env,
    })
  },
  'engine.probe': (ctx, args = {}) => {
    const roots = discoverRootsForProbe({ env: ctx.env, home: ctx.home })
    const aiScope = roots[0]?.aiScope || ''
    return probeEngine({ aiScope, dshHome: ctx.dshHome, profile: args.profile, home: ctx.home })
  },
  // web 出口的进程管理（PLAN 里 [surfaces.web] restart = "process"）
  'web.status': ctx => webOps.status({ dshHome: ctx.dshHome }),
  'web.start': (ctx, args = {}) => webOps.start({ dshHome: ctx.dshHome }, { port: args.port, env: ctx.env }),
  'web.stop': ctx => webOps.stop({ dshHome: ctx.dshHome }),
  'web.restart': (ctx, args = {}) => webOps.restart({ dshHome: ctx.dshHome }, { port: args.port, env: ctx.env }),
  'registry.status': ctx => registryOps.status({ dshHome: ctx.dshHome }, { env: ctx.env }),
  'registry.absorb': ctx => {
    const registry = registryOps.absorb({ dshHome: ctx.dshHome })
    const written = registryOps.write({ dshHome: ctx.dshHome }, registry)
    return {
      ok: true,
      ...written,
      counts: { mcp: Object.keys(registry.mcp).length, skills: Object.keys(registry.skills).length, plugins: Object.keys(registry.plugins).length },
    }
  },
  'registry.getMcp': (ctx, args) => registryOps.getMcp({ dshHome: ctx.dshHome }, args),
  'registry.upsertMcp': (ctx, args) => registryOps.upsertMcp({ dshHome: ctx.dshHome }, args),
  'registry.removeMcp': (ctx, args) => registryOps.removeMcp({ dshHome: ctx.dshHome }, args),
  'registry.setMcpEnabled': (ctx, args) => registryOps.setMcpEnabled({ dshHome: ctx.dshHome }, args),
  'registry.removeEntry': (ctx, args) => registryOps.removeEntry({ dshHome: ctx.dshHome }, args),
  'registry.render': (ctx, args = {}) => registryOps.render({ dshHome: ctx.dshHome }, { dryRun: args.dryRun === true }),

  'backup.create': (ctx, args = {}) => backupOps.create({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'backup.list': ctx => backupOps.list({ dshHome: ctx.dshHome }),
  'backup.restore': (ctx, args = {}) => backupOps.restore({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'backup.remove': (ctx, args = {}) => backupOps.remove({ dshHome: ctx.dshHome }, args),

  'catalog.mcp.list': (ctx, args = {}) => catalogOps.listMcp({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }),
  'catalog.mcp.install': (ctx, args) => catalogOps.installMcp({ dshHome: ctx.dshHome }, args),
  'catalog.plugins.list': (ctx, args = {}) => catalogOps.listPlugins({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }),
  'catalog.plugins.install': (ctx, args) => catalogOps.installPlugin({ dshHome: ctx.dshHome }, args),

  'catalog.skills.list': ctx => catalogOps.listSkills({ dshHome: ctx.dshHome }),
  'catalog.skills.install': (ctx, args) => catalogOps.installSkill({ dshHome: ctx.dshHome }, args),
  'catalog.sources': ctx => ({ ...catalogOps.readSources({ dshHome: ctx.dshHome }), cacheDir: catalogOps.cacheDir({ dshHome: ctx.dshHome }), activeDir: catalogOps.catalogDir({ dshHome: ctx.dshHome }), defaults: catalogOps.DEFAULT_STORE_REPO }),
  'catalog.update': ctx => catalogOps.update({ dshHome: ctx.dshHome }),
  'catalog.syncSkillsRepo': (ctx, args) => catalogOps.syncSkillsRepo({ dshHome: ctx.dshHome }, args),

  'mcp.list': (ctx, args = {}) => mcpOps.list({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile, env: ctx.env }),
  'mcp.setEnabled': (ctx, args) => mcpOps.setEnabled({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.add': (ctx, args) => mcpOps.add({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.update': (ctx, args) => mcpOps.update({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.remove': (ctx, args) => mcpOps.remove({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.get': (ctx, args) => mcpOps.get({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.copyFromProfile': (ctx, args = {}) => mcpOps.copyFromProfile({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.probe': async (ctx, args = {}) => mcpOps.probe({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, args),
  'mcp.probeCache': ctx => ({ cache: mcpOps.readProbeCache({ dshHome: ctx.dshHome }), file: mcpOps.probeCacheFile({ dshHome: ctx.dshHome }) }),
  'mcp.credentials': (ctx, args = {}) => mcpOps.credentials({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, { reveal: args.reveal === true }),
  'mcp.migrateSecrets': (ctx, args = {}) => mcpOps.migrateSecrets({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, { apply: args.apply === true }),
  'mcp.secretSet': (ctx, args) => mcpOps.secretSet({ dshHome: ctx.dshHome }, args),
  'mcp.secretRemove': (ctx, args) => mcpOps.secretRemove({ dshHome: ctx.dshHome }, args),
  'mcp.bridgeStatus': ctx => mcpOps.bridgeStatus({ dshHome: ctx.dshHome }),
  'mcp.audit': (ctx, args = {}) => mcpOps.audit({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }),
  'mcp.normalize': (ctx, args = {}) => mcpOps.normalize({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }, { apply: args.apply === true }),

  'skills.list': ctx => ({ skills: skillsOps.list({ dshHome: ctx.dshHome }) }),
  'skills.all': ctx => ({ skills: skillsOps.listAll({ dshHome: ctx.dshHome }) }),
  'skills.setInvocation': (ctx, args = {}) => skillsOps.setInvocation({ dshHome: ctx.dshHome }, args),
  'skills.read': (ctx, args) => skillsOps.read({ dshHome: ctx.dshHome }, args),
  'skills.write': (ctx, args) => skillsOps.write({ dshHome: ctx.dshHome }, args),
  'skills.disable': (ctx, args) => skillsOps.archive({ dshHome: ctx.dshHome }, args),
  'skills.enable': (ctx, args) => skillsOps.restore({ dshHome: ctx.dshHome }, args),
  'skills.archiveList': ctx => ({ skills: skillsOps.listArchive({ dshHome: ctx.dshHome }) }),
  'skills.doctor': ctx => skillsOps.doctor({ dshHome: ctx.dshHome }),
  'skills.install': (ctx, args) => skillsOps.install({ dshHome: ctx.dshHome }, args),
  'skills.archive': (ctx, args) => skillsOps.archive({ dshHome: ctx.dshHome }, args),
  'skills.restore': (ctx, args) => skillsOps.restore({ dshHome: ctx.dshHome }, args),
  'skills.remove': (ctx, args) => skillsOps.remove({ dshHome: ctx.dshHome }, args),

  // 手动装（顶部输入框）：不在商店里就按"两端"处理，作用域仍然是插件自己的声明
  'plugins.install': (ctx, args = {}) => catalogOps.installPlugin({ dshHome: ctx.dshHome }, args),
  'plugins.remove': (ctx, args = {}) => (args.profile
    ? pluginsOps.remove({ dshHome: ctx.dshHome, env: ctx.env }, args)
    : catalogOps.removePlugin({ dshHome: ctx.dshHome, env: ctx.env }, args)),
  'plugins.update': (ctx, args) => pluginsOps.update({ dshHome: ctx.dshHome, env: ctx.env }, args),
  'plugins.verify': (ctx, args = {}) => pluginsOps.verify({ dshHome: ctx.dshHome, profile: args.profile || ctx.profile }),

  'plugins.list': (ctx, args = {}) => {
    const profiles = listProfiles({ dshHome: ctx.dshHome })
    return { plugins: listPlugins({ dshHome: ctx.dshHome, profiles, surface: args.surface }) }
  },
}

/**
 * 执行一个 op；未知 op / 参数错误都返回结构化错误，不抛。
 * 支持异步 handler（例如 MCP 探活）——统一返回 Promise，调用方 await。
 */
export async function runOp(name, args, ctx) {
  const handler = HANDLERS[name]
  if (!handler) return { ok: false, error: `未知 op: ${name}` }
  try {
    const result = await handler(ctx, args || {})
    return { ok: true, result }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  }
}
