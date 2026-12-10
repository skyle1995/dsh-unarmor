/**
 * 仓库（目录）：MCP 目录与技能目录，支持一键安装。
 *
 * 目录文件由 scripts/build-catalog.mjs 生成，放在仓库 catalog/ 下；
 * 可用 DSHC_CATALOG_DIR 指向别处（例如从远端同步下来的目录）。
 */
import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import * as mcpOps from './mcp.mjs'
import * as skillsOps from './skills.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..')

export function catalogDir() {
  return process.env.DSHC_CATALOG_DIR || path.join(REPO_ROOT, 'catalog')
}

function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

/** MCP 目录 + 已装状态。 */
export function listMcp({ dshHome, profile }) {
  const file = path.join(catalogDir(), 'mcp.json')
  const data = readJsonFile(file)
  if (!data) return { ok: false, error: `目录文件不存在或损坏：${file}`, file, total: 0, entries: [] }
  const installed = new Set(mcpOps.readConfig({ dshHome, profile }).servers.map(server => server.serverName))
  const entries = (data.servers || []).map(server => ({
    name: server.name,
    category: server.category || 'other',
    transport: server.transport || 'stdio',
    purpose: server.purpose || '',
    deps: server.deps || '',
    creds: server.creds || '',
    installable: Boolean(server.config),
    installed: installed.has(server.name),
  }))
  const categories = [...new Set(entries.map(entry => entry.category))].sort()
  return { ok: true, file, total: entries.length, installed: entries.filter(entry => entry.installed).length, categories, entries }
}

/** 从目录安装一个 MCP（用目录里的 config 模板）。 */
export function installMcp({ dshHome, profile }, { name, force = false } = {}) {
  const data = readJsonFile(path.join(catalogDir(), 'mcp.json'))
  if (!data) return { ok: false, error: '目录文件不可用' }
  const entry = (data.servers || []).find(server => server.name === name)
  if (!entry) return { ok: false, error: `目录里没有 ${name}` }
  if (!entry.config) return { ok: false, error: `${name} 没有可安装的 config 模板（需要手工配置凭据）` }
  const exists = mcpOps.readConfig({ dshHome, profile }).servers.some(server => server.serverName === entry.config.serverName)
  if (exists && !force) return { ok: false, error: `${entry.config.serverName} 已存在（force=true 可覆盖）` }
  return mcpOps.add({ dshHome, profile }, { server: entry.config })
}

/** 技能目录 + 已装状态。 */
export function listSkills({ dshHome }) {
  const file = path.join(catalogDir(), 'skills.json')
  const data = readJsonFile(file)
  if (!data) return { ok: false, error: `目录文件不存在或损坏：${file}`, file, total: 0, entries: [] }
  const have = new Set(skillsOps.list({ dshHome }).map(skill => skill.name))
  const entries = (data.skills || []).map(skill => ({
    name: skill.name,
    dir: skill.dir,
    description: skill.description || '',
    source: skill.path,
    sourceExists: existsSync(skill.path),
    installed: have.has(skill.name),
  }))
  return {
    ok: true,
    file,
    total: entries.length,
    installed: entries.filter(entry => entry.installed).length,
    entries,
  }
}

/** 从目录安装一个技能（默认软链到共享技能目录）。 */
export function installSkill({ dshHome }, { name, copy = false } = {}) {
  const data = readJsonFile(path.join(catalogDir(), 'skills.json'))
  if (!data) return { ok: false, error: '目录文件不可用' }
  const entry = (data.skills || []).find(skill => skill.name === name || skill.dir === name)
  if (!entry) return { ok: false, error: `目录里没有 ${name}` }
  if (!existsSync(entry.path)) return { ok: false, error: `源目录不存在：${entry.path}（目录可能来自另一台机器，需先同步）` }
  return skillsOps.install({ dshHome }, { path: entry.path, name: entry.dir || entry.name, copy })
}
