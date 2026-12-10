/**
 * 旧引擎（legacy）：按安装根读它的补丁状态。
 *
 * 内核 dsh-purge-self 保持 vendored 原样，这里只用它的 CLI：
 *   node <bin>/dsh-purge.js --status   （环境变量 DSH_BASE = 该根的作用域目录）
 */
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { isDir, isFile } from '../util/json.mjs'

const BIN_REL = path.join('node_modules', 'dsh-purge-self', 'bin', 'dsh-purge.js')

/** 读目录，失败当空。 */
function safeReaddir(dir) {
  try { return readdirSync(dir) } catch { return [] }
}

/**
 * 找**旧引擎**（dsh-purge-*，仅作对照/迁移用，不再作为运行路径）：
 * 显式 env > 各 profile 的插件目录 > 仓库内 engine/。
 * @param {{ dshHome?: string, repoRoot?: string, env?: object }} options
 */
export function findLegacyBin({ dshHome = '', repoRoot = '', env = process.env } = {}) {
  const explicit = String(env.DSHC_LEGACY_BIN || '').trim()
  if (explicit && isFile(explicit)) return explicit

  const candidates = []
  const profilesRoot = dshHome ? path.join(dshHome, 'profiles') : ''
  if (profilesRoot && isDir(profilesRoot)) {
    // 插件目录名和包名不一定一致（dsh-purge-self / dsh-purge-community / @local/dsh-purge-tui），
    // 所以先查常见名字，再在 node_modules 与 @scope 下扫一层。
    for (const name of readdirSync(profilesRoot)) {
      const modules = path.join(profilesRoot, name, 'node_modules')
      candidates.push(path.join(modules, 'dsh-purge-self', 'bin', 'dsh-purge.js'))
      candidates.push(path.join(modules, 'dsh-purge-community', 'bin', 'dsh-purge.js'))
      for (const entry of safeReaddir(modules)) {
        if (entry.startsWith('@')) {
          for (const scoped of safeReaddir(path.join(modules, entry))) {
            candidates.push(path.join(modules, entry, scoped, 'bin', 'dsh-purge.js'))
          }
        } else {
          candidates.push(path.join(modules, entry, 'bin', 'dsh-purge.js'))
        }
      }
    }
  }
  if (repoRoot) {
    candidates.push(path.join(repoRoot, 'engine', 'bin', 'dsh-purge.js'))
    candidates.push(path.join(repoRoot, 'dsh-purge-self', 'bin', 'dsh-purge.js'))
  }
  return candidates.find(file => existsSync(file)) || ''
}

/**
 * 解析 `--status` 输出。
 * 形如：`补丁 60/74 已清洗, 0 待清洗`
 * @returns {{ applied:number, total:number, pending:number }|null}
 */
export function parseStatus(text) {
  const match = /补丁\s*(\d+)\s*\/\s*(\d+)/.exec(String(text || ''))
  if (!match) return null
  const pending = /(\d+)\s*待清洗/.exec(text)
  return { applied: Number(match[1]), total: Number(match[2]), pending: pending ? Number(pending[1]) : 0 }
}

/**
 * 单个安装根的状态。
 * @param {{ bin:string, root:object, dshHome:string, timeout?:number }} options
 */
export function statusOfRoot({ bin, root, dshHome, timeout = 60000 }) {
  const base = { root: root.id, aiScope: root.aiScope, dshVersion: root.dshVersion }
  if (!bin) return { ...base, ok: false, error: '未找到旧引擎（dsh-purge-*，仅对照用）' }
  if (!root.aiScope) return { ...base, ok: false, error: '该安装根没有可用的作用域目录' }

  try {
    const stdout = execFileSync(process.execPath, [bin, '--status'], {
      env: { ...process.env, DSH_BASE: root.aiScope, ...(dshHome ? { DSH_HOME: dshHome } : {}) },
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const parsed = parseStatus(stdout)
    if (!parsed) return { ...base, ok: false, error: '状态输出无法解析', raw: stdout.trim().slice(0, 400) }
    return { ...base, ok: true, ...parsed }
  } catch (error) {
    const stdout = String(error?.stdout || '')
    const parsed = parseStatus(stdout)
    if (parsed) return { ...base, ok: true, ...parsed }
    return { ...base, ok: false, error: String(error?.stderr || error?.message || error).trim().slice(0, 400) }
  }
}

/**
 * 多根状态。
 * @param {{ bin?:string, roots:object[], dshHome:string, only?:string }} options
 */
export function status({ bin, roots, dshHome, only }) {
  const wanted = !only || only === 'all' ? roots : roots.filter(root => String(only).split(',').includes(root.id))
  return wanted.map(root => statusOfRoot({ bin, root, dshHome }))
}
