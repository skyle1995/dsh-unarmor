/**
 * 极简 YAML 片段操作：只处理 cordis.patch.yml 里"行块"级别的事。
 *
 * 为什么不用 YAML 库：宿主允许 `!!js` 表达式，而配置覆盖是"整段替换"语义
 * （实测：只写 mode 会把 workspaceRoot 丢掉）。所以我们必须**原样保留**行块里
 * 其它键的文本（含 !!js），只改我们关心的那几行——这用字符串操作最安全。
 */

/**
 * 从 patch 文本里切出 id → 行块（含缩进），块从 `- id:` 开始到下一个 `- id:` 或文件尾。
 *
 * 关键：`config: !!js >-` 是 YAML 块标量，里面的 `- id:` 只是表达式文本，
 * 不是新行。之前把它当行切出来，会把表达式内部的内容当成独立行再渲染回去，
 * 直接把后续配置吞进表达式（DSH 启动时报 SyntaxError）。这里显式跳过块标量。
 */
const BLOCK_SCALAR_HEADER = /^(\s*)config:\s*!!js\s*(?:>|\|)[-+]?\s*$/

export function extractBlocks(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const blocks = new Map()
  let current = null
  let scalarIndent = -1
  const close = i => { if (current) { current.end = i; blocks.set(current.id, current); current = null } }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (scalarIndent >= 0) {
      if (line.trim() === '') continue
      const indent = line.length - line.trimStart().length
      // 块标量内容必须比 `config:` 更深；回到同级或更浅才算结束
      if (indent > scalarIndent) continue
      scalarIndent = -1
    }

    const header = BLOCK_SCALAR_HEADER.exec(line)
    if (header) { scalarIndent = header[1].length; continue }

    const match = /^(\s*)-\s*id:\s*([\w.@/-]+)\s*$/.exec(line)
    if (match) {
      close(i)
      current = { id: match[2], start: i, end: lines.length, indent: match[1].length }
      continue
    }
    if (!current) continue
    if (line.trim() === '') continue
    const indent = line.length - line.trimStart().length
    // 回到本行缩进或更浅 → 行块结束（顶层注释 / 下一个列表项 / 节标题都算边界）
    if (indent <= current.indent) close(i)
  }
  close(lines.length)
  return blocks
}

/** 取行块的文本（去尾部空行）。 */
export function blockText(lines, block) {
  const slice = lines.slice(block.start, block.end)
  while (slice.length && slice[slice.length - 1].trim() === '') slice.pop()
  return slice
}

/** 行块内最后一个非空行的下一行（插入位置）。 */
export function blockInsertIndex(lines, block) {
  let at = Math.min(block.end, lines.length)
  while (at > block.start && String(lines[at - 1] ?? '').trim() === '') at -= 1
  return at
}

/** 行块内的 config 区域信息。 */
export function configRegion(lines, block) {
  const keyIndent = block.indent + 2
  for (let i = block.start; i < block.end; i += 1) {
    const raw = lines[i]
    const indent = raw.length - raw.trimStart().length
    const trimmed = raw.trim()
    if (indent !== keyIndent) continue
    if (/^config:\s*$/.test(trimmed)) {
      const keys = []
      let end = i + 1
      for (let j = i + 1; j < block.end; j += 1) {
        const inner = lines[j]
        if (inner.trim() === '') { end = j + 1; continue }
        const innerIndent = inner.length - inner.trimStart().length
        if (innerIndent <= keyIndent) break
        const keyMatch = /^([A-Za-z0-9_$]+):\s*(.*)$/.exec(inner.trim())
        if (keyMatch && innerIndent === keyIndent + 2) keys.push({ key: keyMatch[1], value: keyMatch[2], line: j })
        end = j + 1
      }
      return { kind: 'block', line: i, keys, keyIndent, start: i + 1, end }
    }
    const expr = /^config:\s*!!js\b\s*(>[-+]?|[|][-+]?)?\s*(.*)$/.exec(trimmed)
    if (expr) {
      const inlineExpr = (expr[2] || '').trim()
      if (inlineExpr) return { kind: 'expr', line: i, inline: inlineExpr, keyIndent, start: i + 1, end: i + 1 }
      let end = i + 1
      for (let j = i + 1; j < block.end; j += 1) {
        if (lines[j].trim() === '') { end = j + 1; continue }
        const innerIndent = lines[j].length - lines[j].trimStart().length
        if (innerIndent <= keyIndent) break
        end = j + 1
      }
      return { kind: 'expr', line: i, inline: '', keyIndent, start: i + 1, end }
    }
    const inline = /^config:\s*\{(.*)\}\s*$/.exec(trimmed)
    if (inline) {
      const keys = inline[1].split(',').map(part => part.trim()).filter(Boolean).map(part => {
        const [key, ...rest] = part.split(':')
        return { key: key.trim(), value: rest.join(':').trim() }
      })
      return { kind: 'inline', line: i, keys, keyIndent }
    }
  }
  return null
}

