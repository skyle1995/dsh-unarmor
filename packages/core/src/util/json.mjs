// 极小的 JSON / 文件工具：读失败一律当缺失，绝不让调用方 try/catch。
import { readFileSync, statSync, accessSync, constants } from 'node:fs'

/** 读 JSON 文件，失败返回 null。 */
export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

/** 是不是目录（异常当不存在）。 */
export function isDir(target) {
  try { return statSync(target).isDirectory() } catch { return false }
}

/** 是不是文件（异常当不存在）。 */
export function isFile(target) {
  try { return statSync(target).isFile() } catch { return false }
}

/** 可写判断：路径不存在或没权限都返回 false。 */
export function isWritable(target) {
  try { accessSync(target, constants.W_OK); return true } catch { return false }
}

/** 稳定排序用的字符串比较。 */
export function byName(a, b) {
  return String(a?.name ?? a).localeCompare(String(b?.name ?? b))
}
