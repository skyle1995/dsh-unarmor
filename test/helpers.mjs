// 测试夹具：在临时目录里造一个假的 fnm 全局安装 + DSH_HOME。
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export function tmp(prefix = 'dshc-') {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

/** 造一份 npm 全局安装：返回 dsh 包目录。 */
export function fakeGlobalDsh(home, { version = '0.2.2-rc.5', nodeVersion = 'v24.22.3' } = {}) {
  const pkgRoot = path.join(home, '.local', 'share', 'fnm', 'node-versions', nodeVersion,
    'installation', 'lib', 'node_modules', '@deepseek-ai', 'dsh')
  writeJson(path.join(pkgRoot, 'package.json'), { name: '@deepseek-ai/dsh', version })
  mkdirSync(path.join(pkgRoot, 'node_modules', '@deepseek-ai', 'dsh-agent-instructions', 'lib'), { recursive: true })
  return pkgRoot
}

/** 造一个 profile。 */
export function fakeProfile(dshHome, name, { bundles = [], plugins = [], mcp = 0 } = {}) {
  const dir = path.join(dshHome, 'profiles', name)
  writeJson(path.join(dir, 'package.json'), {
    name: `dsh-profile-${name}`,
    private: true,
    dependencies: Object.fromEntries(plugins.map(plugin => [plugin, '1.0.0'])),
    dsh: { profile: { bundles } },
  })
  if (mcp) {
    writeJson(path.join(dir, 'mcp-servers.json'), {
      servers: Array.from({ length: mcp }, (_, index) => ({ serverName: `srv-${index}`, transport: 'stdio' })),
    })
  }
  return dir
}
