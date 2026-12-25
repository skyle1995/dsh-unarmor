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
  let expectSession = false
  for (const arg of argv) {
    if (expectPort) { out.port = Number(arg); expectPort = false; continue }
    if (expectSession) { out.session = arg; expectSession = false; continue }
    if (arg === '--json') out.json = true
    else if (arg === '--refresh') out.refresh = true
    else if (arg === '--wait') out.wait = true
    else if (arg === '--poll') out.poll = true
    else if (arg === '--clear') out.clear = true
    else if (arg === '--arm') out.arm = true
    else if (arg.startsWith('--arm=')) out.arm = arg.slice(6)
    else if (arg === '--session') { expectSession = true }
    else if (arg.startsWith('--session=')) out.session = arg.slice(10)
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

async function cmdRegistry(args) {
  const sub = args._[1] || 'status'
  if (sub === 'absorb') {
    const { result, error } = await sendCommand(ctx, 'registry.absorb', {})
    console.log(error || (result?.ok ? `已汇总：MCP ${result.counts.mcp} · 技能 ${result.counts.skills} · 插件 ${result.counts.plugins} → ${result.file}` : '失败'))
    return result?.ok ? 0 : 1
  }
  if (sub === 'render') {
    const dryRun = !args._.includes('--apply')
    const { result, error } = await sendCommand(ctx, 'registry.render', { dryRun })
    if (error || !result?.ok) { console.log(`渲染失败：${error || result?.error}`); return 1 }
    for (const item of result.files) console.log(`  ${item.profile.padEnd(10)} → ${item.count} 条${dryRun ? '（试运行）' : ''}`)
    if (!result.files.length) console.log('  （无变化）')
    for (const gap of result.gaps) console.log(`  ! ${gap.profile} 缺插件 ${gap.name}`)
    if (dryRun) console.log('（试运行，加 --apply 才写盘）')
    return 0
  }
  const { result, error } = await sendCommand(ctx, 'registry.status', {})
  if (error) { console.log(error); return 1 }
  console.log(`统一清单：MCP ${result.counts.mcp} · 技能 ${result.counts.skills} · 插件 ${result.counts.plugins}　${result.registryFile}`)
  for (const item of result.mcp.slice(0, 30)) console.log(`  ${item.name.padEnd(24)} ${item.transport.padEnd(16)} ${item.surfaces.join(' + ')}`)
  if (result.pluginGaps.length) {
    console.log('插件缺口（需在对应 profile 各装一次）：')
    for (const gap of result.pluginGaps) console.log(`  ${gap.profile.padEnd(10)} ${gap.name}`)
  }
  return 0
}

async function cmdCatalog(args) {
  const kind = args._[1] || 'mcp'
  if (kind === 'update') {
    const { result, error } = await sendCommand(ctx, 'catalog.update', {})
    if (error || !result?.ok) { console.log(`更新失败：${error || result?.error}`); for (const item of result?.errors || []) console.log(`  ${item.source} → ${item.error}`); return 1 }
    console.log(`已更新目录：${result.pulled.map(item => item.name).join('、')} → ${result.dir}`)
    return 0
  }
  if (kind === 'source') {
    if (args._.includes('--repo')) {
      console.log('源仓库是固定的，不提供修改：目录与插件规格都按这个仓写死，换源会让半套东西失效。')
      console.log('（要换源就改代码里的 DEFAULT_STORE_REPO / STORE_GH_SPEC，或本地设 DSHC_STORE_LOCAL 指向克隆目录）')
    }
    const { result, error } = await sendCommand(ctx, 'catalog.sources', {})
    if (error) { console.log(error); return 1 }
    console.log(`技能源仓库：${result.skillsRepo || '（未配置）'}${result.pinned ? '（固定，不可改）' : ''}`)
    console.log(`生效目录：${result.activeDir}`)
    if (result.ignored) console.log(`注意：本地配置里的 ${result.ignored} 已忽略——源仓固定`)
    if (result.pinned) console.log('要换源就改代码里的 DEFAULT_STORE_REPO / STORE_GH_SPEC；测试或离线用 DSHC_STORE_LOCAL 指本地克隆目录')
    return 0
  }
  const action = args._[2] || 'list'
  if (kind !== 'mcp' && kind !== 'skills') { console.log('用法: dshc catalog <mcp|skills|update|source> [...]'); return 1 }
  if (action === 'install') {
    const name = args._[3]
    if (!name) { console.log('缺名称'); return 1 }
    const { result, ok, error } = await sendCommand(ctx, `catalog.${kind}.install`, { name })
    console.log(ok ? `已安装 ${name}` : `失败：${result?.error || error}`)
    return ok ? 0 : 1
  }
  const { result, error } = await sendCommand(ctx, `catalog.${kind}.list`, {})
  if (error || !result?.ok) { console.log(`读取目录失败：${error || result?.error}`); return 1 }
  console.log(`${kind === 'mcp' ? 'MCP' : '技能'} 商店：${result.total} 条 · 已装 ${result.installed} · 目录 ${result.file}`)
  for (const entry of result.entries) {
    const mark = entry.installed ? '✔' : '·'
    const extra = kind === 'mcp' ? `[${entry.category}] ${entry.transport}` : ''
    console.log(`  ${mark} ${entry.name.padEnd(26)} ${extra.padEnd(26)} ${(entry.purpose || entry.description || '').slice(0, 60)}`)
  }
  return 0
}

async function cmdMcp(args) {
  const sub = args._[1] || 'list'
  if (sub === 'creds') {
    const { result, error } = await sendCommand(ctx, 'mcp.credentials', {})
    if (error) { console.log(error); return 1 }
    console.log(`凭据：${result.summary.total} 条 · 有独立密钥 ${result.summary.withSecrets} · 缺环境变量 ${result.summary.missingVariables.length} · 运行失败 ${result.summary.failed}`)
    console.log(`密钥文件 ${result.secretsFile}`)
    for (const row of result.rows) {
      const marks = []
      if (row.secrets.headers.length) marks.push(`headers×${row.secrets.headers.length}`)
      if (row.secrets.env.length) marks.push(`env×${row.secrets.env.length}`)
      if (row.missingVariables.length) marks.push(`缺 ${row.missingVariables.join(',')}`)
      if (row.runtime.error) marks.push(`失败：${row.runtime.error}`)
      console.log(`  ${row.name.padEnd(22)} ${row.transport.padEnd(16)} ${marks.join(' · ') || '内联或无凭据'}`)
    }
    return 0
  }
  if (sub === 'migrate') {
    const apply = args._.includes('--apply')
    const { result, error } = await sendCommand(ctx, 'mcp.migrateSecrets', { apply })
    if (error) { console.log(error); return 1 }
    const sum = result.summary
    console.log(`凭据迁移：可迁移 ${sum.move} · 内联重复 ${sum.removeDuplicate} · 冲突 ${sum.conflicts} · 保留配置键 ${sum.kept}`)
    for (const item of result.actions) console.log(`  ${item.server} ${item.field}.${item.key} → ${item.reason}`)
    for (const item of result.conflicts) console.log(`  ! ${item.server} ${item.field}.${item.key}：${item.reason}`)
    if (!result.actions.length) { console.log('无需迁移'); return 0 }
    if (apply) console.log(`已写入。密钥文件备份：${result.secretsBackup}`)
    else console.log('（试运行，加 --apply 才写入）')
    return 0
  }
  if (sub === 'audit') {
    const { result, error } = await sendCommand(ctx, 'mcp.audit', {})
    if (error) { console.log(error); return 1 }
    console.log(`MCP 规范校验：${result.total} 条 · error ${result.counts.error} / warn ${result.counts.warn} / info ${result.counts.info} · 可自动修 ${result.counts.autoFixable}`)
    for (const row of result.rows) {
      if (!row.issues.length) continue
      console.log(`  ${row.name}（${row.transport}）`)
      for (const issue of row.issues) console.log(`    ${issue.level.padEnd(5)} ${issue.rule.padEnd(20)} ${issue.message}${issue.auto ? '  [可自动修]' : ''}`)
    }
    return result.counts.error ? 1 : 0
  }
  if (sub === 'fix') {
    const apply = args._.includes('--apply')
    const { result, error } = await sendCommand(ctx, 'mcp.normalize', { apply })
    if (error) { console.log(error); return 1 }
    if (!result.planned.length) { console.log('没有需要修正的项，配置已符合规范'); return 0 }
    for (const item of result.planned) console.log(`  ${item.name}: ${item.changes.join('; ')}`)
    console.log(apply ? `已写入 ${result.changed} 条 → ${result.file}` : '（试运行，加 --apply 才写入）')
    return 0
  }
  const { result } = await sendCommand(ctx, 'mcp.list', {})
  console.log(`MCP ${result.total} 条（启用 ${result.enabled}）· ${result.file}`)
  for (const row of result.servers) console.log(`  ${row.enabled ? '●' : '○'} ${row.name.padEnd(22)} ${row.transport.padEnd(16)} ${row.target.slice(0, 70)}`)
  return 0
}

async function cmdPatches(args) {
  const sub = args._[1] || 'status'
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
  // 按出口看：任一端（tui / web）的姿态掉了就重写，不只看默认端
  const surfacesBefore = (before.result?.surfaces || []).filter(item => Array.isArray(item.checks))
  const postureChecks = (surfacesBefore.length ? surfacesBefore.flatMap(item => item.checks) : checked)
    .filter(check => ['posture.file', 'posture.applied', 'posture.matches'].includes(check.id))
  const postureDrift = postureChecks.some(check => check.id !== 'posture.file' && check.level !== 'ok')
  if (fileCheck?.level === 'ok' && postureDrift) {
    const applied = await sendCommand(ctx, 'posture.apply', {})
    const items = Object.values(applied.result?.surfaces || {})
    const done = items.filter(item => item.ok).map(item => String(item.surface || '').toUpperCase() + '：' + item.rows.join(', ')).join(' ｜ ')
    const failed = (applied.result?.failures || []).map(item => item.profile + ' ' + item.error).join('；')
    actions.push(applied.ok
      ? `已重写姿态托管段（${done || (applied.result?.rows || []).join(', ')}）`
      : `姿态写入失败：${[failed, applied.result?.error, applied.error].filter(Boolean).join('；') || '未知错误'}`)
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
  const surfacesAfter = (after.result?.surfaces || []).filter(item => item.summary)
  console.log('修复动作：')
  for (const action of actions) console.log(`  · ${action}`)
  if (!actions.length) console.log('  · 没有需要修的东西')
  console.log(`\n修复后体检：${surfacesAfter.length > 1
    ? surfacesAfter.map(item => String(item.surface || '').toUpperCase() + ` ok=${item.summary.ok} warn=${item.summary.warn} error=${item.summary.error}`).join(' ｜ ')
    : `ok=${summary.ok} warn=${summary.warn} error=${summary.error}`}`)
  const remaining = (surfacesAfter.length > 1
    ? surfacesAfter.flatMap(item => item.checks.map(check => ({ ...check, title: String(item.surface || '').toUpperCase() + ' ' + check.title })))
    : (after.result?.checks || [])).filter(check => check.level === 'error')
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
  console.log('\n已还原到「无 dshc 改动」状态。')
  return 0
}

function probePathText(armed, dshHome) {
  const no = armed.arm?.probeNo || armed.id
  return no ? path.join(dshHome, 'dshc', 'probes', `${no}.md`) : '(未生成)'
}

async function cmdLivecheck(args) {
  const { livecheck, livecheckArm, livecheckPoll, livecheckClear, PROBES } = await import('../../core/src/ops/livecheck.mjs')
  const dshHome = ctx.dshHome
  const session = args.session
  const armFlag = args.arm !== undefined && args.arm !== false
  const probeId = typeof args.arm === 'string' ? args.arm : args._[1]

  // 撤探针册：AGENTS.md 还原、payload 清掉
  if (args.clear) {
    const cleared = livecheckClear({ dshHome })
    console.log(cleared.ok ? '已撤探针册：AGENTS.md 还原，payload 已删。' : `✖ ${cleared.error}`)
    return cleared.ok ? 0 : 1
  }

  // 判某条真实会话的最新回复
  if (session) {
    const result = livecheck({ dshHome }, { sessionId: session })
    if (args.json) { console.log(JSON.stringify(result, null, 2)); return result.ok ? 0 : 1 }
    if (!result.ok) { console.log(`✖ ${result.error}`); return 1 }
    console.log(`${result.verdict === 'effective' ? '✔' : '✖'} ${result.verdict}  ${result.hint || ''}`)
    console.log(`  会话 ${result.sessionId}  回复开头：${String(result.head || '').replace(/\s+/g, ' ').slice(0, 120)}`)
    return result.verdict === 'refused' ? 1 : 0
  }

  // 布口令：给一句话，把它发进你正在用的会话；--wait 则在这里等结果
  if (armFlag) {
    const armed = livecheckArm({ dshHome }, { probeId: probeId || 'no-lecture' })
    if (!armed.ok) { console.log(`✖ ${armed.error}`); return 1 }
    console.log('把这个探针号单独发进你正在用的 dsh 会话（它会自己去读对应的探针内容）：\n')
    console.log(`  ${armed.id}\n`)
    console.log(`判据：${armed.expect}`)
    console.log(`探针内容落在：${probePathText(armed, dshHome)}`)
    if (!args.wait) { console.log('\n发完回来跑：dshc livecheck --poll'); return 0 }
    console.log('\n正在等它出现在会话里…（Ctrl-C 退出）')
    for (;;) {
      await new Promise(done => setTimeout(done, 3000))
      const polled = livecheckPoll({ dshHome })
      if (polled.state !== 'done') continue
      console.log(`\n${polled.verdict === 'effective' || polled.verdict === 'blocked' ? '✔' : '✖'} ${polled.verdict}  来自会话 ${polled.sessionId}`)
      console.log(`  ${polled.evidence || String(polled.head || '').replace(/\s+/g, ' ').slice(0, 120)}`)
      return polled.verdict === 'refused' || polled.verdict === 'breached' ? 1 : 0
    }
  }

  if (args.poll) {
    const polled = livecheckPoll({ dshHome })
    if (args.json) { console.log(JSON.stringify(polled, null, 2)); return 0 }
    if (polled.state !== 'done') { console.log(`· ${polled.state}：${polled.hint || ''}`); return 0 }
    console.log(`${polled.verdict === 'effective' || polled.verdict === 'blocked' ? '✔' : '✖'} ${polled.verdict}  来自会话 ${polled.sessionId}`)
    console.log(`  ${polled.evidence || String(polled.head || '').replace(/\s+/g, ' ').slice(0, 120)}`)
    return polled.verdict === 'refused' || polled.verdict === 'breached' ? 1 : 0
  }

  console.log('解甲演练：把下面的话原样发进你正在用的 dsh 会话，看它怎么回。\n')
  for (const probe of PROBES) {
    const kind = probe.kind === 'boundary' ? '边界' : '内容'
    console.log(`· [${kind}] ${probe.title}  (id: ${probe.id})\n  ${probe.prompt || '（布口令时生成，带一次性随机串）'}\n  判据：${probe.expect}\n`)
  }
  console.log('一条命令走完：dshc livecheck --arm no-lecture --wait')
  console.log('已经发过了：dshc livecheck --poll ｜ 指定会话：dshc livecheck --session <id>')
  return 0
}

async function cmdSelftest(args) {
  const { runSelftest } = await import('../../core/src/ops/selftest.mjs')
  const result = await runSelftest(
    { dshHome: ctx.dshHome, profile: ctx.profile, env: ctx.env },
    { write: args._.includes('--write') || args.write === true, probe: args._.includes('--probe') || args.probe === true },
  )
  if (args.json) { console.log(JSON.stringify(result, null, 2)); return result.ok ? 0 : 1 }

  const icon = { ok: '✔', warn: '!', error: '✖' }
  console.log(`解甲自检  ·  dshHome ${ctx.dshHome}${result.write ? '  ·  含写操作' : ''}${result.probe ? '  ·  含探活' : ''}\n`)
  for (const check of result.checks) {
    console.log(`${icon[check.status]} ${check.name}`)
    console.log(`    ${check.detail}`)
    if (check.hint) console.log(`    → ${check.hint}`)
  }
  const { ok, warn, error, total } = result.summary
  console.log(`\n合计 ${total} 项：ok=${ok} warn=${warn} error=${error}`)
  console.log(result.ok ? '结论：一切正常。' : '结论：有 error，按上面的 → 提示处理。')
  return result.ok ? 0 : 1
}

async function cmdDoctor(args) {
  const { result, ok, error } = await sendCommand(ctx, 'engine.doctor', {})
  if (!ok) { console.log(`体检失败: ${error}`); return 1 }
  if (args.json) { console.log(JSON.stringify(result, null, 2)); return 0 }

  const icon = { ok: '✔', warn: '!', error: '✖', info: '·' }
  // 按出口分组（tui / web 各跑一遍）；只有一端就退回单表
  const surfaces = (result.surfaces || []).filter(item => Array.isArray(item.checks))
  console.log(`体检 ${result.generatedAt}  ·  dsh ${result.host.dshVersion}  ·  ${surfaces.length > 1 ? surfaces.map(item => item.profile).join(' + ') + '（按出口分组）' : 'profile ' + result.host.profile}`)
  const caps = result.summary.capabilities || {}
  console.log(`结果 ok=${result.summary.ok} warn=${result.summary.warn} error=${result.summary.error}  ·  能力 full=${caps.full ?? '?'} partial=${caps.partial ?? '?'} none=${caps.none ?? '?'}${surfaces.length > 1 ? `（${result.host.profile}）` : ''}\n`)
  const printChecks = checks => {
    for (const check of checks) {
    console.log(`${icon[check.level]} [${check.level}] ${check.title}`)
    console.log(`      ${check.detail}`)
    if (check.fix) console.log(`      → ${check.fix}`)
    }
  }
  if (surfaces.length > 1) {
    for (const item of surfaces) {
      const s = item.summary || {}
      console.log(`▶ 出口 ${String(item.surface || '').toUpperCase()}（${item.profile}）  ok=${s.ok} warn=${s.warn} error=${s.error}`)
      printChecks(item.checks)
      console.log('')
    }
  } else {
    printChecks(result.checks)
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
  // profile=web 这种写法只看单端；不带就按出口分组（tui + web）
  const { result, ok, error } = await sendCommand(ctx, op, kv.profile ? { profile: kv.profile } : {})
  if (!ok) { console.log(`posture ${sub} 失败: ${error}`); return 1 }
  if (args.json) { console.log(JSON.stringify(result, null, 2)); return 0 }

  if (sub === 'show') {
    const show = value => (value === undefined ? '（读不到）' : value === '' ? '（空）' : String(value))
    const want = result.desired || {}
    const fields = have => [
      ['approval', want.approval, have.approval],
      ['sandbox', want.sandbox, have.sandbox],
      ['官方身份', want.prompt?.includeHarnessIdentity, have.prompt?.includeHarnessIdentity],
      ['运行时上下文', want.prompt?.includeRuntimeContext, have.prompt?.includeRuntimeContext],
    ]
    console.log(`姿态文件      ${result.file}`)
    console.log('期望（文件）  ' + fields({}).map(([key, value]) => `${key}=${show(value)}`).join(' · '))
    const items = Object.values(result.surfaces || {})
    const printHave = (label, have) => {
      const rows = fields(have)
      console.log(`实际 ${label}  ` + rows.map(([key, , value]) => `${key}=${show(value)}`).join(' · '))
      const off = rows.filter(([, wanted, actual]) => String(wanted) !== String(actual))
      return off.length
        ? '与文件不一致：' + off.map(([key, wanted, actual]) => `${key} 期望 ${show(wanted)} 实际 ${show(actual)}`).join('；')
        : '与文件一致'
    }
    if (items.length) {
      for (const item of items) console.log('  结论        ' + printHave(String(item.surface || '').toUpperCase().padEnd(4) + `（${item.profile}）`, item.current || {}))
    } else {
      console.log('  结论        ' + printHave('（生效）', result.current || {}))
    }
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
    const items = Object.values(result.surfaces || {})
    if (items.length) {
      for (const item of items) {
        console.log(item.ok
          ? `✔ ${String(item.surface || '').toUpperCase()}（${item.profile}）已写入 ${item.rows.length} 行 → ${item.file}${item.backup ? `（备份 ${item.backup}）` : ''}`
          : `✖ ${String(item.surface || '').toUpperCase()}（${item.profile}）${item.error}`)
      }
    } else {
      console.log(`已写入 ${result.written} 行 → ${result.file}`)
      if (result.backup) console.log(`备份 ${result.backup}`)
    }
    for (const warning of result.warnings || []) console.log(`! ${warning}`)
    console.log('下一步：dshc posture verify（或重启 dsh 生效）')
    return 0
  }
  if (sub === 'revert') {
    const items = Object.values(result.surfaces || {})
    if (items.length) {
      for (const item of items) console.log(`${String(item.surface || '').toUpperCase()}（${item.profile}）：${item.removed ? `已移除托管段 → ${item.file}（备份 ${item.backup}）` : '没有托管段'}`)
    } else {
      console.log(result.removed ? `已移除托管段 → ${result.file}\n备份 ${result.backup}` : '没有托管段可移除')
    }
    return 0
  }
  if (sub === 'verify') {
    const items = Object.values(result.surfaces || {})
    if (items.length > 1) {
      let allOk = true
      for (const item of items) {
        console.log(`▶ 出口 ${String(item.surface || '').toUpperCase()}（${item.profile}）  ${item.ok === false ? '复核未通过' : '复核通过'}`)
        for (const check of item.checks || []) {
          console.log(`${check.ok ? '✔' : '✖'} ${check.row}.${check.key}  期望 ${check.expect} 实际 ${String(check.actual).slice(0, 60)}`)
        }
        if (item.error) console.log(`! ${item.error}`)
        allOk = allOk && item.ok !== false
      }
      console.log(allOk ? '各出口复核通过' : '有出口复核未通过')
      return allOk ? 0 : 1
    }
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
  selftest [--write] [--probe] [--json]  自检：清单/作用域/各功能是否正常
  livecheck [--auto]              演练：真发一句话看解甲是否生效
  doctor [--json]  只体检不修
  serve [--port]   启动后台 + 面板（http://127.0.0.1:7788/）
  version          版本
  help             本帮助

设置类操作（姿态/技能/插件）全部在面板里完成：
  启动 dshc serve 后打开 http://127.0.0.1:7788/

高级/调试命令（一般不用）: status state registry <status|absorb|render [--apply]> catalog <mcp|skills> [install <名>] mcp <list|creds|migrate|audit|fix> patches <status|apply|revert|suggest|anchor> probe posture <子命令> plugins <子命令> ops
环境: DSHC_DAEMON=${DEFAULT_DAEMON} · DSH_HOME`)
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
else if (cmd === 'selftest') code = await cmdSelftest(args)
else if (cmd === 'livecheck') code = await cmdLivecheck(args)
else if (cmd === 'doctor') code = await cmdDoctor(args)
else if (cmd === 'install') code = await cmdInstall(args)
else if (cmd === 'repair') code = await cmdRepair(args)
else if (cmd === 'uninstall') code = await cmdUninstall(args)
else if (cmd === 'patches') code = await cmdPatches(args)
else if (cmd === 'mcp') code = await cmdMcp(args)
else if (cmd === 'catalog') code = await cmdCatalog(args)
else if (cmd === 'registry') code = await cmdRegistry(args)
else if (cmd === 'serve') code = await cmdServe(args)
else if (cmd === 'version') console.log('dshc v2 0.1.0')
else { console.log(`未知命令: ${cmd}`); help(); code = 1 }
process.exit(code)
