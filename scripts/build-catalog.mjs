#!/usr/bin/env node
/**
 * 生成 catalog/mcp.json 与 catalog/skills.json。
 *
 * 来源可配置（默认读老仓库，允许以后换成任意目录）：
 *   DSHC_MCP_CATALOG_SRC   MCP 目录源（老的 mcp/index.json）
 *   DSHC_SKILLS_CATALOG_SRC 技能目录源（含 <skill>/SKILL.md 的目录）
 */
import path from 'node:path'
import os from 'node:os'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'

const REPO = path.resolve(import.meta.dirname, '..')
const MCP_SRC = process.env.DSHC_MCP_CATALOG_SRC || '/mnt/d/Projects/Nodejs/dsh-controller-tui/mcp/index.json'
const SKILLS_SRC = process.env.DSHC_SKILLS_CATALOG_SRC || '/mnt/d/Projects/Nodejs/dsh-controller-tui/skills'
const OUT = path.join(REPO, 'catalog')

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
  const source = JSON.parse(readFileSync(MCP_SRC, 'utf8'))
  const servers = (source.servers || []).map(server => ({
    name: server.name,
    category: server.category || 'other',
    transport: server.transport || 'stdio',
    purpose: server.purpose || '',
    deps: server.deps || '',
    creds: server.creds || '',
    note: server.note || '',
    config: server.config || null,
  }))
  mcpCount = servers.length
  mkdirSync(OUT, { recursive: true })
  writeFileSync(path.join(OUT, 'mcp.json'), `${JSON.stringify({
    version: 1,
    generatedFrom: MCP_SRC,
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
    skills.push({
      name: meta.name || entry,
      dir: entry,
      path: dir,
      description,
      linked: Boolean(meta.linked),
    })
  }
  skills.sort((a, b) => a.name.localeCompare(b.name))
  skillCount = skills.length
  mkdirSync(OUT, { recursive: true })
  writeFileSync(path.join(OUT, 'skills.json'), `${JSON.stringify({
    version: 1,
    generatedFrom: SKILLS_SRC,
    generatedAt: new Date().toISOString(),
    skills,
  }, null, 2)}\n`, 'utf8')
}

console.log(`已生成 catalog/mcp.json（${mcpCount} 条）与 catalog/skills.json（${skillCount} 条）`)
