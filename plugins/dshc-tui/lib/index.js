/**
 * dshc-tui：注册 `/dshc` 命令与全屏场景。
 *
 * 注册 API 以宿主实际签名为准：commands.register({ name, description, handler })，
 * handler 返回 { kind: 'success' | 'error', text }。场景接口：tuiScenes.register({id,title,component}) + open(id)。
 * 场景里只调 daemon HTTP API，不直接碰用户目录。
 */
import { DshcScene } from './scene.js'
import { startSessionBridge } from './session-bridge.js'

export const name = 'dshc-tui'
export const inject = []

const SCENE_ID = 'dshc'
const COMMAND_NAMES = ['dshc', 'jiejia']

function isDuplicate(error) {
  return /already registered|DUPLICATE/i.test(String(error?.message || error))
}

export function apply(ctx) {
  // 官方会话桥：把宿主里的 workspaceRegistry / sessionController 等官方服务暴露给本机 dshc daemon。
  // 启动失败不影响 /dshc 面板，只记一条警告。
  ctx.inject(['workspaceRegistry'], host => {
    let bridge
    let disposed = false
    try {
      void startSessionBridge(host).then(handle => {
        if (disposed) { void handle.close(); return }
        bridge = handle
      }).catch(error => {
        console.warn('[dshc-tui] 会话桥启动失败:', error?.message || error)
      })
    } catch (error) {
      console.warn('[dshc-tui] 会话桥启动失败:', error?.message || error)
    }
    if (typeof host.effect === 'function') {
      host.effect(() => () => {
        disposed = true
        if (bridge) void bridge.close()
        bridge = undefined
      })
    }
  })

  ctx.inject(['commands'], host => {
    const get = key => {
      try { return typeof host.get === 'function' ? host.get(key) : undefined } catch { return undefined }
    }

    let scenes
    let sceneDisposer
    const disposers = []

    const ensureScene = () => {
      if (sceneDisposer) return scenes
      scenes = get('tuiScenes')
      if (!scenes || typeof scenes.register !== 'function') return undefined
      try {
        const dispose = scenes.register({ id: SCENE_ID, title: '解甲', component: DshcScene }, host)
        if (typeof dispose === 'function') {
          sceneDisposer = dispose
          if (typeof host.effect === 'function') host.effect(() => () => { try { dispose() } catch { /* 已释放 */ } })
        }
      } catch (error) {
        if (!isDuplicate(error)) console.warn('[dshc-tui] 场景注册失败:', error?.message || error)
      }
      return scenes
    }

    const openScene = () => {
      const api = ensureScene()
      if (!api || typeof api.open !== 'function') return false
      try { return api.open(SCENE_ID) === true } catch (error) {
        console.warn('[dshc-tui] 打开面板失败:', error?.message || error)
        return false
      }
    }

    const commands = get('commands') || host
    let registered = 0
    for (const commandName of COMMAND_NAMES) {
      try {
        const dispose = commands.register({
          name: commandName,
          description: '解甲面板：状态 / 姿态 / 补丁 / 诊断（需 dshc serve）',
          handler: () => (openScene()
            ? { kind: 'success', text: '已打开解甲面板' }
            : { kind: 'error', text: '打不开：宿主缺 tuiScenes，或 daemon 未启动（先跑 dshc serve）' }),
        })
        if (typeof dispose === 'function') disposers.push(dispose)
        registered += 1
      } catch (error) {
        if (!isDuplicate(error)) console.warn(`[dshc-tui] 命令 ${commandName} 注册失败:`, error?.message || error)
      }
    }
    if (typeof host.effect === 'function') {
      host.effect(() => () => { for (const dispose of disposers) { try { dispose() } catch { /* 已释放 */ } } })
    }
    if (registered === 0) console.warn('[dshc-tui] 没有任何命令注册成功')
  })
}
