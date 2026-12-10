/**
 * MCP 服务器管理：读写 profile 的 mcp-servers.json。
 *
 * 安全约定：列表**不返回明文密钥**（headers/env 只报"有几项"），写操作原子+备份。
 */
import path from 'node:path'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { readJson } from '../util/json.mjs'
import { probeServer } from '../engine/mcp-probe.mjs'

export function serversFile({ dshHome, profile }) {
  return path.join(dshHome, 'profiles', profile, 'mcp-servers.json')
}

/** 读配置（保持 version 字段）。 */
export function readConfig({ dshHome, profile }) {
  const file = serversFile({ dshHome, profile })
  const parsed = readJson(file)
  return { file, version: parsed?.version ?? 1, servers: Array.isArray(parsed?.servers) ? parsed.servers : [] }
}

/** 把另一个 profile 的 MCP 配置复制过来（目标已有配置时默认不覆盖）。 */
export function copyFromProfile({ dshHome, profile }, { from, overwrite = false } = {}) {
  if (!from) return { ok: false, error: '缺 from' }
  if (from === profile) return { ok: false, error: '源与目标是同一个 profile' }
  const source = readConfig({ dshHome, profile: from })
  if (!source.servers.length) return { ok: false, error: `profile ${from} 里没有 MCP 配置` }
  const target = readConfig({ dshHome, profile })
  if (target.servers.length && !overwrite) {
    return { ok: false, error: `profile ${profile} 已有 ${target.servers.length} 条配置（overwrite 可覆盖）`, existed: true }
  }
  const written = writeConfig({ dshHome, profile }, { version: source.version, servers: source.servers })
  return { ok: true, from, to: profile, copied: source.servers.length, ...written }
}

/** 只保留最近 keep 份备份。 */
function prune(file, keep = 3) {
  const dir = path.dirname(file)
  const prefix = `${path.basename(file)}.bak-dshc-`
  let names = []
  try { names = readdirSync(dir).filter(name => name.startsWith(prefix)).sort() } catch { return }
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    try { unlinkSync(path.join(dir, name)) } catch { /* 忽略 */ }
  }
}

