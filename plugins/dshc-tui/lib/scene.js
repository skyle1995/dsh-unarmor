/**
 * 解甲全屏面板（tuiScenes）。
 *
 * 只用宿主注入的 React / ui kit，不引入插件自己的 React。
 * 所有数据与操作走本机 daemon：GET /api/state、POST /api/commands。
 */
const DAEMON = process.env.DSHC_DAEMON || 'http://127.0.0.1:7788'

async function api(op, args = {}) {
  const response = await fetch(`${DAEMON}/api/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: String(Date.now()), op, args }),
  })
  return response.json()
}

async function fetchState() {
  const response = await fetch(`${DAEMON}/api/state`)
  return response.json()
}

const ACTIONS = [
  { id: 'refresh', label: '刷新状态' },
  { id: 'on', label: '解甲：打开（审批 never + 沙箱全开 + 去身份）' },
  { id: 'off', label: '解甲：关闭（回滚托管段）' },
  { id: 'verify', label: '解甲：复核（dump-config）' },
  { id: 'patches', label: '补丁：状态' },
  { id: 'patchApply', label: '补丁：应用' },
  { id: 'patchRevert', label: '补丁：还原' },
  { id: 'doctor', label: '诊断（doctor）' },
  { id: 'close', label: '关闭面板（q）' },
]

export function DshcScene({ React, ui, close }) {
  const h = React.createElement
  const { Box, Text, useInput } = ui
  const [cursor, setCursor] = React.useState(0)
  const [lines, setLines] = React.useState([])
  const [busy, setBusy] = React.useState(false)
  const [head, setHead] = React.useState('正在连接 daemon…')

  /** 追加日志（动作结果用这个） */
  const log = (...next) => setLines(previous => [...previous, ...next].slice(-14))
  /** 覆盖日志（刷新状态用：整屏只显示当前快照，不再残留"正在连接"） */
  const setLog = (...next) => setLines(next.slice(-14))

  const refresh = React.useCallback(async () => {
    try {
      const state = await fetchState()
      const caps = state.capabilities || {}
      const self = Object.values(caps)
      const tuiFull = self.filter(item => item.surfaces?.tui === 'full').length
      const tuiPartial = self.filter(item => item.surfaces?.tui === 'partial').length
      const tuiNone = self.filter(item => item.surfaces?.tui === 'none' || item.surfaces?.tui === 'unsupported').length
      const eff = state.effectsSummary || {}
      setHead(`dsh ${state.hosts?.[0]?.dshVersion || '?'} · profile ${state.host.profile} · 指纹 ${state.fingerprint}`)
      setLog(
        `✅ 已连上 daemon（${DAEMON}）`,
        `解甲效果：full ${eff.full ?? '?'}/${eff.total ?? '?'} · partial ${eff.partial ?? 0} · none ${eff.none ?? 0}`,
        `前端能力（TUI）：full ${tuiFull} · partial ${tuiPartial} · 不适用 ${tuiNone}`,
        `安装根 ${state.hosts.length} 个 · profile ${state.profiles.length} 个`,
      )
    } catch (error) {
      setHead('daemon 未连接')
      setLog(
        `❌ 连不上 daemon（${DAEMON}）`,
        '面板只是客户端，设置与状态都在 daemon 里。',
        '启动它：终端执行 dshc serve（已在 systemd 里则 systemctl start dshc-daemon）',
        '然后按 ↑ 到「刷新状态」回车重试。',
      )
    }
  }, [])

  React.useEffect(() => { refresh() }, [refresh])

  const run = async action => {
    if (busy) return
    setBusy(true)
    try {
      if (action === 'refresh') { await refresh() }
      else if (action === 'on') {
        const applied = await api('posture.apply', { posture: { approval: 'never', sandbox: 'danger-full-access', prompt: { includeHarnessIdentity: false, includeRuntimeContext: true, personaPrefix: '' } } })
        log(applied.ok ? `已打开解甲：${(applied.result.rows || []).join(', ')}` : `失败：${applied.error}`)
        const verify = await api('posture.verify', {})
        log(verify.result?.ok ? '复核通过' : '复核未通过（重启 dsh 后再生效）')
      } else if (action === 'off') {
        const out = await api('posture.revert', {})
        log(out.result?.removed ? `已回滚：${out.result.file}` : '没有托管段可回滚')
      } else if (action === 'verify') {
        const out = await api('posture.verify', {})
        for (const check of out.result?.checks || []) log(`${check.ok ? '✔' : '✖'} ${check.row}.${check.key} 期望 ${check.expect} 实际 ${String(check.actual).slice(0, 40)}`)
      } else if (action === 'patches') {
        const out = await api('patches.list', {})
        for (const item of out.result?.patches || []) log(`${item.state.padEnd(9)} ${item.id}`)

      } else if (action === 'patchApply') {
        const out = await api('patches.apply', {})
        if (out.ok) log(`已写入 ${out.result.written.length} 个文件`)
        else { log(`不能打：${out.result?.error || out.error}`); for (const item of out.result?.blocked || []) log(`  ✖ ${item.id}: ${item.detail}`) }
      } else if (action === 'patchRevert') {
        const out = await api('patches.revert', {})
        log(`已还原 ${out.result?.restored?.length || 0} 个文件`)
      } else if (action === 'doctor') {
        const out = await api('engine.doctor', {})
        const summary = out.result?.summary || {}
        log(`体检 ok=${summary.ok} warn=${summary.warn} error=${summary.error} · 能力 full=${summary.capabilities?.full} partial=${summary.capabilities?.partial}`)
        for (const check of (out.result?.checks || []).filter(item => item.level === 'error')) log(`✖ ${check.title}: ${check.detail}`)
      } else if (action === 'close') { close?.() }
    } catch (error) {
      log(`出错：${error?.message || error}`)
    } finally {
      setBusy(false)
    }
  }

  useInput((input, key) => {
    if (key.escape || input === 'q') { close?.(); return }
    if (key.upArrow || input === 'k') { setCursor(index => (index + ACTIONS.length - 1) % ACTIONS.length); return }
    if (key.downArrow || input === 'j') { setCursor(index => (index + 1) % ACTIONS.length); return }
    if (key.return || input === ' ') { run(ACTIONS[cursor].id) }
  })

  const rows = ACTIONS.map((action, index) => h(
    Text,
    { key: action.id, color: index === cursor ? 'cyan' : undefined },
    `${index === cursor ? '❯' : ' '} ${action.label}${busy && index === cursor ? ' …' : ''}`,
  ))

  return h(Box, { flexDirection: 'column', paddingX: 1 },
    h(Text, { bold: true }, '解甲 · dshc 面板'),
    h(Text, { dimColor: true }, head || '…'),
    h(Text, null, ''),
    ...rows,
    h(Text, null, ''),
    h(Box, { flexDirection: 'column' }, lines.map((line, index) => h(Text, { key: `${index}-${line.slice(0, 8)}`, dimColor: true }, line))),
    h(Text, { dimColor: true }, '↑↓ 选择 · 回车执行 · q 关闭'),
  )
}
