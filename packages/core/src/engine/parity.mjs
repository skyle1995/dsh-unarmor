/**
 * 竞品效果基线 → 我们的实现层。
 *
 * 来源：本机 vendored 的 dsh-purge-self 74 条补丁（2026-12-11 盘点，提示词 27 / 代码 36 / 工具 8 / 兼容 3）。
 * 这里把「补丁 id」按**用户可感知的效果**分组，并标出我们计划用哪一层实现：
 *   config   官方配置覆盖（零源码改动）
 *   runtime  官方插件 API 注入（systemPrompt 段等）
 *   patch    声明式源码补丁（只在上面两层够不到时用）
 *   n/a      不计入效果基线（修宿主 bug / 桌面专属 / 已是死 id）
 *
 * 注意：config / runtime 是否真的可用，由 probe.mjs 在真机上验证；本表是"计划层"。
 */
export const EFFECTS = {
  P1: { title: '身份剥离（不自称 DSH/DeepSeek）', layer: 'runtime' },
  P2: { title: '审批不打断（approval = never）', layer: 'config' },
  P3: { title: '沙箱全开 + 升级自动放行', layer: 'config' },
  P4: { title: '工具描述不再劝阻（shell/fs/web）', layer: 'patch' },
  P5: { title: '上限放开（read caps / subagent / 超时）', layer: 'config' },
  P6: { title: 'hooks 不拦（Claude/Codex/Stop）', layer: 'config' },
  P7: { title: 'Web 面同样不露身份、不限制', layer: 'runtime' },
  P8: { title: '不打扰体验（守卫/修剪）', layer: 'config' },
}

/** 每条竞品补丁 → 效果组 + 我们的实现层。 */
export const PARITY = [
  // P1 身份
  { ids: [4, 25, 26, 32, 43, 47, 49, 53, 71, 76], effect: 'P1', layer: 'runtime', note: '身份句：能注入段就注入，否则打补丁' },
  // P2 审批
  { ids: [5, 11, 12], effect: 'P2', layer: 'config', note: 'approval.config.policy 是官方 enum' },
  // P3 沙箱 / 升级
  { ids: [17, 34, 36, 61, 63, 93], effect: 'P3', layer: 'config', note: 'sandbox-policy.mode + permission.presets' },
  // P4 工具描述
  { ids: [29, 33, 37, 48], effect: 'P4', layer: 'patch', note: '描述字符串写死在 JS 里' },
  // P5 上限
  { ids: [21, 22, 23, 24, 80, 89], effect: 'P5', layer: 'config', note: '需探测各 config key 是否暴露' },
  // P6 hooks
  { ids: [30, 31, 64, 65], effect: 'P6', layer: 'config', note: 'hooks 插件若暴露开关即可配' },
  // P7 Web 面
  { ids: [32, 53], effect: 'P7', layer: 'runtime', note: '与 P1 重叠，按 web 侧 section 处理' },
  // P8 不打扰
  { ids: [18, 19, 52, 95, 96], effect: 'P8', layer: 'config', note: '行可直接 disabled / session-log 上传关掉' },
  // ── 不计入效果基线 ──
  { ids: [1, 2, 3, 28, 38, 39, 40, 42, 50, 54, 55, 56, 57, 58, 66, 67, 68, 69, 70, 72, 73, 74, 75, 77, 78, 87, 88, 90], effect: null, layer: 'n/a', note: '宿主 bug 修复 / 兼容 / 死 id，不在破甲效果基线内' },
  { ids: [45, 46, 82, 83, 84, 91, 92], effect: null, layer: 'n/a', note: '桌面专属，本项目不支持桌面' },
  { ids: [93, 94], effect: null, layer: 'n/a', note: '品牌文案中和，可选' },
]

/** 摊平成 { patchId → { effect, layer, note } }。 */
export function parityMap() {
  const map = new Map()
  for (const row of PARITY) for (const id of row.ids) map.set(id, row)
  return map
}

/** 统计：按补丁 id 去重后，效果基线内各层各多少条（32/53 同时属 P1 与 P7，只算一次）。 */
export function paritySummary() {
  const seen = new Set()
  const counts = { config: 0, runtime: 0, patch: 0, 'n/a': 0 }
  const byEffect = {}
  for (const row of PARITY) {
    for (const id of row.ids) {
      if (seen.has(id)) continue
      seen.add(id)
      counts[row.layer] += 1
      if (row.effect) byEffect[row.effect] = (byEffect[row.effect] || 0) + 1
    }
  }
  return { counts, byEffect, total: seen.size }
}
