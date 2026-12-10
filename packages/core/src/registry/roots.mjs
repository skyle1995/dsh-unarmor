/**
 * 轴 A：安装根（补丁目标）。
 *
 * 一个「安装根」= 一份 npm 全局安装的 @deepseek-ai 作用域。tui / web / headless
 * 三个 profile 共用同一个根，所以补丁只按根打一次；按 profile 打会互相覆盖。
 *
 * 本模块只做发现与判定，不执行任何写操作。
 */
import path from 'node:path'
import os from 'node:os'
import { readdirSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { isDir, isWritable, readJson } from '../util/json.mjs'

export const AI_SCOPE = '@deepseek-ai'
export const DSH_PKG = 'dsh'
/** 一个 npm 全局根能服务的出口（profile 在此根上组装）。 */
export const SURFACES_OF_ROOT = ['tui', 'web', 'headless']

/** 判断目录是不是 @deepseek-ai 作用域根：必须含 dsh-agent-instructions/lib。 */
export function isAiScope(dir) {
  if (!dir) return false
  return isDir(path.join(dir, 'dsh-agent-instructions', 'lib'))
}

/**
 * 由 dsh 包根推导作用域根：先看包内嵌套（npm 全局布局），再看同级（pnpm 摊平布局）。
 * 找不到返回空串。
 */
export function aiScopeOf(pkgRoot) {
  if (!pkgRoot) return ''
  const nested = path.join(pkgRoot, 'node_modules', AI_SCOPE)
  if (isAiScope(nested)) return nested
  const sibling = path.dirname(pkgRoot)
  if (path.basename(sibling) === AI_SCOPE && isAiScope(sibling)) return sibling
  return ''
}

/** 判断目录里是不是 dsh 包（有 package.json 且 name 为 @deepseek-ai/dsh）。 */
export function isDshPkg(dir) {
  const manifest = readJson(path.join(dir, 'package.json'))
  return Boolean(manifest && manifest.name === `${AI_SCOPE}/${DSH_PKG}`)
}

/** 由作用域目录反推 dsh 包根；找不到返回空串。 */
export function dshPkgOfScope(scope) {
  if (!scope) return ''
  const direct = path.join(scope, DSH_PKG)
  if (isDshPkg(direct)) return direct
  const nested = path.dirname(path.dirname(scope))
  if (isDshPkg(nested)) return nested
  return ''
}

/**
 * 列出一台机器上可能存在的全局安装根，按可信度排序。
 * @param {{ env?: object, home?: string }} [options]
 * @returns {string[]} dsh 包目录候选
 */
export function candidateRoots({ env = process.env, home = os.homedir() } = {}) {
  const out = []
  const push = dir => { if (dir) out.push(path.normalize(dir)) }

  // 1. 显式指定：DSH_CLI 指向 bin.js 时取其包根
  const explicitCli = String(env.DSH_CLI || '').trim()
  if (explicitCli) {
    const dir = path.dirname(path.dirname(explicitCli))
    push(isDshPkg(dir) ? dir : path.dirname(path.dirname(path.dirname(explicitCli))))
  }

  // 2. 常见全局前缀
  const prefixes = [
    env.APPDATA && path.join(env.APPDATA, 'npm'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'npm'),
    path.join(home, 'scoop', 'persist', 'nodejs', 'bin'),
    path.join(home, 'scoop', 'apps', 'nodejs', 'current'),
    path.join(home, '.npm-global'),
    path.join(home, '.bun', 'install', 'global'),
    '/usr/local/lib',
    '/usr/lib',
    '/opt/homebrew/lib',
    '/opt/opt-node/lib',
  ]
  for (const prefix of prefixes.filter(Boolean)) {
    push(path.join(prefix, 'node_modules', AI_SCOPE, DSH_PKG))
  }

  // 3. fnm：逐个 node 版本
  const fnmRoot = path.join(home, '.local', 'share', 'fnm', 'node-versions')
  if (isDir(fnmRoot)) {
    for (const version of readdirSync(fnmRoot)) {
      push(path.join(fnmRoot, version, 'installation', 'lib', 'node_modules', AI_SCOPE, DSH_PKG))
    }
  }

  // 4. nvm：逐个版本
  const nvmRoot = path.join(home, '.nvm', 'versions', 'node')
  if (isDir(nvmRoot)) {
    for (const version of readdirSync(nvmRoot)) {
      push(path.join(nvmRoot, version, 'lib', 'node_modules', AI_SCOPE, DSH_PKG))
    }
  }

  return [...new Set(out)]
}

/** realpath 归一化；失败返回原路径（symlink / junction 不能算成两个根）。 */
function normalizeReal(dir) {
  try { return realpathSync.native(dir) } catch { return path.normalize(dir) }
}

/**
 * 发现全部安装根。
 * @param {{ env?: object, home?: string, extra?: string[] }} [options]
 * @returns {Array<{id:string, kind:string, path:string, aiScope:string, dshVersion:string, editable:boolean, surfaces:string[], source:string}>}
 */
export function discoverRoots({ env = process.env, home = os.homedir(), extra = [] } = {}) {
  const out = []
  const seen = new Set()

  const add = (pkgRoot, source) => {
    if (!pkgRoot || !isDshPkg(pkgRoot)) return
    const real = normalizeReal(pkgRoot)
    const key = real.replace(/\\/g, '/').toLowerCase()
    if (seen.has(key)) return
    seen.add(key)

    const manifest = readJson(path.join(pkgRoot, 'package.json')) || {}
    const aiScope = aiScopeOf(pkgRoot)
    const version = String(manifest.version || '')
    const baseId = `npm-global:${version || 'unknown'}`
    // 同版本多份安装时用序号区分，保证 id 稳定可读
    let id = baseId
    let n = 1
    while (out.some(root => root.id === id)) id = `${baseId}#${++n}`

    out.push({
      id,
      kind: 'npm-global',
      path: pkgRoot,
      aiScope,
      dshVersion: version,
      editable: aiScope ? isWritable(aiScope) : isWritable(pkgRoot),
      surfaces: aiScope ? [...SURFACES_OF_ROOT] : [],
      source,
    })
  }

  // 显式作用域优先（DSH_BASE / DSH_AI_BASE），其次 caller 传入的候选，最后常见布局
  const explicitScope = String(env.DSH_AI_BASE || env.DSH_BASE || '').trim()
  if (explicitScope && isAiScope(explicitScope)) add(dshPkgOfScope(explicitScope) || explicitScope, 'env')
  for (const dir of extra) add(dir, 'explicit')
  for (const dir of candidateRoots({ env, home })) add(dir, 'scan')

  return out
}

/**
 * 兼容旧接口：返回「第一个」安装根的信息。
 * @returns {{ ok:boolean, pkgRoot:string, aiScope:string, version:string, source:string }}
 */
export function locateDsh({ env = process.env, home = os.homedir(), roots } = {}) {
  const list = roots || discoverRoots({ env, home }).map(root => root.path)
  for (const root of list) {
    const pkgRoot = typeof root === 'string' ? root : root.path
    if (!isDshPkg(pkgRoot)) continue
    const manifest = readJson(path.join(pkgRoot, 'package.json')) || {}
    return { ok: true, pkgRoot, aiScope: aiScopeOf(pkgRoot), version: String(manifest.version || ''), source: pkgRoot }
  }
  return { ok: false, pkgRoot: '', aiScope: '', version: '', source: '' }
}

/** 从 `where dsh` / `which dsh` 的结果里取第一个可解析路径；找不到返回空串。 */
export function whichDsh({ exec = execFileSync, platform = process.platform } = {}) {
  try {
    const bin = platform === 'win32' ? 'where.exe' : 'which'
    const out = exec(bin, ['dsh'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    return String(out).split(/\r?\n/).map(s => s.trim()).find(Boolean) || ''
  } catch {
    return ''
  }
}
