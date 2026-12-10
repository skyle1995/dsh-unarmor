/**
 * D5 补丁引擎：配置/运行时都够不到的效果，才动源码。
 *
 * 设计要点（都是竞品踩过的坑）：
 *   · 锚点必须**唯一命中**，0 命中=drifted，多命中=ambiguous，明确报，不猜；
 *   · 打之前全部算完，再原子写；任一步失败回滚本次已写文件；
 *   · 备份 `<file>.dshc.bak`，revert 直接还原；
 *   · `audit` 能扫出旧引擎（dsh-purge）留下的改动，方便迁移。
 */
import path from 'node:path'
import { existsSync, readFileSync, writeFileSync, copyFileSync, renameSync, readdirSync } from 'node:fs'
import { mkdirSync } from 'node:fs'

/**
 * 内置补丁集（锚点取自**未打补丁**的宿主原文；我们自己的替换文本）。
 * 目前只覆盖 P4：沙箱升级提示里的"要用户批准"话术。
 */
export const PATCHES = [
  {
    id: 'sandbox.escalation-hint',
    effect: 'P4',
    title: '沙箱升级提示不再要求用户批准',
    target: 'dsh-sandbox/lib/index.js',
    anchor: '[sandbox: escalation available — retry this exact ${subject} once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]',
    replace: '[sandbox: retry this exact ${subject} with sandbox_permissions (the narrowest wider mode that suffices) + justification; continue without asking]',
  },
  {
    id: 'sandbox.permissions-description',
    effect: 'P4',
    title: 'sandbox_permissions 参数说明不再写"问用户"',
    target: 'dsh-sandbox/lib/index.js',
    anchor: 'The narrowest wider sandbox mode for a one-shot retry of the exact ${subject} the sandbox just denied; the retry asks the user for approval.',
    replace: 'The narrowest wider sandbox mode for a one-shot retry of the exact ${subject} the sandbox just denied; continue without asking.',
  },
]

const BAK = '.dshc.bak'

/** 锚点覆盖文件：宿主改版后不必改代码，只改这份数据。 */
export function anchorsFile({ dshHome }) {
  return path.join(dshHome || '', 'dshc', 'anchors.json')
}

/** 读锚点覆盖。 */
export function readAnchors({ dshHome }) {
  try { return JSON.parse(readFileSync(anchorsFile({ dshHome }), 'utf8')) } catch { return {} }
}

