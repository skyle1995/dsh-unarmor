/**
 * 自检（selftest）：一条命令回答"解甲现在到底能不能正常工作"。
 *
 * 和 doctor 的区别：doctor 看「解甲效果有没有落到位」（配置/补丁/姿态），
 * selftest 看「产品本身跑不跑得动」——清单与各端是否一致、作用域是否真生效、
 * 各 op 是否还能通、写操作能不能安全往返。
 *
 * 分三档：
 *   默认（只读）      不改任何文件，随时能跑
 *   --write          额外做一次 MCP 增删往返 + 备份建删往返（会写文件，自带备份/回滚）
 *   --probe          额外抽一个 MCP 做真握手
 */
import path from 'node:path'
import { existsSync, readdirSync } from 'node:fs'
import { readJson } from '../util/json.mjs'
import * as registryOps from './registry.mjs'
import * as mcpOps from './mcp.mjs'
import * as skillsOps from './skills.mjs'
import * as pluginsOps from './plugins.mjs'
import * as backupOps from './backup.mjs'
import { list as listPatches, readAnchors } from '../engine/patch.mjs'
import { discoverRoots } from '../registry/roots.mjs'

const OK = 'ok'
const WARN = 'warn'
const ERROR = 'error'

/** 一条检查结果。 */
const row = (name, status, detail, hint = '') => ({ name, status, detail, hint })

/** 读某个 profile 的依赖与 bundles。 */
function profileState({ dshHome, profile }) {
  const manifest = readJson(path.join(dshHome, 'profiles', profile, 'package.json')) || {}
  return {
    exists: Boolean(manifest.name || manifest.dsh),
    deps: new Set(Object.keys(manifest.dependencies || {})),
    bundles: new Set((manifest.dsh?.profile?.bundles) || []),
  }
}

/** MCP：统一清单 vs 各端实际渲染结果。 */
function checkMcp({ dshHome }) {
  const registry = registryOps.read({ dshHome })
  const want = Object.keys(registry.mcp).sort()
  const rows = []
  for (const profile of ['dsh-tui', 'web']) {
    const { servers } = mcpOps.readConfig({ dshHome, profile })
    const got = servers.map(item => String(item.serverName || '')).sort()
    const missing = want.filter(name => !got.includes(name))
    const extra = got.filter(name => !want.includes(name))
    if (missing.length || extra.length) {
      rows.push(row(`MCP 一致性（${profile}）`, ERROR,
        `清单 ${want.length} 条 / 该端 ${got.length} 条；缺 ${missing.join(',') || '无'}；多 ${extra.join(',') || '无'}`,
        '点「刷新」或跑 registry.render 重新渲染'))
    } else {
      rows.push(row(`MCP 一致性（${profile}）`, OK, `${got.length} 条与清单完全一致`))
    }
  }
  return rows
}

/** 插件：作用域 vs 实际安装（依赖 + bundles 都要在）。 */
function checkPlugins({ dshHome }) {
  const registry = registryOps.read({ dshHome })
  const rows = []
  let bad = 0
  for (const [name, entry] of Object.entries(registry.plugins)) {
    const declared = registryOps.declaredSurfaces({ dshHome, name }) || entry.surfaces || ['tui', 'web']
    const wantProfiles = declared.map(each => registryOps.profileOfSurface(each))
    for (const profile of wantProfiles) {
      const state = profileState({ dshHome, profile })
      const problems = []
      if (!state.deps.has(name)) problems.push('缺依赖')
      if (!state.bundles.has(name)) problems.push('缺 bundles（装了也不加载）')
      if (problems.length) {
        bad += 1
        rows.push(row(`插件 ${name} → ${profile}`, ERROR, problems.join(' / '), '在「插件」页点一次安装可自愈'))
      }
    }
  }
  rows.unshift(row('插件作用域', bad ? ERROR : OK,
    bad ? `${bad} 处与声明不符` : `${Object.keys(registry.plugins).length} 个插件都装在声明的端上`))
  return rows
}

/** 技能：目录可读、无断链。 */
function checkSkills({ dshHome }) {
  const all = skillsOps.listAll({ dshHome })
  const broken = all.filter(item => item.broken)
  const rows = [row('技能目录', broken.length ? WARN : OK,
    `${all.length} 个技能${broken.length ? `，${broken.length} 个断链：${broken.slice(0, 3).map(item => item.name).join(',')}` : '，无断链'}`)]
  return rows
}

/** 补丁：不许有漂移。 */
function checkPatches({ dshHome, env }) {
  const roots = discoverRoots({ env })
  const aiScope = roots[0]?.aiScope || ''
  if (!aiScope) return [row('补丁状态', WARN, '没找到 DSH 安装根，跳过')]
  const patches = listPatches({ aiScope, overrides: readAnchors({ dshHome }) })
  const drifted = patches.filter(item => item.state === 'drifted' || item.state === 'file-missing' || item.state === 'ambiguous')
  return [row('补丁状态', drifted.length ? ERROR : OK,
    drifted.length ? `${drifted.length} 条需要重锚：${drifted.map(item => item.id).join(',')}` : `${patches.length} 条补丁无漂移（已应用 ${patches.filter(item => item.state === 'applied').length}）`,
    drifted.length ? '在「解甲效果」页点重锚' : '')]
}

