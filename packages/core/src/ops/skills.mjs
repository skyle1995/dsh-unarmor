/**
 * 技能管理（D3）：技能是**共享资源**（$DSH_HOME/skills），不按 profile 复制。
 */
import path from 'node:path'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, cpSync, writeFileSync } from 'node:fs'

const SKILLS = 'skills'
const ARCHIVE = 'skills-archive'

export function skillsDir({ dshHome }) { return path.join(dshHome, SKILLS) }
export function archiveDir({ dshHome }) { return path.join(dshHome, ARCHIVE) }

/**
 * 读 SKILL.md 的 front-matter（name/description）。
 * 技能说明就在这个文件里，面板要显示它，否则用户只能看到名字。
 */
export function readManifest(dir) {
  for (const file of ['SKILL.md', 'skill.md', 'README.md']) {
    const full = path.join(dir, file)
    if (!existsSync(full)) continue
    try {
      const text = readFileSync(full, 'utf8').replace(/\r\n/g, '\n')
      const meta = {}
      const front = /^---\n([\s\S]*?)\n---/.exec(text)
      if (front) {
        for (const line of front[1].split('\n')) {
          const hit = /^([a-zA-Z_-]+):\s*(.*)$/.exec(line)
          if (hit) meta[hit[1]] = hit[2].trim().replace(/^['"]|['"]$/g, '')
        }
      }
      if (!meta.description) {
        // 没有 front-matter 时退化为第一个非空、非标题段落
        const body = front ? text.slice(front[0].length) : text
        const paragraph = body.split('\n').map(line => line.trim())
          .find(line => line && !line.startsWith('#') && !line.startsWith('---'))
        if (paragraph) meta.description = paragraph
      }
      // surfaces：技能自己声明适用哪些端（留空=两端都适用）
      const surfaces = String(meta.surfaces || '')
        .split(/[\s,]+/).map(item => item.trim()).filter(item => item === 'tui' || item === 'web')
      // 调用开关（dsh 的 SKILL.md front-matter）：
      //   disable-model-invocation: true → 模型不能自己调，只能人手动用
      //   user-invocable: false         → 人也不能调（只作背景资料）
      const truthy = value => String(value || '').trim().toLowerCase() === 'true'
      const falsy = value => String(value || '').trim().toLowerCase() === 'false'
      return {
        file,
        name: meta.name || '',
        description: String(meta.description || '').replace(/\s+/g, ' ').trim(),
        surfaces: [...new Set(surfaces)],
        modelInvocable: !truthy(meta['disable-model-invocation']),
        userInvocable: !falsy(meta['user-invocable']),
        hasFront: Boolean(front),
      }
    } catch { /* 读不到就跳过 */ }
  }
  return { file: '', name: '', description: '', surfaces: [], modelInvocable: true, userInvocable: true, hasFront: false }
}

/** 列技能：类型、链接目标、是否断链、说明。 */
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
    const manifest = broken ? { file: '', description: '', modelInvocable: true, userInvocable: true } : readManifest(full)
    return {
      name,
      kind,
      target,
      broken,
      description: manifest.description,
      manifest: manifest.file,
      modelInvocable: manifest.modelInvocable !== false,
      userInvocable: manifest.userInvocable !== false,
    }
  })
}

/** 找到技能的实际目录（链接则解析到源目录）。 */
function resolveDir({ dshHome }, name) {
  const active = path.join(skillsDir({ dshHome }), String(name || ''))
  const archived = path.join(archiveDir({ dshHome }), String(name || ''))
  const base = existsSync(active) ? active : existsSync(archived) ? archived : ''
  if (!base) return { base: '', dir: '', archived: false }
  let dir = base
  try {
    if (lstatSync(base).isSymbolicLink()) dir = realpathSync(base)
  } catch { /* 断链就保持原路径 */ }
  return { base, dir, archived: !existsSync(active) }
}

/**
 * 改技能的调用开关。
 * disable-model-invocation: true → 模型不能自己调（面板上叫「仅手动」）
 * user-invocable: false         → 人也不能调
 * 直接改 SKILL.md 的 front-matter：写前备份、写后回读校验，失败回滚。
 * @param {{ dshHome?: string }} ctx
 * @param {{ name: string, modelInvocable?: boolean, userInvocable?: boolean }} args
 */
