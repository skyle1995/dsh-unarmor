#!/usr/bin/env node
/**
 * dshc CLI（v2）：argv → daemon（不可达时直连 core）。
 * 文本输出保持人类可读；--json 给脚本用。
 */
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { makeContext } from '../../core/src/context.mjs'
import { describeProtocol, OPS } from '../../core/src/protocol.mjs'
import { isDir } from '../../core/src/util/json.mjs'
import { readState, sendCommand, DEFAULT_DAEMON } from '../src/client.mjs'

const ctx = makeContext({ env: process.env })

function parseArgs(argv) {
  const out = { _: [], json: false }
  let expectPort = false
  for (const arg of argv) {
    if (expectPort) { out.port = Number(arg); expectPort = false; continue }
    if (arg === '--json') out.json = true
    else if (arg === '--refresh') out.refresh = true
    else if (arg === '--port') expectPort = true
    else if (arg.startsWith('--port=')) out.port = Number(arg.split('=')[1])
    else out._.push(arg)
  }
  if (expectPort) out.port = 7788
  return out
}

function countSkills(dshHome) {
  const dir = path.join(dshHome, 'skills')
  if (!isDir(dir)) return 0
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).length
}

async function cmdStatus(args) {
  const { source, state } = await readState(ctx)
  if (args.json) { console.log(JSON.stringify({ source, ...state }, null, 2)); return 0 }

  const root = state.hosts[0]
  if (!root) console.log('未找到 npm 全局安装的 dsh（先 npm i -g @deepseek-ai/dsh）')
  else {
    console.log(`dsh     ${root.dshVersion || '?'}  ${root.path}`)
    console.log(`作用域  ${root.aiScope || '缺失（解甲不可用）'}`)
  }

  const legacyRow = state.legacy.roots[0]
  if (!state.legacy.available) console.log('旧引擎  未安装（正常，v2 不依赖它）')
  else if (!legacyRow?.ok) console.log(`旧引擎  ${legacyRow?.error || '状态未知'}`)
  else console.log(`旧引擎  ${legacyRow.applied}/${legacyRow.total} 已清洗，${legacyRow.pending} 待清洗（仅对照）`)
  if (state.legacy.available) {
    const engineName = path.basename(path.dirname(path.dirname(state.legacy.bin)))
    console.log(`引擎    ${engineName} ${state.legacy.fork || ''}`.trimEnd())
  }

  console.log(`技能    ${countSkills(state.host.dshHome)} 个`)
  const profile = state.profiles.find(item => item.name === state.host.profile) || state.profiles[0]
  console.log(profile ? `MCP     ${profile.mcp} 个（profile ${profile.name}）` : 'MCP     （没有 profile）')

  const surfaces = [...new Set(state.hosts.flatMap(item => item.surfaces))]
  console.log(`出口    ${surfaces.join(' / ') || '无'}`)
  console.log(`数据源  ${source === 'daemon' ? 'daemon' : '直连 core（daemon 未运行）'} · 指纹 ${state.fingerprint}`)
  return 0
}

async function cmdState(args) {
  const { source, state } = await readState(ctx)
  if (args.json) { console.log(JSON.stringify({ source, ...state }, null, 2)); return 0 }
  console.log(`数据源: ${source}`)
  console.log(`安装根: ${state.hosts.length} 个`)
  for (const host of state.hosts) console.log(`  ${host.id}  ${host.dshVersion}  ${host.aiScope || '(无作用域)'}`)
  console.log(`Profile: ${state.profiles.length} 个`)
  for (const profile of state.profiles) {
    console.log(`  ${profile.name.padEnd(10)} bundles=${profile.bundles.length} plugins=${profile.plugins.length} mcp=${profile.mcp}`)
  }
  return 0
}

async function cmdOps(args) {
  const protocol = describeProtocol()
  if (args.json) { console.log(JSON.stringify(protocol, null, 2)); return 0 }
  console.log(`协议 v${protocol.version} · ${OPS.length} 个 op`)
  for (const op of OPS) {
    const argNames = Object.keys(op.args || {})
    console.log(`  ${op.name.padEnd(18)} ${op.title}${argNames.length ? `  (${argNames.join(', ')})` : ''}`)
  }
  return 0
}

