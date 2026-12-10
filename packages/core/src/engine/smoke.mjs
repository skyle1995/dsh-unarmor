/**
 * 启动冒烟：任何写宿主/写配置的动作之后都该跑一次。
 *
 * `dsh --profile <p> --dump-config` 只做配置组装与 `!!js` 求值，不连模型、不花钱，
 * 是"有没有把宿主改坏"的最快判据。
 */
import { spawnSync } from 'node:child_process'

/**
 * @param {{ dshHome:string, profile:string, timeout?:number, bin?:string }} options
 * @returns {{ ok:boolean, lines:number, stderr:string, error?:string }}
 */
export function dumpConfigSmoke({ dshHome, profile, timeout = 90000, bin = process.env.DSHC_DSH_BIN || 'dsh' } = {}) {
  const result = spawnSync(bin, ['--profile', profile, '--dump-config'], {
    env: { ...process.env, DSH_HOME: dshHome },
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const stdout = String(result.stdout || '')
  // 宿主把"配置能组装但有包缺失"这类问题写在 stderr，成功也要收下来
  const stderr = String(result.stderr || '')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('dsh:'))
  const lines = stdout.split(/\r?\n/).length
  const code = result.status
  return {
    ok: code === 0 && lines > 1,
    code,
    lines,
    warnings: stderr,
    stderr: stderr.join('\n').slice(0, 800),
    error: code === 0 ? '' : `dump-config 退出码 ${code}`,
  }
}
