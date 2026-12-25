/**
 * 能力矩阵：唯一事实源。
 *
 * 只有三个出口：tui（dsh-tui）、web（dsh web）、headless。
 * 桌面版永不支持，也不再出现在矩阵里。
 *
 * 前端（CLI 文本 / TUI 菜单 / Web 按钮）都读它决定「显示、灰显还是标不支持」，
 * 而不是各自写 if。新增能力只改这一张表。
 *
 * 取值：full 完整 · partial 有前置条件 · none 该出口没有 · unsupported 明确不支持
 */
export const SURFACES = ['tui', 'web', 'headless']

export const CAPABILITIES = {
  'unarmor.status': {
    title: '解甲状态 / 自检',
    tui: 'full', web: 'full', headless: 'full',
  },
  'unarmor.enable': {
    title: '解甲应用 / 回滚',
    tui: 'full', web: 'full', headless: 'full',
  },
  'unarmor.restart': {
    title: '打补丁后生效',
    tui: 'full', web: 'full', headless: 'full',
    hints: { tui: '重开会话', web: '重启 dsh web 进程', headless: '无需重启' },
  },
  'plugins.install': {
    title: '插件安装 / 卸载',
    tui: 'full', web: 'full', headless: 'partial',
    hints: { headless: '无界面，装完不可见' },
  },
  'plugins.panel': {
    title: '插件图形面板',
    tui: 'full', web: 'full', headless: 'none',
    hints: { tui: '全屏场景（/dshc）' },
  },
  skills: { title: '技能', tui: 'full', web: 'full', headless: 'full' },
  mcp: { title: 'MCP 服务器', tui: 'full', web: 'full', headless: 'full' },
  sessions: { title: '会话管理', tui: 'full', web: 'full', headless: 'partial' },
  'web.ui': { title: '浏览器界面', tui: 'none', web: 'full', headless: 'none' },
  'web.process': {
    title: '启动 / 停止 dsh web',
    tui: 'full', web: 'full', headless: 'none',
    hints: { headless: '一次性任务没有常驻进程可管', web: '停止会杀掉所有浏览器会话，面板先确认' },
  },
}

/** 某个出口支持哪些能力（前端菜单直接遍历）。 */
export function capsFor(surface) {
  const out = {}
  for (const [capability, row] of Object.entries(CAPABILITIES)) {
    out[capability] = row[surface] || 'unsupported'
  }
  return out
}

/** 能力在某出口是否可用（full / partial 都算可用，前端再按 level 决定灰显）。 */
export function isAvailable(capability, surface) {
  const level = CAPABILITIES[capability]?.[surface]
  return level === 'full' || level === 'partial'
}

/** 矩阵的 JSON 形态（给 /api/state）。 */
export function capabilityTable() {
  return Object.fromEntries(
    Object.entries(CAPABILITIES).map(([name, row]) => [name, {
      title: row.title,
      surfaces: Object.fromEntries(SURFACES.map(surface => [surface, row[surface] || 'unsupported'])),
      hints: row.hints || {},
    }]),
  )
}