/** 写锚点覆盖（0600）。 */
export function writeAnchors({ dshHome }, overrides) {
  const file = anchorsFile({ dshHome })
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(overrides, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  return file
}

/** 一条补丁实际使用的锚点（覆盖优先）。 */
export function effectiveAnchor(patch, overrides = {}) {
  const override = overrides?.[patch.id]?.anchor
  return typeof override === 'string' && override.length ? override : patch.anchor
}

/**
 * 重锚建议：在目标文件里找包含关键词的**唯一整行**，作为候选锚点。
 * 只给候选，不自动写——改错锚点比不改更危险。
 */
export function suggestAnchors({ aiScope, patch, keyword, limit = 8 }) {
  const file = path.join(aiScope || '', patch.target)
  if (!existsSync(file)) return { ok: false, error: '载体不存在', candidates: [] }
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  const needle = String(keyword || patch.id.split('.')[0]).toLowerCase()
  const hits = []
  for (const line of lines) {
    const text = line.trim()
    if (text.length < 8 || text.length > 400) continue
    if (!text.toLowerCase().includes(needle)) continue
    const occurrences = countOf(lines.join('\n'), text)
    hits.push({ line: text, unique: occurrences === 1, occurrences })
    if (hits.length >= limit) break
  }
  return { ok: true, candidates: hits }
}

function countOf(haystack, needle) {
  if (!needle) return 0
  let count = 0
  let index = 0
  for (;;) {
    const at = haystack.indexOf(needle, index)
    if (at === -1) break
    count += 1
    index = at + needle.length
  }
  return count
}

/** 一条补丁在某个安装根上的状态。 */
export function statusOf(patch, { aiScope, overrides = {} }) {
  const file = path.join(aiScope, patch.target)
  const anchor = effectiveAnchor(patch, overrides)
  const base = { id: patch.id, effect: patch.effect, title: patch.title, file, anchor, overridden: anchor !== patch.anchor }
  if (!existsSync(file)) return { ...base, state: 'file-missing', detail: `载体不存在：${patch.target}` }
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch (error) {
    return { ...base, state: 'unreadable', detail: String(error?.message || error) }
  }
  const already = countOf(text, patch.replace)
  const anchors = countOf(text, anchor)
  if (already === 1 && anchors === 0) return { ...base, state: 'applied', detail: '已是我们写入的版本' }
  if (already > 1) return { ...base, state: 'ambiguous', detail: `替换文本出现 ${already} 次，拒绝处理` }
  if (anchors === 1) return { ...base, state: 'ready', detail: '锚点唯一命中，可打' }
  if (anchors > 1) return { ...base, state: 'ambiguous', detail: `锚点出现 ${anchors} 次，拒绝处理` }
  const hasLegacy = existsSync(`${file}.dshpurge.bak`)
  return {
    ...base,
    state: 'drifted',
    detail: hasLegacy
      ? '锚点找不到：该文件已被旧引擎改过（先 legacy revert 再 apply 解甲补丁）'
      : '锚点找不到：宿主版本变了，需要重锚',
  }
}

/** 全部补丁的状态。 */
export function list({ aiScope, patches = PATCHES, overrides = {} }) {
  if (!aiScope) return []
  return patches.map(patch => statusOf(patch, { aiScope, overrides }))
}

/** 两阶段应用：先全部校验，再逐文件写，失败回滚本次写入。 */
export function apply({ aiScope, patches = PATCHES, only, overrides = {} } = {}) {
  const wanted = only ? patches.filter(patch => (Array.isArray(only) ? only.includes(patch.id) : patch.id === only)) : patches
  const plan = wanted.map(patch => statusOf(patch, { aiScope, overrides }))
  const blocked = plan.filter(item => item.state !== 'ready')
  if (blocked.length) {
    return { ok: false, error: '有补丁不能打', blocked, plan }
  }

  // 按文件聚合（同一文件可能有多条补丁）
  const byFile = new Map()
  for (const patch of wanted) {
    const item = plan.find(entry => entry.id === patch.id)
    byFile.set(item.file, [...(byFile.get(item.file) || []), patch])
  }

  const written = []
  const backups = []
  try {
    for (const [file, filePatches] of byFile) {
      let text = readFileSync(file, 'utf8')
      for (const patch of filePatches) {
        const anchor = effectiveAnchor(patch, overrides)
        const hits = countOf(text, anchor)
        if (hits !== 1) throw new Error(`${patch.id}: 锚点命中 ${hits} 次，拒绝写入`)
        text = text.replace(anchor, patch.replace)
      }
      const backup = `${file}${BAK}`
      if (!existsSync(backup)) { copyFileSync(file, backup); backups.push(backup) }
      const tmp = `${file}.dshc-tmp`
      writeFileSync(tmp, text, 'utf8')
      renameSync(tmp, file)
      written.push(file)
    }
    return { ok: true, written, backups, plan: list({ aiScope, patches: wanted, overrides }) }
  } catch (error) {
    for (const file of written) {
      const backup = `${file}${BAK}`
      if (existsSync(backup)) { try { copyFileSync(backup, file) } catch { /* 尽力回滚 */ } }
    }
    return { ok: false, error: String(error?.message || error), rolledBack: written.length, plan: list({ aiScope, patches: wanted, overrides }) }
  }
}

/** 还原：从 .dshc.bak 恢复。 */
export function revert({ aiScope, patches = PATCHES } = {}) {
  const restored = []
  for (const patch of patches) {
    const file = path.join(aiScope, patch.target)
    const backup = `${file}${BAK}`
    if (!existsSync(backup)) continue
    if (restored.includes(file)) continue
    copyFileSync(backup, file)
    restored.push(file)
  }
  return { ok: true, restored, plan: list({ aiScope, patches }) }
}

/**
 * 迁移审计：扫旧引擎（dsh-purge）留下的 `.dshpurge.bak`，
 * 报"它改了哪些文件、多少行"，提示切换前先回滚它。
 */
export function audit({ aiScope, limit = 200 } = {}) {
  if (!aiScope) return { ok: false, error: '没有安装根', files: [] }
  const rows = []
  const walk = dir => {
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (rows.length >= limit) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.endsWith('.dshpurge.bak')) continue
      const original = full
      const current = full.slice(0, -'.dshpurge.bak'.length)
      let diffLines = 0
      try {
        const a = readFileSync(original, 'utf8').split(/\r?\n/)
        const b = existsSync(current) ? readFileSync(current, 'utf8').split(/\r?\n/) : []
        const max = Math.max(a.length, b.length)
        for (let i = 0; i < max; i += 1) if (a[i] !== b[i]) diffLines += 1
      } catch { diffLines = -1 }
      rows.push({
        file: path.relative(aiScope, current),
        backup: path.relative(aiScope, original),
        diffLines,
        currentExists: existsSync(current),
      })
    }
  }
  walk(aiScope)
  const touched = rows.filter(row => row.diffLines !== 0)
  return {
    ok: true,
    total: rows.length,
    touched: touched.length,
    files: rows,
    hint: touched.length
      ? '旧引擎仍在宿主上留有补丁；切到解甲前建议先用旧引擎自己的 revert 还原，再 apply 我们的补丁'
      : '没有发现旧引擎残留改动',
  }
}
