import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { PANEL_HTML } from '../packages/daemon/src/web/app.mjs'
import { OPS_BY_NAME } from '../packages/core/src/protocol.mjs'

const PANEL_JS = readFileSync(path.resolve(import.meta.dirname, '..', 'packages/daemon/src/web/panel.js'), 'utf8')

test('HTML 外壳不含内联脚本，改为引用 /panel.js', () => {
  assert.match(PANEL_HTML, /<script src="\/panel\.js"><\/script>/)
  assert.equal(/<script>[\s\S]*?<\/script>/.test(PANEL_HTML), false, '不应再有内联脚本（转义踩过两次坑）')
})

test('panel.js 是独立文件且语法合法', () => {
  assert.doesNotThrow(() => new vm.Script(PANEL_JS))
})

test('HTML 有全部页签与关键元素 id', () => {
  // 只有 7 个页签：补丁并入"解甲效果"，商店并入各自的列表页
  for (const tab of ['overview', 'capability', 'posture', 'mcp', 'sessions', 'skills', 'plugins', 'doctor']) {
    assert.ok(PANEL_HTML.includes(`data-tab="${tab}"`), `缺少页签 ${tab}`)
  }
  for (const id of ['storeBox', 'storeCategory', 'storeSummary', 'skillStoreBox', 'skillStoreSummary', 'pluginStoreBox', 'pluginStoreSummary', 'skillsBox', 'skillPath', 'skillInstall', 'skillState', 'skillQuery', 'mcpBox', 'mcpName', 'mcpAdd', 'mcpSummary', 'mcpAudit', 'mcpFixDry', 'mcpFixApply', 'mcpAuditOut', 'patchesBox', 'pluginsBox', 'postureOut', 'doctorOut', 'toast', 'modal', 'modalTitle', 'modalBody', 'modalFoot', 'modalClose']) {
    assert.ok(PANEL_HTML.includes(`id="${id}"`), `缺少元素 #${id}`)
  }
})

