/* dshc 解甲面板（浏览器端）。真实 JS 文件，不做字符串拼接，避免转义问题。 */
(() => {
  const DAEMON = location.origin

  const $ = id => document.getElementById(id)
  const esc = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const badge = level => {
    const kind = (level === 'ok' || level === 'full') ? 'ok'
      : (level === 'warn' || level === 'partial') ? 'warn'
      : (level === 'error' || level === 'none') ? 'err' : 'info'
    return '<span class="badge b-' + kind + '">' + esc(level) + '</span>'
  }

  let toastTimer = null
  function toast(message) {
    const box = $('toast')
    box.textContent = typeof message === 'string' ? message : JSON.stringify(message, null, 2)
    box.style.display = 'block'
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { box.style.display = 'none' }, 5000)
  }

  async function api(op, args) {
    const response = await fetch(DAEMON + '/api/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: String(Date.now()), op, args: args || {} }),
    })
    return response.json()
  }

  async function getState() {
    const response = await fetch(DAEMON + '/api/state', { headers: { accept: 'application/json' } })
    return response.json()
  }

  /* ── 页签 ───────────────────────────────────────────── */
  document.querySelectorAll('nav button').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('nav button').forEach(item => item.classList.remove('active'))
      document.querySelectorAll('section').forEach(item => item.classList.remove('active'))
      button.classList.add('active')
      const section = $(button.dataset.tab)
      if (section) section.classList.add('active')
      if (button.dataset.tab === 'doctor') runDoctor()
    })
  })

  /* ── 通用动作（静态按钮用 data-op） ───────────────────── */
  async function act(op) {
    toast('执行中…')
    const result = await api(op)
    if (op === 'engine.doctor') return renderDoctor(result)
    if (op.indexOf('posture.') === 0) return renderJson('postureOut', result)
    if (op.indexOf('patches.') === 0) {
      toast(result.ok ? '完成' : ((result.result && result.result.error) || result.error || '失败'))
    } else {
      toast(result.ok ? JSON.stringify(result.result || {}).slice(0, 400) : (result.error || '失败'))
    }
    await refresh()
  }

  function renderJson(id, value) {
    const box = $(id)
    if (box) box.textContent = JSON.stringify(value && value.result ? value.result : value, null, 2)
  }

  function posturePayload() {
    return {
      posture: {
        approval: $('pApproval').value,
        sandbox: $('pSandbox').value,
        prompt: {
          includeHarnessIdentity: $('pIdentity').value === 'true',
          personaPrefix: $('pPersona').value,
          includeRuntimeContext: $('pCtx').value === 'true',
        },
      },
    }
  }

  async function applyPosture() {
    const result = await api('posture.apply', posturePayload())
    if (result.ok) {
      toast('已应用：' + (result.result.rows || []).join(', '))
      await refresh()
    } else {
      toast((result.result && result.result.error) || result.error || '失败')
    }
  }

  async function previewPosture() {
    const result = await api('posture.diff', posturePayload())
    const rows = (result.result && result.result.rows) || []
    const text = rows.map(row =>
      '[' + row.row + '] ' + row.changes.map(c => c.key + ': ' + c.from + ' → ' + c.to).join('; ')
    ).join('\n') || '（没有需要改的行）'
    $('postureOut').textContent = text + '\n\n' + ((result.result && result.result.warnings) || []).join('\n')
  }

  /* ── 诊断 ───────────────────────────────────────────── */
  async function runDoctor() {
    const result = await api('engine.doctor')
    renderDoctor(result)
  }

  function renderDoctor(response) {
    const data = response.result || {}
    const checks = data.checks || []
    const lines = checks.map(check =>
      '[' + check.level + '] ' + check.title + '\n      ' + check.detail + (check.fix ? '\n      → ' + check.fix : '')
    )
    const summary = data.summary || {}
    $('doctorOut').textContent =
      'ok=' + (summary.ok || 0) + ' warn=' + (summary.warn || 0) + ' error=' + (summary.error || 0) +
      '  ·  解甲效果 full=' + ((summary.capabilities && summary.capabilities.full) || 0) + '\n\n' +
      lines.join('\n')
  }

  /* ── 动态表格的动作（事件委托） ───────────────────────── */
  document.addEventListener('click', async event => {
    const button = event.target.closest('button[data-op]')
    if (!button) return
    const op = button.dataset.op
    const name = button.dataset.name
    if (op === 'mcp.edit') { await openMcpEditor(name); return }
    if (op === 'catalog.mcp.install' || op === 'catalog.skills.install') {
      const result = await api(op, { name })
      toast(result.ok ? ('已安装 ' + name) : ((result.result && result.result.error) || result.error || '失败'))
      await refresh()
      if (op === 'catalog.mcp.install') await renderMcpStore()
      else await renderSkillStore()
      return
    }
    let args = { name }
    if (op === 'mcp.setEnabled') args = { name, enabled: button.dataset.enabled === 'true' }
    if (op === 'skills.remove' && button.dataset.hard === 'true') args.hard = true
    const result = await api(op, args)
    const labels = {
      'mcp.setEnabled': button.dataset.enabled === 'true' ? '已启用 ' : '已停用 ',
      'mcp.remove': '已删除 ', 'skills.archive': '已归档 ',
      'skills.restore': '已恢复 ', 'skills.remove': '已删除 ',
    }
    toast(result.ok ? ((labels[op] || '完成 ') + name) : ((result.result && result.result.error) || result.error || '失败'))
    await refresh()
  })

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
    const result = await api('mcp.add', { server })
    toast(result.ok ? ('已写入 ' + name) : ((result.result && result.result.error) || result.error || '失败'))
    await refresh()
  })

  /* ── 仓库（目录） ─────────────────────────────────────── */
  let mcpStoreCache = []

  async function renderMcpStore() {
    const result = await api('catalog.mcp.list')
    const data = result.result || {}
    if (!data.ok) { $('storeBox').textContent = data.error || '目录不可用'; return }
    mcpStoreCache = data.entries || []
    const select = $('storeCategory')
    const current = select.value
    const categories = data.categories || []
    select.innerHTML = '<option value="">全部分类</option>' + categories.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('')
    select.value = current && categories.includes(current) ? current : ''
    $('storeSummary').textContent = '共 ' + (data.total || 0) + ' 条 · 已装 ' + (data.installed || 0) + ' · ' + (data.file || '')
    paintMcpStore()
  }

  function paintMcpStore() {
    const category = $('storeCategory').value
    const keyword = $('storeFilter').value.trim().toLowerCase()
    const rows = mcpStoreCache.filter(entry =>
      (!category || entry.category === category) &&
      (!keyword || (entry.name + ' ' + entry.purpose).toLowerCase().includes(keyword)))
    $('storeBox').innerHTML =
      '<table><tr><th>名称</th><th>分类</th><th>传输</th><th>用途</th><th>凭据</th><th>操作</th></tr>'
      + rows.map(entry =>
          '<tr><td>' + esc(entry.name) + '</td><td class="muted">' + esc(entry.category) + '</td>'
          + '<td class="muted">' + esc(entry.transport) + '</td>'
          + '<td class="muted">' + esc(entry.purpose) + '</td>'
          + '<td class="muted">' + esc(entry.creds || '-') + '</td>'
          + '<td>' + (entry.installed
              ? badge('ok') + ' 已装'
              : (entry.installable
                  ? '<button class="ghost" data-op="catalog.mcp.install" data-name="' + esc(entry.name) + '">安装</button>'
                  : '<span class="muted">需手工配置</span>')) + '</td></tr>').join('')
      + '</table>'
  }

  $('storeCategory').addEventListener('change', paintMcpStore)
  $('storeFilter').addEventListener('input', paintMcpStore)

  let skillStoreCache = []

  async function renderSkillStore() {
    const result = await api('catalog.skills.list')
    const data = result.result || {}
    if (!data.ok) { $('skillStoreBox').textContent = data.error || '目录不可用'; return }
    skillStoreCache = data.entries || []
    $('skillStoreSummary').textContent = '共 ' + (data.total || 0) + ' 条 · 已装 ' + (data.installed || 0) + ' · ' + (data.file || '')
    paintSkillStore()
  }

  function paintSkillStore() {
    const keyword = $('skillFilter').value.trim().toLowerCase()
    const rows = skillStoreCache.filter(entry =>
      !keyword || (entry.name + ' ' + entry.description).toLowerCase().includes(keyword))
    $('skillStoreBox').innerHTML =
      '<table><tr><th>技能</th><th>说明</th><th>状态</th><th>操作</th></tr>'
      + rows.map(entry =>
          '<tr><td>' + esc(entry.name) + '</td><td class="muted">' + esc(entry.description) + '</td>'
          + '<td>' + (entry.installed ? badge('ok') + ' 已装' : (entry.sourceExists ? badge('warn') + ' 未装' : badge('err') + ' 源缺失')) + '</td>'
          + '<td>' + (entry.installed ? '' : (entry.sourceExists
              ? '<button class="ghost" data-op="catalog.skills.install" data-name="' + esc(entry.name) + '">安装</button>'
              : '<span class="muted">需先同步源</span>')) + '</td></tr>').join('')
      + '</table>'
  }

  $('skillFilter').addEventListener('input', paintSkillStore)

  /* ── MCP 规范校验 / 修正 / 编辑 ────────────────────────── */
  async function runMcpAudit() {
    const result = await api('mcp.audit')
    const data = result.result || {}
    const counts = data.counts || {}
    const lines = [
      '共 ' + (data.total || 0) + ' 条 · error ' + (counts.error || 0) + ' / warn ' + (counts.warn || 0) +
      ' / info ' + (counts.info || 0) + ' · 可自动修 ' + (counts.autoFixable || 0),
    ]
    for (const row of data.rows || []) {
      if (!row.issues.length) continue
      lines.push('')
      lines.push(row.name + '（' + row.transport + '）')
      for (const issue of row.issues) {
        lines.push('  ' + issue.level.padEnd(5) + ' ' + issue.rule.padEnd(20) + ' ' + issue.message + (issue.auto ? '  [可自动修]' : ''))
      }
    }
    $('mcpAuditOut').textContent = lines.join('\n')
  }

  async function runMcpFix(apply) {
    const result = await api('mcp.normalize', { apply: !!apply })
    const data = result.result || {}
    const planned = data.planned || []
    if (!planned.length) { toast('没有需要修正的项，配置已符合规范'); return }
    const text = planned.map(item => item.name + '：' + item.changes.join('; ')).join('\n')
    if (apply) {
      toast('已写入 ' + (data.changed || 0) + ' 条\n' + text)
      await refresh()
      await runMcpAudit()
    } else {
      toast('试运行（未写入）\n' + text)
    }
  }

  async function openMcpEditor(name) {
    const result = await api('mcp.get', { name })
    if (!result.ok) return toast((result.result && result.result.error) || result.error || '读取失败')
    $('mcpEdit').value = JSON.stringify(result.result.server, null, 2)
    $('mcpEditName').textContent = name
    $('mcpEditWrap').style.display = 'block'
    $('mcpEditWrap').scrollIntoView({ block: 'center', behavior: 'smooth' })
    $('mcpEdit').focus()
    toast('已载入「' + name + '」到上方编辑器，改完点保存')
  }

  $('mcpEditSave').addEventListener('click', async () => {
    const raw = $('mcpEdit').value.trim()
    if (!raw) return toast('没有内容可保存')
    let server
    try { server = JSON.parse(raw) } catch (error) { return toast('JSON 解析失败：' + error.message) }
    const result = await api('mcp.add', { server })      // add 同名即整条替换
    toast(result.ok ? ('已保存 ' + (server.serverName || '')) : ((result.result && result.result.error) || result.error || '失败'))
    if (result.ok) $('mcpEditWrap').style.display = 'none'
    await refresh()
    await runMcpAudit()
  })

  /* ── 渲染 ───────────────────────────────────────────── */
  async function refresh() {
    let state
    try { state = await getState() } catch (error) { return toast('连不上 daemon：' + error) }

    $('hostline').textContent = 'dsh ' + ((state.hosts[0] && state.hosts[0].dshVersion) || '?') +
      ' · profile ' + state.host.profile + ' · 指纹 ' + state.fingerprint

    const eff = state.effectsSummary || {}
    $('overviewBox').innerHTML =
      '<table><tr><th>项</th><th>值</th></tr>'
      + '<tr><td>安装根</td><td>' + esc((state.hosts || []).map(h => h.id + ' ' + (h.aiScope || '')).join('\n')) + '</td></tr>'
      + '<tr><td>Profile</td><td>' + (state.profiles || []).map(p => esc(p.name) + '（插件 ' + p.plugins.length + ' / MCP ' + p.mcp + '）').join('<br>') + '</td></tr>'
      + '<tr><td>解甲效果</td><td>' + badge('full') + ' full ' + (eff.full || 0) + '/' + (eff.total || 0) + ' · partial ' + (eff.partial || 0) + ' · none ' + (eff.none || 0) + '</td></tr>'
      + '<tr><td>技能 / 插件</td><td>' + ((state.profiles[0] && state.profiles[0].plugins.length) || 0) + ' 个插件 · ' + (state.hosts.length) + ' 个安装根</td></tr>'
      + '</table>'

    const caps = state.capabilities || {}
    $('capBox').innerHTML =
      '<table><tr><th>效果</th><th>说明</th><th>级别</th><th>层</th><th>依据</th></tr>'
      + (state.effects || []).map(item =>
          '<tr><td>' + esc(item.effect) + '</td><td>' + esc(item.title) + '</td><td>' + badge(item.level) + '</td>'
          + '<td class="muted">' + esc(item.layer || '-') + '</td><td class="muted">' + esc(item.reason) + '</td></tr>').join('')
      + '</table><h4 style="margin:16px 0 6px;color:#8b93a7;font-weight:500">前端能力矩阵</h4><table><tr><th>操作</th><th>说明</th><th>各出口</th></tr>'
      + Object.keys(caps).map(key => '<tr><td>' + esc(key) + '</td><td>' + esc(caps[key].title) + '</td><td class="muted">' + esc(JSON.stringify(caps[key].surfaces)) + '</td></tr>').join('')
      + '</table>'

    const skills = await api('skills.list')
    const archived = await api('skills.archiveList')
    const skillRows = (skills.result && skills.result.skills) || []
    const archiveRows = (archived.result && archived.result.skills) || []
    $('skillsBox').innerHTML =
      '<table><tr><th>技能</th><th>类型</th><th>状态</th><th>操作</th></tr>'
      + skillRows.map(row =>
          '<tr><td>' + esc(row.name) + '</td><td class="muted">' + esc(row.kind) + '</td>'
          + '<td>' + (row.broken ? badge('error') + ' 断链' : badge('ok')) + '</td>'
          + '<td><button class="ghost" data-op="skills.archive" data-name="' + esc(row.name) + '">归档</button></td></tr>').join('')
      + '</table><h4 style="margin:16px 0 6px;color:#8b93a7;font-weight:500">已归档（' + archiveRows.length + '）</h4>'
      + (archiveRows.length
        ? '<table><tr><th>技能</th><th>操作</th></tr>' + archiveRows.map(row =>
            '<tr><td>' + esc(row.name) + '</td><td>'
            + '<button class="ghost" data-op="skills.restore" data-name="' + esc(row.name) + '">恢复</button> '
            + '<button class="ghost" data-op="skills.remove" data-name="' + esc(row.name) + '" data-hard="true">彻底删除</button>'
            + '</td></tr>').join('') + '</table>'
        : '<p class="muted">（无）</p>')

    const mcp = await api('mcp.list')
    const mcpData = mcp.result || {}
    const mcpRows = mcpData.servers || []
    $('mcpSummary').textContent = '共 ' + (mcpData.total || 0) + ' 条 · 启用 ' + (mcpData.enabled || 0) + ' · ' + (mcpData.file || '')
    $('mcpBox').innerHTML =
      '<table><tr><th>名称</th><th>传输</th><th>目标</th><th>状态</th><th>密钥</th><th>操作</th></tr>'
      + mcpRows.map(row =>
          '<tr><td>' + esc(row.name) + '</td><td class="muted">' + esc(row.transport) + '</td>'
          + '<td class="muted" style="max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(row.target) + '</td>'
          + '<td>' + (row.enabled ? badge('ok') + ' 启用' : badge('warn') + ' 停用') + '</td>'
          + '<td class="muted">' + (row.hasSecret ? 'headers ' + row.headerCount + ' / env ' + row.envCount : '无') + '</td>'
          + '<td><button class="ghost" data-op="mcp.setEnabled" data-name="' + esc(row.name) + '" data-enabled="' + (row.enabled ? 'false' : 'true') + '">' + (row.enabled ? '停用' : '启用') + '</button> '
          + '<button class="ghost" data-op="mcp.edit" data-name="' + esc(row.name) + '">编辑</button> '
          + '<button class="ghost" data-op="mcp.remove" data-name="' + esc(row.name) + '">删除</button></td></tr>').join('')
      + '</table>'

    const patches = await api('patches.list')
    const patchRows = (patches.result && patches.result.patches) || []
    $('patchesBox').innerHTML =
      '<table><tr><th>补丁</th><th>状态</th><th>说明</th></tr>'
      + patchRows.map(row =>
          '<tr><td>' + esc(row.id) + '</td><td>' + badge(row.state === 'applied' ? 'ok' : row.state === 'ready' ? 'info' : 'err') + ' ' + esc(row.state) + '</td>'
          + '<td class="muted">' + esc(row.detail) + '</td></tr>').join('')
      + '</table>'

    const plugins = await api('plugins.verify')
    const pluginRows = (plugins.result && plugins.result.rows) || []
    $('pluginsBox').innerHTML =
      '<table><tr><th>插件</th><th>版本</th><th>装载</th></tr>'
      + pluginRows.map(row =>
          '<tr><td>' + esc(row.name) + '</td><td class="muted">' + esc(row.version) + '</td>'
          + '<td>' + (row.installed && row.bundlePatchExists !== false ? badge('ok') : badge('warn')) + '</td></tr>').join('')
      + '</table>'
  }

  /* ── 静态按钮绑定 ───────────────────────────────────── */
  const bindings = {
    posturePreview: previewPosture,
    postureApply: applyPosture,
    postureRevert: () => act('posture.revert'),
    postureVerify: () => act('posture.verify'),
    patchesApply: () => act('patches.apply'),
    patchesRevert: () => act('patches.revert'),
    doctorRun: runDoctor,
    mcpRefresh: refresh,
    storeReload: renderMcpStore,
    skillStoreReload: renderSkillStore,
    mcpAudit: runMcpAudit,
    mcpFixDry: () => runMcpFix(false),
    mcpFixApply: () => runMcpFix(true),
    mcpEditCancel: () => { $('mcpEdit').value = ''; $('mcpEditName').textContent = ''; $('mcpEditWrap').style.display = 'none' },
    patchesRefresh: refresh,
  }
  Object.keys(bindings).forEach(id => {
    const element = $(id)
    if (element) element.addEventListener('click', bindings[id])
  })

  refresh()
  runDoctor()
  renderMcpStore()
  renderSkillStore()
})()
