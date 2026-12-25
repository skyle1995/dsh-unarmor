/**
 * posture：把「我想要的解甲姿态」翻译成 profile 的配置覆盖，并可回滚。
 *
 * 关键约束（实测得出）：dsh 的 patch 行覆盖是**整段替换** config，
 * 所以写入时必须把该行现有的 config 原样带上，只改目标键。
 */
import path from 'node:path'
import os from 'node:os'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, renameSync, readdirSync, unlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { extractBlocks, setConfigKeys, setRowDisabled, configValues, renderValue } from './blocks.mjs'
import { validateKeys } from './schema.mjs'

export const MANAGED_START = '# >>> dshc managed (posture) — 由 dshc 生成，勿手改'
export const MANAGED_END = '# <<< dshc managed'

/** 默认姿态：不做任何改动（等价"官方默认"）。 */
export function defaultPosture() {
  return {
    approval: 'ask',
    sandbox: 'workspace-write',
    prompt: { includeHarnessIdentity: true, personaPrefix: '', includeRuntimeContext: true },
    limits: { subagentMaxDepth: null, subagentMaxActive: null },
    disableRows: [],
  }
}

/** 姿态文件位置。 */
export function postureFile({ dshHome }) {
  return path.join(dshHome, 'dshc', 'posture.json')
}

/** 读姿态；不存在则返回默认。 */
export function readPosture({ dshHome }) {
  const file = postureFile({ dshHome })
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const base = defaultPosture()
    return { ...base, ...parsed, prompt: { ...base.prompt, ...(parsed.prompt || {}) }, limits: { ...base.limits, ...(parsed.limits || {}) } }
  } catch {
    return defaultPosture()
  }
}

