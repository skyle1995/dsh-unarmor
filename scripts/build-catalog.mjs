#!/usr/bin/env node
/**
 * 生成 catalog/{mcp,skills,plugins}.json。
 *
 * **唯一来源是商店仓 dshc-store**（clone 到本地后用它的目录生成）：
 *   DSHC_STORE_DIR          商店仓本地目录（默认 /mnt/d/Projects/Nodejs/dshc-store）
 *   DSHC_MCP_CATALOG_SRC    可选：覆盖 MCP 目录来源
 *   DSHC_SKILLS_CATALOG_SRC 可选：覆盖技能来源
 *   DSHC_PLUGINS_CATALOG_SRC 可选：覆盖插件来源
 */
import path from 'node:path'
import os from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

const REPO = path.resolve(import.meta.dirname, '..')
/** 商店仓一律从 git 取：没给本地目录就临时 clone（不依赖任何本机路径）。 */
function resolveStoreDir() {
  if (process.env.DSHC_STORE_DIR) return process.env.DSHC_STORE_DIR
  const tmp = mkdtempSync(path.join(tmpdir(), 'dshc-store-'))
  execFileSync('git', ['clone', '--depth', '1', 'https://github.com/skyle1995/dshc-store.git', tmp], { stdio: 'ignore' })
  return tmp
}
const STORE_DIR = resolveStoreDir()
const MCP_SRC = process.env.DSHC_MCP_CATALOG_SRC || path.join(STORE_DIR, 'catalog', 'mcp.json')
const SKILLS_SRC = process.env.DSHC_SKILLS_CATALOG_SRC || path.join(STORE_DIR, 'skills')
// 插件来源：商店仓自带的 plugins/ + 外部插件仓（可选，逗号分隔）
// 插件一律来自商店仓（git），不再引用其它本地目录——保证每条都有 rel 可装
const PLUGINS_SRC = (process.env.DSHC_PLUGINS_CATALOG_SRC || '/mnt/d/Projects/Nodejs/dshc-store/plugins')
  .split(',').map(item => item.trim()).filter(Boolean)
const OUT = path.join(REPO, 'catalog')

/* ── 去密：目录是要进公开仓库的，凭据与内网地址一律脱敏 ── */
const SECRET_PATTERN = /^(sk-|gho_|ghp_|github_pat_|fc-|cfat_|xox|Bearer\s|Basic\s)/i
const SECRET_KEY = /(token|secret|password|passwd|authorization|api[-_]?key|credential)/i
const PRIVATE_HOST = /\b(127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[0-2]\d)\.\d+\.\d+)\b/g

function redactValue(key, value) {
  if (typeof value !== 'string') return value
  if (value.includes('${')) return value                          // 已是占位符
  if (SECRET_KEY.test(key) || SECRET_PATTERN.test(value.trim())) {
    return '${' + String(key).toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '}'
  }
  return value
}

/** 家里路径 → ${HOME}/：插件的 expand() 会展开 command/args/env/url/headers/cwd，所以处处安全。 */
// 只吃 ASCII 路径字符：中文标点（"、" "）"）不能被吞进路径里
const HOME_PATH = /(?:\/home\/[\w.@+-]+(?:\/[\w.@+-]+)*|\/Users\/[\w.@+-]+(?:\/[\w.@+-]+)*|[A-Za-z]:\\Users\\[\w.@+-]+(?:\\[\w.@+-]+)*)/g

/** 深度遍历，把字符串里的本机绝对路径改成 ${HOME}（目录要能在任意机器上装）。 */
function portablePaths(value) {
  if (typeof value === 'string') return value.replace(HOME_PATH, '${HOME}')
  if (Array.isArray(value)) return value.map(portablePaths)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = portablePaths(item)
    return out
  }
  return value
}

/** 把某个平台专属的绝对路径清成可移植写法（只留命令名）。 */
function cleanCommand(value) {
  if (typeof value !== 'string') return value
  const windowsAbsolute = /^[A-Za-z]:\\/.test(value)
  const homeAbsolute = /^(\/Users\/|\/home\/|C:\\Users\\)/i.test(value)
  if (!windowsAbsolute && !homeAbsolute) return value
  return value.split(/[\\/]/).pop().replace(/\.exe$/i, '')
}

/** 文案字段（deps/creds/note/purpose）里出现的凭据前缀一律换成占位说明。 */
function redactProse(text) {
  return String(text || '')
    .replace(/\b(gho_|ghp_|github_pat_|sk-|fc-|cfat_|xox)[A-Za-z0-9_-]*/g, '<凭据>')
    .replace(PRIVATE_HOST, '<主机>')
}

function redactServer(server) {
  const cfg = server?.config
  if (!cfg || typeof cfg !== 'object') return server
  const next = JSON.parse(JSON.stringify(cfg))
  for (const field of ['headers', 'env']) {
    if (!next[field]) continue
    for (const [key, value] of Object.entries(next[field])) next[field][key] = redactValue(key, value)
  }
  if (typeof next.url === 'string') next.url = next.url.replace(PRIVATE_HOST, '<主机>')
  if (next.command) next.command = cleanCommand(next.command)
  if (!next.serverName) next.serverName = server.name          // 旧目录可能缺这个字段
  if (Array.isArray(next.args)) next.args = next.args.map(item => typeof item === 'string' ? item.replace(PRIVATE_HOST, '<主机>') : item)
  return portablePaths({ ...server, config: next })
}

