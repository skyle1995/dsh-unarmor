import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { PANEL_HTML } from '../packages/daemon/src/web/app.mjs'

/** 面板 JS 必须能被解析——之前删除代码行留下悬空 `+`，导致整页失效。 */
function panelScript() {
  const match = /<script>([\s\S]*)<\/script>/.exec(PANEL_HTML)
  assert.ok(match, '面板必须包含 <script>')
  return match[1]
}

test('面板脚本语法合法（否则整页按钮全部"禁用"）', () => {
  assert.doesNotThrow(() => new vm.Script(panelScript()))
})

test('面板包含全部页签与关键操作', () => {
  for (const token of ['概览', '解甲效果', '姿态设置', '技能', '补丁', '插件', '诊断']) {
    assert.ok(PANEL_HTML.includes(token), `缺少页签：${token}`)
  }
  // 操作名可能出现在 HTML 的 onclick 里，也可能在脚本里 → 整体搜索
  for (const op of ['engine.doctor', 'posture.diff', 'posture.apply', 'posture.revert', 'posture.verify', 'patches.apply', 'patches.revert', 'skills.install', 'plugins.install']) {
    assert.ok(PANEL_HTML.includes(op), `缺少操作：${op}`)
  }
})

test('面板不再出现旧引擎字样', () => {
  assert.equal(/旧引擎|legacy/.test(PANEL_HTML), false)
})