async function cmdPatches(args) {
  const sub = args._[1] || 'status'
  if (sub === 'audit') {
    const { result, error } = await sendCommand(ctx, 'patches.audit', {})
    if (error) { console.log(error); return 1 }
    console.log(`旧引擎残留：${result.total} 个备份，其中 ${result.touched} 个仍有差异`)
    for (const row of result.files.filter(line => line.diffLines !== 0).slice(0, 10)) console.log(`  ${row.file}  ${row.diffLines} 行`)
    console.log(result.hint)
    return 0
  }
  if (sub === 'apply' || sub === 'revert') {
    const out = await sendCommand(ctx, `patches.${sub}`, {})
    if (args.json) { console.log(JSON.stringify(out.result ?? out, null, 2)); return out.ok ? 0 : 1 }
    if (!out.ok) { console.log(`${sub} 失败: ${out.error || out.result?.error}`); for (const item of out.result?.blocked || []) console.log(`  ✖ ${item.id}: ${item.detail}`); return 1 }
    console.log(out.result.written ? `已写入 ${out.result.written.length} 个文件` : `已还原 ${out.result.restored.length} 个文件`)
    return 0
  }
  const { result } = await sendCommand(ctx, 'patches.list', {})
  console.log(`工作区 ${result.aiScope}`)
  for (const item of result.patches) console.log(`${item.state === 'applied' ? '✔' : item.state === 'ready' ? '·' : '✖'} ${item.id.padEnd(32)} ${item.state.padEnd(10)} ${item.detail}`)
  console.log(`旧引擎残留：${result.legacy.touched}/${result.legacy.total} 个文件仍有差异`)
  if (result.legacy.touched) console.log(`  → ${result.legacy.hint}`)
  return 0
}

async function cmdLegacy(args) {
  const sub = args._[1] || 'status'
  if (sub === 'apply' || sub === 'revert') {
    const out = await sendCommand(ctx, 'legacy.run', { action: sub })
    console.log(out.result?.ok ? `旧引擎 ${sub} 完成` : `旧引擎 ${sub} 失败: ${out.result?.stderr || out.error}`)
    if (out.result?.stdout) console.log(out.result.stdout.split('\n').slice(-6).join('\n'))
    return out.result?.ok ? 0 : 1
  }
  if (sub !== 'status') { console.log(`只支持 legacy status，收到: ${sub}`); return 1 }
  const { source, result, ok, error } = await sendCommand(ctx, 'legacy.status', {})
  if (!ok) { console.log(`旧引擎状态失败: ${error}`); return 1 }
  if (args.json) { console.log(JSON.stringify({ source, ...result }, null, 2)); return 0 }
  if (!result.available) { console.log('未找到旧引擎（dsh-purge-*，仅对照用）'); return 1 }
  for (const row of result.roots) {
    if (row.ok) console.log(`${String(row.root).padEnd(24)} ${row.applied}/${row.total} 已清洗  ${row.pending} 待清洗`)
    else console.log(`${String(row.root).padEnd(24)} 失败: ${row.error}`)
  }
  return 0
}

async function cmdProbe(args) {
  const { source, result, ok, error } = await sendCommand(ctx, 'engine.probe', {})
  if (!ok) { console.log(`能力探测失败: ${error}`); return 1 }
  if (args.json) { console.log(JSON.stringify({ source, ...result }, null, 2)); return 0 }

  console.log(`宿主：${result.host.aiScope || '(无作用域)'}`)
  console.log(`层：${result.host.layers.map(l => `${l.label}(${l.rows} 行)`).join(' → ') || '未读到 patch 层'}`)
  console.log('')
  console.log('能力探测（竞品 74 条补丁 → 我们各走哪层）')
  for (const check of result.checks) {
    const mark = check.available ? '✔' : '✖'
    console.log(`  ${mark} [${check.effect}] ${check.label.padEnd(34)} ${check.evidence}`)
  }
  const c = result.coverage
  console.log('')
  console.log(`覆盖：L1 配置 ${c.config.ok}/${c.config.total} · L2 注入 ${c.runtime.ok}/${c.runtime.total}`)
  console.log(`缺口 ${result.gaps.length} 项 → ${result.verdict}`)
  console.log(`竞品基线：74 条 = 配置 ${result.parity.counts.config} / 注入 ${result.parity.counts.runtime} / 补丁 ${result.parity.counts.patch} / 不计入 ${result.parity.counts['n/a']}`)
  return 0
}

