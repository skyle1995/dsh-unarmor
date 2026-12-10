/**
 * MCP 服务器管理：读写 profile 的 mcp-servers.json。
 *
 * 安全约定：列表**不返回明文密钥**（headers/env 只报"有几项"），写操作原子+备份。
 */
import path from 'node:path'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { readJson } from '../util/json.mjs'

export function serversFile({ dshHome, profile }) {
  return path.join(dshHome, 'profiles', profile, 'mcp-servers.json')
}

/** 读配置（保持 version 字段）。 */
export function readConfig({ dshHome, profile }) {
  const file = serversFile({ dshHome, profile })
  const parsed = readJson(file)
  return { file, version: parsed?.version ?? 1, servers: Array.isArray(parsed?.servers) ? parsed.servers : [] }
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
export function list({ dshHome, profile }) {
  const { file, servers } = readConfig({ dshHome, profile })
  const rows = servers.map(server => ({
    name: String(server.serverName || ''),
    transport: String(server.transport || 'stdio'),
    target: server.transport === 'stdio'
      ? [server.command, ...(server.args || [])].filter(Boolean).join(' ')
      : String(server.url || ''),
    enabled: server.disabled !== true,
    claude: server.claude !== false,
    note: String(server.note || ''),
    headerCount: Object.keys(server.headers || {}).length,
    envCount: Object.keys(server.env || {}).length,
    hasSecret: Object.keys(server.headers || {}).length > 0 || Object.keys(server.env || {}).length > 0,
  }))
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