/** 原子写 + 备份。 */
export function writeConfig({ dshHome, profile }, { version, servers }) {
  const file = serversFile({ dshHome, profile })
  mkdirSync(path.dirname(file), { recursive: true })
  let backup = ''
  if (existsSync(file)) {
    backup = `${file}.bak-dshc-${Date.now()}`
    copyFileSync(file, backup)
  }
  const tmp = `${file}.dshc-tmp`
  writeFileSync(tmp, `${JSON.stringify({ version: version ?? 1, servers }, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
  prune(file)
  return { file, backup }
}

/** 脱敏后的清单。 */
export function list({ dshHome, profile, env = process.env }) {
  const { file, servers } = readConfig({ dshHome, profile })
  const secrets = readJson(path.join(dshHome, 'mcp-secrets.json')) || {}
  // 商店目录里的"运行前提"（npx xxx / uvx xxx / 本地服务…），按名字对上就带上
  const catalog = readJson(path.join(dshHome, 'dshc', 'catalog-cache', 'mcp.json')) || {}
  const depsByName = new Map((catalog.servers || []).map(item => [item.name, String(item.deps || '')]))
  const rows = servers.map(server => {
    const own = secrets[String(server.serverName || '')] || {}
    const headerKeys = new Set([...Object.keys(server.headers || {}), ...Object.keys(own.headers || {})])
    const envKeys = new Set([...Object.keys(server.env || {}), ...Object.keys(own.env || {})])
    return {
    name: String(server.serverName || ''),
    transport: String(server.transport || 'stdio'),
    target: server.transport === 'stdio'
      ? [server.command, ...(server.args || [])].filter(Boolean).join(' ')
      : String(server.url || ''),
    enabled: server.disabled !== true,
    claude: server.claude !== false,
    note: String(server.note || ''),
      // 依赖：目录里写的说明 + 真正要跑的那个可执行文件在不在本机
      deps: depsByName.get(String(server.serverName || '')) || '',
      binary: requiredBinary(server),
      binaryFound: hasBinary(requiredBinary(server), { env }),
      headerCount: headerKeys.size,
      envCount: envKeys.size,
      secretCount: Object.keys(own.headers || {}).length + Object.keys(own.env || {}).length,
      hasSecret: headerKeys.size > 0 || envKeys.size > 0,
    }
  })
  return {
    file,
    total: rows.length,
    enabled: rows.filter(row => row.enabled).length,
    servers: rows,
  }
}

/** 启用/停用。 */
export function setEnabled({ dshHome, profile }, { name, enabled } = {}) {
  const { version, servers, file } = readConfig({ dshHome, profile })
  const index = servers.findIndex(server => server.serverName === name)
  if (index < 0) return { ok: false, error: `没有这个 MCP 服务器: ${name}` }
  if (enabled) delete servers[index].disabled
  else servers[index].disabled = true
  const written = writeConfig({ dshHome, profile }, { version, servers })
  return { ok: true, name, enabled: Boolean(enabled), ...written }
}

/** 新增/覆盖一条。 */
export function add({ dshHome, profile }, { server } = {}) {
  const name = String(server?.serverName || '').trim()
  if (!name) return { ok: false, error: '缺少 serverName' }
  if (!/^[a-z0-9-]+$/.test(name)) return { ok: false, error: 'serverName 只能小写字母/数字/中划线' }
  const transport = String(server?.transport || 'stdio')
  if (transport === 'stdio' && !server?.command) return { ok: false, error: 'stdio 需要 command' }
  if (transport !== 'stdio' && !server?.url) return { ok: false, error: 'http 需要 url' }

  const { version, servers } = readConfig({ dshHome, profile })
  const entry = { serverName: name, transport, ...server, serverName: name, transport }
  const index = servers.findIndex(item => item.serverName === name)
  if (index >= 0) servers[index] = entry
  else servers.push(entry)
  const written = writeConfig({ dshHome, profile }, { version, servers })
  return { ok: true, name, replaced: index >= 0, ...written }
}

/** 局部更新（合并字段；传 null 表示删除该字段）。 */
export function update({ dshHome, profile }, { name, patch } = {}) {
  const { version, servers } = readConfig({ dshHome, profile })
  const index = servers.findIndex(server => server.serverName === name)
  if (index < 0) return { ok: false, error: `没有这个 MCP 服务器: ${name}` }
  const next = { ...servers[index] }
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === 'serverName') continue
    if (value === null) delete next[key]
    else next[key] = value
  }
  servers[index] = next
  const written = writeConfig({ dshHome, profile }, { version, servers })
  return { ok: true, name, ...written }
}

/** 删除一条。 */
export function remove({ dshHome, profile }, { name } = {}) {
  const { version, servers } = readConfig({ dshHome, profile })
  const next = servers.filter(server => server.serverName !== name)
  if (next.length === servers.length) return { ok: false, error: `没有这个 MCP 服务器: ${name}` }
  const written = writeConfig({ dshHome, profile }, { version, servers: next })
  return { ok: true, name, removed: true, ...written }
}

/* ────────────────────────────────────────────────────────────
 * MCP 规范校验与规范化
 *
 * 依据：MCP 规范定义的两种传输 —— stdio（子进程，stdout 只走 JSON-RPC，
 * 日志必须走 stderr）与 Streamable HTTP（单一 endpoint，POST + SSE）；
 * 以及 dsh 侧对 serverName 的约束（[a-z0-9-]+）。
 * 规则分三级：error（必须修）/ warn（建议修）/ info（提示）。
 * 可自动修的标 auto:true，其余只报告。
 * ──────────────────────────────────────────────────────────── */

/** 找 mcp-quiet（PATH 或 ~/.local/bin）。找不到就不提供自动包装。 */
export function findMcpQuiet({ env = process.env } = {}) {
  const candidates = []
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, 'mcp-quiet'))
  }
  const home = env.HOME || ''
  if (home) candidates.push(path.join(home, '.local', 'bin', 'mcp-quiet'))
  if (env.DSHC_MCP_QUIET) candidates.unshift(env.DSHC_MCP_QUIET)
  return candidates.find(candidate => { try { return existsSync(candidate) } catch { return false } }) || ''
}

/**
 * 这条 MCP 跑起来真正需要哪个可执行文件（用于"本机有没有"的检查）。
 * 只拆一层包装：mcp-quiet <名字> <命令…>、cmd /c、wsl.exe … 都是外壳，
 * 真正要装的是里面的那个（npx / uvx / docker / 自己的脚本）。
 * @param {{command?:string, args?:string[], transport?:string}} config
 * @returns {string} 可执行文件名；http 传输返回空串
 */
export function requiredBinary(config = {}) {
  if (config.transport !== 'stdio' && config.url) return ''
  const command = String(config.command || '')
  const base = path.basename(command)
  const args = (Array.isArray(config.args) ? config.args : []).map(item => String(item))
  if (!base) return ''
  // 写的是完整路径就原样返回（跨平台路径也能直接 existsSync），只拆一层外壳
  const asIs = value => {
    const text = String(value || '').trim().replace(/^["']|["']$/g, '')
    if (!text) return ''
    return /[/\\]/.test(text) ? text : path.basename(text)
  }
  if (/^mcp-quiet(\.cmd|\.exe)?$/i.test(base)) return asIs(args[1]) || base
  if (/^cmd(\.exe)?$/i.test(base)) {
    const i = args.findIndex(item => item === '/c' || item === '/C')
    return i >= 0 ? (asIs(args[i + 1]) || base) : base
  }
  if (/^wsl(\.exe)?$/i.test(base)) {
    const start = args.findIndex(item => item === '--')
    const rest = (start >= 0 ? args.slice(start + 1) : args).filter(item => !item.startsWith('-'))
    return asIs(rest[0]) || base
  }
  return asIs(command) || base
}

/**
 * 本机有没有这个可执行文件（PATH + ~/.local/bin，Windows 额外看 .exe/.cmd）。
 * @param {string} binary - 可执行文件名
 * @param {{ env?: object }} [options]
 * @returns {boolean}
 */
export function hasBinary(binary, { env = process.env } = {}) {
  if (!binary) return true
  if (binary.includes('/') || binary.includes('\\')) return existsSync(binary)
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)
  const home = env.HOME || env.USERPROFILE || ''
  if (home) dirs.push(path.join(home, '.local', 'bin'))
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  return dirs.some(dir => exts.some(ext => { try { return existsSync(path.join(dir, binary + ext)) } catch { return false } }))
}

const STDIO_KEYS = new Set(['serverName', 'transport', 'command', 'args', 'env', 'cwd', 'disabled', 'claude', 'note'])
const HTTP_KEYS = new Set(['serverName', 'transport', 'url', 'headers', 'disabled', 'claude', 'note'])

/** 本机 / 内网 / Tailscale 地址：这类 http:// 属于正常，不该告警 */
export function isPrivateHost(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
    if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true
    if (/^127\./.test(host)) return true
    if (/^10\./.test(host)) return true
    if (/^192\.168\./.test(host)) return true
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
    if (/^169\.254\./.test(host)) return true          // link-local
    if (/^100\.(6[4-9]|[7-9]\d|1[0-2]\d)\./.test(host)) return true   // Tailscale CGNAT
    if (/\.(local|internal|lan|localhost)$/i.test(host)) return true
    return false
  } catch {
    return true                                          // 解析不出来就不告警
  }
}

/** 单条服务器体检（secrets 传该服务器的密钥文件条目，用于合并判断）。 */
export function auditServer(server, { secrets = {}, serverSecrets = {} } = {}) {
  const issues = []
  const add = (rule, level, message, auto = false) => issues.push({ rule, level, message, auto })
  const name = String(server?.serverName ?? '')
  const transport = String(server?.transport ?? '')

  if (!name) add('name.missing', 'error', '缺少 serverName')
  else if (!/^[a-z0-9-]+$/.test(name)) add('name.format', 'warn', `名称 "${name}" 含非法字符（应只用小写字母/数字/中划线）`, true)
  if (transport !== 'stdio' && transport !== 'streamable-http') {
    add('transport.unknown', 'error', `transport "${transport}" 不是 stdio 或 streamable-http`)
  }

  if (transport === 'stdio') {
    if (!server?.command) add('stdio.command', 'error', 'stdio 传输必须给 command')
    if (server?.url || server?.headers) add('stdio.extra', 'error', 'stdio 传输不该有 url/headers', true)
    if (server?.args !== undefined && !Array.isArray(server.args)) add('stdio.args', 'warn', 'args 应为数组', true)
    if (server?.env !== undefined && (typeof server.env !== 'object' || Array.isArray(server.env))) add('stdio.env', 'warn', 'env 应为对象', true)
    if (typeof server?.env === 'object' && server.env) {
      for (const [key, value] of Object.entries(server.env)) {
        if (typeof value !== 'string') add('stdio.env-value', 'warn', `env ${key} 应为字符串`, true)
      }
    }
    const command = String(server?.command || '')
    if (command && !command.includes('mcp-quiet')) {
      add('stdio.stderr', 'info',
        '未用 mcp-quiet 包一层：stdio 服务的日志会直冲 TUI 通知（规范要求日志走 stderr，包装器负责过滤）',
        Boolean(findMcpQuiet()))
    }
  }

  if (transport === 'streamable-http') {
    const url = String(server?.url || '').trim()
    if (!url) add('http.url', 'error', 'streamable-http 传输必须给 url')
    else if (!/^https?:\/\//.test(url)) add('http.url-scheme', 'error', `url 必须是 http(s)：${url}`)
    else {
      if (/\/sse\/?$/.test(url)) add('http.legacy-sse', 'warn', '用的是旧 SSE 端点；MCP 现行规范是 Streamable HTTP（通常路径为 /mcp）')
      if (url.startsWith('http://') && !isPrivateHost(url)) {
        const mergedHeaders = { ...(server?.headers || {}), ...(serverSecrets?.headers || {}) }
        const hasAuth = Object.keys(mergedHeaders).length > 0
        if (!hasAuth) add('http.plaintext', 'warn', `http:// 明文且无鉴权头，且 ${new URL(url).hostname} 不在本机/内网段；公网服务建议 https + Authorization: Bearer`)
      }
    }
    if (server?.command || server?.args) add('http.extra', 'error', 'streamable-http 传输不该有 command/args', true)
    if (server?.headers !== undefined && (typeof server.headers !== 'object' || Array.isArray(server.headers))) {
      add('http.headers', 'warn', 'headers 应为对象', true)
    }
    const auth = server?.headers && (server.headers.Authorization || server.headers.authorization)
    if (auth && !/^Bearer\s+/i.test(String(auth))) add('http.auth-scheme', 'info', 'Authorization 不是 Bearer 形式（规范推荐 Bearer）')
  }

  if ('disabled' in (server || {}) && typeof server.disabled !== 'boolean') add('disabled.type', 'warn', 'disabled 应为布尔', true)

  // 明文密钥：env/headers 的值如果同时出现在 mcp-secrets.json 里，说明可以引用而不必硬编码
  const secretValues = new Set()
  for (const entry of Object.values(secrets || {})) {
    for (const value of Object.values(entry?.headers || {})) if (typeof value === 'string') secretValues.add(value.replace(/^Bearer\s+/i, ''))
  }
  for (const source of ['headers', 'env']) {
    for (const [key, value] of Object.entries(server?.[source] || {})) {
      if (typeof value !== 'string') continue
      if (CONFIG_KEY.test(key)) continue                       // PYTHONPATH / ZT_MCP_CONFIG 这类是配置，不是凭据
      if (value.includes('${')) continue                       // 已是占位符写法
      const raw = value.replace(/^Bearer\s+/i, '')
      if (secretValues.has(raw)) {
        add('secret.duplicate', 'info', `${source}.${key} 的明文也存在于 mcp-secrets.json（可统一走密钥文件）`)
        continue
      }
      if (looksSecret(key, value)) add('secret.plaintext', 'info', `${source}.${key} 是明文凭据（建议迁到 mcp-secrets.json 或改成 ${'${VAR}'} 占位）`)
    }
  }

  const allowed = transport === 'stdio' ? STDIO_KEYS : HTTP_KEYS
  for (const key of Object.keys(server || {})) {
    if (!allowed.has(key)) add('field.unknown', 'info', `字段 ${key} 不在该传输的规范集合里（dsh 可能忽略）`)
  }
  return issues
}