/** 写姿态文件（0600）。 */
export function writePosture({ dshHome }, posture) {
  const file = postureFile({ dshHome })
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(posture, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  return file
}

/** 读一层 patch 的行。 */
function layerLines(file) {
  try { return readFileSync(file, 'utf8').split(/\r?\n/) } catch { return null }
}

/** 收集层文件：base → bundle → profile（后者生效）。 */
export function layerFiles({ aiScope, dshHome, profile }) {
  const out = []
  if (aiScope) out.push({ label: 'base', file: path.join(aiScope, 'dsh-base', 'cordis.patch.yml') })
  if (aiScope) out.push({ label: 'tui', file: path.join(aiScope, 'dsh-tui', 'cordis.patch.yml') })
  if (dshHome && profile) {
    out.push({ label: 'bundle', file: path.join(dshHome, 'profiles', profile, 'node_modules', '@deepseek-harness-tui', 'dsh-tui', 'cordis.patch.yml') })
    out.push({ label: 'profile', file: path.join(dshHome, 'profiles', profile, 'cordis.patch.yml') })
  }
  return out
}

/**
 * 每个行 id 的**生效行块**（最后定义它的那一层），返回 {id: {lines, source}}。
 * includeManaged=false 时先剥掉 profile 里的托管段：写计划要基于宿主原配置，
 * 不能基于上一次自己写的产物（否则 wrapper 会一层层叠加）。
 */
export function effectiveBlocks({ aiScope, dshHome, profile, includeManaged = true }) {
  const merged = new Map()
  for (const layer of layerFiles({ aiScope, dshHome, profile })) {
    if (!existsSync(layer.file)) continue
    let lines = layerLines(layer.file)
    if (!lines) continue
    if (!includeManaged && layer.label === 'profile') {
      lines = stripManagedSection(lines.join('\n')).split(/\r?\n/)
    }
    const blocks = extractBlocks(lines.join('\n'))
    for (const [id, block] of blocks) {
      const slice = lines.slice(block.start, block.end).join('\n').replace(/\s+$/, '')
      merged.set(id, { id, text: slice, source: layer.label, file: layer.file })
    }
  }
  return merged
}

/** 姿态 → 目标行与键值。 */
function targetsOf(posture) {
  return [
    { row: 'approval', keys: { policy: posture.approval } },
    {
      row: 'sandbox-policy',
      keys: { mode: posture.sandbox },
    },
    {
      row: 'system-prompt',
      keys: {
        includeHarnessIdentity: posture.prompt.includeHarnessIdentity,
        personaPrefix: posture.prompt.personaPrefix,
        includeRuntimeContext: posture.prompt.includeRuntimeContext,
      },
    },
  ]
}

/** 只把"明确设置了"的限制项变成目标（null 表示不写）。 */
function limitTargets(posture) {
  const out = []
  const keys = {}
  if (posture.limits?.subagentMaxDepth != null) keys.maxDepth = posture.limits.subagentMaxDepth
  if (posture.limits?.subagentMaxActive != null) keys.maxActiveSubagents = posture.limits.subagentMaxActive
  if (Object.keys(keys).length) out.push({ row: 'subagent', keys })
  return out
}

/** 把一段行块文本当作独立文件处理。 */
function asLines(text) {
  return String(text).split(/\r?\n/)
}

/**
 * 生成计划（不写盘）。
 * @returns {{ rows: Array, warnings: string[], file: string }}
 */
export function planPosture({ posture, aiScope, dshHome, profile, schema = null }) {
  const effective = effectiveBlocks({ aiScope, dshHome, profile, includeManaged: false })
  const rows = []
  const warnings = []

  for (const target of [...targetsOf(posture), ...limitTargets(posture)]) {
    const block = effective.get(target.row)
    if (!block) { warnings.push(`宿主配置里没有 ${target.row} 行，跳过`); continue }

    // 有 schema 就按宿主真实可写键校验，避免"写了宿主不认识的键、静默不生效"
    if (schema) {
      const check = validateKeys(schema, target.row, target.keys)
      if (!check.ok) {
        warnings.push(`跳过 ${target.row}：${check.unknown.length ? `宿主不认 ${check.unknown.join(',')}` : ''}${check.invalid.length ? `取值非法 ${check.invalid.map(item => `${item.key}=${item.value}（可选 ${item.allowed.join('|')}）`).join('; ')}` : ''}`)
        continue
      }
    }

    const beforeValues = configValues(asLines(block.text), extractBlocks(block.text).get(target.row))
    const beforeExpr = beforeValues.__expr || ''
    const before = beforeValues
    let lines = asLines(block.text)
    lines = setConfigKeys(lines, extractBlocks(lines.join('\n')).get(target.row), target.keys)
    const after = configValues(lines, extractBlocks(lines.join('\n')).get(target.row))

    const changes = Object.entries(target.keys)
      .filter(([key, value]) => String(before[key] ?? '') !== String(renderValue(value)).replace(/^'|'$/g, ''))
      .map(([key, value]) => ({ key, from: before[key] ?? (beforeExpr || '(缺省)'), to: value }))

    rows.push({ row: target.row, source: block.source, changes, before, after, text: lines.join('\n') })
  }

  for (const row of posture.disableRows || []) {
    const block = effective.get(row)
    if (!block) { warnings.push(`宿主配置里没有 ${row} 行，跳过`); continue }
    const lines = setRowDisabled(asLines(block.text), extractBlocks(block.text).get(row), true)
    rows.push({ row, source: block.source, changes: [{ key: 'disabled', from: '(未设置)', to: true }], text: lines.join('\n') })
  }

  return { rows, warnings, file: path.join(dshHome, 'profiles', profile, 'cordis.patch.yml') }
}

/** 去掉整段公共缩进（行首缩进对齐到 0）。 */
export function dedentText(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  let min = Infinity
  for (const line of lines) {
    if (!line.trim()) continue
    min = Math.min(min, line.length - line.trimStart().length)
  }
  if (!Number.isFinite(min) || min === 0) return lines.join('\n')
  return lines.map(line => (line.trim() === '' ? '' : line.slice(min))).join('\n')
}

/**
 * 托管段自检：托管段是顶层 YAML 数组，每个行必须顶格。
 * 行如果从 `- insert:` 列表里取出（缩进 4），不顶格就会被上一个
 * `config: !!js >-` 块标量吞掉 —— 正是 DSH 启动 SyntaxError 的根因。
 */
export function validateManagedSection(text) {
  const problems = []
  const lines = String(text ?? '').split(/\r?\n/)
  let scalarIndent = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '') continue
    const indent = line.length - line.trimStart().length
    if (scalarIndent >= 0) {
      if (indent > scalarIndent) continue
      scalarIndent = -1
    }
    if (/^-\s+id:/.test(line)) continue
    if (/^\s*-\s+id:/.test(line)) {
      problems.push(`第 ${i + 1} 行未顶格（缩进 ${indent}）`)
      continue
    }
    const header = /^(\s*)config:\s*!!js\s*(?:>|\|)[-+]?\s*$/.exec(line)
    if (header) scalarIndent = header[1].length
  }
  return problems
}