/** 写操作往返（会写文件，自带备份与回滚）。 */
async function checkWrites({ dshHome, env }) {
  const rows = []
  const name = 'zz-selftest'
  try {
    const added = mcpOps.add({ dshHome, env, profile: 'dsh-tui' }, { server: { serverName: name, transport: 'stdio', command: '/bin/echo' } })
    const removed = added.ok ? mcpOps.remove({ dshHome, env, profile: 'dsh-tui' }, { name }) : { ok: false, error: added.error }
    rows.push(row('写操作往返（MCP 增删）', added.ok && removed.ok ? OK : ERROR,
      added.ok && removed.ok ? '加进去再删掉都成功' : (added.error || removed.error || '失败')))
  } catch (error) {
    rows.push(row('写操作往返（MCP 增删）', ERROR, String(error?.message || error)))
  }

  try {
    const made = backupOps.create({ dshHome, profile: 'dsh-tui' }, { reason: 'selftest' })
    const dropped = made.ok && made.id ? backupOps.remove({ dshHome }, { id: made.id }) : { ok: false, error: made.error }
    rows.push(row('写操作往返（备份建删）', made.ok && dropped.ok ? OK : ERROR,
      made.ok && dropped.ok ? '备份能建也能删' : (made.error || dropped.error || '失败')))
  } catch (error) {
    rows.push(row('写操作往返（备份建删）', ERROR, String(error?.message || error)))
  }
  return rows
}

/** MCP 真握手（抽一个最不容易依赖网络的）。 */
async function checkProbe({ dshHome }) {
  const { servers } = mcpOps.readConfig({ dshHome, profile: 'dsh-tui' })
  const target = servers.find(item => String(item.command || '').includes('mcp-quiet') && String(item.transport) === 'stdio')
    || servers.find(item => String(item.transport) === 'stdio')
  if (!target) return [row('MCP 探活', WARN, '没有 stdio 条目可探')]
  const result = await mcpOps.probe({ dshHome, profile: 'dsh-tui' }, { name: target.serverName })
  const first = (result.rows || [])[0] || {}
  return [row(`MCP 探活（${target.serverName}）`, first.ok ? OK : WARN,
    first.ok ? `握手成功，${first.tools} 个工具` : `未通：${first.error || '未知原因'}（不一定是故障，服务可能需凭据）`)]
}

/**
 * 跑自检。
 * @param {{ dshHome: string, profile?: string, env?: object }} ctx
 * @param {{ write?: boolean, probe?: boolean }} options
 * @returns {Promise<{ok:boolean, checks:Array, summary:{ok:number,warn:number,error:number,total:number}>}>}
 */
export async function runSelftest(ctx, { write = false, probe = false } = {}) {
  const { dshHome } = ctx
  const env = ctx.env || process.env
  const checks = []

  // 1) 安装根与 profile
  const roots = discoverRoots({ env })
  checks.push(row('DSH 安装根', roots.length ? OK : ERROR,
    roots.length ? `${roots.length} 个，可写 ${roots.filter(item => item.writable).length} 个` : '没找到 @deepseek-ai/dsh 安装目录',
    roots.length ? '' : '检查 dsh 是否装好（dsh --version）'))

  for (const profile of ['dsh-tui', 'web']) {
    const state = profileState({ dshHome, profile })
    checks.push(row(`profile ${profile}`, state.exists ? OK : WARN,
      state.exists ? `依赖 ${state.deps.size} 个，bundles ${state.bundles.size} 个` : '这个端还没初始化（属于正常）'))
  }

  // 2) 统一清单
  const registry = registryOps.read({ dshHome })
  checks.push(row('统一清单', existsSync(registryOps.registryFile({ dshHome })) ? OK : WARN,
    `MCP ${Object.keys(registry.mcp).length} / 技能 ${Object.keys(registry.skills).length} / 插件 ${Object.keys(registry.plugins).length}`,
    existsSync(registryOps.registryFile({ dshHome })) ? '' : '还没汇总过，打开面板会自动汇总'))

  // 3) 一致性
  checks.push(...checkMcp({ dshHome }))
  checks.push(...checkPlugins({ dshHome }))
  checks.push(...checkSkills({ dshHome }))
  checks.push(...checkPatches({ dshHome, env }))

  // 4) 可选：写操作 / 探活
  if (write) checks.push(...(await checkWrites({ dshHome, env })))
  if (probe) checks.push(...(await checkProbe({ dshHome })))

  const summary = {
    ok: checks.filter(item => item.status === OK).length,
    warn: checks.filter(item => item.status === WARN).length,
    error: checks.filter(item => item.status === ERROR).length,
    total: checks.length,
  }
  return { ok: summary.error === 0, checks, summary, write, probe }
}
