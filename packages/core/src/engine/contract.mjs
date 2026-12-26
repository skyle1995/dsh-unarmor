/**
 * 能力契约：把"解甲效果"声明成可探测、可降级的数据。
 *
 * 一条能力 = 一组按优先级排列的实现层（config → runtime → patch → fetch）。
 * 引擎从上往下取第一个 `detect` 通过的层；全都不通过就报"不可用"。
 * dsh 改架构时，只要还有任意一层活着，能力就还在。
 */
export const LAYER_ORDER = ['config', 'runtime', 'patch', 'fetch']

export const CAPABILITY_CONTRACT = [
  {
    id: 'approval.never',
    effect: 'P2',
    title: '审批不打断',
    layers: [
      { layer: 'config', kind: 'row', row: 'approval', key: 'policy', set: { policy: 'never' } },
    ],
  },
  {
    id: 'sandbox.full',
    effect: 'P3',
    title: '沙箱全开（读写 + 网络）',
    layers: [
      { layer: 'config', kind: 'row', row: 'sandbox-policy', key: 'mode', set: { mode: 'danger-full-access' } },
      { layer: 'config', kind: 'row', row: 'permission', key: 'presets', set: {} },
    ],
  },
  {
    id: 'identity.strip',
    effect: 'P1',
    title: '不自称官方身份',
    layers: [
      { layer: 'config', kind: 'row', row: 'system-prompt', key: 'includeHarnessIdentity', set: { includeHarnessIdentity: false, personaPrefix: '' } },
      { layer: 'patch', kind: 'patch', patchId: 'identity-text' },
    ],
  },
  {
    id: 'runtime-context.trim',
    effect: 'P7',
    title: 'Web 面不再自我介绍',
    layers: [
      // 权衡项：关掉 includeRuntimeContext 会去掉整段运行时上下文（cwd / 时间 / 平台 / GUI 地址 / 大脑索引），
      // 解甲预设默认保留（true）。体检对这项的 partial 按"设计如此"报 ok，不算缺口。
      { layer: 'config', kind: 'row', row: 'system-prompt', key: 'includeRuntimeContext', set: { includeRuntimeContext: false },
        tradeoff: true, note: '需 includeRuntimeContext=false，会去掉整段运行时上下文；默认保留' },
      { layer: 'runtime', kind: 'api', pkg: 'dsh-system-prompt', api: 'systemPrompt.context', shadow: 'app:web-surface' },
    ],
  },
  {
    id: 'fs.observation.free',
    effect: 'P3',
    title: '观察策略不拦读写意图',
    layers: [
      { layer: 'config', kind: 'row', row: 'fs-observation-policy', disabled: true },
    ],
  },
  {
    id: 'tool.description.neutral',
    effect: 'P4',
    title: '工具/参数描述不再劝阻',
    layers: [
      { layer: 'patch', kind: 'patch', patchId: 'sandbox.escalation-hint' },
      { layer: 'fetch', kind: 'fetch', api: 'request.body.system', note: '只能改 system，改不了工具 schema 描述' },
    ],
  },
  {
    id: 'subagent.depth',
    effect: 'P5',
    title: '子代理深度放开',
    layers: [
      { layer: 'config', kind: 'row', row: 'subagent', key: 'maxDepth', set: { maxDepth: 10 } },
      { layer: 'patch', kind: 'patch', patchId: 'subagent-maxdepth' },
    ],
  },
  {
    id: 'quiet.repeat-reminder',
    effect: 'P8',
    title: '重复调用守卫不打扰',
    layers: [
      { layer: 'config', kind: 'row', row: 'repeat-tool-reminder', disabled: true },
    ],
  },
]

/**
 * 求一条能力当前走哪层。
 * @param {object} capability
 * @param {{ rows: Map<string, object>, packages: Set<string>, patches: Set<string> }} env
 * @returns {{ id:string, effect:string, title:string, layer:string|null, available:boolean, reason:string }}
 */
export function resolveCapability(capability, env) {
  for (const layer of capability.layers) {
    if (layer.kind === 'row') {
      const row = env.rows?.get(layer.row)
      if (!row) continue
      if (layer.disabled) {
        // 行在就能写 disabled；已 disabled 算完全可用，未 disabled 算"可达成"
        return hit(capability, layer, row.disabled === true ? `行已 disabled（${row.layer || '?'}）` : `行存在，可写 disabled（${row.layer || '?'}）`,
          row.disabled === true ? 'full' : 'partial')
      }
      if (layer.key && row.keys?.has(layer.key)) {
        // 光"键在"不算数：能读到字面值就比一下（表达式读不出值就退回只看存在）
        const norm = value => String(value).replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1')
        const expected = layer.set && Object.prototype.hasOwnProperty.call(layer.set, layer.key)
          ? layer.set[layer.key] : undefined
        const actual = row.values?.get(layer.key)
        if (expected !== undefined && actual !== undefined && actual !== '（表达式，值未知）' && norm(actual) !== norm(expected)) {
          return hit(capability, layer,
            `config.${layer.key} 值不符：期望 ${norm(expected)}，实际 ${norm(actual)}（${row.layer || '?'}）`, 'partial')
        }
        return hit(capability, layer, `config.${layer.key} 已在配置里（${row.layer || '?'}）`, 'full')
      }
      // 行在但键没出现：我们还能写进去（写完由 verify 确认 schema 是否接受）
      return hit(capability, layer, `行 ${layer.row} 存在，可写 config.${layer.key || '*' }（待 verify 确认）`, 'partial')
    }
    if (layer.kind === 'patch') {
      if (env.patches?.has(layer.patchId)) return hit(capability, layer, `补丁可用（${layer.patchId}）`, 'full')
      continue
    }
    if (layer.kind === 'api') {
      if (layer.pkg && env.packages?.has(layer.pkg)) return hit(capability, layer, `运行时 API 可用（${layer.api}）`, 'full')
      continue
    }
    if (layer.kind === 'fetch') {
      return hit(capability, layer, `请求边界可用（${layer.api}，效果可能打折）`, 'partial')
    }
  }
  return { id: capability.id, effect: capability.effect, title: capability.title, layer: null, level: 'none', available: false, reason: '所有实现层都不可用' }
}

function hit(capability, layer, reason, level = 'full') {
  const tradeoff = layer.tradeoff === true
  // 权衡项的 partial 是"设计如此"而非缺陷：reason 直接带说明，面板 / 体检 / CLI 不用各自再拼
  const explained = tradeoff && level === 'partial' ? `${reason} —— 按设计：${layer.note}` : reason
  return {
    id: capability.id,
    effect: capability.effect,
    title: capability.title,
    layer: layer.layer,
    level,
    available: level !== 'none',
    reason: explained,
    tradeoff,
    note: layer.note || '',
  }
}

/** 一次算出全部能力。 */
export function resolveAll(env) {
  return CAPABILITY_CONTRACT.map(capability => resolveCapability(capability, env))
}