/** 全量体检。 */
export function audit({ dshHome, profile }) {
  const { file, servers } = readConfig({ dshHome, profile })
  const secrets = readJson(path.join(dshHome, 'mcp-secrets.json')) || {}
  const names = servers.map(server => String(server?.serverName ?? ''))
  const rows = servers.map(server => ({
    name: String(server?.serverName ?? ''),
    transport: String(server?.transport ?? ''),
    issues: auditServer(server, { secrets, serverSecrets: secrets[String(server?.serverName ?? '')] || {} }),
  }))
  // 顺带报告"还有多少内联凭据可迁移"，让用户知道什么时候该迁移
  const migration = planSecretMigration({ dshHome, profile })
  for (const row of rows) {
    if (names.filter(name => name === row.name).length > 1) {
      row.issues.push({ rule: 'name.duplicate', level: 'error', message: `名称 "${row.name}" 重复`, auto: true })
    }
  }
  const all = rows.flatMap(row => row.issues)
  return {
    file,
    total: rows.length,
    ok: all.filter(issue => issue.level === 'error').length === 0,
    counts: {
      error: all.filter(issue => issue.level === 'error').length,
      warn: all.filter(issue => issue.level === 'warn').length,
      info: all.filter(issue => issue.level === 'info').length,
      autoFixable: all.filter(issue => issue.auto).length,
    },
    migration: {
      pending: (migration.summary.move || 0) + (migration.summary.removeDuplicate || 0),
      conflicts: migration.summary.conflicts || 0,
      actions: migration.actions,
    },
    rows,
  }
}

