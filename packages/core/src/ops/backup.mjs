/**
 * 备份与恢复：把「解甲自身的状态文件」做成可回滚的快照。
 *
 * 只收文本配置（JSON/YAML），不收 node_modules 与技能内容——体积小、可读、可 diff。
 * 覆盖：profile 的 cordis.patch.yml / mcp-servers.json / package.json、
 *       全局 mcp-secrets.json、dshc/posture.json、dshc/catalog-sources.json、dshc/anchors.json。
 */
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'

const KEEP_LAST = 20

export function backupDir({ dshHome }) {
  return path.join(dshHome, 'dshc-backups')
}

/** 快照里包含哪些文件（相对 $DSH_HOME）。 */
function collectTargets({ dshHome, profile }) {
  const files = [
    path.join('profiles', profile, 'cordis.patch.yml'),
    path.join('profiles', profile, 'mcp-servers.json'),
    path.join('profiles', profile, 'package.json'),
    'mcp-secrets.json',
    path.join('dshc', 'posture.json'),
    path.join('dshc', 'catalog-sources.json'),
    path.join('dshc', 'anchors.json'),
  ]
  return files.map(rel => ({ rel, abs: path.join(dshHome, rel) })).filter(item => existsSync(item.abs))
}

/** 立即备份。 */
export function create({ dshHome, profile }, { reason = '' } = {}) {
  const targets = collectTargets({ dshHome, profile })
  if (!targets.length) return { ok: false, error: '没有可备份的文件' }
  const dir = backupDir({ dshHome })
  mkdirSync(dir, { recursive: true })
  const at = new Date()
  const id = at.toISOString().replace(/[:.]/g, '-')
  const snapshot = {
    version: 1,
    id,
    at: at.toISOString(),
    reason: String(reason || '').slice(0, 200),
    profile,
    files: Object.fromEntries(targets.map(item => [item.rel, readFileSync(item.abs, 'utf8')])),
  }
  const file = path.join(dir, `${id}.json`)
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  prune({ dshHome })
  return { ok: true, id, file, reason: snapshot.reason, files: targets.map(item => item.rel), size: statSync(file).size }
}

/** 只保留最近 N 份。 */
function prune({ dshHome }) {
  const dir = backupDir({ dshHome })
  if (!existsSync(dir)) return []
  const names = readdirSync(dir).filter(name => name.endsWith('.json')).sort()
  const removed = []
  for (const name of names.slice(0, Math.max(0, names.length - KEEP_LAST))) {
    try { rmSync(path.join(dir, name)); removed.push(name) } catch { /* 忽略 */ }
  }
  return removed
}

/** 备份清单（新的在前）。 */
export function list({ dshHome } = {}) {
  const dir = backupDir({ dshHome })
  if (!existsSync(dir)) return { dir, total: 0, backups: [] }
  const backups = readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .map(name => {
      const file = path.join(dir, name)
      let meta = {}
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'))
        meta = { id: parsed.id, at: parsed.at, reason: parsed.reason, profile: parsed.profile, files: Object.keys(parsed.files || {}) }
      } catch { meta = { id: name.replace(/\.json$/, ''), at: '', reason: '（文件损坏）', files: [] } }
      return { ...meta, file, size: statSync(file).size }
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { dir, total: backups.length, backups }
}

/** 恢复：只覆盖快照里有的文件（先给当前状态再备份一次，防手滑）。 */
export function restore({ dshHome, profile }, { id } = {}) {
  if (!id) return { ok: false, error: '缺备份 id' }
  const file = path.join(backupDir({ dshHome }), `${id}.json`)
  if (!existsSync(file)) return { ok: false, error: `没有这份备份：${id}` }
  const snapshot = JSON.parse(readFileSync(file, 'utf8'))

  const safety = create({ dshHome, profile }, { reason: `恢复前的自动备份（来自 ${id}）` })
  const restored = []
  for (const [rel, content] of Object.entries(snapshot.files || {})) {
    const abs = path.join(dshHome, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
    restored.push(rel)
  }
  return { ok: true, id, restored, safetyBackup: safety.ok ? safety.id : '' }
}

/** 删除一份备份。 */
export function remove({ dshHome }, { id } = {}) {
  if (!id) return { ok: false, error: '缺备份 id' }
  const file = path.join(backupDir({ dshHome }), `${id}.json`)
  if (!existsSync(file)) return { ok: false, error: `没有这份备份：${id}` }
  rmSync(file)
  return { ok: true, id }
}