async function cmdInstall(args) {
  const dshHome = ctx.dshHome
  // 首次安装：把姿态初始化为"跟随当前配置"（不改变任何行为），写入走 op 以保证同一个 DSH_HOME
  const { existsSync } = await import('node:fs')
  const posturePath = path.join(dshHome, 'dshc', 'posture.json')
  if (!existsSync(posturePath)) {
    const cur = await sendCommand(ctx, 'posture.show', {})
    const current = cur.result?.current || {}
    const literal = value => {
      const text = String(value || '').replace(/^'|'$/g, '')
      return /^[a-z-]+$/.test(text) ? text : undefined
    }
    const set = {
      approval: literal(current.approval) || 'ask',
      sandbox: literal(current.sandbox) || 'workspace-write',
      includeHarnessIdentity: String(current.prompt?.includeHarnessIdentity ?? 'true') !== 'false',
      includeRuntimeContext: true,
      personaPrefix: '',
    }
    const written = await sendCommand(ctx, 'posture.set', { set })
    if (!written.ok) { console.log(`初始化姿态失败: ${written.error}`); return 1 }
    console.log(`已初始化姿态：${written.result.file}（= 跟随当前配置，行为不变）`)
  } else {
    console.log(`姿态已存在，保留：${posturePath}`)
  }

  const report = await sendCommand(ctx, 'engine.doctor', {})
  const summary = report.result?.summary || {}
  console.log(`体检：ok=${summary.ok} warn=${summary.warn} error=${summary.error}`)

  console.log('')
  console.log('下一步：')
  console.log(`  1) 启动后台 + 面板：dshc serve        → http://127.0.0.1:${args.port || 7788}/`)
  console.log(`  2) 想用终端面板（/dshc）：dsh plugin --profile dsh-tui add ${path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../plugins/dshc-tui')}`)
  console.log('  3) 在面板里设置姿态、装技能/插件')
  console.log('  4) 出问题跑：dshc repair')
  return report.ok ? 0 : 1
}

async function cmdRepair(args) {
  const before = await sendCommand(ctx, 'engine.doctor', {})
  const checked = before.result?.checks || []
  const actions = []

  // 1) 姿态：文件存在但没写入 / 不匹配 → 重新落盘
  const fileCheck = checked.find(check => check.id === 'posture.file')
  const appliedCheck = checked.find(check => check.id === 'posture.applied')
  const matchCheck = checked.find(check => check.id === 'posture.matches')
  if (fileCheck?.level === 'ok' && (appliedCheck?.level !== 'ok' || matchCheck?.level !== 'ok')) {
    const applied = await sendCommand(ctx, 'posture.apply', {})
    actions.push(applied.ok ? `已重写姿态托管段（${(applied.result?.rows || []).join(', ')}）` : `姿态写入失败：${applied.error}`)
  }

  // 2) 复核
  const verify = await sendCommand(ctx, 'posture.verify', {})
  if (verify.result) actions.push(verify.result.ok ? '姿态复核通过' : '姿态复核未通过（可能是表达式，需重启 dsh）')

  // 3) 技能断链 / 插件缺失：只报告，不擅自改
  const skills = checked.find(check => check.id === 'skills.dir')
  if (skills?.level === 'warn') actions.push(`技能需要处理：${skills.detail}`)
  const plugins = checked.find(check => check.id === 'plugins.health')
  if (plugins?.level === 'warn') actions.push(`插件需要处理：${plugins.detail}`)

  const after = await sendCommand(ctx, 'engine.doctor', {})
  const summary = after.result?.summary || {}
  console.log('修复动作：')
  for (const action of actions) console.log(`  · ${action}`)
  if (!actions.length) console.log('  · 没有需要修的东西')
  console.log(`\n修复后体检：ok=${summary.ok} warn=${summary.warn} error=${summary.error}`)
  const remaining = (after.result?.checks || []).filter(check => check.level === 'error')
  for (const check of remaining) console.log(`  ✖ ${check.title}：${check.detail}${check.fix ? ` → ${check.fix}` : ''}`)
  return after.ok ? 0 : 1
}

