// 运行上下文：路径全部显式注入，不在模块加载时探测任何东西。
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const HOME = os.homedir()
/** 仓库根：从 packages/core/src/context.mjs 上溯三级，用于发现 vendored 的内核。 */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/**
 * 生成一次运行使用的上下文。
 * @param {{ env?: object, home?: string, dshHome?: string, profile?: string }} [options]
 * @returns {{ env: object, home: string, dshHome: string, profile: string, isWin: boolean }}
 */
export function makeContext({ env = process.env, home = HOME, dshHome, profile } = {}) {
  const resolvedHome = String(dshHome || env.DSH_HOME || `${home}/.dsh`)
  const selected = String(profile || env.DSHC_PROFILE || 'dsh-tui')
  return {
    env,
    home,
    repoRoot: String(env.DSHC_REPO_ROOT || REPO_ROOT),
    dshHome: resolvedHome,
    profile: selected,
    isWin: process.platform === 'win32',
  }
}