/** 单条规范化（只做 auto 修复）。 */
export function normalizeServer(server, { usedNames } = {}) {
  const next = { ...server }
  const changes = []

  if (typeof next.serverName === 'string' && !/^[a-z0-9-]+$/.test(next.serverName)) {
    const fixed = next.serverName.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '')
    if (fixed) { changes.push(`名称 ${next.serverName} → ${fixed}`); next.serverName = fixed }
  }
  if (usedNames && usedNames.has(next.serverName)) {
    let index = 2
    let candidate = `${next.serverName}-${index}`
    while (usedNames.has(candidate)) { index += 1; candidate = `${next.serverName}-${index}` }
    changes.push(`重名 ${next.serverName} → ${candidate}`)
    next.serverName = candidate
  }

  if (next.transport === 'stdio') {
    if ('url' in next) { delete next.url; changes.push('去掉 stdio 的 url') }
    if ('headers' in next) { delete next.headers; changes.push('去掉 stdio 的 headers') }
    if (typeof next.args === 'string') {
      next.args = next.args.split(/\s+/).filter(Boolean)
      changes.push('args 字符串 → 数组')
    }
    if (next.env && typeof next.env === 'object' && !Array.isArray(next.env)) {
      for (const [key, value] of Object.entries(next.env)) {
        if (typeof value !== 'string') { next.env[key] = String(value); changes.push(`env ${key} → 字符串`) }
      }
    }

    // 最后再包 mcp-quiet：此时 args 已经是数组，不会丢参数
    const quiet = findMcpQuiet()
    const command = String(next.command || '')
    if (quiet && command && !command.includes('mcp-quiet')) {
      const head = path.basename(command)
      next.command = quiet
      next.args = [next.serverName, head, ...(Array.isArray(next.args) ? next.args : [])]
      changes.push(`用 mcp-quiet 包一层（${head}）`)
    }
  } else if (next.transport === 'streamable-http') {
    if ('command' in next) { delete next.command; changes.push('去掉 http 的 command') }
    if ('args' in next) { delete next.args; changes.push('去掉 http 的 args') }
    if (typeof next.url === 'string') next.url = next.url.trim()
  }

  if ('disabled' in next && typeof next.disabled !== 'boolean') {
    next.disabled = Boolean(next.disabled)
    changes.push('disabled → 布尔')
  }
  return { server: next, changes }
}