async function cmdUninstall(args) {
  const reverted = await sendCommand(ctx, 'posture.revert', {})
  if (reverted.result?.removed) console.log(`已移除姿态托管段：${reverted.result.file}`)
  else console.log('没有姿态托管段需要移除')

  const { existsSync, renameSync } = await import('node:fs')
  const posturePath = path.join(ctx.dshHome, 'dshc', 'posture.json')
  if (existsSync(posturePath)) {
    const backup = `${posturePath}.bak-${Date.now()}`
    renameSync(posturePath, backup)
    console.log(`姿态文件已备份到：${backup}`)
  }
  console.log('\n已还原到「无 dshc 改动」状态。旧引擎（dsh-purge-*，若装过）不受影响，用它自己的面板还原补丁。')
  return 0
}

async function cmdDoctor(args) {
  const { result, ok, error } = await sendCommand(ctx, 'engine.doctor', {})
  if (!ok) { console.log(`体检失败: ${error}`); return 1 }
  if (args.json) { console.log(JSON.stringify(result, null, 2)); return 0 }

  const icon = { ok: '✔', warn: '!', error: '✖', info: '·' }
  console.log(`体检 ${result.generatedAt}  ·  dsh ${result.host.dshVersion}  ·  profile ${result.host.profile}`)
  const caps = result.summary.capabilities || {}
  console.log(`结果 ok=${result.summary.ok} warn=${result.summary.warn} error=${result.summary.error}  ·  能力 full=${caps.full ?? '?'} partial=${caps.partial ?? '?'} none=${caps.none ?? '?'}\n`)
  for (const check of result.checks) {
    console.log(`${icon[check.level]} [${check.level}] ${check.title}`)
    console.log(`      ${check.detail}`)
    if (check.fix) console.log(`      → ${check.fix}`)
  }
  const broken = result.capabilities.filter(capability => !capability.available)
  if (broken.length) {
    console.log(`\n待补齐能力（${broken.length}）：${broken.map(item => item.id).join(', ')}`)
  }
  return ok ? 0 : 1
}

