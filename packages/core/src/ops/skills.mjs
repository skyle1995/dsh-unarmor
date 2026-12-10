/**
 * 技能管理（D3）：技能是**共享资源**（$DSH_HOME/skills），不按 profile 复制。
 */
import path from 'node:path'
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, cpSync, statSync } from 'node:fs'

const SKILLS = 'skills'
const ARCHIVE = 'skills-archive'

export function skillsDir({ dshHome }) { return path.join(dshHome, SKILLS) }
export function archiveDir({ dshHome }) { return path.join(dshHome, ARCHIVE) }

/** 列技能：类型、链接目标、是否断链。 */
export function list({ dshHome }) {
  const dir = skillsDir({ dshHome })
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(name => !name.startsWith('.')).sort().map(name => {
    const full = path.join(dir, name)
    let kind = 'dir'
    let target = ''
    let broken = false
    try {
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) {
        kind = 'link'
        target = readlinkSync(full)
        const resolved = path.isAbsolute(target) ? target : path.resolve(dir, target)
        broken = !existsSync(resolved)
      }
    } catch { broken = true }
    return { name, kind, target, broken }
  })
}

/** 安装：从本地目录/文件链接或复制到共享技能目录。 */
export function install({ dshHome }, { path: source, name, copy = false } = {}) {
  if (!source || !existsSync(source)) return { ok: false, error: `源不存在: ${source}` }
  const target = String(name || path.basename(source))
  const dir = skillsDir({ dshHome })
  mkdirSync(dir, { recursive: true })
  const dest = path.join(dir, target)
  if (existsSync(dest)) return { ok: false, error: `已存在同名技能: ${target}` }
  if (copy) cpSync(source, dest, { recursive: true })
  else symlinkSync(path.resolve(source), dest)
  return { ok: true, name: target, dest, mode: copy ? 'copy' : 'link' }
}

/** 归档（停用但不删）：移到 $DSH_HOME/skills-archive。 */
export function archive({ dshHome }, { name } = {}) {
  const from = path.join(skillsDir({ dshHome }), String(name || ''))
  if (!name || !existsSync(from)) return { ok: false, error: `技能不存在: ${name}` }
  const to = path.join(archiveDir({ dshHome }), name)
  mkdirSync(path.dirname(to), { recursive: true })
  renameSync(from, to)
  return { ok: true, name, dest: to }
}

/** 从归档恢复。 */
export function restore({ dshHome }, { name } = {}) {
  const from = path.join(archiveDir({ dshHome }), String(name || ''))
  if (!name || !existsSync(from)) return { ok: false, error: `归档里没有: ${name}` }
  const to = path.join(skillsDir({ dshHome }), name)
  if (existsSync(to)) return { ok: false, error: `已存在同名技能: ${name}` }
  mkdirSync(path.dirname(to), { recursive: true })
  renameSync(from, to)
  return { ok: true, name, dest: to }
}

/** 删除（先归档再删，双保险由调用方决定）。 */
export function remove({ dshHome }, { name, hard = false } = {}) {
  if (!name) return { ok: false, error: '缺少技能名' }
  if (!hard) return archive({ dshHome }, { name })
  const from = path.join(skillsDir({ dshHome }), name)
  const fromArchive = path.join(archiveDir({ dshHome }), name)
  const target = existsSync(from) ? from : existsSync(fromArchive) ? fromArchive : ''
  if (!target) return { ok: false, error: `技能不存在: ${name}` }
  rmSync(target, { recursive: true, force: true })
  return { ok: true, name, removed: target }
}

/** 归档列表。 */
export function listArchive({ dshHome }) {
  const dir = archiveDir({ dshHome })
  if (!existsSync(dir)) return []
  return readdirSync(dir).map(name => ({ name, at: statSync(path.join(dir, name)).mtimeMs })).sort((a, b) => b.at - a.at)
}

/** 体检：断链、空目录。 */
export function doctor({ dshHome }) {
  const rows = list({ dshHome })
  return {
    total: rows.length,
    broken: rows.filter(row => row.broken),
    links: rows.filter(row => row.kind === 'link').length,
    dirs: rows.filter(row => row.kind === 'dir').length,
  }
}