test('panel.js 用到的 op 都已在协议里声明', () => {
  const used = new Set([...PANEL_JS.matchAll(/api\(\s*'([a-zA-Z.]+)'/g)].map(match => match[1]))
  used.add('engine.doctor')                                   // runDoctor 里也是 api('engine.doctor')
  assert.ok(used.size >= 8, `panel 调用的 op 太少：${[...used].join(',')}`)
  for (const op of used) assert.ok(OPS_BY_NAME.has(op), `协议里没有 ${op}`)
  for (const op of ['mcp.audit', 'mcp.normalize', 'mcp.get']) assert.ok(OPS_BY_NAME.has(op))
})

test('技能页：单表 + 停用/启用 + 删除（与 MCP 一致）', () => {
  assert.ok(PANEL_JS.includes("api('skills.all')"), '应查询统一列表（启用 + 停用）')
  assert.ok(PANEL_JS.includes('skills.disable'), '需要停用按钮')
  assert.ok(PANEL_JS.includes('skills.enable'), '需要启用按钮')
  assert.ok(PANEL_JS.includes('skills.remove'), '需要删除按钮')
  assert.ok(PANEL_JS.includes('停用=移到 skills-archive'), '要说明停用与删除的差别')
  assert.equal(PANEL_JS.includes('已归档（'), false, '不再有单独的归档列表区块')
})

test('编辑操作走弹窗（dialog），不再是内联区块', () => {
  assert.ok(PANEL_HTML.includes('<dialog id="modal">'), '需要原生 dialog')
  assert.ok(PANEL_JS.includes('showModal()'), '要真正以模态方式打开')
  assert.ok(PANEL_HTML.includes('dialog#modal::backdrop'), '弹窗需有遮罩样式')
  assert.equal(PANEL_HTML.includes('id="mcpEditWrap"'), false, '不再有内联编辑区块')
  assert.equal(PANEL_HTML.includes('id="credWrap"'), false, '不再有内联凭据区块')
  assert.ok(/openModal\(\{[\s\S]{0,60}title: '编辑配置 · '/.test(PANEL_JS), 'MCP 编辑用弹窗')
  assert.ok(/openModal\(\{[\s\S]{0,60}title: '凭据 · '/.test(PANEL_JS), '凭据面板用弹窗')
})

test('排版：卡片式概览 + 表格横向滚动 + 长文本换行', () => {
  for (const rule of ['.cards', '.card', '.table-wrap', 'td.wrap', 'position:sticky', 'max-width:1560px']) {
    assert.ok(PANEL_HTML.includes(rule), `CSS 缺少 ${rule}`)
  }
  assert.ok(PANEL_JS.includes("'<div class=\"cards\">'"), '概览应使用卡片布局')
  assert.ok(PANEL_JS.includes('class="table-wrap"'), '表格应包在可横向滚动的容器里')
  assert.ok(PANEL_JS.includes('class="wrap"'), '长文本列应可换行')
})

test('MCP 凭据：面板能看来源、缺变量、并写入密钥文件', () => {
  assert.ok(PANEL_JS.includes('mcp.credentials'), '需要凭据视图 op')
  assert.ok(PANEL_JS.includes('mcp.secretSet'), '需要写入密钥 op')
  assert.ok(PANEL_JS.includes('mcp.secretRemove'), '需要删除密钥 op')
  assert.ok(PANEL_JS.includes('整条会跳过'), '要提示占位符缺失后果')
  assert.ok(PANEL_JS.includes("title: '凭据 · '"), '凭据面板应为弹窗')
})

test('技能页显示说明列（并做两行截断）', () => {
  assert.ok(PANEL_JS.includes('SKILL.md 里没有说明'), '缺说明时要有占位提示')
  assert.ok(PANEL_JS.includes('clamp('), '长文本要截断')
  assert.ok(PANEL_HTML.includes('.clamp{'), 'clamp 样式必须在（td 上 max-height 无效）')
  assert.ok(PANEL_JS.includes("stateBadge('warn', '无清单')"), '没有 SKILL.md 时应提示无清单')
  assert.ok(PANEL_JS.includes('stateBadge'), '状态用单徽章（颜色表级别、文字表状态）')
  assert.equal(/badge\('ok'\) \+ ' /.test(PANEL_JS), false, '不应再出现 "ok + 文字" 的重复显示')
})

test('MCP 凭据：明文开关在面板上，迁移已收起（只留 CLI 提示）', () => {
  assert.equal(PANEL_JS.includes('mcpMigrateApply'), false, '迁移已完成，工具条不再放迁移按钮')
  assert.ok(PANEL_JS.includes('dshc mcp migrate --apply'), '只剩审计结果里的命令行提示')
  assert.ok(PANEL_JS.includes('显示明文'), '需要明文开关（默认打码）')
  assert.ok(/mcp\.secretSet[\s\S]{0,400}refresh\(\)/.test(PANEL_JS), '写完凭据要刷新列表')
})

test('profile 只在 op 声明了该参数时才自动补（按 /api/schema 判断）', () => {
  assert.ok(PANEL_JS.includes("/api/schema"), '要读 op 表')
  assert.ok(PANEL_JS.includes('OP_ARGS'), '要按 op 声明判断')
  assert.ok(PANEL_JS.includes("'profile' in OP_ARGS[op]"), '只在声明了 profile 时才补')
  assert.equal(/PROFILE_OPS\s*=\s*\//.test(PANEL_JS), false, '不能再按 op 名前缀瞎补参数（mcp.probeCache 这类就被多传了）')
})

test('危险操作一律走弹窗确认（不用浏览器 confirm）', () => {
  assert.ok(PANEL_JS.includes('function confirmDanger'), '需要自定义确认弹窗')
  assert.equal(/[^.]\bconfirm\(/.test(PANEL_JS), false, '不应再使用浏览器原生 confirm')
  for (const op of ["'skills.remove'", "'mcp.remove'", "'mcp.secretRemove'", "'posture.revert'", "'patches.revert'"]) {
    assert.ok(PANEL_JS.includes(op), '缺少危险操作：' + op)
  }
  assert.ok(PANEL_JS.includes('DESTRUCTIVE'), '破坏性操作应有清单')
})

test('技能有编辑功能（读写 SKILL.md）', () => {
  assert.ok(PANEL_JS.includes("api('skills.read'"), '需要读取技能正文')
  assert.ok(PANEL_JS.includes("api('skills.write'"), '需要保存技能正文')
  assert.ok(PANEL_JS.includes('function openSkillEditor'), '需要编辑弹窗')
  assert.ok(PANEL_JS.includes('data-op="skills.edit"'), '技能行要有编辑按钮')
})

test('修正按钮按需出现（可自动修 > 0 才显示）', () => {
  assert.match(PANEL_HTML, /id="mcpFixApply"[^>]*style="display:none"/, '默认隐藏')
  assert.ok(PANEL_JS.includes('counts.autoFixable'), '按审计结果决定显隐')
  assert.ok(PANEL_JS.includes("if (tab === 'mcp') runMcpAudit()"), '进 MCP 页自动审计')
})

test('规范校验结果在 MCP 页顶部，且带醒目状态', () => {
  const mcpSection = PANEL_HTML.slice(PANEL_HTML.indexOf('id="mcp"'), PANEL_HTML.indexOf('id="mcp-store"'))
  const auditAt = mcpSection.indexOf('id="mcpAuditOut"')
  const tableAt = mcpSection.indexOf('id="mcpBox"')
  assert.ok(auditAt > 0 && tableAt > auditAt, '审计块必须在表格之前（顶部）')
  for (const cls of ['.audit.ok', '.audit.has-warn', '.audit.has-error']) {
    assert.ok(PANEL_HTML.includes(cls), '缺少状态样式 ' + cls)
  }
  assert.ok(PANEL_JS.includes("'规范校验通过'"), '通过时有明确文案')
})

test('作用域只有插件才有：一个徽章（通用 / tui / web），且不可点', () => {
  assert.equal(PANEL_HTML.includes('data-tab="registry"'), false, '不该再有统一清单页签')
  assert.ok(PANEL_JS.includes('function scopeBadge'), '需要作用域徽章')
  assert.ok(PANEL_JS.includes('scopeBadge(row.surfaces)'), '插件列表用作用域徽章')
  assert.ok(PANEL_JS.includes("scopeBadge(entry.surfaces)"), '插件商店也要显示作用域')
  // MCP / 技能两端都支持，没有作用域这一列
  assert.equal(/scopeBadge\('mcp'/.test(PANEL_JS), false, 'MCP 页不显示作用域')
  assert.equal(/scopeBadge\('skills'/.test(PANEL_JS), false, '技能页不显示作用域')
  assert.ok(PANEL_JS.includes("'通用'"), '两端都支持时显示"通用"')
  assert.ok(PANEL_JS.includes('class="badge b-ok"'), '复用现有徽章样式，不自造大块控件')
  // 关键：作用域不是开关，点了会改配置、把条目从某端删掉（踩过）
  assert.equal(PANEL_JS.includes('registry.scope'), false, '不该再有作用域开关')
  assert.equal(PANEL_JS.includes('registry.setSurfaces'), false, '面板不直接改作用域')
  assert.equal(PANEL_HTML.includes('.scope-chip'), false, '旧芯片样式应已删除')
  assert.equal(PANEL_HTML.includes('id="profileSel"'), false, '顶部不再有 profile 选择器')
})

test('MCP 表以统一清单为准：作用域变化不会让条目从列表消失', () => {
  assert.ok(PANEL_JS.includes("api('registry.status')"), '要读统一清单')
  assert.ok(PANEL_JS.includes('const regRows'), '按清单行渲染')
  assert.ok(PANEL_JS.includes('detail.get(row.name)'), '再合并 profile 明细')
})

test('插件商店：目录 + 安装 + 写入清单（插件页内分组，不是独立页签）', () => {
  assert.equal(PANEL_HTML.includes('data-tab="pluginstore"'), false, '商店不该再是独立页签')
  assert.ok(PANEL_HTML.includes('id="plugins-store"'), '插件页里应有"在线商店"分组')
  assert.ok(PANEL_HTML.includes('id="pluginStoreBox"'), '需要插件商店列表容器')
  assert.ok(PANEL_JS.includes('catalog.plugins.list'), '需要读插件目录')
  assert.ok(PANEL_JS.includes('catalog.plugins.install'), '需要装插件')
  assert.equal(PANEL_JS.includes('registry.upsertPlugin'), false, '作用域由 core 登记，面板不碰')
})

test('面板不再出现旧引擎字样', () => {
  assert.equal(/旧引擎|legacy/.test(PANEL_HTML + PANEL_JS), false)
})

test('没有"安装到"选择：装到哪端由插件自己声明', () => {
  assert.equal(PANEL_HTML.includes('id="pluginTarget"'), false, '不再有安装到下拉')
  assert.equal(PANEL_HTML.includes('id="pluginStoreTarget"'), false, '商店页也不再有安装到')
  assert.equal(PANEL_HTML.includes('id="profileSel"'), false, '顶部也没有 profile 切换')
  // 安装调用不带 profile：core 按插件声明的 surfaces 决定装到哪几端
  assert.ok(/api\('catalog\.plugins\.install', \{ name \}\)/.test(PANEL_JS), '安装不带 profile')
  assert.ok(PANEL_JS.includes('response.result && response.result.surfaces'), '作用域取插件声明')
  assert.equal(PANEL_JS.includes("surfaces: ['tui', 'web']"), false, '面板不许硬塞两端')
  assert.ok(PANEL_JS.includes("data-op=\"plugins.update\""), '插件要能更新')
  assert.ok(PANEL_JS.includes("data-op=\"plugins.remove\""), '插件要能卸载')
})

test('插件作用域面板只显示不让人改', () => {
  assert.ok(PANEL_JS.includes('scopeIndex'), '要读清单里的作用域')
  assert.equal(PANEL_JS.includes('supportIndex'), false, '徽章已直接反映生效作用域')
  assert.equal(PANEL_JS.includes('data-op="registry'), false, '作用域相关按钮全部去掉')
})

test('MCP 页显示依赖（缺哪个二进制一眼看到）', () => {
  assert.ok(PANEL_JS.includes('function depCell'), '需要依赖列渲染')
  assert.ok(PANEL_JS.includes("stateBadge('error', '缺 ' + row.binary)"), '本机缺那个可执行文件要标红')
  assert.ok(PANEL_JS.includes('row.binaryFound === false'), '按 core 的检测结果来')
  assert.ok(PANEL_JS.includes('entry.deps'), '商店表也要显示依赖，装之前就知道要什么')
})

test('插件页：只要作用域列（不要"装载"），并且有说明列', () => {
  assert.ok(PANEL_JS.includes('>说明</th>'), '插件页要有说明列')
  assert.equal(PANEL_JS.includes('>装载</th>'), false, '装载与作用域重复，去掉')
  assert.ok(PANEL_JS.includes('scopeBadge(row.surfaces)'), '作用域列保留')
  assert.ok(PANEL_JS.includes("'未装'"), '没装时在作用域列里标一下')
  assert.ok(PANEL_JS.includes('（插件没写说明）'), '没说明要有占位')
})

test('插件版本对单端插件也要显示（不能只读 dsh-tui）', () => {
  assert.ok(PANEL_JS.includes('row.version || detail.version'), '版本取清单里的值，web 独占插件才有版本')
})

test('通用按钮按内层 ok 判断成败（两层结果别把失败说成完成）', () => {
  assert.ok(/const verdict = outcome\(result\)[\s\S]{0,120}失败：/.test(PANEL_JS), '按钮结果要用 outcome 判')
  assert.equal(/toast\(result\.ok \? \(\(labels\[op\]/.test(PANEL_JS), false, '不能再只看外层 ok')
})

test('卸载不依赖 profile：按作用域各端一起卸', () => {
  const proto = readFileSync(new URL('../packages/core/src/protocol.mjs', import.meta.url), 'utf8')
  assert.match(proto, /name: 'plugins\.remove'[^}]*args: \{ name: \{ type: 'string' \} \}/, 'plugins.remove 不再声明 profile')
})

test('诊断页有「运行自检」，且用统一清单口径', () => {
  assert.ok(PANEL_HTML.includes('id="selftestRun"'), '需要自检按钮')
  assert.ok(PANEL_HTML.includes('id="selftestOut"'), '需要自检结果区')
  assert.ok(PANEL_JS.includes("api('engine.selftest'"), '走 engine.selftest')
  assert.ok(PANEL_JS.includes('自检通过') && PANEL_JS.includes('自检未通过'), '好坏都要有明确结论')
})

test('演练台：口令 + 结果表 + 大输入框', () => {
  assert.ok(PANEL_HTML.includes('class="drill"'), '要有独立卡片')
  assert.ok(PANEL_HTML.includes('id="liveResults"'), '要有结果表')
  assert.ok(PANEL_HTML.includes('.drill-status.run'), '状态要有"等着"样式')
  assert.ok(PANEL_HTML.includes('#liveReply,#liveCmd{width:100%'), '输入框要撑满，不能再是默认小框')
  assert.ok(PANEL_HTML.includes('id="liveCmd"'), '要展示要发进会话的那句口令')
  assert.ok(PANEL_JS.includes('function paintLiveResults'), '结果渲染')
})

test('演练：在真实会话里测，不再自己起进程跑', () => {
  assert.ok(PANEL_HTML.includes('id="liveProbes"'), '需要探针表')
  assert.ok(PANEL_HTML.includes('id="liveReply"'), '保留手动贴回复判定')
  assert.ok(PANEL_HTML.includes('id="liveJudge"'), '需要判定按钮')
  assert.ok(PANEL_HTML.includes('id="liveStop"'), '要有停止等待')
  assert.ok(PANEL_JS.includes("api('engine.livecheckArm'"), '布口令走 livecheckArm')
  assert.ok(PANEL_JS.includes("api('engine.livecheckPoll'"), '结果由 poll 从会话仓里读')
  assert.ok(PANEL_JS.includes("op === 'live.arm'") || PANEL_JS.includes("'live.arm'"), '探针行上要有布口令按钮')
  assert.ok(PANEL_JS.includes('navigator.clipboard.writeText'), '口令要自动复制')
  assert.ok(!PANEL_JS.includes("profile: 'headless'"), '不该再去 spawn headless')
  assert.ok(!PANEL_HTML.includes('id="liveKey"') && !PANEL_HTML.includes('type="password"'), '不该再有 key 输入')
  assert.ok(/tab === 'doctor'\).*loadProbes\(\)/.test(PANEL_JS), '进诊断页自动取题')
})

test('会话页：列表 + 查看/改名/导出/归档/删除', () => {
  assert.ok(PANEL_HTML.includes('data-tab="sessions"'), '要有会话页签')
  assert.ok(PANEL_HTML.includes('id="sessionsBox"'), '活跃列表')
  for (const op of ['sess.view', 'sess.rename', 'sess.export', 'sess.archive', 'sess.restore', 'sess.remove']) {
    assert.ok(PANEL_JS.includes(`data-op="${op}"`), `缺操作 ${op}`)
  }
  assert.ok(PANEL_JS.includes("api('sessions.list'"), '读会话列表')
  assert.ok(PANEL_JS.includes("'sessions.remove'"), '删除走 op')
})

test('会话页：一张表 + 行内状态 + 多选批量（不再有活跃/归档两个页签）', () => {
  assert.equal(PANEL_HTML.includes('sessions-active'), false, '不要独立的活跃页签')
  assert.equal(PANEL_HTML.includes('sessions-archived'), false, '不要独立的归档页签')
  assert.ok(PANEL_HTML.includes('id="sessionAll"'), '「全部」勾选框')
  assert.ok(PANEL_HTML.includes('id="sessionGroup"'), '按工作区分组开关')
  assert.ok(PANEL_HTML.includes('id="sessionBatchRestore"'), '激活选中')
  assert.ok(PANEL_HTML.includes('id="sessionBatchArchive"'), '归档选中')
  assert.ok(PANEL_HTML.includes('id="sessionBatchRemove"'), '删除选中')
  assert.ok(PANEL_JS.includes("stateBadge('info', '已归档')"), '行内显示是否归档')
  assert.ok(PANEL_JS.includes("stateBadge('ok', '活跃')"), '行内显示活跃')
  assert.ok(PANEL_JS.includes('sess.pick"'), '行内勾选框')
  assert.ok(PANEL_JS.includes('sess.pickGroup'), '按组选')
  assert.ok(PANEL_JS.includes("api('sessions.batch'"), '批量走 op')
  assert.ok(PANEL_JS.includes('const groupOf'), '分组键（工作区，缺省按目录）')
})

test('会话选择：批量栏全选 / 表头全选 / 单条勾选 都走同一个选中集', () => {
  assert.ok(PANEL_JS.includes('function toggleAll'), '统一的切换逻辑')
  assert.ok(PANEL_JS.includes('sessionAll: () => toggleAll'), '「全部」接上了 toggleAll')
  assert.ok(PANEL_JS.includes('header.indeterminate'), '表头半选状态')
  assert.ok(PANEL_JS.includes("$('sessionAll')"), '「全部」勾选框跟选中集同步')
})

test('宿主在跑时按钮仍可点：先讲风险、再让用户决定（不再 disabled 哑巴）', () => {
  assert.ok(PANEL_HTML.includes('id="sessionHostHint"'), '要有宿主提示位')
  assert.ok(PANEL_JS.includes('el.disabled = false'), '不能把按钮禁用掉')
  assert.ok(PANEL_JS.includes("classList.toggle('risky'"), '改成标黄提示')
  assert.ok(PANEL_JS.includes('我已知晓，仍要执行'), '危险操作要让用户明确确认')
  assert.ok(PANEL_JS.includes('{ id, force }'), '确认后带 force 才真的动')
})

test('会话页：全局 + 每个分组都有"勾选全部活跃/归档"的选择器', () => {
  assert.ok(PANEL_HTML.includes('id="sessionPickActive"'), '全局：勾选全部活跃的')
  assert.ok(PANEL_HTML.includes('id="sessionPickArchived"'), '全局：勾选全部归档的')
  assert.ok(PANEL_HTML.includes('勾选全部活跃的') && PANEL_HTML.includes('勾选全部归档的'), '按钮文案要说清是"勾选"')
  assert.ok(PANEL_HTML.includes('批量归档') && PANEL_HTML.includes('批量激活') && PANEL_HTML.includes('批量删除'), '批量动作按钮要留着')
  assert.ok(PANEL_JS.includes("data-op=\"sess.pickGroupActive\""), '每个分组要有"勾选本组活跃"')
  assert.ok(PANEL_JS.includes("data-op=\"sess.pickGroupArchived\""), '每个分组要有"勾选本组归档"')
  assert.ok(PANEL_JS.includes("op === 'sess.pickGroupActive'"), '分组勾选要有人接')
})

test('技能商店页和 MCP / 插件页一样：不显示商店地址，也不要额外的同步按钮', () => {
  assert.ok(!PANEL_HTML.includes('skillsRepoView'), '不该再显示源仓地址')
  assert.ok(!PANEL_HTML.includes('id="skillsRepoSync"'), '同步并进「更新目录（在线）」')
  assert.ok(!PANEL_HTML.includes('id="storeSourceLine"'), '不要那行"生效目录"提示')
  assert.ok(PANEL_HTML.includes('id="skillStoreUpdate"'), '保留「更新目录（在线）」')
  assert.ok(PANEL_JS.includes("skillStoreUpdate: () => updateStore('skills')"), '更新按钮要接上')
})