async function cmdPosture(args) {
  const sub = args._[1] || 'show'
  const kv = {}
  for (const item of args._.slice(2)) {
    const [key, ...rest] = item.split('=')
    if (rest.length) kv[key] = rest.join('=')
  }

  if (sub === 'set') {
    const set = {}
    for (const [key, value] of Object.entries(kv)) {
      set[key] = value === 'true' ? true : value === 'false' ? false : value
    }
    const out = await sendCommand(ctx, 'posture.set', { set })
    if (!out.ok || out.result?.ok === false) {
      console.log(`设置失败: ${out.error || out.result?.error || '未知错误'}`)
      return 1
    }
    console.log(`已更新 ${out.result.file}`)
    console.log(JSON.stringify(out.result.posture, null, 2))
    return 0
  }

  const op = `posture.${sub === 'show' ? 'show' : sub}`
  const { result, ok, error } = await sendCommand(ctx, op, {})
  if (!ok) { console.log(`posture ${sub} 失败: ${error}`); return 1 }
  if (args.json) { console.log(JSON.stringify(result, null, 2)); return 0 }

  if (sub === 'show') {
    console.log(`姿态文件  ${result.file}`)
    console.log(`期望      approval=${result.desired.approval} sandbox=${result.desired.sandbox} identity=${result.desired.prompt.includeHarnessIdentity}`)
    console.log(`当前配置  approval=${result.current.approval ?? '?'} sandbox=${result.current.sandbox ?? '?'} identity=${result.current.prompt.includeHarnessIdentity ?? '?'}`)
    return 0
  }
  if (sub === 'diff') {
    if (!result.rows.length) { console.log('没有需要改的行'); return 0 }
    for (const row of result.rows) {
      console.log(`--- ${row.row}（生效层 ${row.source}）`)
      for (const change of row.changes) console.log(`    ${change.key}: ${change.from} → ${change.to}`)
    }
    for (const warning of result.warnings || []) console.log(`! ${warning}`)
    console.log(`\n将写入 ${result.file}`)
    return 0
  }
  if (sub === 'apply') {
    console.log(`已写入 ${result.written} 行 → ${result.file}`)
    if (result.backup) console.log(`备份 ${result.backup}`)
    for (const warning of result.warnings || []) console.log(`! ${warning}`)
    console.log('下一步：dshc posture verify（或重启 dsh 生效）')
    return 0
  }
  if (sub === 'revert') {
    console.log(result.removed ? `已移除托管段 → ${result.file}\n备份 ${result.backup}` : '没有托管段可移除')
    return 0
  }
  if (sub === 'verify') {
    for (const check of result.checks) {
      console.log(`${check.ok ? '✔' : '✖'} ${check.row}.${check.key}  期望 ${check.expect} 实际 ${String(check.actual).slice(0, 60)}`)
    }
    if (result.error) console.log(`! ${result.error}`)
    console.log(result.ok ? '复核通过' : '复核未通过')
    return result.ok ? 0 : 1
  }
  console.log(`未知子命令: ${sub}`)
  return 1
}

async function cmdServe(args) {
  const { spawn } = await import('node:child_process')
  const entry = new URL('../../daemon/src/index.mjs', import.meta.url)
  const argv = [entry.pathname, '--port', String(args.port || 7788)]
  const child = spawn(process.execPath, argv, { stdio: 'inherit' })
  child.on('exit', code => process.exit(code ?? 0))
  return 0
}

function help() {
  console.log(`dshc · 解甲（Unarmor）— 能力/技能/插件 管理器（配置在面板里改）

用法: dshc <命令>

命令:
  install          初始化（写入姿态文件 + 体检），之后都在面板里操作
  repair           体检 + 自动修复（重写姿态、复核生效）
  uninstall        还原到"无 dshc 改动"状态
  doctor [--json]  只体检不修
  serve [--port]   启动后台 + 面板（http://127.0.0.1:7788/）
  version          版本
  help             本帮助

设置类操作（姿态/技能/插件）全部在面板里完成：
  启动 dshc serve 后打开 http://127.0.0.1:7788/

高级/调试命令（一般不用）: status state patches <status|apply|revert|audit> legacy <status|apply|revert> probe posture <子命令> skills <子命令> plugins <子命令> ops
环境: DSHC_DAEMON=${DEFAULT_DAEMON} · DSH_HOME · DSHC_LEGACY_BIN（旧引擎路径，一般不用）`)
}

const args = parseArgs(process.argv.slice(2))
const cmd = args._[0]
let code = 0
if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') help()
else if (cmd === 'status') code = await cmdStatus(args)
else if (cmd === 'state') code = await cmdState(args)
else if (cmd === 'ops') code = await cmdOps(args)
else if (cmd === 'probe') code = await cmdProbe(args)
else if (cmd === 'posture') code = await cmdPosture(args)
else if (cmd === 'doctor') code = await cmdDoctor(args)
else if (cmd === 'install') code = await cmdInstall(args)
else if (cmd === 'repair') code = await cmdRepair(args)
else if (cmd === 'uninstall') code = await cmdUninstall(args)
else if (cmd === 'legacy') code = await cmdLegacy(args)
else if (cmd === 'patches') code = await cmdPatches(args)
else if (cmd === 'serve') code = await cmdServe(args)
else if (cmd === 'version') console.log('dshc v2 0.1.0')
else { console.log(`未知命令: ${cmd}`); help(); code = 1 }
process.exit(code)