/* ── dshc 包装层识别 ────────────────────────────────────────────────
 * setConfigKeys 为了"保留原表达式再覆盖键"，会把整段表达式包成：
 *   (() => { const __dshcBase = ( <原表达式> ); return Object.assign({}, __dshcBase || {}, {...}) })()
 * 如果再包一层就会无限套娃（每 apply 一次深一层，最终难读且易错）。
 * 这里识别并剥掉自己生成的包装，只保留最内层原表达式，保证重复 apply 幂等。
 */
const WRAP_OPEN = '(() => {'
const WRAP_BASE = 'const __dshcBase = ('
const WRAP_CLOSE = '})()'
const WRAP_RETURN = /^return Object\.assign\(\{\}, __dshcBase \|\| \{\}, \{.*\}\);$/

function isDshcWrapper(lines) {
  const body = lines.filter(line => line.trim() !== '')
  if (body.length < 6) return false
  if (body[0].trim() !== WRAP_OPEN) return false
  if (body[1].trim() !== WRAP_BASE) return false
  if (body[body.length - 1].trim() !== WRAP_CLOSE) return false
  if (!WRAP_RETURN.test((body[body.length - 2] || '').trim())) return false
  if ((body[body.length - 3] || '').trim() !== ');') return false
  return true
}

/** 解析 Object.assign 覆盖对象里的键值（值都由 renderJsValue 生成，是 JS 标量）。 */
function parseOverrides(text) {
  const map = new Map()
  const re = /"((?:[^"\\]|\\.)*)"\s*:\s*("(?:[^"\\]|\\.)*"|true|false|null|undefined|-?\d+(?:\.\d+)?)/g
  let match
  while ((match = re.exec(String(text)))) map.set(match[1], match[2])
  return map
}

/**
 * 由外向内剥掉 dshc 包装层，返回最内层原表达式与累计覆盖键。
 * 外层覆盖优先（后写的姿态覆盖先写的），这样重复设置只改目标键，
 * 之前设过、这次没提的键不会被抹掉。
 */
function unwrapDshcExpr(lines) {
  let current = lines.slice()
  const overrides = new Map()
  for (let guard = 0; guard < 20 && isDshcWrapper(current); guard += 1) {
    const body = current.filter(line => line.trim() !== '')
    const base = body.slice(2, body.length - 3)
    if (!base.length) break
    for (const [key, value] of parseOverrides(body[body.length - 2])) {
      if (!overrides.has(key)) overrides.set(key, value)
    }
    const minIndent = Math.min(...base.map(line => line.length - line.trimStart().length))
    current = base.map(line => line.slice(minIndent))
  }
  return { lines: current, overrides }
}

