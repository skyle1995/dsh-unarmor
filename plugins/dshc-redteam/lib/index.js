/**
 * dshc-redteam —— 红队模式宿主插件（无宿主补丁，支持 dsh-tui 与 Web）。
 *
 * 职责：
 * - 发布进程级资产库服务 `ctx.redteam`（SQLite，数据在 $DSH_HOME/redteam）；
 * - 把随包技能同步到 $DSH_HOME/redteam/skills（缺文件才补，不覆盖用户修改）；
 * - 通过官方 systemPrompt.section 动态注入红队子会话的角色提示词
 *   （读取子会话用户消息第一行 `redteamRole: <code>` 与当前靶标的 agents/<code>.md）；
 * - Web 组合存在 webServer 时挂载演练台 HTTP 桥接 `/redteam/api`（TUI 下自动跳过）。
 *
 * 零外部依赖：只用 node: 内置模块，不依赖 profile 下解析第三方包。
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RedteamStore } from './redteam/store-core.js'
import { apply as applyRedteamUi } from './redteam/ui.js'

export const name = 'dshc-redteam'

/** 需要宿主提供 systemPrompt 才能做角色稿注入；webServer 按需通过 ctx.inject 取。 */
export const inject = ['systemPrompt']

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = join(HERE, '..')

function resolveRoot(config) {
  if (config && typeof config.root === 'string' && config.root.length > 0) return config.root
  if (process.env.REDTEAM_HOME) return process.env.REDTEAM_HOME
  const home = process.env.DSH_HOME || join(process.env.HOME || '.', '.dsh')
  return join(home, 'redteam')
}

function readSelfPackage() {
  try {
    const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'))
    if (pkg && typeof pkg.name === 'string' && typeof pkg.version === 'string') {
      return {
        name: pkg.name,
        version: pkg.version,
        description: typeof pkg.description === 'string' ? pkg.description : '',
        homepage: typeof pkg.homepage === 'string' ? pkg.homepage : null,
      }
    }
  } catch { /* 读不到包信息不影响功能 */ }
  return null
}

/** 同步随包技能与 setup.sh：只在目标缺失时复制，用户改过/新增的文件保持不动。 */
function syncBundledAssets(root) {
  const srcSkills = join(PKG_ROOT, 'skills', 'redteam')
  const dstSkills = join(root, 'skills')
  try {
    mkdirSync(dstSkills, { recursive: true })
    if (existsSync(srcSkills)) {
      for (const entry of readdirSync(srcSkills)) {
        if (!entry.endsWith('.md')) continue
        const target = join(dstSkills, entry)
        if (!existsSync(target)) copyFileSync(join(srcSkills, entry), target)
      }
    }
    const setupSrc = join(HERE, 'redteam', 'redteam-setup.sh')
    const setupDst = join(root, 'setup.sh')
    if (existsSync(setupSrc) && !existsSync(setupDst)) {
      copyFileSync(setupSrc, setupDst)
      try { chmodSync(setupDst, 0o755) } catch { /* ignore */ }
    }
  } catch { /* 数据目录不可写时交给后续工具报错 */ }
}

/* ── 角色提示词注入（对应旧 dsh-purge 的 role-section.js） ───────────────── */

const ROLE_TAG = /^[ \t]*redteamRole:[ \t]*(recon|assess|vuln-scan|exploit|internal)[ \t]*$/im

function textOfMessage(message) {
  if (message === null || message === undefined) return ''
  if (typeof message === 'string') return message
  const content = message.content ?? message.text
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n')
}

function parseRedteamRole(text) {
  const m = ROLE_TAG.exec(String(text || ''))
  return m ? m[1] : ''
}

function roleFromSessionEvents(session) {
  let events = []
  try {
    if (typeof session?.snapshotEvents === 'function') {
      const got = session.snapshotEvents()
      if (Array.isArray(got)) events = got
    }
  } catch { /* 无事件快照时退回注入不了角色 */ }
  let found = ''
  for (const event of events) {
    if (!event || event.type !== 'user/message') continue
    const data = event.data
    const role = parseRedteamRole(textOfMessage(data?.message || data))
    if (role) found = role
  }
  return found
}

function serviceOf(ctx, serviceName) {
  try {
    if (typeof ctx?.get === 'function') {
      const found = ctx.get(serviceName)
      if (found !== undefined && found !== null) return found
    }
  } catch { /* fall through */ }
  try { return ctx?.[serviceName] } catch { return undefined }
}

function rootSessionOf(ctx, session) {
  const sessions = serviceOf(ctx, 'sessions')
  let cur = session
  let guard = 0
  while (cur && guard < 16) {
    const parentId = cur.header?.parentSession
    if (parentId === undefined || parentId === null) break
    let parent
    try { parent = sessions && typeof sessions.get === 'function' ? sessions.get(parentId) : undefined } catch { parent = undefined }
    if (!parent) {
      return { rootId: String(parentId), root: undefined }
    }
    cur = parent
    guard += 1
  }
  return { rootId: cur?.id !== undefined ? String(cur.id) : undefined, root: cur }
}

function safeEngagementId(value) {
  const text = String(value || '').trim()
  if (!text || text.length > 200) return ''
  if (text.includes('..') || text.includes('/') || text.includes('\\') || text.includes('\0')) return ''
  return text
}

function resolveRoleText(ctx, store, session) {
  try {
    if (!session || !session.header) return ''
    const { rootId, root } = rootSessionOf(ctx, session)
    const rootPreset = root?.header?.agentPreset
    if (rootPreset !== undefined && rootPreset !== 'redteam') return ''
    if (rootPreset === undefined && session.header.agentPreset !== undefined && session.header.agentPreset !== 'redteam') return ''
    const role = roleFromSessionEvents(session)
    if (!role) return ''
    let engagementId = ''
    if (rootId && typeof store.sessionBindingOf === 'function') engagementId = safeEngagementId(store.sessionBindingOf(rootId)) || ''
    if (!engagementId) {
      try { engagementId = safeEngagementId(readFileSync(join(store.root, 'current'), 'utf8')) || '' } catch { engagementId = '' }
    }
    if (!engagementId) return ''
    const file = join(store.root, 'engagements', engagementId, 'agents', role + '.md')
    if (!existsSync(file)) return ''
    return readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

export function apply(ctx, config = {}) {
  const root = resolveRoot(config)
  const store = new RedteamStore(root)
  const self = readSelfPackage()
  if (self !== null) {
    try { store.plugin = Object.freeze(self) } catch { /* ignore */ }
  }
  try { syncBundledAssets(root) } catch { /* ignore */ }

  ctx.effect(() => () => store.close())
  ctx.provide('redteam', store)

  // 角色稿 section：只对红队子会话有文本，其他会话返回空串（空文本不渲染）。
  const section = {
    name: 'dshc-redteam-role',
    order: 400,
    text: (context) => resolveRoleText(ctx, store, context?.session),
  }
  ctx.effect(() => ctx.systemPrompt.section(section))

  // Web 组合存在 webServer 时挂载演练台 HTTP 桥接；TUI 下没有 webServer，自动跳过。
  try {
    ctx.inject(['webServer'], (webCtx) => {
      try {
        applyRedteamUi(webCtx)
      } catch (error) {
        webCtx.logger?.warn?.('dshc-redteam: 演练台 HTTP 桥接初始化失败：' + (error?.message || String(error)))
      }
    })
  } catch { /* 无 webServer 不影响 TUI 使用红队模式 */ }
}

export default { name, inject, apply }
