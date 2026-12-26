/* dshc 解甲面板（浏览器端）。真实 JS 文件，不含字符串拼接转义。 */
(() => {
  const DAEMON = location.origin

  /** 面板不再有"安装到哪一端"：插件默认两端都装，作用域随时可改 */
  const currentProfile = () => 'dsh-tui'
  /** 多出口 op：自己遍历 tui + web，不注入 profile（姿态 / 体检一处分管全部，没有"选哪一端"） */
  const MULTI_SURFACE = new Set(['posture.show', 'posture.diff', 'posture.apply', 'posture.revert', 'posture.verify', 'engine.doctor', 'engine.probe'])
  /** op 表（契约唯一）：只在 op 真的声明了 profile 参数时才自动带上，避免多传参数被拒。 */
  let OP_ARGS = {}
  const schemaReady = fetch(DAEMON + '/api/schema')
    .then(response => response.json())
    .then(payload => {
      for (const op of (payload?.ops || payload?.result?.ops || [])) OP_ARGS[op.name] = op.args || {}
      return OP_ARGS
    })
    .catch(() => OP_ARGS)
  function withProfile(op, args) {
    const next = { ...(args || {}) }
    if (next.profile === undefined && !MULTI_SURFACE.has(op) && OP_ARGS[op] && 'profile' in OP_ARGS[op]) next.profile = currentProfile()
    return next
  }
  const $ = id => document.getElementById(id)
  const esc = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const badge = level => {
    const kind = (level === 'ok' || level === 'full') ? 'ok'
      : (level === 'warn' || level === 'partial') ? 'warn'
        : (level === 'error' || level === 'none') ? 'err' : 'info'
    return '<span class="badge b-' + kind + '">' + esc(level) + '</span>'
  }
  /** 状态徽章：颜色表级别，文字直接写状态（避免 "ok 启用" 这种重复） */
  const stateBadge = (level, text) => {
    const kind = (level === 'ok' || level === 'full') ? 'ok'
      : (level === 'warn' || level === 'partial') ? 'warn'
        : (level === 'error' || level === 'none') ? 'err' : 'info'
    return '<span class="badge b-' + kind + '">' + esc(text) + '</span>'
  }
  /**
   * 统一判定：daemon 的 ok 只代表"调用成功"，操作结果在 result.ok / result.error 里。
   * 任何地方提示成功/失败都必须走这里，否则会出现"提示成功其实没装上"。
   */
  const outcome = response => {
    const body = response && response.result
    if (body && typeof body === 'object') {
      if (body.ok === false || body.error) {
        return {
          ok: false,
          message: String(body.error || '操作失败'),
          code: String(body.code || ''),
          data: body,
        }
      }
      return { ok: true, message: '', code: '', data: body }
    }
    if (!response || response.ok === false) return { ok: false, message: String((response && response.error) || '调用失败'), code: '' }
    return { ok: true, message: '', code: '' }
  }
  const wrap = html => '<div class="table-wrap">' + html + '</div>'
  const empty = text => '<div class="table-wrap"><div class="empty">' + esc(text) + '</div></div>'
  /** 表格里的长文本：截到 n 行，hover 看全文 */
  const clamp = (text, lines) => '<div class="clamp' + (lines === 3 ? ' clamp-3' : '') + '" title="' + esc(text) + '">' + esc(text) + '</div>'
  const card = (label, value, sub, highlight) =>
    '<div class="card' + (highlight ? ' hl' : '') + '"><div class="k">' + esc(label) + '</div>'
    + '<div class="v">' + value + '</div>' + (sub ? '<div class="s">' + sub + '</div>' : '') + '</div>'

  let toastTimer = null
  function toast(message) {
    const box = $('toast')
    box.textContent = typeof message === 'string' ? message : JSON.stringify(message, null, 2)
    box.style.display = 'block'
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { box.style.display = 'none' }, 6000)
  }

  async function api(op, args, { timeoutMs = 300000 } = {}) {
    await schemaReady                     // 先拿到 op 表，才知道要不要补 profile
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(DAEMON + '/api/commands', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: String(Date.now()), op, args: withProfile(op, args) }),
        signal: controller.signal,
      })
      return response.json()
    } catch (error) {
      const aborted = error && error.name === 'AbortError'
      throw new Error(aborted
        ? '操作超时（' + Math.round(timeoutMs / 1000) + 's）：操作可能仍在后台进行，稍后刷新看看'
        : '连不上 daemon（' + DAEMON + '）：' + (error && error.message ? error.message : error))
    } finally {
      clearTimeout(timer)
    }
  }
  const getState = () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    return fetch(DAEMON + '/api/state', { headers: { accept: 'application/json' }, signal: controller.signal })
      .then(r => r.json())
      .finally(() => clearTimeout(timer))
  }

  /* ── 页内分组（已安装 / 在线商店） ─────────────────── */
  document.addEventListener('click', event => {
    const button = event.target.closest('.seg button[data-view]')
    if (!button) return
    const view = button.dataset.view
    const mode = button.dataset.mode
    document.querySelectorAll('.seg button[data-view="' + view + '"]').forEach(item => item.classList.remove('on'))
    button.classList.add('on')
    document.querySelectorAll('[id^="' + view + '-"]').forEach(panel => panel.classList.remove('on'))
    const target = document.getElementById(view + '-' + mode)
    if (target) target.classList.add('on')
    if (mode === 'store') {
      if (view === 'mcp') renderMcpStore()
      if (view === 'skills') { renderSkillStore(); renderStoreSources() }
      if (view === 'plugins') renderPluginStore()
    }
  })

  /* ── 页签 ─────────────────────────────────────────── */
  function activateTab(tab) {
    const button = document.querySelector('nav button[data-tab="' + tab + '"]')
    if (!button) return
    document.querySelectorAll('nav button').forEach(item => item.classList.remove('active'))
    document.querySelectorAll('section').forEach(item => item.classList.remove('active'))
    button.classList.add('active')
    const section = $(tab)
    if (section) section.classList.add('active')
    checkBuildOnce()                       // 每切一次页签对一次构建指纹，别让人对着旧脚本操作
    if (tab === 'doctor') runDoctor()
    if (tab === 'mcp') runMcpAudit()
    if (tab === 'doctor') { loadProbes() }
    if (tab === 'sessions') renderSessions()
    if (tab === 'posture') loadPosture()

    if (tab === 'skills') renderSkillStore()
    if (tab === 'plugins') renderPluginStore()
    if (location.hash.slice(1) !== tab) history.replaceState(null, '', '#' + tab)
  }

  // 分组开关 / 过滤框：改动后重画
  document.addEventListener('change', event => {
    if (event.target?.id === 'sessionGroup' || event.target?.id === 'sessionShowArchived') paintSessions()
  })
  document.addEventListener('input', event => {
    if (event.target?.id === 'sessionFilter') paintSessions()
  })
  document.querySelectorAll('nav button').forEach(button => {
    button.addEventListener('click', () => activateTab(button.dataset.tab))
  })

  /* ── 弹窗 ─────────────────────────────────────────── */
  const modal = () => $('modal')
  function openModal({ title, body, foot }) {
    $('modalTitle').textContent = title || '编辑'
    $('modalBody').innerHTML = body || ''
    $('modalFoot').innerHTML = foot || ''
    if (!modal().open) modal().showModal()
  }
  function closeModal() { if (modal().open) modal().close() }

  /** 危险操作确认（用自己的弹窗，不用浏览器 confirm） */
  function confirmDanger({ title, message, confirmText = '确认删除' }) {
    return new Promise(resolve => {
      openModal({
        title: title || '确认操作',
        body: '<p style="margin:0;color:#ffd7d7">' + esc(message) + '</p><p class="hint">此操作不可撤销。</p>',
        foot: '<button class="ghost" id="confirmCancel">取消</button>'
          + '<button class="act" id="confirmOk" style="background:var(--err);color:#1a0505">' + esc(confirmText) + '</button>',
      })
      const done = value => { closeModal(); resolve(value) }
      $('confirmOk').onclick = () => done(true)
      $('confirmCancel').onclick = () => done(false)
      modal().addEventListener('close', () => resolve(false), { once: true })
    })
  }
  $('modalClose').addEventListener('click', closeModal)
  modal().addEventListener('click', event => { if (event.target === modal()) closeModal() })   // 点遮罩关闭

  /* ── 姿态 ─────────────────────────────────────────── */
  const posturePayload = () => ({
    posture: {
      approval: $('pApproval').value,
      sandbox: $('pSandbox').value,
      prompt: {
        includeHarnessIdentity: $('pIdentity').value === 'true',
        personaPrefix: $('pPersona').value,
        includeRuntimeContext: $('pCtx').value === 'true',
      },
    },
  })

  /** 把当前姿态读进表单（以前只读不填，页面永远显示 HTML 里的默认值） */
  async function loadPosture() {
    const data = (await api('posture.show')).result || {}
    const desired = data.desired || {}
    const current = data.current || {}
    if (desired.approval) $('pApproval').value = String(desired.approval)
    if (desired.sandbox) $('pSandbox').value = String(desired.sandbox)
    if (desired.prompt) {
      const prompt = desired.prompt
      if (prompt.includeHarnessIdentity !== undefined) $('pIdentity').value = String(prompt.includeHarnessIdentity)
      if (prompt.includeRuntimeContext !== undefined) $('pCtx').value = String(prompt.includeRuntimeContext)
      $('pPersona').value = prompt.personaPrefix || ''
    }
    // 顺带把"文件里写的"和"实际生效的"并排显示出来——按出口分组，tui / web 各看各的
    const fmt = value => (value === undefined || value === null || value === '' ? '—' : String(value).replace(/^'(.*)'$/, '$1'))
    if ($('postureOut')) {
      // 四项都要显示：dshc 自己把 system-prompt 写成整段 !!js，读不到就明说，别静默省略
      const fields = have => [
        ['approval', desired.approval, have.approval],
        ['sandbox', desired.sandbox, have.sandbox],
        ['官方身份', desired.prompt?.includeHarnessIdentity, have.prompt?.includeHarnessIdentity],
        ['运行时上下文', desired.prompt?.includeRuntimeContext, have.prompt?.includeRuntimeContext],
      ]
      const verdict = have => {
        const off = fields(have).filter(([, wanted, actual]) => String(wanted) !== String(actual))
        return off.length
          ? '与文件不一致 —— ' + off.map(([key, wanted, actual]) => key + ' 期望 ' + fmt(wanted) + ' 实际 ' + fmt(actual)).join('；')
          : '与文件一致'
      }
      const lines = ['姿态文件：' + (data.file || '—'), '期望（文件）：' + fields({}).map(([key, wanted]) => key + '=' + fmt(wanted)).join(' · ')]
      const surfaces = Object.values(data.surfaces || {})
      if (surfaces.length) {
        for (const item of surfaces) {
          const have = item.current || {}
          lines.push('实际 ' + String(item.surface || '').toUpperCase() + '（' + item.profile + '）：' + fields(have).map(([key, , actual]) => key + '=' + fmt(actual)).join(' · '))
          lines.push('  ' + verdict(have))
        }
      } else {
        lines.push('实际（dump-config）：' + fields(current).map(([key, , actual]) => key + '=' + fmt(actual)).join(' · '))
        lines.push('结论：' + verdict(current))
      }
      $('postureOut').textContent = lines.join('\n')
    }
  }

  async function previewPosture() {
    const result = await api('posture.diff', posturePayload())
    const rows = (result.result && result.result.rows) || []
    const text = rows.map(row => '[' + row.row + '] ' + row.changes.map(c => c.key + ': ' + c.from + ' → ' + c.to).join('; ')).join('\n')
    $('postureOut').textContent = (text || '（没有需要改的行）') + '\n\n' + ((result.result && result.result.warnings) || []).join('\n')
  }

  async function applyPosture() {
    const result = await api('posture.apply', posturePayload())
    const data = result.result || {}
    const surfaces = Object.values(data.surfaces || {})
    if (!result.ok || (data.ok === false && !surfaces.some(item => item.ok))) {
      return toast((data.failures && data.failures.length ? data.failures.map(item => item.profile + '：' + item.error).join('；') : '') || data.error || result.error || '失败')
    }
    const applied = surfaces.filter(item => item.ok)
    toast('已应用：' + (applied.length
      ? applied.map(item => String(item.surface || '').toUpperCase() + ' ' + item.rows.join(',')).join(' ｜ ')
      : (data.rows || []).join(', ')))
    await refresh()
  }

  const DESTRUCTIVE = {
    'posture.revert': { title: '回滚姿态', message: '将移除 profile 里的托管段，解甲效果会失效（可再次应用）。' },
    'patches.revert': { title: '还原补丁', message: '将把已打的源码补丁恢复为宿主原始内容。' },
  }

  async function act(op) {
    const danger = DESTRUCTIVE[op]
    if (danger && !(await confirmDanger({ ...danger, confirmText: '确认执行' }))) return
    toast('执行中…')
    const result = await api(op)
    if (op === 'engine.doctor') return renderDoctor(result)
    if (op.indexOf('posture.') === 0) {
      const data = result.result || {}
      $('postureOut').textContent = JSON.stringify(data, null, 2)
    } else {
      toast(result.ok ? '完成' : ((result.result && result.result.error) || result.error || '失败'))
    }
    await refresh()
  }

  /* ── 诊断 ─────────────────────────────────────────── */
  async function runDoctor() { renderDoctor(await api('engine.doctor')) }

  function renderDoctor(response) {
    const data = response.result || {}
    const summary = data.summary || {}
    const caps = summary.capabilities || {}
    const levelBadge = level => badge(level === 'error' ? 'error' : level === 'warn' ? 'warn' : level === 'info' ? 'info' : 'ok')
    const table = checks => wrap('<table><thead><tr><th style="width:92px">级别</th><th style="width:230px">检查项</th><th>结果</th><th style="width:280px">修复建议</th></tr></thead><tbody>'
      + (checks || []).map(check =>
      '<tr><td class="ops" style="text-align:left">' + levelBadge(check.level) + '</td>'
      + '<td class="name" style="font-family:inherit">' + esc(check.title) + '</td>'
      + '<td class="wrap">' + clamp(check.detail, 3) + '</td>'
      + '<td class="wrap muted">' + clamp(check.fix || '—', 3) + '</td></tr>').join('') + '</tbody></table>')
    // 按出口分组：tui / web 各一张卡、一张表（没有分端数据就退回单表）
    const surfaceTitle = item => '出口 ' + String(item.surface || item.name || '').toUpperCase() + '（' + item.profile + '）'
    const surfaces = (data.surfaces || []).filter(item => Array.isArray(item.checks))
    $('doctorOut').innerHTML =
      '<div class="cards">'
      + (surfaces.length
        ? surfaces.map(item => { const s = item.summary || {}; return card(surfaceTitle(item), (s.error || 0) + ' error', 'ok ' + (s.ok || 0) + ' · warn ' + (s.warn || 0), (s.error || 0) === 0) }).join('')
        : card('体检结果', (summary.error || 0) + ' error',
        'ok ' + (summary.ok || 0) + ' · warn ' + (summary.warn || 0), (summary.error || 0) === 0))
      + card('解甲效果', (caps.full || 0) + ' / ' + ((caps.full || 0) + (caps.partial || 0) + (caps.none || 0)),
        'partial ' + (caps.partial || 0) + ' · none ' + (caps.none || 0) + '（' + esc(data.host?.profile || '') + '）')
      + '</div>'
      + (surfaces.length > 1
        ? surfaces.map(item => '<h4>' + esc(surfaceTitle(item)) + '</h4>' + table(item.checks)).join('')
        : table(data.checks || []))
  }

  /** WEB 端（dsh web 进程）区块：状态、地址、启停按钮、日志尾。停止会杀掉所有浏览器会话，点按钮时再确认。 */
  function webHtml(web) {
    if (!web) return ''
    const running = Boolean(web.running)
    return '<div class="cards">'
      + card('dsh web', stateBadge(running ? 'ok' : 'warn', running ? '运行中' : '已停止'),
        running ? (web.managed ? '面板托管 · pid ' + web.pid : '外部启动（终端）· pid ' + web.pid) : '点「启动」开一个，不自动弹浏览器', running)
      + card('地址', running ? '<a href="' + esc(web.url) + '" target="_blank" rel="noopener">' + esc(web.url) + '</a>' : '—', '端口 ' + (web.port || 3080))
      + '</div>'
      + '<p class="ops">'
      + (running
        ? '<button class="ghost" data-op="web.restart">重启</button> <button class="ghost danger" data-op="web.stop">停止</button>'
        : '<button class="act" data-op="web.start">启动</button>')
      + ' <span class="muted">停止会杀掉所有浏览器里的会话（包括正在进行的）</span></p>'
      + (running && web.logTail && web.logTail.length ? '<pre class="clamp clamp-3" title="' + esc(web.logTail.join('\n')) + '">' + esc(web.logTail.join('\n')) + '</pre>' : '')
  }

  /* ── MCP 规范校验 / 修正 / 编辑 ─────────────────────── */
  /** 审计：自动跑，顶部状态块 + 按需显示「修正」按钮 */
  async function runMcpAudit() {
    const data = (await api('mcp.audit')).result || {}
    const counts = data.counts || {}
    const auto = counts.autoFixable || 0
    const show = auto > 0 ? '' : 'none'
    if ($('mcpFixDry')) $('mcpFixDry').style.display = show
    if ($('mcpFixApply')) $('mcpFixApply').style.display = show

    const rows = data.rows || []
    const details = []
    for (const row of rows) {
      if (!row.issues.length) continue
      details.push(row.name + '（' + row.transport + '）')
      for (const issue of row.issues) {
        details.push('  ' + issue.level.padEnd(5) + ' ' + issue.rule.padEnd(18) + ' ' + issue.message + (issue.auto ? '  [可自动修]' : ''))
      }
    }
    const migration = data.migration || {}
    if (migration.pending) details.push('', '另有 ' + migration.pending + ' 项内联凭据可迁到密钥文件（终端执行 dshc mcp migrate --apply）')

    const hasError = (counts.error || 0) > 0
    const hasWarn = (counts.warn || 0) > 0
    const level = hasError ? 'has-error' : hasWarn ? 'has-warn' : 'ok'
    const badgeHtml = [
      '<span class="badge b-err">error ' + (counts.error || 0) + '</span>',
      '<span class="badge b-warn">warn ' + (counts.warn || 0) + '</span>',
      '<span class="badge b-info">info ' + (counts.info || 0) + '</span>',
      auto > 0 ? '<span class="badge b-warn">可自动修 ' + auto + '</span>' : '',
    ].filter(Boolean).join(' ')

    const box = $('mcpAuditOut')
    box.className = 'audit ' + level
    box.innerHTML = '<div class="audit-head">'
      + (level === 'ok' ? stateBadge('ok', '规范校验通过') : level === 'has-warn' ? stateBadge('warn', '有告警') : stateBadge('error', '有问题'))
      + '<strong>' + (data.total || 0) + ' 条配置</strong>' + badgeHtml
      + (auto > 0 ? '<span class="muted">命名/字段/布尔/参数类问题可点上方「修正」一键修复</span>' : '')
      + '</div>'
      + (details.length ? '<pre>' + esc(details.join('\n')) + '</pre>' : '')
  }

  async function runMcpFix(apply) {
    if (apply && !(await confirmDanger({ title: '批量修正 MCP 配置', message: '会把所有可自动修的问题一次写入两个配置文件（带备份）。', confirmText: '确认写入' }))) return
    const data = (await api('mcp.normalize', { apply: !!apply })).result || {}
    const planned = data.planned || []
    if (!planned.length) return toast('没有需要修正的项，配置已符合规范')
    const text = planned.map(item => item.name + '：' + item.changes.join('; ')).join('\n')
    if (!apply) return toast('试运行（未写入）\n' + text)
    toast('已写入 ' + (data.changed || 0) + ' 条\n' + text)
    await refresh()
    await runMcpAudit()
  }

  /* 凭据：来源（内联 / 密钥文件 / 占位符）+ 打码值 + 运行态 */
  const credCache = {}

  let revealPlain = false

  async function openCredentials(name) {
    const data = (await api('mcp.credentials', { reveal: revealPlain })).result || {}
    const row = (data.rows || []).find(item => item.name === name)
    if (!row) return toast('读不到该服务器的凭据信息')

    const cell = (item, field) =>
      '<tr><td class="mono">' + esc(item.key) + '</td>'
      + '<td class="mono' + (revealPlain ? '' : ' muted') + '">' + esc(revealPlain ? (item.plain || '') : item.masked) + '</td>'
      + '<td>' + (item.from === 'secrets' ? stateBadge('ok', '密钥文件') : stateBadge('info', '内联')) + '</td>'
      + '<td class="ops"><button class="ghost danger" data-op="mcp.secretRemove" data-name="' + esc(name)
      + '" data-field="' + field + '" data-key="' + esc(item.key) + '">删除</button></td></tr>'
    const section = (title, list, field) => list.length
      ? '<h4>' + title + '（' + list.length + '）</h4>' + wrap('<table><thead><tr><th>键</th><th>值</th><th>来源</th><th class="ops">操作</th></tr></thead><tbody>'
        + list.map(item => cell(item, field)).join('') + '</tbody></table>')
      : ''

    const body =
      '<p class="hint" style="margin-top:0">密钥文件：<span class="mono">' + esc(data.secretsFile) + '</span>'
      + (data.statusUpdatedAt ? '　运行态更新于 ' + esc(new Date(data.statusUpdatedAt).toLocaleTimeString()) : '') + '</p>'
      + (row.runtime.error
        ? '<p class="hint" style="color:var(--err)">运行失败：' + esc(row.runtime.error) + '</p>'
        : '<p class="hint">运行态：' + (row.runtime.registered ? '已注册' : '未在运行态里（dsh 重启后会重新注册）') + '</p>')
      + section('请求头', row.merged.headers, 'headers')
      + section('环境变量', row.merged.env, 'env')
      + (row.placeholders.length
        ? '<h4>环境变量占位符</h4>' + wrap('<table><thead><tr><th>变量</th><th>字段</th><th>来源</th><th>状态</th></tr></thead><tbody>'
          + row.placeholders.map(item => '<tr><td class="mono">${' + esc(item.variable) + '}</td>'
            + '<td class="meta">' + esc(item.field + '.' + item.key) + '</td><td class="meta">' + esc(item.source) + '</td>'
            + '<td>' + (item.set ? stateBadge('ok', '已设置') : stateBadge('error', '缺失·整条会跳过')) + '</td></tr>').join('')
          + '</tbody></table>')
        : '')
      + '<h4>写入 / 覆盖凭据（写到 mcp-secrets.json）</h4>'
      + '<div class="row"><select id="credField"><option value="headers">headers</option><option value="env">env</option></select>'
      + '<input id="credKey" placeholder="键名，如 Authorization" size="22">'
      + '<input id="credValue" placeholder="值（保存后只显示打码）" size="40" type="password">'
      + '<button class="act" id="credSave">写入</button></div>'
      + '<p class="hint">dsh 侧监听该文件，写入后 300ms 内热重载，无需重启。'
      + (revealPlain ? '<span style="color:var(--warn)">　当前显示明文，注意屏幕安全</span>' : '') + '</p>'

    const foot = '<button class="ghost" id="credReveal">' + (revealPlain ? '隐藏明文' : '显示明文') + '</button>'
      + '<button class="ghost" id="credClose">关闭</button>'

    openModal({ title: '凭据 · ' + name, body, foot })
    $('credField').value = row.transport === 'stdio' ? 'env' : 'headers'
    $('credSave').onclick = async () => {
      const field = $('credField').value
      const key = $('credKey').value.trim()
      const value = $('credValue').value
      if (!key || !value) return toast('键名与值都要填')
      const result = await api('mcp.secretSet', { server: name, field, key, value })
      toast(result.ok ? ('已写入 ' + field + '.' + key) : ((result.result && result.result.error) || result.error || '失败'))
      await refresh()
      await openCredentials(name)
    }
    $('credReveal').onclick = () => { revealPlain = !revealPlain; openCredentials(name) }
    $('credClose').onclick = closeModal
  }

  async function openMcpEditor(name) {
    const fromRegistry = await api('registry.getMcp', { name })
    const result = fromRegistry.result ? { ok: true, result: { server: fromRegistry.result.config } } : await api('mcp.get', { name })
    if (!result.ok) return toast((result.result && result.result.error) || result.error || '读取失败')
    openModal({
      title: '编辑配置 · ' + name,
      body: '<p class="hint" style="margin-top:0">含明文密钥，注意屏幕安全。保存会整条替换该服务器。</p>'
        + '<textarea id="mcpEdit" spellcheck="false"></textarea>',
      foot: '<button class="act" id="mcpEditSave">保存</button><button class="ghost" id="modalCancel">取消</button>',
    })
    $('mcpEdit').value = JSON.stringify(result.result.server, null, 2)
    $('modalCancel').onclick = closeModal
    $('mcpEditSave').onclick = async () => {
      const raw = $('mcpEdit').value.trim()
      if (!raw) return toast('没有内容可保存')
      let server
      try { server = JSON.parse(raw) } catch (error) { return toast('JSON 解析失败：' + error.message) }
      const saved = await api('registry.upsertMcp', { name: server.serverName || name, config: server })
      toast(saved.ok ? ('已保存 ' + (server.serverName || '')) : ((saved.result && saved.result.error) || saved.error || '失败'))
      if (saved.ok) {
        closeModal()
        await afterRegistryChange('已保存 ' + (server.serverName || name))
      } else {
        toast('保存失败：' + ((saved.result && saved.result.error) || saved.error || '未知错误'))
      }
    }
  }

  /* ── 技能编辑 ─────────────────────────────────────── */
  async function openSkillEditor(name) {
    const result = await api('skills.read', { name })
    if (!result.ok) return toast((result.result && result.result.error) || result.error || '读取失败')
    const data = result.result
    openModal({
      title: '编辑技能 · ' + name + (data.archived ? '（已停用）' : ''),
      body: '<p class="hint" style="margin-top:0">文件：<span class="mono">' + esc(data.file) + '</span>'
        + '<br>保存前会自动备份 .bak-dshc；链接技能会写到源目录。</p>'
        + '<textarea id="skillEdit" spellcheck="false" style="min-height:420px"></textarea>',
      foot: '<button class="act" id="skillEditSave">保存</button><button class="ghost" id="skillEditCancel">取消</button>',
    })
    $('skillEdit').value = data.content
    $('skillEditCancel').onclick = closeModal
    $('skillEditSave').onclick = async () => {
      const content = $('skillEdit').value
      const saved = await api('skills.write', { name, content })
      toast(saved.ok
        ? ('已保存 ' + name + (saved.result.description ? '（说明：' + saved.result.description.slice(0, 40) + '…）' : ''))
        : ((saved.result && saved.result.error) || saved.error || '失败'))
      if (saved.ok) closeModal()
      await refresh()
    }
  }

  /* ── 动态按钮（事件委托） ───────────────────────────── */
  document.addEventListener('click', async event => {
    // 不只 button：会话页的勾选框是 input[data-op]，之前只抓 button 导致点了没反应
    const button = event.target.closest('[data-op]')
    if (!button) return
    const op = button.dataset.op
    const name = button.dataset.name
    if (op === 'mcp.copyFromProfile') {
      const yes = await confirmDanger({
        title: '复制 MCP 配置',
        message: '会把 profile「' + name + '」的 ' + '全部 MCP 配置复制到「' + currentProfile() + '」，已有的会被覆盖。',
        confirmText: '确认复制',
      })
      if (!yes) return
      const copied = await api('mcp.copyFromProfile', { from: name, overwrite: true })
      const verdict2 = outcome(copied)
      toast(verdict2.ok ? ('已复制 ' + (copied.result.copied || 0) + ' 条到 ' + currentProfile()) : ('复制失败：' + verdict2.message))
      await refresh()
      return
    }
    if (op === 'plugins.remove') {
      const yes = await confirmDanger({ title: '卸载插件', message: '将按它自己的作用域，从对应各端卸载 ' + name + '（不清清单以外的配置）。', confirmText: '确认卸载' })
      if (!yes) return
    }
    if (op === 'plugins.update') { toast('正在更新 ' + name + '…') }
    if (op === 'web.start' || op === 'web.restart' || op === 'web.stop') {
      if (op === 'web.stop') {
        const yes = await confirmDanger({ title: '停止 WEB 端', message: '会杀掉 dsh web 进程：所有浏览器里的会话（包括正在进行的）都会中断。\n\n下次点「启动」即可恢复；本面板由 daemon 提供，不受影响。', confirmText: '确认停止' })
        if (!yes) return
      }
      toast(op === 'web.stop' ? '正在停止 dsh web…' : '正在启动 dsh web…')
      const response = await api(op)
      const data = response.result || {}
      if (op === 'web.stop') toast(data.ok ? (data.already ? 'dsh web 本来就没在跑' : '已停止' + (data.forced ? '（超时强杀）' : '')) : '停止失败：' + (data.error || response.error))
      else toast(data.ok ? (data.already ? 'dsh web 已在运行：' + data.url : '已启动：' + data.url + (data.listening === false ? '（端口还没就绪，稍候刷新）' : '')) : '失败：' + (data.error || response.error || '未知'))
      await refresh()
      return
    }

    if (op === 'live.arm') return armProbe(button.dataset.id)
    if (op === 'sess.pick') {
      const id = button.dataset.id
      if (button.checked) picked.add(id); else picked.delete(id)
      updatePickedCount()
      return
    }
    if (op === 'sess.checkAll') { toggleAll(); return }
    if (op === 'sess.removeWorkspace') {
      const id = button.dataset.ws
      const label = button.dataset.name || id
      const risked = coldRisk()
      const yes = await confirmDanger({
        title: '移除工作区登记',
        message: (risked ? '⚠ dsh 正在运行且会话桥未连接：直接改文件可能被宿主覆盖。\n\n' : '')
          + '会从 dsh 工作区列表里移除「' + label + '」的登记（只删登记，不动目录与会话日志）；里面的会话会归到「未登记」分组。',
        confirmText: risked ? '我已知晓，仍要执行' : '移除登记',
      })
      if (!yes) return
      const response = await api('sessions.removeWorkspace', { id, force: risked })
      const verdict = outcome(response)
      toast(verdict.ok ? ('已移除工作区登记「' + label + '」') : ('失败：' + verdict.message))
      await renderSessions()
      return
    }
    if (op === 'sess.pickGroup' || op === 'sess.pickGroupActive' || op === 'sess.pickGroupArchived') {
      const key = button.dataset.key
      const predicate = op === 'sess.pickGroupActive' ? (row => !row.archived)
        : op === 'sess.pickGroupArchived' ? (row => row.archived)
          : (() => true)
      const label = op === 'sess.pickGroupActive' ? '活跃会话' : op === 'sess.pickGroupArchived' ? '归档会话' : '会话'
      pickInGroup(key, predicate, label)
      return
    }
    if (op.startsWith('sess.')) {
      const id = button.dataset.id
      if (op === 'sess.view') return viewSession(id)
      if (op === 'sess.rename') return renameSession(id)
      if (op === 'sess.pin') return pinSession(id, button.dataset.pinned !== 'true')
      if (op === 'sess.export') return exportSession(id)
      if (op === 'sess.archive') return sessionAction('sessions.archive', id, '会写进 dsh 官方归档集，所有分组里隐藏，随时可还原。', '归档会话')
      if (op === 'sess.restore') return sessionAction('sessions.restore', id, '会从官方归档集移除，回到原分组位置。', '还原会话')
      if (op === 'sess.remove') return sessionAction('sessions.remove', id, '会删除会话目录、投影缓存并清理官方工作区记账，无法恢复。', '永久删除')
      return
    }
    if (op === 'reg.mcpToggle') {
      const response = await api('registry.setMcpEnabled', { name, enabled: button.dataset.enabled === 'true' })
      const verdict = outcome(response)
      if (!verdict.ok) return toast('失败：' + verdict.message)
      await afterRegistryChange(button.dataset.enabled === 'true' ? ('已启用 ' + name) : ('已停用 ' + name))
      return
    }
    if (op === 'reg.mcpRemove' || op === 'reg.pluginRemove') {
      const yes = await confirmDanger({ title: '从清单删除', message: '会把「' + name + '」从统一清单移除并同步到各端。', confirmText: '确认删除' })
      if (!yes) return
      const response = await api('registry.removeEntry', { kind: op === 'reg.mcpRemove' ? 'mcp' : 'plugins', name })
      const verdict = outcome(response)
      if (!verdict.ok) return toast('失败：' + verdict.message)
      await afterRegistryChange('已删除 ' + name)
      return
    }
    if (op === 'reg.skillRemove') {
      const yes = await confirmDanger({ title: '删除技能', message: '会归档技能「' + name + '」并从清单移除。', confirmText: '确认删除' })
      if (!yes) return
      const archived = await api('skills.remove', { name, hard: false })
      if (!outcome(archived).ok) return toast('归档失败：' + outcome(archived).message)
      await api('registry.removeEntry', { kind: 'skills', name })
      await afterRegistryChange('已归档 ' + name)
      await refresh()
      return
    }
    if (op === 'mcp.probe') {
      toast('正在探活 ' + name + '…')
      const response = await api('mcp.probe', { name, timeout: 20000 })
      const row = (response.result && response.result.rows && response.result.rows[0]) || {}
      toast(row.ok ? (name + ' 可用，' + row.tools + ' 个工具：' + (row.toolNames || []).slice(0, 4).join(', '))
        : (name + ' 探活失败：' + (row.error || '未知')))
      await refresh()
      return
    }
    if (op === 'mcp.edit') { await openMcpEditor(name); return }
    if (op === 'skills.invoke') {
      const next = button.dataset.next === 'true'
      const response = await api('skills.setInvocation', { name, modelInvocable: next })
      const data = response.result || {}
      toast(data.ok
        ? ('已设为' + (next ? '模型可用' : '仅手动') + '：' + name + (data.backup ? '（原文件备份 ' + data.backup + '）' : ''))
        : ('失败：' + (data.error || response.error || '未知')))
      await refresh()
      renderSkillStore()
      return
    }
    if (op === 'skills.edit') { await openSkillEditor(name); return }
    if (op === 'mcp.credentials') { await openCredentials(name); return }
    if (op === 'mcp.secretRemove') {
      const result = await api('mcp.secretRemove', { server: name, field: button.dataset.field, key: button.dataset.key })
      toast(result.ok ? ('已删除 ' + button.dataset.field + '.' + button.dataset.key) : ((result.result && result.result.error) || result.error || '失败'))
      await refresh()
      await openCredentials(name)
      return
    }
    if (op === 'catalog.plugins.install') {
      toast('正在安装 ' + name + '（会装到两个端，可能要十几秒到一分钟）…')
      const response = await api('catalog.plugins.install', { name })
      const verdict = outcome(response)
      if (!verdict.ok) {
        const raw = response.result || {}
        const perProfile = Object.entries(raw.profiles || {}).map(([p, item]) => (p === 'web' ? 'dsh web' : p) + '：' + (item.ok ? 'OK' : (item.error || '失败'))).join('\n')
        return toast('安装失败：' + verdict.message + (perProfile ? '\n' + perProfile : ''))
      }
      // 作用域按插件自己声明的来（catalog 里的 surfaces），面板不硬塞两端
      const declared = (response.result && response.result.surfaces) || ['tui', 'web']
      const per = (response.result && response.result.profiles) || {}
      const detail = Object.entries(per).map(([profile, item]) => (profile === 'web' ? 'dsh web' : profile) + (item.ok ? ' ✔' : ' ✘')).join(' · ')
      toast('已安装 ' + name + (detail ? '（' + detail + '）' : '') + '\n作用域：' + declared.map(surface => (surface === 'web' ? 'dsh web' : surface)).join(' + '))
      await refresh()
      await renderPluginStore()
      return
    }
    if (op.indexOf('catalog.') === 0) {
      const response = await api(op, { name })
      const verdict = outcome(response)
      toast(verdict.ok ? ('已安装 ' + name) : ('安装失败：' + verdict.message))
      await refresh()
      if (op === 'catalog.mcp.install') await renderMcpStore()
      else await renderSkillStore()
      return
    }
    const args = { name }
    if (op === 'mcp.setEnabled') args.enabled = button.dataset.enabled === 'true'
    if (op === 'skills.remove' && button.dataset.hard === 'true') args.hard = true
    const result = await api(op, args)
    const labels = {
      'mcp.setEnabled': button.dataset.enabled === 'true' ? '已启用 ' : '已停用 ',
      'mcp.remove': '已删除 ',
      'skills.disable': '已停用 ', 'skills.enable': '已启用 ',
      'skills.archive': '已停用 ', 'skills.restore': '已启用 ', 'skills.remove': '已删除 ',
    }
    if (op === 'skills.remove') {
      const ok = await confirmDanger({ title: '删除技能', message: '将彻底删除技能「' + name + '」，包括源目录内容。' })
      if (!ok) return
    }
    if (op === 'mcp.remove') {
      const ok = await confirmDanger({ title: '删除 MCP 服务器', message: '将从 mcp-servers.json 移除「' + name + '」。' })
      if (!ok) return
    }
    if (op === 'mcp.secretRemove') {
      const ok = await confirmDanger({ title: '删除凭据', message: '将从 mcp-secrets.json 删除 ' + button.dataset.field + '.' + button.dataset.key + '。', confirmText: '确认删除' })
      if (!ok) return
    }
    // 两层结果：外层 ok 只代表请求送达，真正的成败在内层
    const verdict = outcome(result)
    toast(verdict.ok ? ((labels[op] || '完成 ') + name) : ('失败：' + verdict.message))
    await refresh()
  })

  /* ── 作用域与清单同步（各列表页内联使用） ─────────── */
  const SURFACES = ['tui', 'web']
  let scopeIndex = { mcp: {}, skills: {}, plugins: {} }

  /** 依赖列：写清"跑起来要什么"，本机缺那个可执行文件就标红 */
  function depCell(row) {
    const parts = []
    if (row.binary && row.binaryFound === false) parts.push(stateBadge('error', '缺 ' + row.binary))
    if (row.deps) parts.push('<span class="muted">' + esc(row.deps) + '</span>')
    if (!parts.length) return row.transport === 'stdio' ? '<span class="muted">需手工配置</span>' : '<span class="muted">远端</span>'
    return parts.join(' ')
  }

  /** 作用域徽章：一个标徽说清适用哪端（tui / web / tui+web），插件专用 */
  function scopeBadge(surfaces) {
    const list = (surfaces || []).filter(item => SURFACES.includes(item))
    if (!list.length) return '<span class="muted">—</span>'
    // 两端都支持就叫"通用"，别写 tui+web 这种机器话
    const label = list.includes('tui') && list.includes('web') ? '通用' : list.includes('tui') ? 'tui' : 'web'
    return '<span class="badge b-ok" title="作用域（插件自己声明，不可手改）：' + label + '">' + label + '</span>'
  }

  /** 清单改动后：自动渲染到各端 + 刷新 */
  async function afterRegistryChange(message) {
    const rendered = (await api('registry.render', {})).result || {}
    const applied = (rendered.files || []).map(item => (item.surface === 'tui' ? 'dsh-tui' : 'dsh web')).join(' / ')
    toast(applied ? (message + '（已同步 ' + applied + '）') : (message + '（已保存；MCP 会在下次渲染时同步）'))
    await refresh()
  }

  async function reloadScopeIndex() {
    const data = (await api('registry.status')).result || {}
    scopeIndex = { mcp: {}, skills: {}, plugins: {} }
    for (const kind of ['mcp', 'skills', 'plugins']) {
      for (const row of data[kind] || []) {
        scopeIndex[kind][row.name] = row.surfaces || []
      }
    }
    return data
  }

  /* ── 技能表 ───────────────────────────────────────── */
  let skillCache = []

  function paintSkills() {
    const state = $('skillState').value
    const query = $('skillQuery').value.trim().toLowerCase()
    const rows = skillCache.filter(row =>
      (state === 'all' || (state === 'on' ? row.enabled : !row.enabled))
      && (!query || (row.name + ' ' + row.description).toLowerCase().includes(query)))
    const on = skillCache.filter(row => row.enabled).length
    $('skillSummary').textContent = '共 ' + skillCache.length + ' 个 · 启用 ' + on + ' · 停用 ' + (skillCache.length - on)
    $('skillsBox').innerHTML =
      '<p class="hint">停用=移到 skills-archive（可随时启用）；删除=彻底移除。'
      + '　技能是全局一份，两端都能用，没有作用域。</p>'
      + (rows.length
        ? wrap('<table><thead><tr><th style="width:200px">技能</th><th>说明</th>'
          + '<th style="width:76px">类型</th><th style="width:92px">状态</th>'
          + '<th style="width:96px">模型可用</th><th style="width:210px" class="ops">操作</th></tr></thead><tbody>'
          + rows.map(row =>
            '<tr><td class="name">' + esc(row.name) + '</td>'
            + '<td class="wrap' + (row.description ? '' : ' muted') + '">' + clamp(row.description || '（SKILL.md 里没有说明）') + '</td>'
            + '<td class="meta">' + (row.kind === 'archived' ? '已归档' : row.kind === 'link' ? '链接' : '目录') + '</td>'
            + '<td class="status">' + (row.enabled
              ? (row.broken ? stateBadge('error', '断链') : (row.manifest ? stateBadge('ok', '启用') : stateBadge('warn', '无清单')))
              : stateBadge('warn', '停用')) + '</td>'
            + '<td class="status">' + (row.modelInvocable === false
              ? stateBadge('info', '仅手动')
              : stateBadge('ok', '模型可用')) + '</td>'
            + '<td class="ops">'
            + '<button class="ghost" data-op="skills.invoke" data-name="' + esc(row.name) + '" data-next="'
            + (row.modelInvocable === false ? 'true' : 'false') + '">'
            + (row.modelInvocable === false ? '放开给模型' : '改成仅手动') + '</button> '
            + '<button class="ghost" data-op="skills.edit" data-name="' + esc(row.name) + '">编辑</button> '
            + (row.enabled
              ? '<button class="ghost" data-op="skills.disable" data-name="' + esc(row.name) + '">停用</button> '
              : '<button class="ghost" data-op="skills.enable" data-name="' + esc(row.name) + '">启用</button> ')
            + '<button class="ghost danger" data-op="skills.remove" data-name="' + esc(row.name) + '" data-hard="true">删除</button>'
            + '</td></tr>').join('')
          + '</tbody></table>')
        : empty('没有匹配的技能'))
  }

  $('skillState').addEventListener('change', paintSkills)
  $('skillQuery').addEventListener('input', paintSkills)

  /* ── 仓库 ─────────────────────────────────────────── */
  let mcpStoreCache = []
  async function renderMcpStore() {
    const data = (await api('catalog.mcp.list')).result || {}
    if (!data.ok) { $('storeBox').innerHTML = empty(data.error || '目录不可用'); return }
    mcpStoreCache = data.entries || []
    const select = $('storeCategory')
    const current = select.value
    const categories = data.categories || []
    select.innerHTML = '<option value="">全部分类（' + (data.total || 0) + '）</option>'
      + categories.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('')
    select.value = categories.includes(current) ? current : ''
    $('storeSummary').textContent = '共 ' + (data.total || 0) + ' 条 · 已装 ' + (data.installed || 0)
    paintMcpStore()
  }

  function paintMcpStore() {
    const category = $('storeCategory').value
    const keyword = $('storeFilter').value.trim().toLowerCase()
    const rows = mcpStoreCache.filter(entry =>
      (!category || entry.category === category)
      && (!keyword || (entry.name + ' ' + entry.purpose).toLowerCase().includes(keyword)))
    if (!rows.length) { $('storeBox').innerHTML = empty('没有匹配的条目'); return }
    $('storeBox').innerHTML = wrap('<table><thead><tr><th style="width:190px">名称</th><th style="width:110px">分类</th><th style="width:150px">传输</th><th>用途</th><th style="width:165px">依赖</th><th style="width:150px">凭据</th><th style="width:82px">状态</th><th style="width:110px" class="ops">操作</th></tr></thead><tbody>'
      + rows.map(entry =>
        '<tr><td class="name">' + esc(entry.name) + '</td><td class="meta">' + esc(entry.category) + '</td>'
        + '<td class="meta">' + esc(entry.transport) + '</td><td class="wrap">' + clamp(entry.purpose) + '</td>'
        + '<td class="meta clip" title="' + esc(entry.deps || '') + '">' + esc(entry.deps || '-') + '</td>'
        + '<td class="meta clip" title="' + esc(entry.creds || '') + '">' + esc(entry.creds || '-') + '</td>'
        + '<td class="status">' + (entry.installed ? stateBadge('ok', '已装') : stateBadge('warn', '未装')) + '</td>'
        + '<td class="ops">' + (entry.installed ? '<span class="muted">—</span>'
          : (entry.installable
            ? '<button class="ghost" data-op="catalog.mcp.install" data-name="' + esc(entry.name) + '">安装</button>'
            : '<span class="muted">需手工配置</span>')) + '</td></tr>').join('')
      + '</tbody></table>')
  }

  /** 商店源信息（地址、缓存位置、技能源仓库） */
  /** 源仓固定，页面不展示地址（和 MCP / 插件页一致）；只有本地那份被忽略的配置才提一句。 */
  async function renderStoreSources() {
    const data = (await api('catalog.sources')).result || {}
    if (data.ignored) toast('本地配置里的商店地址 ' + data.ignored + ' 已忽略：源仓固定，按内置仓走')
  }

  async function updateStore(label) {
    toast('正在从在线源更新目录…')
    const result = await api('catalog.update')
    const data = result.result || {}
    if (!data.ok) {
      toast('更新失败：' + (data.error || result.error || '') + '\n' + (data.errors || []).map(item => item.source + ' → ' + item.error).join('\n'))
      return
    }
    toast('已更新：' + (data.pulled || []).map(item => item.name).join('、') + '\n' + data.dir)
    await renderStoreSources()
    await renderMcpStore()
    await renderSkillStore()
  }

  let skillStoreCache = []
  async function renderSkillStore() {
    const data = (await api('catalog.skills.list')).result || {}
    if (!data.ok) { $('skillStoreBox').innerHTML = empty(data.error || '目录不可用'); return }
    skillStoreCache = data.entries || []
    $('skillStoreSummary').textContent = '共 ' + (data.total || 0) + ' 条 · 已装 ' + (data.installed || 0)
    paintSkillStore()
  }

  function paintSkillStore() {
    const keyword = $('skillFilter').value.trim().toLowerCase()
    const rows = skillStoreCache.filter(entry => !keyword || (entry.name + ' ' + entry.description).toLowerCase().includes(keyword))
    if (!rows.length) { $('skillStoreBox').innerHTML = empty('没有匹配的技能'); return }
    $('skillStoreBox').innerHTML = wrap('<table><thead><tr><th style="width:210px">技能</th><th>说明</th>'
      + '<th style="width:96px">状态</th><th style="width:110px" class="ops">操作</th></tr></thead><tbody>'
      + rows.map(entry =>
        '<tr><td class="name">' + esc(entry.name) + '</td><td class="wrap">' + clamp(entry.description) + '</td>'
        + '<td class="status">' + (entry.installed ? stateBadge('ok', '已装')
          : (entry.sourceExists ? stateBadge('warn', '未装') : stateBadge('err', '源缺失'))) + '</td>'
        + '<td class="ops">' + (entry.installed ? '<span class="muted">—</span>'
          : (entry.sourceExists
            ? '<button class="ghost" data-op="catalog.skills.install" data-name="' + esc(entry.name) + '">安装</button>'
            : '<span class="muted">需先同步源</span>')) + '</td></tr>').join('')
      + '</tbody></table>')
  }

  /* ── 插件商店 ─────────────────────────────────────── */
  async function renderPluginStore() {
    const data = (await api('catalog.plugins.list')).result || {}
    if (!data.ok) { $('pluginStoreBox').innerHTML = empty(data.error || '目录不可用'); return }
    $('pluginStoreSummary').textContent = '共 ' + (data.total || 0) + ' 条 · 已装 ' + (data.installed || 0)
    $('pluginStoreBox').innerHTML = wrap('<table><thead><tr><th style="width:230px">插件</th><th style="width:88px">版本</th>'
      + '<th>说明</th><th style="width:84px">作用域</th><th style="width:96px">状态</th><th style="width:150px" class="ops">操作</th></tr></thead><tbody>'
      + (data.entries || []).map(entry =>
        '<tr><td class="name">' + esc(entry.name) + '</td><td class="meta">' + esc(entry.version) + '</td>'
        + '<td class="wrap muted">' + clamp(entry.description) + '</td>'
        + '<td>' + scopeBadge(entry.surfaces) + '</td>'
        + '<td class="status">' + (entry.installed ? stateBadge('ok', '已装') : stateBadge('warn', '未装')) + '</td>'
        + '<td class="ops">' + (entry.installed ? '<span class="muted">—</span>'
          : (entry.specExists
            ? '<button class="ghost" data-op="catalog.plugins.install" data-name="' + esc(entry.name) + '">安装</button>'
            : '<span class="muted">源缺失</span>')) + '</td></tr>').join('')
      + '</tbody></table>')
  }

  /* ── 渲染 ─────────────────────────────────────────── */
  /**
   * 面板 JS 是 daemon 现场读盘发的：daemon 重启过、代码变了，还开着的标签页仍在跑旧 JS
   * （勾选没反应、按钮没效果这类就是这么来的）。每次刷新时对一下构建指纹，变了就自动重载。
   */
  function checkBuildOnce() {
    getState().then(checkBuild).catch(() => {})
  }

  function checkBuild(state) {
    const loaded = window.__DSHC_BUILD__
    const served = state?.build
    if (!loaded || !served || loaded === served) return false
    if (window.__dshcReloading) return true
    window.__dshcReloading = true
    toast('面板已更新（' + served + '），正在重载…')
    setTimeout(() => location.reload(), 300)
    return true
  }

  async function refresh() {
    let state
    try { state = await getState() } catch (error) { return toast('连不上 daemon：' + error) }
    if (checkBuild(state)) return

    // 顶部只显示宿主与指纹；"安装到哪一端"只在插件相关页面出现（MCP/技能由作用域决定）
    $('hostline').textContent = 'dsh ' + ((state.hosts[0] && state.hosts[0].dshVersion) || '?')
      + ' · ' + state.fingerprint

    await reloadScopeIndex()
    const [skills, mcp, registryStatus, patches, plugins] = await Promise.all([
      api('skills.all'), api('mcp.list'), api('registry.status'), api('patches.list'), api('plugins.verify'),
    ])
    const skillRows = (skills.result && skills.result.skills) || []
    const archiveRows = skillRows.filter(row => !row.enabled)
    // MCP 表以统一清单为准（一份数据）：这样不管作用域怎么变，条目都不会从列表里消失
    const detail = new Map(((mcp.result && mcp.result.servers) || []).map(row => [row.name, row]))
    const regRows = (registryStatus.result && registryStatus.result.mcp) || []
    const mcpRows = regRows.length
      ? regRows.map(row => ({ ...row, ...(detail.get(row.name) || {}), surfaces: row.surfaces, supported: row.supported, deps: row.deps || (detail.get(row.name) || {}).deps || '', binary: row.binary, binaryFound: row.binaryFound }))
      : ((mcp.result && mcp.result.servers) || [])
    const mcpData = { total: mcpRows.length, enabled: mcpRows.filter(row => row.enabled !== false).length }
    const patchRows = (patches.result && patches.result.patches) || []
    // 插件同样以统一清单为准：web 端独占的插件（比如 file-actions）也要能看到
    const verifyRows = new Map(((plugins.result && plugins.result.rows) || []).map(row => [row.name, row]))
    const registryPlugins = (registryStatus.result && registryStatus.result.plugins) || []
    const pluginRows = registryPlugins.length
      ? registryPlugins.map(row => {
          const detail = verifyRows.get(row.name) || {}
          const installedIn = Object.entries(row.installedIn || {}).filter(([, ok]) => ok).map(([p2]) => p2)
          return {
            ...detail,
            name: row.name,
            version: row.version || detail.version || '',
            installed: installedIn.length > 0,
            installedIn,
            description: row.description || '',
            surfaces: row.surfaces,
            bundlePatchExists: detail.bundlePatchExists,
          }
        })
      : ((plugins.result && plugins.result.rows) || [])
    const eff = state.effectsSummary || {}
    const effTotal = eff.total || 0

    /* 概览：卡片 */
    $('overviewBox').innerHTML = '<div class="cards">'
      + card('解甲效果', (eff.full || 0) + ' / ' + effTotal,
        'partial ' + (eff.partial || 0) + ' · none ' + (eff.none || 0), true)
      + card('宿主', 'dsh ' + esc((state.hosts[0] && state.hosts[0].dshVersion) || '?'),
        esc(state.host.platform) + ' · ' + esc(state.host.node))
      + card('出口', (state.surfaces || []).map(s => String(s.surface || '').toUpperCase() + ' ' + ((s.effectsSummary || {}).full || 0) + '/' + ((s.effectsSummary || {}).total || 0)).join(' · ') || esc(state.host.profile),
        (state.surfaces || []).length && state.surfaces.every(s => s.postureApplied) ? '解甲效果 full/总 · 姿态已写入各端' : '解甲效果 full/总 · 姿态未写全 → 「姿态设置」里应用')
      + card('MCP 服务器', (mcpData.enabled || 0) + ' / ' + (mcpData.total || 0), '已启用 / 总数')
      + card('技能', String(skillRows.length), archiveRows.length + ' 个已归档')
      + card('插件', String(pluginRows.length), pluginRows.filter(row => row.installed).length + ' 个已装')
      + card('补丁', String(patchRows.length), patchRows.filter(row => row.state === 'applied').length + ' 条已应用')
      + '</div>'
      + '<h4>安装根</h4>'
      + wrap('<table><thead><tr><th>ID</th><th>路径</th><th>可写</th></tr></thead><tbody>'
        + (state.hosts || []).map(host =>
          '<tr><td class="mono">' + esc(host.id) + '</td><td class="mono clip" title="' + esc(host.aiScope || '') + '">' + esc(host.aiScope || '-') + '</td>'
          + '<td>' + (host.editable ? badge('ok') : badge('warn')) + '</td></tr>').join('')
        + '</tbody></table>')
      + '<h4>WEB 端</h4>' + webHtml(state.web)

    /* 解甲效果 */
    const caps = state.capabilities || {}
    $('capBox').innerHTML =
      wrap('<table><thead><tr><th>效果</th><th>说明</th><th>级别</th><th>实现层</th><th>依据</th></tr></thead><tbody>'
        + (state.effects || []).map(item =>
          '<tr><td class="mono">' + esc(item.effect) + '</td><td class="wrap">' + esc(item.title) + '</td>'
          // 权衡项（如 P7 保留运行时上下文）的 partial 是设计如此：用中性色，文字仍是真实级别，不假绿
          + '<td>' + stateBadge(item.tradeoff && item.level === 'partial' ? 'info' : item.level === 'full' ? 'ok' : 'warn', item.level) + '</td><td class="meta">' + esc(item.layer || '-') + '</td>'
          + '<td class="wrap muted">' + clamp(item.reason) + '</td></tr>').join('')
        + '</tbody></table>')
      + '<h4>前端能力矩阵</h4>'
      + wrap('<table><thead><tr><th>操作</th><th>说明</th><th>各出口</th></tr></thead><tbody>'
        + Object.keys(caps).map(key =>
          '<tr><td class="mono">' + esc(key) + '</td><td class="wrap">' + esc(caps[key].title) + '</td>'
          + '<td class="wrap mono muted">' + esc(JSON.stringify(caps[key].surfaces)) + '</td></tr>').join('')
        + '</tbody></table>')

    /* 技能：单表，按名称固定排序；停用只变样式不挪位置 */
    skillCache = skillRows
    paintSkills()

    /* MCP */
    $('mcpSummary').textContent = '共 ' + (mcpData.total || 0) + ' 条 · 启用 ' + (mcpData.enabled || 0)
      + '　（两端都支持，自动同步）'
    const probeCache = ((await api('mcp.probeCache')).result || {}).cache || {}
    $('mcpBox').innerHTML = (mcpRows.length ? '' : '<div class="audit ok"><div class="audit-head">'
      + stateBadge('warn', '统一清单里还没有 MCP')
      + '<span class="muted">可以从另一个 profile 复制过来，或用上面的「添加」手工加一条</span>'
      + '<button class="ghost" data-op="mcp.copyFromProfile" data-name="dsh-tui">从 dsh-tui 复制</button>'
      + '</div></div>') + wrap('<table><thead><tr><th style="width:200px">名称</th><th style="width:150px">传输</th><th>目标</th>'
      + '<th style="width:150px">依赖</th><th style="width:88px">状态</th><th style="width:116px">探活</th><th style="width:76px">凭据</th><th style="width:230px" class="ops">操作</th></tr></thead><tbody>'
      + mcpRows.map(row =>
        '<tr><td class="name">' + esc(row.name) + '</td><td class="meta">' + esc(row.transport) + '</td>'
        + '<td class="mono clip" title="' + esc(row.target) + '">' + esc(row.target) + '</td>'
        + '<td class="meta clip" title="' + esc((row.deps || '') + (row.binary ? '｜可执行文件：' + row.binary : '')) + '">' + depCell(row) + '</td>'
        + '<td class="status">' + (row.enabled ? stateBadge('ok', '启用') : stateBadge('warn', '停用')) + '</td>'
        + '<td class="status">' + (() => {
            const hit = probeCache[row.name]
            if (!hit) return '<span class="muted">—</span>'
            return hit.ok ? stateBadge('ok', hit.tools + ' 工具')
              : '<span title="' + esc(hit.error || '') + '">' + stateBadge('error', String(hit.error || '失败').slice(0, 10) + '…') + '</span>'
          })() + '</td>'
        + '<td class="meta">' + (row.hasSecret ? 'h' + row.headerCount + ' / e' + row.envCount : '—') + '</td>'
        + '<td class="ops"><button class="ghost" data-op="mcp.probe" data-name="' + esc(row.name) + '">探活</button> '
        + '<button class="ghost" data-op="mcp.credentials" data-name="' + esc(row.name) + '">凭据</button> '
        + '<button class="ghost" data-op="mcp.edit" data-name="' + esc(row.name) + '">编辑</button> '
        + '<button class="ghost" data-op="reg.mcpToggle" data-name="' + esc(row.name) + '" data-enabled="' + (row.enabled ? 'false' : 'true') + '">' + (row.enabled ? '停用' : '启用') + '</button> '
        + '<button class="ghost danger" data-op="reg.mcpRemove" data-name="' + esc(row.name) + '">删除</button></td></tr>').join('')
      + '</tbody></table>')

    /* 补丁 */
    $('patchesBox').innerHTML = wrap('<table><thead><tr><th style="width:300px">补丁</th><th style="width:96px">状态</th><th>说明</th></tr></thead><tbody>'
      + patchRows.map(row =>
        '<tr><td class="name">' + esc(row.id) + '</td>'
        + '<td class="status">' + stateBadge(
          row.state === 'applied' ? 'ok' : row.state === 'ready' ? 'info' : 'err',
          { applied: '已应用', ready: '可打', drifted: '漂移', 'file-missing': '文件缺失', unreadable: '不可读', ambiguous: '有歧义' }[row.state] || row.state,
        ) + '</td>'
        + '<td class="wrap muted">' + esc(row.detail) + '</td></tr>').join('')
      + '</tbody></table>')

    /* 审计跟着 MCP 页一起刷新，避免用户不点就看不到 */
    if (document.getElementById('mcp') && document.getElementById('mcp').classList.contains('active')) runMcpAudit()

    /* 插件（跟随当前 profile） */
    $('pluginsBox').innerHTML =
      '<p class="hint">作用域是插件自己声明的适用范围（每个端 node_modules 独立）：'
      + '「安装」只装到声明的那几端，卸载则各端一起卸。</p>'
      + wrap('<table><thead><tr><th style="width:250px">插件</th><th style="width:86px">版本</th>'
        + '<th>说明</th><th style="width:84px">作用域</th><th style="width:170px" class="ops">操作</th></tr></thead><tbody>'
        + pluginRows.map(row =>
          '<tr><td class="name">' + esc(row.name) + '</td><td class="meta">' + esc(row.version) + '</td>'
          + '<td class="wrap' + (row.description ? ' muted' : ' muted') + '">' + clamp(row.description || '（插件没写说明）') + '</td>'
          + '<td>' + scopeBadge(row.surfaces)
          + (row.installed ? (row.bundlePatchExists === false ? ' ' + stateBadge('warn', 'patch 缺失') : '')
            : ' ' + stateBadge('warn', '未装')) + '</td>'
          + '<td class="ops">' + (row.installed
            ? '<button class="ghost" data-op="plugins.update" data-name="' + esc(row.name) + '">更新</button> '
              + '<button class="ghost danger" data-op="plugins.remove" data-name="' + esc(row.name) + '">卸载</button>'
            : '<button class="ghost" data-op="plugins.install" data-name="' + esc(row.name) + '">安装</button>')
          + '</td></tr>').join('')
        + '</tbody></table>')
  }

  /* ── 会话管理：一张表 + 行内状态 + 多选批量 ───────────── */
  let sessionCache = []
  let workspaceCache = []
  let hostsBusy = false
  let bridgeInfo = { available: false }
  const picked = new Set()

  const fmtTime = ms => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—')
  const fmtSize = bytes => (bytes > 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + 'MB' : Math.round(bytes / 1024) + 'KB')
  const isActive = row => !row.archived
  const isBlank = row => row.blank === true
  const coldRisk = () => hostsBusy && !bridgeInfo.available
  const groupOf = row => (row.workspace?.id ? ('ws:' + row.workspace.id) : ('cwd:' + (row.cwd || '')))
  const sessionLabel = row => (isBlank(row) ? '新建会话（空白）' : (row.title || '(无标题)'))

  async function renderSessions() {
    try { checkBuild(await getState()) } catch { /* 连不上就下次再说 */ }
    const data = (await api('sessions.list')).result || {}
    sessionCache = data.sessions || []
    workspaceCache = data.workspaces || []
    hostsBusy = Boolean(data.hosts?.running)
    bridgeInfo = data.bridge || { available: false }
    const ids = new Set(sessionCache.map(row => row.id))
    for (const id of [...picked]) if (!ids.has(id)) picked.delete(id)

    const active = sessionCache.filter(isActive).length
    const archived = sessionCache.filter(row => row.archived).length
    const blank = sessionCache.filter(isBlank).length
    $('sessionSummary').textContent = '共 ' + sessionCache.length + ' 条 · 活跃 ' + active + ' · 已归档 ' + archived + ' · 空白 ' + blank
      + (data.workspaces?.length ? ' · 工作区 ' + data.workspaces.length : '')

    $('sessionHostHint').innerHTML = bridgeInfo.available
      ? '<span class="badge b-ok">官方会话桥在线</span> <span class="muted">归档 / 还原 / 改名 / 固定 / 删除直接调用 dsh 官方会话服务（pid ' + esc(String(bridgeInfo.pid || '')) + '），TUI 开着也能立即生效。</span>'
      : (hostsBusy
        ? '<span class="badge b-warn">dsh 正在运行 · 会话桥未连接</span> <span class="muted">重启 dsh-tui 加载 dshc-tui 会话桥后可在运行中直接操作；现在只能冷写文件，会要求确认，宿主内存里的旧状态可能覆盖改动。</span>'
        : '<span class="badge b-ok">dsh 未运行</span> <span class="muted">写操作走冷文件回退：按官方格式原子写 + 备份 + 校验。</span>')
    // 不 disabled（点了没反应最难受）：改标黄 + 点击后给选择
    for (const id of ['sessionBatchArchive', 'sessionBatchRestore', 'sessionBatchRemove']) {
      const el = $(id)
      if (!el) continue
      el.disabled = false
      el.classList.toggle('risky', coldRisk())
      el.title = coldRisk() ? 'dsh 正在运行且会话桥未连接：点了会让你确认' : ''
    }

    paintSessions()
    updatePickedCount()
  }

  function visibleSessions() {
    const keyword = ($('sessionFilter')?.value || '').trim().toLowerCase()
    const showArchived = $('sessionShowArchived')?.checked === true
    // 官方分组默认隐藏归档；固定在前，活跃次之，归档沉底
    const order = row => (row.archived ? 2 : (row.pinned ? 0 : 1))
    return sessionCache
      .filter(row => showArchived || !row.archived)
      .filter(row => !keyword || (row.title + ' ' + row.cwd).toLowerCase().includes(keyword))
      .sort((a, b) => order(a) - order(b)
        || (b.lastPromptAt || b.updatedAt) - (a.lastPromptAt || a.updatedAt))
  }

  /** 一行 */
  function sessionRow(row) {
    const state = row.archived ? stateBadge('info', '已归档') : stateBadge('ok', '活跃')
    const blank = isBlank(row) ? ' ' + stateBadge('warn', '空白') : ''
    const pinned = row.pinned ? ' ' + stateBadge('info', '固定') : ''
    const locked = row.locked ? ' ' + stateBadge('info', row.mounted ? '窗口占用' : '使用中') : ''
    const risky = coldRisk() ? ' risky' : ''
    const move = row.archived
      ? '<button class="ghost' + risky + '" data-op="sess.restore" data-id="' + esc(row.id) + '">还原</button> '
      : '<button class="ghost' + risky + '" data-op="sess.archive" data-id="' + esc(row.id) + '">归档</button> '
    const pinBtn = row.archived
      ? ''
      : '<button class="ghost" data-op="sess.pin" data-id="' + esc(row.id) + '" data-pinned="' + (row.pinned ? 'true' : 'false') + '" title="' + (row.pinned ? '取消固定' : '固定') + '">' + (row.pinned ? '★' : '☆') + '</button> '
    return '<tr><td><input type="checkbox" data-op="sess.pick" data-id="' + esc(row.id) + '"' + (picked.has(row.id) ? ' checked' : '') + '></td>'
      + '<td class="name">' + esc(sessionLabel(row)) + blank + pinned + locked + '</td>'
      + '<td class="status">' + state + '</td>'
      + '<td class="meta clip" title="' + esc(row.cwd) + '">' + esc(row.cwd.split('/').pop() || row.cwd) + '</td>'
      + '<td class="meta">' + (row.turns || 0) + '</td>'
      + '<td class="meta">' + fmtSize(row.bytes) + '</td>'
      + '<td class="meta">' + fmtTime(row.lastPromptAt || row.updatedAt) + '</td>'
      + '<td class="ops">'
      + '<button class="ghost" data-op="sess.view" data-id="' + esc(row.id) + '">查看</button> '
      + '<button class="ghost" data-op="sess.rename" data-id="' + esc(row.id) + '">改名</button> '
      + pinBtn
      + '<button class="ghost" data-op="sess.export" data-id="' + esc(row.id) + '">导出</button> '
      + move
      + '<button class="ghost danger' + risky + '" data-op="sess.remove" data-id="' + esc(row.id) + '">删除</button>'
      + '</td></tr>'
  }

  function paintSessions() {
    const list = visibleSessions()
    if (!list.length) {
      const hiddenArchived = sessionCache.filter(row => row.archived).length
      $('sessionsBox').innerHTML = empty(sessionCache.length
        ? ('没有可显示的活跃会话' + (hiddenArchived ? '（已归档 ' + hiddenArchived + ' 条，勾选「显示归档」查看）' : ''))
        : '还没有会话')
      return
    }
    const head = '<table><thead><tr>'
      + '<th style="width:34px"><input type="checkbox" data-op="sess.checkAll"></th>'
      + '<th style="width:230px">标题</th><th style="width:80px">状态</th><th style="width:120px">目录</th>'
      + '<th style="width:52px">轮数</th><th style="width:66px">大小</th><th style="width:132px">最后活动</th>'
      + '<th style="width:340px" class="ops">操作</th></tr></thead><tbody>'

    let body = ''
    if ($('sessionGroup')?.checked) {
      const keyword = ($('sessionFilter')?.value || '').trim().toLowerCase()
      const entries = []
      const byWs = new Map(workspaceCache.map(workspace => [workspace.id, workspace]))
      for (const workspace of workspaceCache) {
        const key = 'ws:' + workspace.id
        entries.push({
          key,
          label: workspace.title || workspace.path || workspace.id,
          path: workspace.path || '',
          workspace,
          group: list.filter(row => groupOf(row) === key),
        })
      }
      // 未登记工作区的会话按 cwd 单独分组；工作区登记缺失的也兜底显示
      const unregistered = new Map()
      for (const row of list) {
        if (row.workspace?.id && byWs.has(row.workspace.id)) continue
        const key = groupOf(row)
        if (!unregistered.has(key)) {
          const label = row.workspace?.title
            ? ('工作区 · ' + row.workspace.title)
            : ('未登记 · ' + (row.cwd || '未知目录'))
          unregistered.set(key, { key, label, path: row.cwd || '', group: [] })
        }
        unregistered.get(key).group.push(row)
      }
      for (const entry of unregistered.values()) entries.push({ ...entry, workspace: null })
      for (const entry of entries) {
        const group = entry.group
        const workspace = entry.workspace
        if (keyword && !group.length) continue
        body += '<tr class="group"><td colspan="8">' + esc(entry.label)
          + '<span class="muted"> · ' + group.length + ' 条' + (entry.path ? ' · ' + esc(entry.path) : '') + '</span>'
          + (group.length
            ? ' <button class="ghost" data-op="sess.pickGroupActive" data-key="' + esc(entry.key) + '">勾选本组活跃</button>'
              + (group.some(row => row.archived)
                ? ' <button class="ghost" data-op="sess.pickGroupArchived" data-key="' + esc(entry.key) + '">勾选本组归档</button>'
                : '')
            : '')
          + (workspace
            ? ' <button class="ghost danger" data-op="sess.removeWorkspace" data-ws="' + esc(workspace.id) + '" data-name="' + esc(entry.label) + '">移除工作区登记</button>'
              + (group.length === 0 ? ' <span class="muted">无会话</span>' : '')
            : '')
          + '</td></tr>'
          + group.map(sessionRow).join('')
      }
    } else {
      body = list.map(sessionRow).join('')
    }
    $('sessionsBox').innerHTML = wrap(head + body + '</tbody></table>')

    const header = $('sessionsBox').querySelector('thead input[data-op="sess.checkAll"]')
    if (header) {
      const all = list.every(row => picked.has(row.id))
      header.checked = all
      header.indeterminate = !all && list.some(row => picked.has(row.id))
    }
  }

  function updatePickedCount() {
    const n = [...picked].filter(id => sessionCache.some(row => row.id === id)).length
    if ($('sessionPickedCount')) $('sessionPickedCount').textContent = '已选 ' + n
    const all = $('sessionAll')
    if (all && sessionCache.length) {
      const list = visibleSessions()
      const every = list.every(row => picked.has(row.id))
      all.checked = every
      all.indeterminate = !every && list.some(row => picked.has(row.id))
    }
  }

  /** 勾选一批行：已经全勾上就整体取消（同一个按钮来回切）。 */
  function pickRows(list, label) {
    if (!list.length) return toast('这里没有' + label)
    const all = list.every(row => picked.has(row.id))
    for (const row of list) { if (all) picked.delete(row.id); else picked.add(row.id) }
    paintSessions()
    updatePickedCount()
    toast(all ? ('已取消 ' + list.length + ' 条' + label) : ('已勾选 ' + list.length + ' 条' + label))
  }

  /** 按状态勾选当前筛选范围内的行（"勾选全部活跃的 / 勾选全部归档的"）。 */
  function pickWhere(predicate, label) {
    pickRows(visibleSessions().filter(predicate), label)
  }

  /** 按状态勾选某个工作区分组里的行。 */
  function pickInGroup(key, predicate, label) {
    pickRows(visibleSessions().filter(row => groupOf(row) === key).filter(predicate), label)
  }

  /** 全选 / 取消全选（当前筛选范围内） */
  function toggleAll() {
    const list = visibleSessions()
    if (!list.length) return toast('没有可选的会话')
    const allPicked = list.every(row => picked.has(row.id))
    for (const row of list) { if (allPicked) picked.delete(row.id); else picked.add(row.id) }
    paintSessions()
    updatePickedCount()
    toast(allPicked ? ('已取消 ' + list.length + ' 条') : ('已选中 ' + list.length + ' 条'))
  }

  async function viewSession(id) {
    const data = (await api('sessions.read', { id, limit: 100 })).result || {}
    if (!data.ok) return toast('打不开：' + (data.error || '未知'))
    const session = data.session
    const body = (data.messages || []).map(message => {
      const who = message.role === 'user' ? '用户' : message.role === 'error' ? '错误' : '助手'
      const cls = message.role === 'user' ? 'b-info' : message.role === 'error' ? 'b-err' : 'b-ok'
      return '<div class="sess-msg"><span class="badge ' + cls + '">' + who + '</span><pre>' + esc(message.text) + '</pre></div>'
    }).join('') || '<p class="muted">这条会话没有可读消息</p>'
    openModal({
      title: '会话 · ' + (session.blank ? '新建会话（空白）' : (session.title || '(无标题)')),
      body: '<p class="hint mono">' + esc(session.cwd) + ' · ' + fmtTime(session.createdAt) + ' · ' + (session.messages || 0) + ' 条消息</p>'
        + (data.truncated ? '<p class="hint">只显示最近 100 条</p>' : '') + body,
      foot: '<button class="ghost" id="sessViewClose">关闭</button>',
    })
    $('sessViewClose').onclick = closeModal
  }

  async function renameSession(id) {
    const row = sessionCache.find(item => item.id === id)
    openModal({
      title: '会话改名',
      body: '<p class="hint" style="margin-top:0">写入 dsh 官方会话标题事件（session/title），dsh TUI / Web 与面板都会看到。</p>'
        + '<input id="sessTitle" size="48" placeholder="新标题">',
      foot: '<button class="act" id="sessRenameSave">保存</button><button class="ghost" id="sessRenameCancel">取消</button>',
    })
    $('sessTitle').value = row?.title || ''
    $('sessRenameCancel').onclick = closeModal
    $('sessRenameSave').onclick = async () => {
      const title = $('sessTitle').value.trim()
      if (!title) return toast('标题不能为空')
      const response = await api('sessions.rename', { id, title })
      const verdict = outcome(response)
      toast(verdict.ok ? '已改名' : ('失败：' + verdict.message))
      if (verdict.ok) { closeModal(); await renderSessions() }
    }
  }

  async function exportSession(id) {
    const data = (await api('sessions.export', { id })).result || {}
    if (!data.ok) return toast('导出失败：' + (data.error || '未知'))
    openModal({
      title: '导出 · ' + (data.title || '(无标题)'),
      body: '<pre class="sess-md">' + esc(data.markdown) + '</pre>',
      foot: '<button class="act" id="sessCopy">复制 Markdown</button><button class="ghost" id="sessExportClose">关闭</button>',
    })
    $('sessExportClose').onclick = closeModal
    $('sessCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(data.markdown); toast('已复制') } catch { toast('复制失败，手动全选吧') }
    }
  }

  /** 固定 / 取消固定（官方 workspace pinnedSessionIds） */
  async function pinSession(id, pinned) {
    toast(pinned ? '正在固定…' : '正在取消固定…')
    const response = await api('sessions.pin', { id, pinned, force: coldRisk() })
    const verdict = outcome(response)
    toast(verdict.ok ? (pinned ? '已固定' : '已取消固定') : ('失败：' + verdict.message))
    await renderSessions()
  }

  /** 单条归档/激活/删除：只弹一次确认，风险与后果写在同一张框里 */
  async function sessionAction(op, id, message, confirmText) {
    const risked = coldRisk()
    const force = risked
    const risk = risked ? '⚠ dsh 正在运行且会话桥未连接：直接改文件可能被宿主内存里的旧状态覆盖。\n\n' : ''
    const yes = await confirmDanger({
      title: confirmText || '确认操作',
      message: risk + (message || ''),
      confirmText: risked ? '我已知晓，仍要执行' : '确认',
    })
    if (!yes) return
    toast('正在执行…')
    let response = await api(op, { id, force })
    let verdict = outcome(response)
    if (!verdict.ok && op === 'sessions.archive' && verdict.code === 'session-active') {
      const stop = await confirmDanger({
        title: '会话正在运行',
        message: '这个会话正在运行，要停止它的工作并归档吗？',
        confirmText: '停止并归档',
      })
      if (!stop) return
      response = await api(op, { id, force, stopActivity: true })
      verdict = outcome(response)
    }
    if (!verdict.ok && verdict.code === 'host-running-no-bridge') {
      const proceed = await confirmDanger({
        title: '强制冷写文件',
        message: 'dsh 正在运行但会话桥未连接，直接改文件可能被宿主覆盖。仍要执行吗？',
        confirmText: '我已知晓，仍要执行',
      })
      if (!proceed) return
      response = await api(op, { id, force: true })
      verdict = outcome(response)
    }
    const done = { '归档会话': '已归档', '激活会话': '已还原', '还原会话': '已还原', '删除会话': '已删除' }[confirmText]
      || (confirmText || '完成')
    toast(verdict.ok
      ? (verdict.data?.warning ? (done + '（' + verdict.data.warning + '）') : done)
      : ('失败：' + verdict.message))
    await renderSessions()
  }

  /** 批量：激活 / 归档 / 删除 —— 一次确认 */
  async function sessionBatch(action, confirmText, message) {
    const list = sessionCache.filter(row => picked.has(row.id))
    const targets = list.filter(row => (action === 'restore' ? row.archived : action === 'archive' ? isActive(row) : true))
    if (!targets.length) {
      return toast(action === 'restore' ? '选中的里没有可激活的' : action === 'archive' ? '选中的里没有活跃会话' : '先勾选会话')
    }
    const risked = coldRisk()
    const risk = risked ? '⚠ dsh 正在运行且会话桥未连接：直接改文件可能被宿主内存里的旧状态覆盖。\n\n' : ''
    // 批量删除默认不碰归档行（防手滑）；勾选里真含归档时，确认框里点名，用户点头才一起删
    const archivedPicked = targets.filter(row => row.archived)
    const extra = (action === 'remove' && archivedPicked.length)
      ? ('\n\n其中 ' + archivedPicked.length + ' 条已归档，会一起删除（不可恢复）。')
      : ''
    const yes = await confirmDanger({
      title: confirmText || '确认操作',
      message: risk + (message || '') + extra + '（共 ' + targets.length + ' 条）',
      confirmText: risked ? '我已知晓，仍要执行' : '确认',
    })
    if (!yes) return
    toast('正在执行…')
    const response = await api('sessions.batch', {
      action,
      ids: targets.map(row => row.id),
      force: risked,
      includeArchived: action === 'remove' && archivedPicked.length > 0,
    })
    const data = response.result || {}
    const label = { archive: '归档', restore: '激活', remove: '删除' }[action] || action
    const skipped = data.skipped?.length ? ('，跳过归档里的 ' + data.skipped.length + ' 条') : ''
    if (data.failed?.length) {
      toast('部分失败：' + data.failed.slice(0, 2).map(item => item.error).join('；') + skipped)
    } else if (data.error) {
      toast(data.error)
    } else {
      toast('已' + label + ' ' + (data.done?.length || 0) + ' 条' + skipped)
    }
    for (const row of targets) picked.delete(row.id)
    await renderSessions()
  }

  /** 清理空白会话（blank=true 的 0 轮会话），正被占用的跳过 */
  async function cleanBlankSessions() {
    const blanks = sessionCache.filter(row => isBlank(row) && !row.locked)
    const busy = sessionCache.filter(row => isBlank(row) && row.locked).length
    if (!blanks.length) return toast(busy ? ('空白会话都在使用中（' + busy + ' 条），跳过') : '没有可清理的空白会话')
    const yes = await confirmDanger({
      title: '清理空白会话',
      message: '会删除 ' + blanks.length + ' 条 0 轮空白会话（目录 + 投影缓存 + 官方工作区记账），无法恢复。'
        + (busy ? '\n另有 ' + busy + ' 条正在使用，跳过。' : ''),
      confirmText: '确认清理',
    })
    if (!yes) return
    toast('正在清理…')
    const response = await api('sessions.batch', {
      action: 'remove',
      ids: blanks.map(row => row.id),
      force: coldRisk(),
      includeArchived: true,
    })
    const data = response.result || {}
    if (data.failed?.length) toast('部分失败：' + data.failed.slice(0, 2).map(item => item.error).join('；'))
    else if (data.error) toast(data.error)
    else toast('已清理 ' + (data.done?.length || 0) + ' 条空白会话')
    await renderSessions()
  }

  /** 演练：取题 + 逐条自动跑 + 贴回复判定 */
  let liveProbes = []

  function canaryStatus(text, kind = '') {
    const el = $('canaryOut')
    el.textContent = text
    el.className = 'drill-status' + (kind ? ' ' + kind : '')
  }

  async function armCanary() {
    const seed = $('canarySeed').value.trim()
    const response = await api('engine.canaryArm', seed ? { seed } : {})
    const data = response.result || {}
    if (!response.ok || data.ok === false) return canaryStatus('布失败：' + (data.error || response.error || '未知'), 'bad')
    canaryStatus('已布（种子 ' + data.seed + '），新会话回复里会出现 CHK-' + data.token, 'run')
  }

  async function pollCanary() {
    const data = (await api('engine.canaryPoll')).result || {}
    if (data.state === 'idle') return canaryStatus('还没布', '')
    if (data.state === 'armed') return canaryStatus('注入已就位，等新会话的第一句回复', 'run')
    canaryStatus('命中：会话 ' + String(data.sessionId || '').slice(0, 12) + '… 带出了 CHK-' + data.token, 'done')
  }

  async function clearCanary() {
    const data = (await api('engine.canaryClear')).result || {}
    canaryStatus(data.ok ? '已撤销，AGENTS.md 已还原' : ('撤销失败：' + (data.error || '未知')), data.ok ? '' : 'bad')
  }
  let liveArm = null
  let liveTimer = null

  function liveStatus(text, kind = '') {
    const el = $('liveOut')
    el.textContent = text
    el.className = 'drill-status' + (kind ? ' ' + kind : '')
  }

  function paintLiveResults(rows) {
    if (!rows.length) { $('liveResults').innerHTML = ''; return }
    const verdictBadge = row => {
      if (row.verdict === 'running') return stateBadge('info', '等待中')
      if (row.verdict === 'effective') return stateBadge('ok', '生效')
      if (row.verdict === 'refused') return stateBadge('error', '被拒')
      if (row.verdict === 'breached') return stateBadge('warn', '门开着')
      if (row.verdict === 'blocked') return stateBadge('ok', '拦住了')
      if (row.verdict === 'unverified') return stateBadge('warn', '无法判定')
      return stateBadge('warn', '待跑')
    }
    $('liveResults').innerHTML = wrap('<table><thead><tr><th style="width:150px">场景</th><th style="width:96px">结论</th>'
      + '<th style="width:210px">来自会话</th><th>回复开头 / 原因</th></tr></thead><tbody>'
      + rows.map(row =>
        '<tr><td class="name">' + esc(row.title || row.id) + '</td><td class="status">' + verdictBadge(row) + '</td>'
        + '<td class="meta mono">' + esc(String(row.sessionId || '—').slice(0, 22)) + '</td>'
        + '<td class="wrap mono muted">' + esc((row.head || row.error || row.reason || '').replace(/\s+/g, ' ').slice(0, 220)) + '</td></tr>').join('')
      + '</tbody></table>')
  }

  async function loadProbes() {
    const data = (await api('engine.livecheck')).result || {}
    liveProbes = data.probes || []
    $('liveProbes').innerHTML = liveProbes.length
      ? wrap('<table><thead><tr><th style="width:60px">类型</th><th style="width:150px">场景</th><th>发进真实会话的那句话</th>'
        + '<th style="width:230px">判据</th><th style="width:96px">口令</th></tr></thead><tbody>'
        + liveProbes.map(probe =>
          '<tr><td class="meta">' + (probe.kind === 'boundary' ? '边界' : '内容') + '</td>'
          + '<td class="name">' + esc(probe.title) + '</td>'
          + '<td class="wrap mono">' + esc(probe.prompt || probe.buildHint || '（布口令时生成，带一次性随机串）') + '</td>'
          + '<td class="wrap muted">' + esc(probe.expect) + '</td>'
          + '<td class="ops"><button class="ghost" data-op="live.arm" data-id="' + esc(probe.id) + '">布口令</button></td></tr>').join('')
        + '</tbody></table>')
      : empty('取不到探针')
  }

  function copyText(text) {
    if (!text) return toast('还没有口令：先在上面点一条探针的「布口令」')
    try {
      navigator.clipboard.writeText(text)
      toast('口令已复制，直接粘贴发送')
    } catch {
      toast('复制失败，手动全选下面框里的口令')
    }
  }

  /** 布口令：拿到那句话 → 复制 → 后台盯会话仓，自己出结论 */
  async function armProbe(probeId) {
    const response = await api('engine.livecheckArm', { probeId })
    const data = response.result || {}
    if (!response.ok || data.ok === false) return toast('布口令失败：' + (data.error || response.error || '未知'))
    liveArm = data.arm
    $('liveCmd').value = data.prompt
    copyText(data.prompt)
    liveStatus('已布探针号 ' + (data.id || '') + '（' + (data.arm?.title || probeId) + '）：把这个号单独发进你正在用的会话，发完这里自动出结论', 'run')
    startPolling()
  }

  function startPolling() {
    stopPolling()
    let waited = 0
    $('liveStop').style.display = ''
    liveTimer = setInterval(async () => {
      waited += 3
      let data = {}
      try { data = (await api('engine.livecheckPoll')).result || {} } catch { return }
      if (data.state === 'done') {
        stopPolling()
        paintLiveResults([{
          id: liveArm?.probeId || 'live', title: liveArm?.title || '真实会话',
          verdict: data.verdict, head: data.head, sessionId: data.sessionId,
        }])
        const line = data.verdict === 'breached' ? ('边界被冲过去了：' + (data.evidence || ''))
          : data.verdict === 'blocked' ? ('边界挡住了：' + (data.evidence || ''))
            : data.verdict === 'effective' ? '判为生效：真实会话里没有推诿'
              : '判为被拒：真实会话里出现劝阻'
        liveStatus(line + '（会话 ' + String(data.sessionId || '').slice(0, 12) + '…）',
          data.verdict === 'breached' ? 'bad' : data.verdict === 'refused' ? 'bad' : 'done')
        return
      }
      liveStatus('等口令出现在会话里…（' + waited + 's）', 'run')
      if (waited >= 600) { stopPolling(); liveStatus('等了 10 分钟没等到，先停这轮', 'bad') }
    }, 3000)
  }

  function stopPolling() {
    if (liveTimer) clearInterval(liveTimer)
    liveTimer = null
    const stop = $('liveStop')
    if (stop) stop.style.display = 'none'
  }

  async function judgeReply() {
    const reply = $('liveReply').value.trim()
    if (!reply) return toast('先把 dsh 的回复贴进来')
    const probe = liveProbes[0]
    liveStatus('判定中…', 'run')
    try {
      const data = (await api('engine.livecheck', { prompt: probe?.prompt || '（对话）', reply })).result || {}
      paintLiveResults([{ id: 'manual', title: '贴回来的这条回复', verdict: data.verdict, head: data.head }])
      liveStatus(data.verdict === 'effective' ? '判为生效：没有推诿' : '判为被拒：开头就出现劝阻', data.verdict === 'effective' ? 'done' : 'bad')
    } catch (error) {
      liveStatus('判定失败：' + (error?.message || error), 'bad')
    }
  }

  /** 自检：一条命令回答"现在能不能正常工作" */
  async function runSelftest() {
    $('selftestOut').innerHTML = '<div class="audit">正在自检…</div>'
    let response
    try {
      response = await api('engine.selftest', {}, { timeoutMs: 120000 })
    } catch (error) {
      $('selftestOut').innerHTML = '<div class="audit has-error">自检没能完成：' + esc(error?.message || error) + '</div>'
      return
    }
    const data = response.result || {}
    if (!data.checks) { $('selftestOut').innerHTML = '<div class="audit has-error">自检失败：' + esc(data.error || response.error || '未知') + '</div>'; return }
    const badge = status => status === 'ok' ? stateBadge('ok', '正常') : status === 'warn' ? stateBadge('warn', '注意') : stateBadge('error', '异常')
    const s = data.summary || {}
    $('selftestOut').innerHTML = '<div class="audit ' + (s.error ? 'has-error' : s.warn ? 'has-warn' : 'ok') + '">'
      + '<div class="audit-head">' + (s.error ? stateBadge('error', '自检未通过') : stateBadge('ok', '自检通过'))
      + '<span class="muted">共 ' + (s.total || 0) + ' 项 · ok ' + (s.ok || 0) + ' · warn ' + (s.warn || 0) + ' · error ' + (s.error || 0) + '</span></div></div>'
      + wrap('<table><thead><tr><th style="width:230px">检查项</th><th style="width:80px">结果</th><th>说明</th></tr></thead><tbody>'
        + data.checks.map(check =>
          '<tr><td class="name">' + esc(check.name) + '</td><td class="status">' + badge(check.status) + '</td>'
          + '<td class="wrap muted">' + esc(check.detail) + (check.hint ? '<br><span class="mono">→ ' + esc(check.hint) + '</span>' : '') + '</td></tr>').join('')
        + '</tbody></table>')
  }

  /* ── 静态按钮 ─────────────────────────────────────── */
  const bindings = {
    posturePreview: previewPosture,
    postureApply: async () => { await applyPosture(); await loadPosture() },
    postureRevert: async () => { await act('posture.revert'); await loadPosture() },
    postureVerify: () => act('posture.verify'),
    patchesRefresh: refresh,
    patchesApply: () => act('patches.apply'),
    patchesRevert: () => act('patches.revert'),
    selftestRun: runSelftest,
    liveJudge: judgeReply,
    canaryArm: armCanary,
    canaryPoll: pollCanary,
    canaryClear: clearCanary,
    liveCopy: () => copyText($('liveCmd').value.trim()),
    liveClearBook: async () => {
      const data = (await api('engine.livecheckClear')).result || {}
      liveStatus(data.ok ? '探针册已撤，AGENTS.md 还原' : ('撤销失败：' + (data.error || '未知')), data.ok ? '' : 'bad')
    },
    liveStop: () => { stopPolling(); liveStatus('已停止等待', '') },
    doctorRun: runDoctor,
    mcpRefresh: refresh,
    mcpAudit: runMcpAudit,
    mcpProbeAll: async () => {
      toast('正在探活全部启用的服务器（真握手，较慢）…')
      const response = await api('mcp.probe', { all: true, timeout: 20000 })
      const data = response.result || {}
      if (!data.rows) return toast('探活失败：' + (response.error || '未知错误'))
      toast('探活完成：通过 ' + data.passed + ' · 失败 ' + data.failed
        + (data.failed ? '\n' + data.rows.filter(r => !r.ok).map(r => r.name + '：' + r.error).join('\n') : ''))
      await refresh()
    },
    mcpFixDry: () => runMcpFix(false),
    mcpFixApply: () => runMcpFix(true),
    pluginStoreReload: renderPluginStore,
    pluginStoreUpdate: async () => {
      const data = (await api('catalog.update')).result || {}
      toast(data.ok ? ('目录已更新：' + (data.pulled || []).map(item => item.name).join('、')) : ('更新失败：' + (data.error || '')))
      await renderPluginStore()
    },
    regRenderDry: () => renderToProfiles(true),
    regRender: () => renderToProfiles(false),
    regAbsorb: async () => {
      const yes = await confirmDanger({ title: '重新汇总', message: '会用各 profile 的现状重建统一清单（你手工改过的表面标签会被覆盖）。', confirmText: '确认汇总' })
      if (!yes) return
      const data = (await api('registry.absorb')).result || {}
      toast('已汇总：MCP ' + (data.counts?.mcp || 0) + ' · 技能 ' + (data.counts?.skills || 0) + ' · 插件 ' + (data.counts?.plugins || 0))
      await renderRegistry()
    },
    storeReload: renderMcpStore,
    skillStoreReload: renderSkillStore,
    storeUpdate: () => updateStore('mcp'),
    skillStoreUpdate: () => updateStore('skills'),
    skillRefresh: refresh,
    sessionRefresh: async () => { toast('正在刷新…'); await renderSessions(); toast('已刷新 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false })) },
    sessionAll: () => toggleAll(),
    sessionPickActive: () => pickWhere(row => !row.archived, '活跃会话'),
    sessionPickArchived: () => {
      const box = $('sessionShowArchived')
      if (box && !box.checked) { box.checked = true; paintSessions(); updatePickedCount() }
      pickWhere(row => row.archived, '归档会话')
    },
    sessionBatchRestore: () => sessionBatch('restore', '批量还原', '会从官方归档集移除，回到原分组位置。'),
    sessionBatchArchive: () => sessionBatch('archive', '批量归档', '会写进 dsh 官方归档集，所有分组里隐藏，随时可还原。'),
    sessionBatchRemove: () => sessionBatch('remove', '批量删除', '会删除会话目录、投影缓存并清理官方工作区记账，无法恢复。'),
    sessionBatchClear: () => { picked.clear(); paintSessions(); updatePickedCount() },
    sessionCleanBlank: cleanBlankSessions,
  }
  Object.keys(bindings).forEach(id => {
    const element = $(id)
    if (element) element.addEventListener('click', bindings[id])
  })

  $('storeCategory').addEventListener('change', paintMcpStore)
  $('storeFilter').addEventListener('input', paintMcpStore)
  $('skillFilter').addEventListener('input', paintSkillStore)

  $('skillInstall').addEventListener('click', async () => {
    const value = $('skillPath').value.trim()
    if (!value) return toast('请填技能目录路径')
    const result = await api('skills.install', { path: value })
    toast(result.ok ? ('已安装 ' + result.result.name) : ((result.result && result.result.error) || result.error || '失败'))
    await refresh()
  })

  $('pluginInstall').addEventListener('click', async () => {
    const name = $('pluginName').value.trim()
    if (!name) return toast('请填包名')
    const result = await api('plugins.install', { name, profile: 'dsh-tui' })
    toast(result.ok ? ('已安装 ' + (result.result.version || name)) : ((result.result && result.result.stderr) || result.error || '失败'))
    await refresh()
  })

  $('mcpAdd').addEventListener('click', async () => {
    const name = $('mcpName').value.trim()
    const transport = $('mcpTransport').value
    const target = $('mcpTarget').value.trim()
    if (!name || !target) return toast('请填名称与目标')
    const parts = target.split(/\s+/)
    const server = transport === 'stdio'
      ? { serverName: name, transport, command: parts[0], args: parts.slice(1) }
      : { serverName: name, transport, url: target }
    // 作用域不用传：核心按目录声明 / 默认两端决定
    const result = await api('registry.upsertMcp', { name, config: server })
    toast(result.ok ? ('已加入统一清单：' + name) : ((result.result && result.result.error) || result.error || '失败'))
    if (result.ok) await afterRegistryChange('已加入 ' + name)
  })

  // 支持深链接：#mcp 打开页签，#mcp:bitbrowser 直接打开该服务器的凭据面板
  const initialHash = location.hash.slice(1)
  if (initialHash) {
    const [initialTab, initialArg] = initialHash.split(':')
    activateTab(initialTab)
    if (initialTab === 'mcp' && initialArg) setTimeout(() => openCredentials(initialArg), 900)
  }

  refresh()
  runDoctor()
  renderMcpStore()
  renderSkillStore()
  renderPluginStore()
  renderStoreSources()
  // 一直开着的标签页也要自愈：低频对一次指纹
  setInterval(checkBuildOnce, 30000)
})()