/**
 * 批量规范化。
 * @param {{dshHome:string, profile:string}} scope
 * @param {{apply?:boolean}} options apply=false 时只返回计划
 */
export function normalize({ dshHome, profile }, { apply = false } = {}) {
  const { version, servers } = readConfig({ dshHome, profile })
  const usedNames = new Set()
  const planned = []
  const next = servers.map(original => {
    const { server, changes } = normalizeServer(original, { usedNames })
    usedNames.add(server.serverName)
    if (changes.length) planned.push({ name: String(original.serverName || ''), changes, server })
    return server
  })

  if (!planned.length) return { ok: true, applied: false, changed: 0, planned }
  if (!apply) return { ok: true, applied: false, changed: 0, planned, dryRun: true }

  const written = writeConfig({ dshHome, profile }, { version, servers: next })
  return { ok: true, applied: true, changed: planned.length, planned, ...written }
}

/** 取单条原始配置（供面板编辑；调用方负责提示可能含明文）。 */
export function get({ dshHome, profile }, { name } = {}) {
  const { servers } = readConfig({ dshHome, profile })
  const found = servers.find(server => server.serverName === name)
  if (!found) return { ok: false, error: `没有这个 MCP 服务器: ${name}` }
  return { ok: true, server: found }
}

/* ────────────────────────────────────────────────────────────
 * 凭据：面板要能看清"这把钥匙存在哪、缺什么"
 *
 * 解析顺序（由 @local/dsh-mcp-bridge 决定）：
 *   1. mcp-servers.json 条目的 headers/env（内联，可写 ${VAR} 占位）
 *   2. $DSH_HOME/mcp-secrets.json 同名条目的 headers/env（叠加）
 *   3. ${VAR} 从进程环境展开；缺失 → 整条服务器不注册
 * 运行态另存 $DSH_HOME/dsh-controller/mcp-bridge-status.json（registered / failed）。
 * ──────────────────────────────────────────────────────────── */

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