/** 渲染托管段（含标记）。行块统一顶格，并做一次结构自检。 */
export function renderManagedSection(plan) {
  const out = [MANAGED_START]
  for (const row of plan.rows) {
    out.push(dedentText(String(row.text ?? '').replace(/\s+$/, '')))
  }
  out.push(MANAGED_END, '')
  const text = out.join('\n')
  const problems = validateManagedSection(text)
  if (problems.length) throw new Error(`托管段自检失败：${problems.join('；')}`)
  return text
}

/** 去掉已有托管段。 */
export function stripManagedSection(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const out = []
  let inside = false
  for (const line of lines) {
    if (line.trim() === MANAGED_START) { inside = true; continue }
    if (line.trim() === MANAGED_END) { inside = false; continue }
    if (!inside) out.push(line)
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop()
  return out.join('\n')
}

/** 原子写（同目录临时文件 + rename）。 */
function atomicWrite(file, content) {
  const tmp = `${file}.dshc-tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
}

/**
 * 应用计划：写 profile 的 cordis.patch.yml（托管段替换）。
 * @returns {{ file:string, backup:string, written:number }}
 */
export function applyPlan(plan) {
  const file = plan.file
  mkdirSync(path.dirname(file), { recursive: true })
  const original = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const backup = existsSync(file) ? `${file}.bak-dshc-${Date.now()}` : ''
  if (backup) copyFileSync(file, backup)

  const base = stripManagedSection(original)
  const next = `${base ? `${base}\n\n` : ''}${renderManagedSection(plan)}`
  atomicWrite(file, next)
  const pruned = pruneBackups(file, 3)
  return { file, backup, written: plan.rows.length, pruned }
}

/** 只保留最近 keep 份 `<file>.bak-dshc-*`，避免每次 apply 都留一个。 */
export function pruneBackups(file, keep = 3) {
  const dir = path.dirname(file)
  const prefix = `${path.basename(file)}.bak-dshc-`
  let names = []
  try { names = readdirSync(dir).filter(name => name.startsWith(prefix)) } catch { return [] }
  names.sort()                                  // 文件名带时间戳，字典序即时间序
  const drop = names.slice(0, Math.max(0, names.length - keep))
  const removed = []
  for (const name of drop) {
    try { unlinkSync(path.join(dir, name)); removed.push(name) } catch { /* 忽略 */ }
  }
  return removed
}

/** 回滚：只删托管段，保留用户自己写的行。 */
export function revertPlan({ dshHome, profile }) {
  const file = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  if (!existsSync(file)) return { file, backup: '', removed: false }
  const original = readFileSync(file, 'utf8')
  if (!original.includes(MANAGED_START)) return { file, backup: '', removed: false }
  const backup = `${file}.bak-dshc-${Date.now()}`
  copyFileSync(file, backup)
  const stripped = stripManagedSection(original)
  atomicWrite(file, stripped ? `${stripped}\n` : '')
  return { file, backup, removed: true }
}

/**
 * 复核：跑 `dsh --profile <p> --dump-config`，检查关键值是否已生效。
 * @returns {{ ok:boolean, checks:Array<{row:string,key:string,expect:string,actual:string,ok:boolean}>, error?:string }}
 */
export function verifyPosture({ posture, dshHome, profile, timeout = 90000 }) {
  let dump = ''
  try {
    dump = execFileSync(process.env.DSHC_DSH_BIN || 'dsh', ['--profile', profile, '--dump-config'], {
      env: { ...process.env, DSH_HOME: dshHome },
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    return { ok: false, checks: [], error: `dump-config 失败: ${String(error?.message || error).slice(0, 200)}` }
  }

  const lines = dump.split(/\r?\n/)
  const blocks = extractBlocks(dump)
  const checks = []
  for (const target of targetsOf(posture)) {
    const block = blocks.get(target.row)
    if (!block) { checks.push({ row: target.row, key: '-', expect: '行存在', actual: '行缺失', ok: false }); continue }
    const values = configValues(lines, block)
    if (values.__expr) {
      // 整段表达式：只能核对"覆盖项是否写在表达式里"，值本身由 JS 求值
      const blockText = lines.slice(block.start, block.end).join('\n')
      for (const [key, value] of Object.entries(target.keys)) {
        const literal = `"${key}": ${JSON.stringify(value).replace(/^"|"$/g, '')}`
        const alt = `${JSON.stringify(key)}: ${typeof value === 'boolean' || typeof value === 'number' ? String(value) : JSON.stringify(String(value))}`
        const ok = blockText.includes(alt) || blockText.includes(`"${key}": ${String(value)}`)
        checks.push({ row: target.row, key, expect: String(value), actual: ok ? `表达式内覆盖（${literal}）` : '表达式内未见覆盖', ok })
      }
      continue
    }
    for (const [key, value] of Object.entries(target.keys)) {
      const actual = String(values[key] ?? '').split('\n')[0].trim()
      const expect = String(renderValue(value)).replace(/^'|'$/g, '')
      // !!js 表达式无法静态求值，只要求"键在且不是明显相反值"；期望为空串时键在即可
      // （原写法 actual.length > 0 && (… || expect === '') 在期望为空、实际也为空时会误判不通过）
      const ok = expect === '' || (actual.length > 0 && (actual === expect || actual.startsWith('!!js')))
      checks.push({ row: target.row, key, expect, actual, ok })
    }
  }
  return { ok: checks.every(check => check.ok), checks }
}

/** 从生效配置里读回当前姿态（用于 show）。 */
/**
 * 从 `!!js` 表达式文本里捞字面量键值。
 * 为什么需要：dshc 自己就把 system-prompt 的 config 写成整段表达式
 * （`config: !!js >- (() => { … return Object.assign({}, __dshcBase, { "includeHarnessIdentity": false, … }) })()`），
 * 静态按 YAML 解析拿不到键，页面上"实际生效"那行就一直空着。
 * 取**最后一次出现**：表达式末尾 Object.assign 里那一份才是最终覆盖值。
 */
export function literalFromExpression(text, key) {
  const source = String(text || '')
  const pattern = new RegExp(`["']?${key}["']?\\s*:\\s*("[^"]*"|'[^']*'|true|false|null|-?\\d+(?:\\.\\d+)?)`, 'g')
  let hit = null
  let match
  while ((match = pattern.exec(source)) !== null) hit = match[1]
  if (hit === null) return undefined
  if (hit === 'true') return true
  if (hit === 'false') return false
  if (hit === 'null') return null
  const unquoted = hit.replace(/^["']|["']$/g, '')
  const numeric = Number(unquoted)
  return Number.isFinite(numeric) && String(numeric) === unquoted ? numeric : unquoted
}

/** 去掉值外面的引号，页面/命令里统一显示。 */
function plain(value) {
  if (typeof value === 'string') return value.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1')
  return value
}

/** 从生效配置里读回当前姿态（用于 show）。表达式配置按字面量兜底。 */
export function currentPosture({ aiScope, dshHome, profile }) {
  const effective = effectiveBlocks({ aiScope, dshHome, profile })
  const read = (row, key) => {
    const block = effective.get(row)
    if (!block) return undefined
    const direct = configValues(asLines(block.text), extractBlocks(block.text).get(row))[key]
    if (direct !== undefined) return plain(direct)
    return literalFromExpression(block.text, key)          // 整段 !!js 的情况
  }
  return {
    approval: read('approval', 'policy'),
    sandbox: read('sandbox-policy', 'mode'),
    prompt: {
      includeHarnessIdentity: read('system-prompt', 'includeHarnessIdentity'),
      personaPrefix: read('system-prompt', 'personaPrefix'),
      includeRuntimeContext: read('system-prompt', 'includeRuntimeContext'),
    },
  }
}
