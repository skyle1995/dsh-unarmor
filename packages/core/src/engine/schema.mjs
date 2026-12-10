/**
 * 宿主配置 schema：用 `dsh --profile X --dump-config-schema` 拿到真实可写的键。
 *
 * 为什么要它：手写配置最容易犯的错是"写了个宿主不认识的键"——宿主会静默忽略，
 * 面板看着成功、实际没生效。这里把 schema 解析出来，写入前先校验。
 */
import { spawnSync } from 'node:child_process'

/** 取 schema（调用 dsh，较慢，调用方应缓存）。 */
export function loadSchema({ dshHome, profile, timeout = 120000, bin = process.env.DSHC_DSH_BIN || 'dsh' } = {}) {
  // 注意：宿主有缺包（版本不匹配）时 `--dump-config-schema` 会以非 0 退出，
  // 但**仍然打印完整 schema**。所以只要 stdout 能解析成 JSON，就当成功，告警单独带回去。
  const result = spawnSync(bin, ['--profile', profile, '--dump-config-schema'], {
    env: { ...process.env, DSH_HOME: dshHome },
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const stdout = String(result.stdout || '')
  const warnings = String(result.stderr || '')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('dsh:'))
  try {
    const schema = JSON.parse(stdout)
    return { ok: true, schema, code: result.status, warnings }
  } catch (error) {
    return {
      ok: false,
      error: String(error?.message || error).slice(0, 300),
      code: result.status,
      warnings,
      stderr: String(result.stderr || '').slice(0, 500),
    }
  }
}

/** 展开 anyOf/oneOf/allOf/$ref，收集 properties。 */
function mergeProperties(node, defs, seen = new Set()) {
  if (!node || typeof node !== 'object') return {}
  if (node.$ref) {
    if (seen.has(node.$ref)) return {}
    seen.add(node.$ref)
    const name = node.$ref.split('/').pop()
    return mergeProperties(defs[name], defs, seen)
  }
  const out = { ...(node.properties || {}) }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    for (const branch of node[key] || []) Object.assign(out, mergeProperties(branch, defs, seen))
  }
  return out
}

const CACHE = new Map()

/** 带缓存的 schema 读取（同一 dshHome+profile 只跑一次 dsh）。 */
export function getSchema({ dshHome, profile, refresh = false } = {}) {
  const key = `${dshHome}::${profile}`
  if (!refresh && CACHE.has(key)) return CACHE.get(key)
  const loaded = loadSchema({ dshHome, profile })
  CACHE.set(key, loaded)
  return loaded
}

/** 某个配置行（entry id）可写的键。 */
export function configProps(schema, entryId) {
  const entries = schema?.['x-cordis']?.entries || []
  const entry = entries.find(item => item.id === entryId)
  if (!entry) return { found: false, props: {} }
  const defs = schema.$defs || {}
  const name = String(entry.configRef || '').split('/').pop()
  const props = mergeProperties(defs[name], defs)
  const simplified = {}
  for (const [key, value] of Object.entries(props)) {
    const enums = []
    const collectEnum = node => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node.enum)) enums.push(...node.enum)
      if (typeof node.const === 'string') enums.push(node.const)
      for (const branch of [...(node.anyOf || []), ...(node.oneOf || [])]) collectEnum(branch)
    }
    collectEnum(value)
    simplified[key] = {
      type: Array.isArray(value.type) ? value.type.join('|') : (value.type || ''),
      enum: [...new Set(enums)].filter(item => typeof item === 'string'),
      default: value.default,
    }
  }
  return { found: true, name: entry.name, status: entry.status, props: simplified }
}

/** 校验我们准备写的键是否被宿主接受。 */
export function validateKeys(schema, entryId, updates) {
  const { found, props } = configProps(schema, entryId)
  if (!found) return { ok: false, reason: `宿主没有 ${entryId} 这一行`, unknown: Object.keys(updates || {}), invalid: [] }
  const unknown = []
  const invalid = []
  for (const [key, value] of Object.entries(updates || {})) {
    const spec = props[key]
    if (!spec) { unknown.push(key); continue }
    if (spec.enum.length && typeof value === 'string' && !spec.enum.includes(value)) {
      invalid.push({ key, value, allowed: spec.enum })
    }
  }
  return { ok: unknown.length === 0 && invalid.length === 0, unknown, invalid, entry: entryId }
}