export function setInvocation({ dshHome } = {}, { name, modelInvocable, userInvocable } = {}) {
  const { base, dir } = resolveDir({ dshHome }, name)
  if (!base) return { ok: false, error: `没有这个技能：${name || '(空)'}` }
  const file = ['SKILL.md', 'skill.md'].map(item => path.join(dir, item)).find(item => existsSync(item))
  if (!file) return { ok: false, error: '该技能没有 SKILL.md，改不了调用开关' }
  let text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const original = text
  const setKey = (body, key, value) => {
    const line = `${key}: ${value}`
    const pattern = new RegExp(`^${key}:[^\n]*$`, 'm')
    if (pattern.test(body)) return body.replace(pattern, line)
    return `${body.replace(/\s*$/, '')}\n${line}\n`
  }
  let front = ''
  let rest = text
  const hit = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  if (hit) { front = hit[1]; rest = text.slice(hit[0].length) }
  if (modelInvocable !== undefined) front = setKey(front, 'disable-model-invocation', String(!modelInvocable))
  if (userInvocable !== undefined) front = setKey(front, 'user-invocable', String(userInvocable))
  const next = `---\n${front.replace(/^\n+/, '').replace(/\s*$/, '')}\n---\n${rest.replace(/^\n+/, '')}`
  if (next === original) return { ok: true, name, file, unchanged: true, ...readManifest(dir) }
  const backup = `${file}.bak-dshc`
  try {
    writeFileSync(backup, original, 'utf8')
    writeFileSync(file, next, 'utf8')
  } catch (error) {
    return { ok: false, error: `写不进 ${file}：${String(error?.message || error)}` }
  }
  const after = readManifest(dir)
  const wanted = modelInvocable !== undefined ? after.modelInvocable === Boolean(modelInvocable) : true
  if (!wanted) {
    try { writeFileSync(file, original, 'utf8') } catch { /* 回滚失败就把现场留在错误里 */ }
    return { ok: false, error: '写后回读不一致（调用开关没生效），已回滚', backup }
  }
  return {
    ok: true, name, file, backup,
    modelInvocable: after.modelInvocable,
    userInvocable: after.userInvocable,
  }
}

/** 读技能正文（SKILL.md），供面板编辑。 */
export function read({ dshHome }, { name } = {}) {
  if (!name) return { ok: false, error: '缺少技能名' }
  const { base, dir, archived } = resolveDir({ dshHome }, name)
  if (!base) return { ok: false, error: `技能不存在: ${name}` }
  const file = ['SKILL.md', 'skill.md'].map(item => path.join(dir, item)).find(item => existsSync(item))
  if (!file) return { ok: false, base, dir, archived, error: '该技能没有 SKILL.md' }
  return {
    ok: true,
    name,
    archived,
    file,
    writable: existsSync(path.dirname(file)),
    content: readFileSync(file, 'utf8'),
  }
}

/** 写技能正文（带 .bak-dshc 备份；软链会写到源目录）。 */
export function write({ dshHome }, { name, content } = {}) {
  if (!name) return { ok: false, error: '缺少技能名' }
  if (typeof content !== 'string') return { ok: false, error: '缺少 content' }
  const current = read({ dshHome }, { name })
  if (!current.ok) return current
  const backup = `${current.file}.bak-dshc-${Date.now()}`
  try {
    copyFileSync(current.file, backup)
    writeFileSync(current.file, content, 'utf8')
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 200) }
  }
  const manifest = readManifest(path.dirname(current.file))
  return { ok: true, name, file: current.file, backup, description: manifest.description }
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

/**
 * 统一列表：启用中的技能 + 已停用（归档）的技能，一条一条带 enabled 标记。
 * 面板只用一个表格，每行 停用/启用 + 删除，和 MCP 页一致。
 */
export function listAll({ dshHome }) {
  const active = list({ dshHome }).map(row => ({ ...row, enabled: true }))
  const archived = listArchive({ dshHome }).map(row => ({
    name: row.name,
    kind: 'archived',
    target: '',
    broken: false,
    manifest: row.description ? 'SKILL.md' : '',
    description: row.description || '',
    enabled: false,
    modelInvocable: row.manifest?.modelInvocable !== false,
    userInvocable: row.manifest?.userInvocable !== false,
    archivedAt: row.at || 0,
  }))
  const activeNames = new Set(active.map(row => row.name))
  // 关键：合并后按名称排序，停用/启用不会让行跳位置
  return [...active, ...archived.filter(row => !activeNames.has(row.name))]
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** 归档列表（带说明，面板要显示"这是什么技能"）。 */
export function listArchive({ dshHome }) {
  const dir = archiveDir({ dshHome })
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => !name.startsWith('.'))
    .map(name => {
      const full = path.join(dir, name)
      let at = 0
      try { at = lstatSync(full).mtimeMs } catch { /* 忽略 */ }
      const manifest = readManifest(full)
      return { name, at, description: manifest.description, manifest }
    })
    .sort((a, b) => b.at - a.at)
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