/** 把行块里的 config 键设成指定值；返回新的行数组（不改原数组）。 */
export function setConfigKeys(lines, block, updates) {
  const out = [...lines]
  const region = configRegion(out, block)

  if (!region) {
    // 没有 config：在行块末尾（下一个同级键之前）插入
    const indent = ' '.repeat(block.indent + 2)
    const insertAt = blockInsertIndex(out, block)
    const inserted = [`${indent}config:`]
    for (const [key, value] of Object.entries(updates)) inserted.push(`${indent}  ${key}: ${renderValue(value)}`)
    out.splice(insertAt, 0, ...inserted)
    return out
  }

  if (region.kind === 'expr') {
    // config 是一段 JS 表达式（返回整个 config 对象）：包一层，保留原结果再覆盖。
    // 先剥掉旧包装，避免重复 apply 时每层都套一个新 wrapper。
    const pad = ' '.repeat(region.keyIndent)
    const inner = ' '.repeat(region.keyIndent + 2)
    const unwrapped = region.inline
      ? { lines: [region.inline], overrides: new Map() }
      : unwrapDshcExpr(out.slice(region.start, region.end).filter(line => line.trim() !== ''))
    const exprLines = unwrapped.lines
    const minIndent = exprLines.length
      ? Math.min(...exprLines.map(line => line.length - line.trimStart().length))
      : 0
    const body = exprLines.map(line => `${inner}  ${line.slice(minIndent)}`)
    const merged = new Map(unwrapped.overrides)
    for (const [key, value] of Object.entries(updates)) merged.set(key, renderJsValue(value))
    const overrides = [...merged]
      .map(([key, value]) => `${JSON.stringify(key)}: ${value}`)
      .join(', ')
    const replacement = [
      `${pad}config: !!js >-`,
      `${inner}(() => {`,
      `${inner}  const __dshcBase = (`,
      ...body,
      `${inner}  );`,
      `${inner}  return Object.assign({}, __dshcBase || {}, { ${overrides} });`,
      `${inner}})()`,
    ]
    out.splice(region.line, region.end, ...replacement)
    return out
  }

  if (region.kind === 'inline') {
    // config: { a: 1 } → 展开成块，再写入
    const configIndent = region.keyIndent
    const merged = new Map(region.keys.map(item => [item.key, item.value]))
    for (const [key, value] of Object.entries(updates)) merged.set(key, renderValue(value))
    const replacement = [`${' '.repeat(configIndent)}config:`]
    for (const [key, value] of merged) replacement.push(`${' '.repeat(configIndent + 2)}${key}: ${value}`)
    out.splice(region.line, 1, ...replacement)
    return out
  }

  // 块形式：逐键替换，缺的追加到 config 块尾部
  const handled = new Set()
  for (const item of region.keys) {
    if (!(item.key in updates)) continue
    const indentText = out[item.line].slice(0, out[item.line].length - out[item.line].trimStart().length)
    out[item.line] = `${indentText}${item.key}: ${renderValue(updates[item.key])}`
    handled.add(item.key)
  }
  const missing = Object.keys(updates).filter(key => !handled.has(key))
  if (missing.length) {
    const indentText = ' '.repeat(region.keyIndent + 2)
    const insertAt = region.keys.length ? region.keys[region.keys.length - 1].line + 1 : region.line + 1
    out.splice(insertAt, 0, ...missing.map(key => `${indentText}${key}: ${renderValue(updates[key])}`))
  }
  return out
}

/** 行块级的 disabled 设置（不是 config 键）。 */
export function setRowDisabled(lines, block, disabled) {
  const out = [...lines]
  const keyIndent = block.indent + 2
  for (let i = block.start; i < block.end; i += 1) {
    const indent = out[i].length - out[i].trimStart().length
    if (indent === keyIndent && /^disabled:/.test(out[i].trim())) {
      out[i] = `${' '.repeat(keyIndent)}disabled: ${disabled ? 'true' : 'false'}`
      return out
    }
  }
  out.splice(blockInsertIndex(out, block), 0, `${' '.repeat(keyIndent)}disabled: ${disabled ? 'true' : 'false'}`)
  return out
}

/** 渲染 JS 字面量（用于 !!js 表达式内部）。 */
export function renderJsValue(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (value === null || value === undefined) return 'undefined'
  return JSON.stringify(String(value))
}

/** 渲染 YAML 标量。字符串一律单引号，避免 `!!js` 之外的误解析。 */
export function renderValue(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (value === null || value === undefined) return "''"
  const text = String(value).replace(/'/g, "''")
  return `'${text}'`
}

/** 从行块文本推断当前 config 值（只用于展示/对比，不参与写回）。 */
export function configValues(lines, block) {
  const region = configRegion(lines, block)
  if (!region) return {}
  const values = {}

  if (region.kind === 'expr') {
    values.__expr = '!!js 整段表达式'
    return values
  }

  if (region.kind === 'inline') {
    for (const item of region.keys) values[item.key] = item.value
    return values
  }

  for (const item of region.keys) {
    const indentText = ' '.repeat(region.keyIndent + 4)
    const parts = [item.value]
    for (let i = item.line + 1; i < region.end; i += 1) {
      const raw = lines[i]
      if (!raw.startsWith(indentText)) break
      parts.push(raw.trim())
    }
    values[item.key] = parts.filter(Boolean).join(' ').trim()
  }
  return values
}
