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
  for (const tab of ['overview', 'capability', 'posture', 'mcp', 'skills', 'plugins', 'doctor']) {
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

test('作用域内联在各自列表页；没有单独的"统一清单"页', () => {
  assert.equal(PANEL_HTML.includes('data-tab="registry"'), false, '不该再有统一清单页签')
  assert.ok(PANEL_JS.includes('function scopeToggles'), '需要内联作用域开关')
  assert.ok(PANEL_JS.includes("scopeToggles('mcp'"), 'MCP 页内联作用域')
  assert.ok(PANEL_JS.includes("scopeToggles('skills'"), '技能页内联作用域')
  assert.ok(PANEL_JS.includes("scopeToggles('plugins'"), '插件页内联作用域')
  assert.ok(PANEL_JS.includes('afterRegistryChange'), '改完自动渲染到两端')
  // kind 只能传给 setSurfaces，否则 op 会拒绝参数
  assert.ok(PANEL_JS.includes("api('registry.upsertSkill', { name, surfaces })"), 'upsertSkill 不能带 kind')
  assert.ok(PANEL_JS.includes("api('registry.upsertPlugin', { name, surfaces })"), 'upsertPlugin 不能带 kind')
  assert.equal(PANEL_HTML.includes('id="profileSel"'), false, '顶部不再有 profile 选择器')
})

test('插件商店：目录 + 安装 + 写入清单（插件页内分组，不是独立页签）', () => {
  assert.equal(PANEL_HTML.includes('data-tab="pluginstore"'), false, '商店不该再是独立页签')
  assert.ok(PANEL_HTML.includes('id="plugins-store"'), '插件页里应有"在线商店"分组')
  assert.ok(PANEL_HTML.includes('id="pluginStoreBox"'), '需要插件商店列表容器')
  assert.ok(PANEL_JS.includes('catalog.plugins.list'), '需要读插件目录')
  assert.ok(PANEL_JS.includes('catalog.plugins.install'), '需要装插件')
  assert.ok(PANEL_JS.includes('registry.upsertPlugin'), '安装后登记作用域')
})

test('面板不再出现旧引擎字样', () => {
  assert.equal(/旧引擎|legacy/.test(PANEL_HTML + PANEL_JS), false)
})

test('没有"安装到"选择：装一次两端生效，作用域随时改', () => {
  assert.equal(PANEL_HTML.includes('id="pluginTarget"'), false, '不再有安装到下拉')
  assert.equal(PANEL_HTML.includes('id="pluginStoreTarget"'), false, '商店页也不再有安装到')
  assert.equal(PANEL_HTML.includes('id="profileSel"'), false, '顶部也没有 profile 切换')
  // 安装调用不带 profile（默认两端）
  assert.ok(/api\('catalog\.plugins\.install', \{ name \}\)/.test(PANEL_JS), '安装应默认两端')
  assert.ok(PANEL_JS.includes("surfaces: ['tui', 'web']"), '安装后登记两端作用域')
  assert.ok(PANEL_JS.includes("data-op=\"plugins.update\""), '插件要能更新')
  assert.ok(PANEL_JS.includes("data-op=\"plugins.remove\""), '插件要能卸载')
})