export function secretsFile({ dshHome }) {
  return path.join(dshHome, 'mcp-secrets.json')
}

export function readSecrets({ dshHome }) {
  return readJson(secretsFile({ dshHome })) || {}
}

/** 写回密钥文件（备份 + 原子写）。 */
export function writeSecrets({ dshHome }, data) {
  const file = secretsFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  let backup = ''
  if (existsSync(file)) {
    backup = `${file}.bak-dshc-${Date.now()}`
    copyFileSync(file, backup)
  }
  const tmp = `${file}.dshc-tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
  prune(file)
  return { file, backup }
}

/** 打码：只留头尾，避免面板/截图泄露。 */
export function maskValue(value) {
  const text = String(value == null ? '' : value)
  if (!text) return ''
  if (text.includes('${')) return text                       // 占位符原样展示
  if (text.length <= 8) return '••••'
  return `${text.slice(0, 4)}…${text.slice(-3)}（${text.length} 位）`
}

/** 收集一个对象里的占位符。 */
function placeholdersOf(source, field, object) {
  const out = []
  for (const [key, value] of Object.entries(object || {})) {
    if (typeof value !== 'string') continue
    for (const match of value.matchAll(PLACEHOLDER)) {
      out.push({ field, key, variable: match[1], set: Boolean(process.env[match[1]]) })
    }
  }
  return out
}

/** bridge 运行态（已注册 / 失败原因）。 */
export function bridgeStatus({ dshHome }) {
  const file = path.join(dshHome, 'dsh-controller', 'mcp-bridge-status.json')
  const data = readJson(file)
  if (!data) return { ok: false, file, registered: [], failed: [] }
  return {
    ok: true,
    file,
    updatedAt: data.updatedAt || '',
    total: data.total || 0,
    registered: data.registered || [],
    failed: data.failed || [],
  }
}

/** 逐条服务器的凭据视图（全部打码）。 */
export function credentials({ dshHome, profile }, { reveal = false } = {}) {
  const { file, servers } = readConfig({ dshHome, profile })
  const secrets = readSecrets({ dshHome })
  const status = bridgeStatus({ dshHome })
  const failedBy = new Map(status.failed.map(item => [item.name, item.error]))
  const registeredBy = new Set(status.registered.map(item => item.name))

  const rows = servers.map(server => {
    const name = String(server.serverName || '')
    const own = secrets[name] || {}
    const inline = { headers: server.headers || {}, env: server.env || {} }
    const merged = { headers: { ...(inline.headers), ...(own.headers || {}) }, env: { ...(inline.env), ...(own.env || {}) } }
    const placeholders = [
      ...placeholdersOf('inline', 'headers', inline.headers),
      ...placeholdersOf('inline', 'env', inline.env),
      ...placeholdersOf('secrets', 'headers', own.headers),
      ...placeholdersOf('secrets', 'env', own.env),
    ]
    return {
      name,
      transport: String(server.transport || ''),
      enabled: server.disabled !== true,
      inline: {
        headers: Object.keys(inline.headers),
        env: Object.keys(inline.env),
      },
      secrets: {
        headers: Object.keys(own.headers || {}),
        env: Object.keys(own.env || {}),
      },
      merged: {
        headers: Object.entries(merged.headers).map(([key, value]) => ({ key, masked: maskValue(value), from: key in (own.headers || {}) ? 'secrets' : 'inline', ...(reveal ? { plain: String(value) } : {}) })),
        env: Object.entries(merged.env).map(([key, value]) => ({ key, masked: maskValue(value), from: key in (own.env || {}) ? 'secrets' : 'inline', ...(reveal ? { plain: String(value) } : {}) })),
      },
      placeholders,
      missingVariables: placeholders.filter(item => !item.set).map(item => item.variable),
      runtime: {
        registered: registeredBy.has(name),
        error: failedBy.get(name) || '',
      },
    }
  })

  return {
    ok: true,
    file,
    secretsFile: secretsFile({ dshHome }),
    statusFile: status.file,
    statusUpdatedAt: status.updatedAt,
    rows,
    summary: {
      total: rows.length,
      withSecrets: rows.filter(row => row.secrets.headers.length || row.secrets.env.length).length,
      missingVariables: [...new Set(rows.flatMap(row => row.missingVariables))],
      failed: rows.filter(row => row.runtime.error).length,
    },
  }
}

/** 写入/覆盖一条凭据到 mcp-secrets.json。 */
export function secretSet({ dshHome }, { server, field = 'headers', key, value } = {}) {
  if (!server) return { ok: false, error: '缺 server' }
  if (field !== 'headers' && field !== 'env') return { ok: false, error: 'field 只能是 headers 或 env' }
  if (!key) return { ok: false, error: '缺 key' }
  if (typeof value !== 'string' || !value.trim()) return { ok: false, error: '缺 value' }
  const data = readSecrets({ dshHome })
  const entry = { ...(data[server] || {}) }
  entry[field] = { ...(entry[field] || {}), [key]: value.trim() }
  data[server] = entry
  const written = writeSecrets({ dshHome }, data)
  return { ok: true, server, field, key, ...written }
}

/** 删除一条凭据（key 为空则删整个服务器的密钥条目）。 */
export function secretRemove({ dshHome }, { server, field, key } = {}) {
  const data = readSecrets({ dshHome })
  if (!data[server]) return { ok: false, error: `${server} 没有密钥条目` }
  if (!field) { delete data[server] }
  else {
    if (data[server][field]) delete data[server][field][key]
    if (data[server][field] && !Object.keys(data[server][field]).length) delete data[server][field]
    if (!Object.keys(data[server]).length) delete data[server]
  }
  const written = writeSecrets({ dshHome }, data)
  return { ok: true, server, ...written }
}

/* ────────────────────────────────────────────────────────────
 * 凭据迁移：把散在 mcp-servers.json 里的明文凭据收进 mcp-secrets.json
 *
 * 规则：
 *   · 键名像凭据（token/key/secret/password/authorization/credential）或值像凭据（sk-/gho_/fc-/Bearer/长随机串）
 *     → 迁到密钥文件
 *   · 明确的配置类键（PYTHONPATH/PATH/NODE_OPTIONS/ZT_MCP_CONFIG 等）→ 永不迁移
 *   · 密钥文件里已有同键同值 → 只删内联重复（bridge 本来就是密钥文件优先）
 *   · 密钥文件里已有同键但值不同 → 只报告，不自动覆盖（避免覆盖掉正在用的那把钥匙）
 * ──────────────────────────────────────────────────────────── */

const SECRET_KEY = /(token|secret|password|passwd|authorization|api[-_]?key|credential|bearer)/i
const CONFIG_KEY = /^(PYTHONPATH|PATH|HOME|NODE_OPTIONS|LD_LIBRARY_PATH|TZ|LANG|ZT_MCP_CONFIG|MCP_|NODE_ENV|CWD|PWD)$/i
const SECRET_VALUE = /^(sk-|gho_|ghp_|github_pat_|fc-|xox|Bearer\s|Basic\s|[A-Za-z0-9_\-]{32,}$)/

function looksSecret(key, value) {
  if (CONFIG_KEY.test(key)) return false
  if (typeof value !== 'string') return false
  if (value.includes('${')) return false                  // ${VAR} 已经是"引用而非明文"，不再搬
  if (SECRET_KEY.test(key)) return true
  return SECRET_VALUE.test(value.trim())
}

/** 扫描 + 生成迁移计划。 */
export function planSecretMigration({ dshHome, profile }) {
  const { file, servers } = readConfig({ dshHome, profile })
  const secrets = readSecrets({ dshHome })
  const nextSecrets = JSON.parse(JSON.stringify(secrets))
  const nextServers = JSON.parse(JSON.stringify(servers))
  const actions = []
  const conflicts = []
  const kept = []

  nextServers.forEach(server => {
    const name = String(server.serverName || '')
    for (const field of ['headers', 'env']) {
      const bucket = server[field]
      if (!bucket || typeof bucket !== 'object') continue
      for (const [key, value] of Object.entries(bucket)) {
        if (CONFIG_KEY.test(key)) {
          kept.push({ server: name, field, key, reason: '配置类键，保留在内联' })
          continue
        }
        const existing = nextSecrets[name]?.[field]?.[key]
        if (existing === undefined && !looksSecret(key, value)) continue   // 既不像凭据、密钥文件也没有 → 保留
        if (existing !== undefined && existing === value) {
          delete bucket[key]
          actions.push({ server: name, field, key, kind: 'remove-duplicate', reason: '密钥文件已有同值，删内联重复' })
          continue
        }
        if (existing !== undefined && existing !== value) {
          conflicts.push({ server: name, field, key, reason: '密钥文件已有不同值（密钥文件生效，未自动覆盖）' })
          continue
        }
        nextSecrets[name] = nextSecrets[name] || {}
        nextSecrets[name][field] = nextSecrets[name][field] || {}
        nextSecrets[name][field][key] = value
        delete bucket[key]
        actions.push({ server: name, field, key, kind: 'move', reason: '迁到密钥文件' })
      }
      if (bucket && !Object.keys(bucket).length) delete server[field]
    }
  })

  return {
    ok: true,
    file,
    secretsFile: secretsFile({ dshHome }),
    actions,
    conflicts,
    kept,
    summary: {
      move: actions.filter(item => item.kind === 'move').length,
      removeDuplicate: actions.filter(item => item.kind === 'remove-duplicate').length,
      conflicts: conflicts.length,
      kept: kept.length,
    },
    nextSecrets,
    nextServers,
    version: readConfig({ dshHome, profile }).version,
  }
}

/** 执行迁移（apply=false 只出计划）。 */
export function migrateSecrets({ dshHome, profile }, { apply = false } = {}) {
  const plan = planSecretMigration({ dshHome, profile })
  if (!apply) return { ...plan, dryRun: true, applied: false }
  if (!plan.actions.length) return { ...plan, applied: false, changed: 0 }

  const secretsWritten = writeSecrets({ dshHome }, plan.nextSecrets)
  const serversWritten = writeConfig({ dshHome, profile }, { version: plan.version, servers: plan.nextServers })
  return {
    ...plan,
    applied: true,
    changed: plan.actions.length,
    secretsBackup: secretsWritten.backup,
    serversBackup: serversWritten.backup,
    nextSecrets: undefined,
    nextServers: undefined,
  }
}

/* ── 探活：真握手，结果带缓存（面板进页面就能看到上次结果） ── */

export function probeCacheFile({ dshHome }) {
  return path.join(dshHome, 'dshc', 'mcp-probe-cache.json')
}

export function readProbeCache({ dshHome }) {
  return readJson(probeCacheFile({ dshHome })) || {}
}

function writeProbeCache({ dshHome }, cache) {
  const file = probeCacheFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
  return file
}

/** 合并后的服务器条目（内联 + 密钥文件），探活要用合并后的凭据。 */
export function mergedServer({ dshHome, profile }, name) {
  const { servers } = readConfig({ dshHome, profile })
  const server = servers.find(item => item.serverName === name)
  if (!server) return null
  const own = readSecrets({ dshHome })[name] || {}
  return {
    ...server,
    headers: { ...(server.headers || {}), ...(own.headers || {}) },
    env: { ...(server.env || {}), ...(own.env || {}) },
  }
}

/**
 * 探活一个或全部（enabled）服务器。
 * @param {{dshHome:string, profile:string}} scope
 * @param {{name?:string, all?:boolean, timeout?:number, concurrency?:number}} options
 */
export async function probe({ dshHome, profile }, { name, all = false, timeout = 20000, concurrency = 4 } = {}) {
  const { servers } = readConfig({ dshHome, profile })
  const targets = all
    ? servers.filter(server => server.disabled !== true).map(server => server.serverName)
    : name ? [name] : []
  if (!targets.length) return { ok: false, error: name ? `没有这个服务器：${name}` : '没有要探活的目标' }

  const cache = readProbeCache({ dshHome })
  const rows = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (cursor < targets.length) {
      const current = targets[cursor++]
      const merged = mergedServer({ dshHome, profile }, current)
      if (!merged) { rows.push({ name: current, ok: false, stage: 'config', error: '配置里没有这条' }); continue }
      const result = await probeServer(merged, { timeout })
      rows.push(result)
      cache[current] = {
        at: new Date().toISOString(),
        transport: result.transport,
        ok: result.ok,
        tools: result.tools || 0,
        toolNames: result.toolNames || [],
        error: result.error || '',
        stage: result.stage || '',
        durationMs: result.durationMs || 0,
      }
    }
  })
  await Promise.all(workers)
  const file = writeProbeCache({ dshHome }, cache)
  rows.sort((a, b) => targets.indexOf(a.name) - targets.indexOf(b.name))
  return {
    ok: rows.every(row => row.ok),
    file,
    probed: rows.length,
    passed: rows.filter(row => row.ok).length,
    failed: rows.filter(row => !row.ok).length,
    rows,
  }
}