/** 取 SKILL.md 的 front-matter。 */
function frontMatter(file) {
  const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---/.exec(text)
  if (!match) return {}
  const out = {}
  for (const line of match[1].split('\n')) {
    const hit = /^([a-zA-Z_-]+):\s*(.*)$/.exec(line)
    if (hit) out[hit[1]] = hit[2].trim().replace(/^['"]|['"]$/g, '')
  }
  return out
}

/* ── MCP 目录 ─────────────────────────────── */
let mcpCount = 0
if (existsSync(MCP_SRC)) {
  const source = JSON.parse(readFileSync(MCP_SRC, 'utf8'))   // 商店仓里的目录本身已是脱敏产物
  const servers = (source.servers || []).map(server => redactServer({
    name: server.name,
    ...(Array.isArray(server.surfaces) && server.surfaces.length
      ? { surfaces: server.surfaces.filter(item => item === 'tui' || item === 'web') }
      : {}),
    category: server.category || 'other',
    transport: server.transport || 'stdio',
    purpose: redactProse(server.purpose),
    deps: redactProse(server.deps),
    creds: redactProse(server.creds),
    note: redactProse(server.note),
    config: server.config || null,
  }))
  mcpCount = servers.length
  mkdirSync(OUT, { recursive: true })
  writeFileSync(path.join(OUT, 'mcp.json'), `${JSON.stringify({
    version: 1,
    generatedFrom: 'catalog/mcp.json（商店仓）',
    generatedAt: new Date().toISOString(),
    servers,
  }, null, 2)}\n`, 'utf8')
}

/* ── 技能目录 ─────────────────────────────── */
let skillCount = 0
if (existsSync(SKILLS_SRC)) {
  const skills = []
  for (const entry of readdirSync(SKILLS_SRC)) {
    if (entry.startsWith('.')) continue
    const dir = path.join(SKILLS_SRC, entry)
    try { if (!statSync(dir).isDirectory()) continue } catch { continue }
    const manifest = path.join(dir, 'SKILL.md')
    if (!existsSync(manifest)) continue
    const meta = frontMatter(manifest)
    const description = String(meta.description || '').replace(/\s+/g, ' ').slice(0, 220)
    // 目录里只放"名字 + 描述 + 子目录名"，不内嵌任何机器的绝对路径：
    // 内容由使用方配置的「技能源仓库」按需克隆。
    skills.push({
      name: meta.name || entry,
      ...(String(meta.surfaces || '').trim() ? { surfaces: String(meta.surfaces).split(/[\s,]+/).filter(item => item === 'tui' || item === 'web') } : {}),
      dir: entry,
      description,
    })
  }
  skills.sort((a, b) => a.name.localeCompare(b.name))
  skillCount = skills.length
  mkdirSync(OUT, { recursive: true })
  writeFileSync(path.join(OUT, 'skills.json'), `${JSON.stringify({
    version: 1,
    layout: '每个技能一个子目录，需含 SKILL.md；内容由技能源仓库提供',
    generatedFrom: 'skills/（商店仓）',
    generatedAt: new Date().toISOString(),
    skills,
  }, null, 2)}\n`, 'utf8')
}

/* ── 插件目录 ─────────────────────────────── */
// 与解甲自身功能重复的插件（自带 MCP/技能管理界面），不进商店
const PLUGIN_EXCLUDE = new Set(['dsh-plugin-mcp', 'dsh-plugin-repo'])

let pluginCount = 0
{
  const plugins = []
  const seen = new Set()
  for (const root of PLUGINS_SRC) {
    if (!existsSync(root)) continue
    for (const entry of readdirSync(root)) {
      const manifest = path.join(root, entry, 'package.json')
      if (!existsSync(manifest)) continue
      let meta = {}
      try { meta = JSON.parse(readFileSync(manifest, 'utf8')) } catch { continue }
      const name = meta.name || entry
      if (seen.has(name) || PLUGIN_EXCLUDE.has(name)) continue
      // 插件必须能被 dsh 当 cordis bundle 加载（有 dsh.bundle）；只有 bin/main 的是 MCP 服务，不是插件
      if (!meta?.dsh?.bundle) {
        console.warn(`  跳过 ${name}：没有 dsh.bundle（不是可加载插件）`)
        continue
      }
      seen.add(name)
      // rel：相对商店仓根的路径（换机器也能解析）；安装时从 git 克隆里取
      const rel = `plugins/${entry}`
      // surfaces：作用域由插件自己在 package.json 的 dshc.surfaces 里声明，
      // 没写就是两端都支持；写了就按它来（比如底栏插件=tui、浏览器半区插件=web）。
      const declared = meta?.dshc?.surfaces
      const surfaces = (Array.isArray(declared) ? declared : ['tui', 'web'])
        .map(item => String(item).trim())
        .filter(item => item === 'tui' || item === 'web')
      plugins.push({
        name,
        version: meta.version || '',
        description: String(meta.description || '').replace(/\s+/g, ' ').slice(0, 240),
        rel,
        surfaces: surfaces.length ? surfaces : ['tui', 'web'],
      })
    }
  }
  plugins.sort((a, b) => a.name.localeCompare(b.name))
  pluginCount = plugins.length
  mkdirSync(OUT, { recursive: true })
  writeFileSync(path.join(OUT, 'plugins.json'), `${JSON.stringify({
    version: 1,
    generatedFrom: 'plugins/（商店仓）',
    generatedAt: new Date().toISOString(),
    plugins,
  }, null, 2)}\n`, 'utf8')
}

console.log(`已生成 catalog/：mcp ${mcpCount} · skills ${skillCount} · plugins ${pluginCount}`)
