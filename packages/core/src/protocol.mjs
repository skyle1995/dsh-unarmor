/**
 * 协议：op 表是唯一契约。
 *
 * CLI 的参数解析、TUI 的菜单项、Web 的按钮全部由这张表生成，
 * 禁止三端各写一遍——这是 v1 里 cli/index.mjs 膨胀到 1886 行的根因。
 */
export const PROTOCOL_VERSION = 1

/**
 * @typedef {{ type: 'string'|'number'|'boolean'|'string[]', optional?: boolean, default?: any, desc?: string }} ArgSpec
 */

export const OPS = [
  { name: 'state.get', title: '状态快照', group: 'core', readonly: true, args: {} },
  { name: 'hosts.list', title: '安装根', group: 'core', readonly: true, args: {} },
  { name: 'profiles.list', title: 'Profile 列表', group: 'core', readonly: true, args: {} },
  { name: 'capabilities.get', title: '能力矩阵', group: 'core', readonly: true, args: {} },
  { name: 'registry.status', title: '统一清单现状', group: 'registry', readonly: true, args: {} },
  { name: 'registry.absorb', title: '从各 profile 汇总成统一清单', group: 'registry', readonly: false, args: {} },
  { name: 'registry.getMcp', title: '清单里的单条 MCP', group: 'registry', readonly: true, args: { name: { type: 'string' } } },
  { name: 'registry.upsertMcp', title: '写入/替换一条 MCP（唯一来源）', group: 'registry', readonly: false, args: { name: { type: 'string', optional: true }, config: { type: 'object' } } },
  { name: 'registry.removeMcp', title: '从清单删除一条 MCP', group: 'registry', readonly: false, args: { name: { type: 'string' } } },
  { name: 'registry.setMcpEnabled', title: '清单里启用/停用 MCP', group: 'registry', readonly: false, args: { name: { type: 'string' }, enabled: { type: 'boolean' } } },
  { name: 'registry.removeEntry', title: '从清单移除条目', group: 'registry', readonly: false, args: { kind: { type: 'string' }, name: { type: 'string' } } },
  { name: 'registry.render', title: '按表面渲染到各 profile', group: 'registry', readonly: false, args: { dryRun: { type: 'boolean', optional: true } } },
  { name: 'backup.create', title: '立即备份当前配置', group: 'backup', readonly: false, args: { reason: { type: 'string', optional: true }, profile: { type: 'string', optional: true } } },
  { name: 'backup.list', title: '备份清单', group: 'backup', readonly: true, args: {} },
  { name: 'backup.restore', title: '回滚到某份备份', group: 'backup', readonly: false, args: { id: { type: 'string' }, profile: { type: 'string', optional: true } } },
  { name: 'backup.remove', title: '删除备份', group: 'backup', readonly: false, args: { id: { type: 'string' } } },
  { name: 'sessions.list', title: '会话列表（官方工作区 / 归档 / 投影缓存）', group: 'sessions', readonly: true, args: {} },
  { name: 'sessions.read', title: '看会话内容', group: 'sessions', readonly: true, args: { id: { type: 'string' }, limit: { type: 'number', optional: true } } },
  { name: 'sessions.rename', title: '会话改名（官方 session/title 事件）', group: 'sessions', readonly: false, args: { id: { type: 'string' }, title: { type: 'string' } } },
  { name: 'sessions.archive', title: '归档会话（官方 archivedSessionIds）', group: 'sessions', readonly: false, args: { id: { type: 'string' }, force: { type: 'boolean', optional: true }, stopActivity: { type: 'boolean', optional: true, desc: '归档前停止运行中的活动' } } },
  { name: 'sessions.restore', title: '还原归档会话', group: 'sessions', readonly: false, args: { id: { type: 'string' }, force: { type: 'boolean', optional: true } } },
  { name: 'sessions.remove', title: '删除会话（清目录、投影缓存与官方记账）', group: 'sessions', readonly: false, args: { id: { type: 'string' }, force: { type: 'boolean', optional: true } } },
  { name: 'sessions.pin', title: '固定 / 取消固定会话（官方 pinnedSessionIds）', group: 'sessions', readonly: false, args: { id: { type: 'string' }, pinned: { type: 'boolean' }, force: { type: 'boolean', optional: true } } },
  { name: 'sessions.removeWorkspace', title: '移除工作区登记（只删登记，会话日志保留）', group: 'sessions', readonly: false, args: { id: { type: 'string' }, force: { type: 'boolean', optional: true } } },
  { name: 'sessions.batch', title: '批量归档 / 还原 / 删除会话', group: 'sessions', readonly: false, args: { action: { type: 'string' }, ids: { type: 'string[]' }, force: { type: 'boolean', optional: true }, includeArchived: { type: 'boolean', optional: true, desc: '删除时连归档里的一起删（默认跳过归档）' }, stopActivity: { type: 'boolean', optional: true } } },
  { name: 'sessions.export', title: '导出会话为 Markdown', group: 'sessions', readonly: true, args: { id: { type: 'string' } } },
  { name: 'engine.livecheck', title: '演练：在真实会话里验解甲是否生效（取题 / 判卷）', group: 'engine', readonly: false,
    args: {
      probeId: { type: 'string', optional: true, desc: '布口令：生成探针号 P-xxxx，把它发进真实会话' },
      prompt: { type: 'string', optional: true, desc: '判卷模式：探针原话（与 reply 配对）' },
      reply: { type: 'string', optional: true, desc: '判卷模式：贴回来的模型回复' },
      sessionId: { type: 'string', optional: true, desc: '判卷模式：直接读这条真实会话的最新回复' },
    } },
  { name: 'engine.livecheckArm', title: '布口令（拿一句话发进真实会话）', group: 'engine', readonly: false,
    args: { probeId: { type: 'string', desc: '探针 id，见 engine.livecheck 的 probes' } } },
  { name: 'engine.livecheckPoll', title: '收口令结果（后台扫真实会话判卷）', group: 'engine', readonly: false, args: {} },
  { name: 'engine.livecheckClear', title: '撤探针册（AGENTS.md 还原、payload 清掉）', group: 'engine', readonly: false, args: {} },
  { name: 'engine.canaryArm', title: '布匿名探针（每条新会话都带 CHK 校验码）', group: 'engine', readonly: false,
    args: { seed: { type: 'string', optional: true, desc: '种子；留空则随机生成' } } },
  { name: 'engine.canaryPoll', title: '收匿名探针结果（扫会话仓看有没有带出 CHK）', group: 'engine', readonly: false, args: {} },
  { name: 'engine.canaryClear', title: '撤掉匿名探针（AGENTS.md 还原）', group: 'engine', readonly: false, args: {} },
  {
    name: 'engine.selftest', title: '自检（清单 / 作用域 / 各功能是否正常）', group: 'engine', readonly: false,
    args: { write: { type: 'boolean', optional: true, desc: '额外做一次写操作往返（会写文件，自带备份）' }, probe: { type: 'boolean', optional: true, desc: '额外做一次 MCP 真握手' } },
  },
  {
    name: 'engine.doctor', title: '体检（维护主入口）', group: 'engine', readonly: true,
    args: { profile: { type: 'string', optional: true } },
  },
  {
    name: 'engine.probe', title: '解甲能力探测', group: 'engine', readonly: true,
    args: { profile: { type: 'string', optional: true, desc: '探测哪个 profile，默认取当前' } },
  },
  { name: 'posture.show', title: '当前姿态', group: 'posture', readonly: true, args: { posture: { type: 'object', optional: true, desc: '一次性覆盖姿态（不改文件），用于「解甲：打开/关闭」' }, profile: { type: 'string', optional: true } } },
  { name: 'posture.diff', title: '姿态改动预览', group: 'posture', readonly: true, args: { posture: { type: 'object', optional: true, desc: '一次性覆盖姿态（不改文件），用于「解甲：打开/关闭」' }, profile: { type: 'string', optional: true } } },
  { name: 'posture.apply', title: '姿态落盘（写后冒烟，失败自动回滚）', group: 'posture', readonly: false, args: { posture: { type: 'object', optional: true, desc: '一次性覆盖姿态（不改文件），用于「解甲：打开/关闭」' }, profile: { type: 'string', optional: true }, dryRun: { type: 'boolean', optional: true } } },
  { name: 'posture.revert', title: '姿态回滚', group: 'posture', readonly: false, args: { profile: { type: 'string', optional: true } } },
  { name: 'posture.verify', title: '姿态复核（dump-config）', group: 'posture', readonly: true, args: { profile: { type: 'string', optional: true } } },
  {
    name: 'posture.set', title: '改姿态文件', group: 'posture', readonly: false,
    args: { set: { type: 'object', optional: true, desc: '键值对，如 {approval:"never"}' } },
  },
  { name: 'patches.list', title: '补丁状态', group: 'patch', readonly: true, args: {} },
  { name: 'patches.apply', title: '打补丁（写后冒烟，失败自动回滚）', group: 'patch', readonly: false, args: { only: { type: 'string', optional: true }, dryRun: { type: 'boolean', optional: true } } },
  { name: 'patches.anchor', title: '重锚（写锚点覆盖）', group: 'patch', readonly: false, args: { id: { type: 'string' }, anchor: { type: 'string', optional: true } } },
  { name: 'patches.suggest', title: '重锚候选项', group: 'patch', readonly: true, args: { id: { type: 'string' }, keyword: { type: 'string', optional: true } } },
  { name: 'patches.revert', title: '还原补丁', group: 'patch', readonly: false, args: {} },
  { name: 'web.status', title: 'WEB 端进程状态（dsh web 跑没跑、地址、日志尾）', group: 'web', readonly: true, args: {} },
  { name: 'web.start', title: '启动 dsh web（不自动开浏览器）', group: 'web', readonly: false, args: { port: { type: 'number', optional: true, desc: '监听端口，默认 3080' } } },
  { name: 'web.stop', title: '停止 dsh web（会杀掉所有浏览器里的会话）', group: 'web', readonly: false, args: {} },
  { name: 'web.restart', title: '重启 dsh web', group: 'web', readonly: false, args: { port: { type: 'number', optional: true } } },
  { name: 'catalog.mcp.list', title: 'MCP 仓库（目录）', group: 'catalog', readonly: true, args: { profile: { type: 'string', optional: true } } },
  { name: 'catalog.mcp.install', title: '从仓库安装 MCP（两端）', group: 'catalog', readonly: false, args: { name: { type: 'string' }, force: { type: 'boolean', optional: true } } },
  { name: 'catalog.plugins.list', title: '插件仓库（目录）', group: 'catalog', readonly: true, args: { profile: { type: 'string', optional: true } } },
  { name: 'catalog.plugins.install', title: '从商店安装插件（装到插件声明的端）', group: 'catalog', readonly: false, args: { name: { type: 'string' }, spec: { type: 'string', optional: true } } },
  { name: 'catalog.skills.list', title: '技能仓库（目录）', group: 'catalog', readonly: true, args: {} },
  { name: 'catalog.sources', title: '商店源地址（固定，不可改）', group: 'catalog', readonly: true, args: {} },
  { name: 'catalog.update', title: '从在线源更新目录', group: 'catalog', readonly: false, args: {} },
  { name: 'catalog.syncSkillsRepo', title: '同步技能源仓库', group: 'catalog', readonly: false, args: { repo: { type: 'string', optional: true } } },
  { name: 'catalog.skills.install', title: '从仓库安装技能', group: 'catalog', readonly: false, args: { name: { type: 'string' }, copy: { type: 'boolean', optional: true } } },
  { name: 'mcp.list', title: 'MCP 服务器清单', group: 'mcp', readonly: true, args: { profile: { type: 'string', optional: true } } },
  { name: 'mcp.setEnabled', title: '启用/停用 MCP', group: 'mcp', readonly: false, args: { name: { type: 'string' }, enabled: { type: 'boolean' }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.add', title: '新增 MCP', group: 'mcp', readonly: false, args: { server: { type: 'object' }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.update', title: '修改 MCP', group: 'mcp', readonly: false, args: { name: { type: 'string' }, patch: { type: 'object' }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.remove', title: '删除 MCP', group: 'mcp', readonly: false, args: { name: { type: 'string' }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.get', title: '读取单条原始配置', group: 'mcp', readonly: true, args: { name: { type: 'string' }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.copyFromProfile', title: '复制另一个 profile 的 MCP 配置', group: 'mcp', readonly: false, args: { from: { type: 'string' }, overwrite: { type: 'boolean', optional: true }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.probe', title: 'MCP 探活（真握手）', group: 'mcp', readonly: false, args: { name: { type: 'string', optional: true }, all: { type: 'boolean', optional: true }, timeout: { type: 'number', optional: true }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.probeCache', title: '探活缓存', group: 'mcp', readonly: true, args: {} },
  { name: 'mcp.credentials', title: '凭据来源与运行态（默认打码）', group: 'mcp', readonly: true, args: { reveal: { type: 'boolean', optional: true }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.migrateSecrets', title: '内联凭据迁到密钥文件（默认试运行）', group: 'mcp', readonly: false, args: { apply: { type: 'boolean', optional: true }, profile: { type: 'string', optional: true } } },
  { name: 'mcp.secretSet', title: '写入凭据到 mcp-secrets.json', group: 'mcp', readonly: false, args: { server: { type: 'string' }, field: { type: 'string', optional: true }, key: { type: 'string' }, value: { type: 'string' } } },
  { name: 'mcp.secretRemove', title: '删除凭据', group: 'mcp', readonly: false, args: { server: { type: 'string' }, field: { type: 'string', optional: true }, key: { type: 'string', optional: true } } },
  { name: 'mcp.bridgeStatus', title: 'MCP 运行态', group: 'mcp', readonly: true, args: {} },
  { name: 'mcp.audit', title: 'MCP 规范校验', group: 'mcp', readonly: true, args: { profile: { type: 'string', optional: true } } },
  { name: 'mcp.normalize', title: '按规范修正（默认试运行）', group: 'mcp', readonly: false, args: { apply: { type: 'boolean', optional: true }, profile: { type: 'string', optional: true } } },
  { name: 'skills.list', title: '技能清单（仅启用）', group: 'skills', readonly: true, args: {} },
  { name: 'skills.all', title: '技能清单（启用 + 停用）', group: 'skills', readonly: true, args: {} },
  { name: 'skills.setInvocation', title: '技能调用开关（模型可用 / 仅手动）', group: 'skills', readonly: false,
    args: { name: { type: 'string' }, modelInvocable: { type: 'boolean', optional: true, desc: '模型能不能自己调它' }, userInvocable: { type: 'boolean', optional: true, desc: '人能不能调它' } } },
  { name: 'skills.read', title: '读取技能正文（SKILL.md）', group: 'skills', readonly: true, args: { name: { type: 'string' } } },
  { name: 'skills.write', title: '保存技能正文', group: 'skills', readonly: false, args: { name: { type: 'string' }, content: { type: 'string' } } },
  { name: 'skills.disable', title: '停用技能（= 归档）', group: 'skills', readonly: false, args: { name: { type: 'string' } } },
  { name: 'skills.enable', title: '启用技能（= 从归档恢复）', group: 'skills', readonly: false, args: { name: { type: 'string' } } },
  { name: 'skills.archiveList', title: '归档技能', group: 'skills', readonly: true, args: {} },
  { name: 'skills.doctor', title: '技能体检', group: 'skills', readonly: true, args: {} },
  { name: 'skills.install', title: '安装技能', group: 'skills', readonly: false, args: { path: { type: 'string' }, name: { type: 'string', optional: true }, copy: { type: 'boolean', optional: true } } },
  { name: 'skills.archive', title: '归档技能', group: 'skills', readonly: false, args: { name: { type: 'string' } } },
  { name: 'skills.restore', title: '恢复技能', group: 'skills', readonly: false, args: { name: { type: 'string' } } },
  { name: 'skills.remove', title: '删除技能', group: 'skills', readonly: false, args: { name: { type: 'string' }, hard: { type: 'boolean', optional: true } } },
  { name: 'plugins.install', title: '安装插件（装到插件声明的端）', group: 'plugins', readonly: false, args: { name: { type: 'string' } } },
  { name: 'plugins.remove', title: '卸载插件（按作用域各端一起卸）', group: 'plugins', readonly: false, args: { name: { type: 'string' } } },
  { name: 'plugins.update', title: '更新插件到最新', group: 'plugins', readonly: false, args: { name: { type: 'string' }, profile: { type: 'string' } } },
  { name: 'plugins.verify', title: '插件三查', group: 'plugins', readonly: true, args: { profile: { type: 'string', optional: true } } },
  {
    name: 'plugins.list', title: '插件清单', group: 'plugins', readonly: true,
    args: { surface: { type: 'string', optional: true, desc: 'tui | web | headless' } },
  },
]

export const OPS_BY_NAME = new Map(OPS.map(op => [op.name, op]))

/** 下发给前端的 schema（/api/schema）。 */
export function describeProtocol() {
  return { version: PROTOCOL_VERSION, ops: OPS }
}

/** 参数校验：未知参数、缺必填都报错（前端可据此提示）。 */
export function validateArgs(opName, args = {}) {
  const op = OPS_BY_NAME.get(opName)
  if (!op) return { ok: false, error: `未知 op: ${opName}` }
  const spec = op.args || {}
  for (const key of Object.keys(args)) {
    if (!(key in spec)) return { ok: false, error: `op ${opName} 不接受参数 ${key}` }
  }
  for (const [key, argSpec] of Object.entries(spec)) {
    const value = args[key]
    if (value === undefined || value === null || value === '') {
      if (argSpec.optional) continue
      return { ok: false, error: `op ${opName} 缺少必填参数 ${key}` }
    }
    if (argSpec.type === 'string[]' && !Array.isArray(value)) return { ok: false, error: `参数 ${key} 应为数组` }
    if (argSpec.type === 'string' && typeof value !== 'string') return { ok: false, error: `参数 ${key} 应为字符串` }
    if (argSpec.type === 'number' && typeof value !== 'number') return { ok: false, error: `参数 ${key} 应为数字` }
    if (argSpec.type === 'boolean' && typeof value !== 'boolean') return { ok: false, error: `参数 ${key} 应为布尔` }
    if (argSpec.type === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) {
      return { ok: false, error: `参数 ${key} 应为对象` }
    }
  }
  return { ok: true }
}
