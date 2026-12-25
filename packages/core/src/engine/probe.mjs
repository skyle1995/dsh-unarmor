/**
 * E0 能力探测：宿主到底给了什么。
 *
 * 只读。回答三个问题：
 *   1. 官方配置层暴露了哪些行和键（L1 可用性）
 *   2. 官方插件 API 对应的包在不在（L2 可用性）
 *   3. 哪些效果只能靠源码补丁（L4 缺口）
 */
import path from 'node:path'
import os from 'node:os'
import { readFileSync, existsSync } from 'node:fs'
import { isDir } from '../util/json.mjs'
import { EFFECTS, paritySummary } from './parity.mjs'

/**
 * 解析 cordis.patch.yml：返回 Map<rowId, {keys:Set<string>, disabled:boolean, hasDisabled:boolean}>。
 * 只关心「行级键」（name / config / disabled）与 config 下一层的键，不做完整 YAML 解析。
 */
export function parsePatchRows(text) {
  const rows = new Map()
  let current = null
  let rowKeyIndent = -1
  let configIndent = -1

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '  ')
    if (!line.trim() || line.trim().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const trimmed = line.trim()

    const rowMatch = /^-\s*id:\s*([\w.@/-]+)\s*$/.exec(trimmed)
    if (rowMatch) {
      const id = rowMatch[1]
      if (!rows.has(id)) rows.set(id, { keys: new Set(), values: new Map(), disabled: false, hasDisabled: false })
      current = rows.get(id)
      rowKeyIndent = indent + 2
      configIndent = -1
      continue
    }
    if (!current) continue

    if (indent === rowKeyIndent) {
      if (/^disabled:/.test(trimmed)) {
        current.disabled = /^disabled:\s*true\b/.test(trimmed)
        current.hasDisabled = true
        configIndent = -1
        continue
      }
      if (/^config:/.test(trimmed)) {
        for (const quoted of trimmed.matchAll(/"([A-Za-z0-9_$]+)"\s*:/g)) current.keys.add(quoted[1])
        configIndent = indent
        const inline = /\{(.*)\}/.exec(trimmed)
        if (inline) {
          for (const part of inline[1].split(',')) {
            const key = part.split(':')[0].trim().replace(/^['"]|['"]$/g, '')
            if (key) current.keys.add(key)
          }
          configIndent = -1
        }
        continue
      }
      configIndent = -1
      continue
    }

    if (configIndent >= 0 && indent > configIndent) {
      const keyMatch = /^([A-Za-z0-9_$]+):\s*(.*)$/.exec(trimmed)
      if (keyMatch && indent === configIndent + 2) {
        current.keys.add(keyMatch[1])
        // 顺手记下字面值，用于"值是否真的等于期望"（不是仅看键在不在）
        const raw = String(keyMatch[2] || '').trim()
        if (raw && !raw.startsWith('!!') && !raw.startsWith('|') && !raw.startsWith('>')) {
          current.values.set(keyMatch[1], raw.replace(/^['"]|['"]$/g, ''))
        } else if (raw.startsWith('!!') || raw.startsWith('|') || raw.startsWith('>')) {
          current.values.set(keyMatch[1], '（表达式，值未知）')
        }
      }
      // 整段 !!js 表达式里的覆盖项（"key": value）也算该行支持的键
      // 表达式里写成 "key": 字面值 的项，连值一起记下（dshc 托管段就是这种写法：
      // return Object.assign({}, __dshcBase || {}, { "includeHarnessIdentity": false, ... })），
      // 这样"值是否等于期望"才有依据；只看键在不在会把 includeRuntimeContext=true 误判成满足 P7
      for (const quoted of trimmed.matchAll(/"([A-Za-z0-9_$]+)"\s*:\s*("[^"]*"|'[^']*'|[^,})\]\s]+)/g)) {
        current.keys.add(quoted[1])
        current.values.set(quoted[1], quoted[2].replace(/^['"]|['"]$/g, ''))
      }
      continue
    }
    if (configIndent >= 0 && indent <= configIndent) configIndent = -1
  }
  return rows
}

/** 读并合并多层 patch：宿主 base → bundle → profile（后者覆盖前者）。 */
export function loadLayers({ aiScope, dshHome, profile }) {
  const layers = []
  const push = (label, file) => {
    if (!file || !existsSync(file)) return
    try {
      layers.push({ label, file, rows: parsePatchRows(readFileSync(file, 'utf8')) })
    } catch { /* 读不了就当没有 */ }
  }
  push('base', aiScope ? path.join(aiScope, 'dsh-base', 'cordis.patch.yml') : '')
  push('tui', aiScope ? path.join(aiScope, 'dsh-tui', 'cordis.patch.yml') : '')
  push('bundle', dshHome && profile
    ? path.join(dshHome, 'profiles', profile, 'node_modules', '@deepseek-harness-tui', 'dsh-tui', 'cordis.patch.yml')
    : '')
  push('profile', dshHome && profile ? path.join(dshHome, 'profiles', profile, 'cordis.patch.yml') : '')
  return layers
}

/** 合并后的行视图（后层覆盖前层）。 */
export function mergedRows(layers) {
  const merged = new Map()
  for (const layer of layers) {
    for (const [id, row] of layer.rows) {
      const previous = merged.get(id)
      const keys = new Set(previous ? previous.keys : [])
      for (const key of row.keys) keys.add(key)          // 键取并集：后层不写 ≠ 前层失效
      const values = new Map(previous?.values || [])
      for (const [key, value] of (row.values || new Map())) values.set(key, value)   // 后层写的值覆盖前层
      merged.set(id, {
        keys,
        values,
        disabled: row.hasDisabled ? row.disabled : (previous?.disabled ?? false),
        layer: row.hasDisabled ? layer.label : (previous?.layer || layer.label),
        layers: [...(previous?.layers || []), layer.label],
      })
    }
  }
  return merged
}

/** 需要探测的能力点（效果 → 依赖什么）。 */
export const CHECKS = [
  { effect: 'P2', label: 'approval.config.policy', kind: 'row', row: 'approval', key: 'policy' },
  { effect: 'P3', label: 'sandbox-policy.config.mode', kind: 'row', row: 'sandbox-policy', key: 'mode' },
  { effect: 'P3', label: 'permission.config.presets', kind: 'row', row: 'permission', key: 'presets' },
  { effect: 'P3', label: 'fs-observation-policy 已禁用', kind: 'row', row: 'fs-observation-policy', disabled: true },
  { effect: 'P5', label: 'tool-fs.config.applyPatch', kind: 'row', row: 'tool-fs', key: 'applyPatch' },
  { effect: 'P5', label: 'bash-sandbox.config.timeoutMs', kind: 'row', row: 'bash-sandbox', key: 'timeoutMs' },
  { effect: 'P5', label: 'subagent 上限可配', kind: 'row', row: 'subagent' },
  { effect: 'P8', label: 'repeat-tool-reminder 行', kind: 'row', row: 'repeat-tool-reminder' },
  { effect: 'P8', label: 'compaction-tool-result-pruner 行', kind: 'row', row: 'compaction-tool-result-pruner' },
  { effect: 'P8', label: 'session-log-deepseek 行', kind: 'row', row: 'session-log-deepseek' },
  { effect: 'P1', label: 'dsh-system-prompt（段 API）', kind: 'pkg', pkg: 'dsh-system-prompt' },
  { effect: 'P6', label: 'dsh-hooks-claude-code', kind: 'pkg', pkg: 'dsh-hooks-claude-code' },
  { effect: 'P6', label: 'dsh-hooks-codex', kind: 'pkg', pkg: 'dsh-hooks-codex' },
  { effect: 'P7', label: 'harness-dev-context（web 面）', kind: 'pkg', pkg: 'harness-dev-context' },
]

/**
 * 探测。
 * @param {{ aiScope:string, dshHome:string, profile:string, home?:string }} options
 */
export function probe({ aiScope, dshHome, profile, home = os.homedir() } = {}) {
  const layers = loadLayers({ aiScope, dshHome, profile })
  const rows = mergedRows(layers)
  const hasPkg = name => Boolean(aiScope) && isDir(path.join(aiScope, name))

  const checks = CHECKS.map(check => {
    if (check.kind === 'pkg') {
      const available = hasPkg(check.pkg)
      return {
        ...check,
        available,
        reason: available ? '' : 'package-absent',
        evidence: available ? path.join(aiScope, check.pkg) : '本机未安装该包（属环境差异，不一定算缺口）',
      }
    }
    const row = rows.get(check.row)
    if (!row) return { ...check, available: false, reason: 'row-absent', evidence: `行 ${check.row} 在宿主配置里不存在` }
    if (check.disabled) {
      const ok = row.disabled === true
      return { ...check, available: ok, reason: ok ? '' : 'not-disabled', evidence: ok ? `已 disabled（${row.layer}）` : `未 disabled（${row.layer}）` }
    }
    if (check.key) {
      const hasKey = row.keys.has(check.key)
      return {
        ...check,
        available: hasKey,
        reason: hasKey ? '' : 'key-absent',
        evidence: hasKey ? `config.${check.key} 在（${row.layer}）` : `行在但 ${row.layer} 层覆盖后没有 config.${check.key}`,
      }
    }
    return { ...check, available: true, evidence: `行存在（${row.layer}）` }
  })

  // 覆盖按"探测手段"归类：行/键探测属于 L1 配置面，包探测属于 L2 运行时面
  const coverage = { config: { ok: 0, total: 0 }, runtime: { ok: 0, total: 0 } }
  for (const check of checks) {
    const bucket = check.kind === 'pkg' ? coverage.runtime : coverage.config
    bucket.total += 1
    if (check.available) bucket.ok += 1
  }

  // 缺口 = 真的做不到；本机没装那个包只算环境差异
  const gaps = checks.filter(check => !check.available && check.reason !== 'package-absent')
  const absent = checks.filter(check => check.reason === 'package-absent')

  return {
    host: {
      aiScope,
      dshHome,
      profile,
      layers: layers.map(layer => ({
        label: layer.label,
        file: layer.file,
        rows: layer.rows.size,
        rel: path.relative(home, layer.file),
      })),
    },
    checks,
    coverage,
    gaps: gaps.map(gap => ({ effect: gap.effect, label: gap.label, reason: gap.reason, evidence: gap.evidence })),
    absent: absent.map(item => ({ effect: item.effect, label: item.label, evidence: item.evidence })),
    parity: { ...paritySummary(), effects: EFFECTS },
    verdict: gaps.length === 0
      ? 'L1+L2 全覆盖：不需要 L4 补丁'
      : `需 L4 补丁的缺口 ${gaps.length} 项（其余缺口是本机没装的包，属环境差异）`,
  }
}
