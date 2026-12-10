/**
 * dshc-tui：注册 `/dshc` 命令与全屏场景。
 *
 * 场景里只调 daemon HTTP API（/api/state、/api/commands），
 * 不直接碰用户目录，避免"面板里看到的状态和 CLI 不一致"。
 */
import { DshcScene } from './scene.js'

export const name = 'dshc-tui'
export const inject = []

const SCENE_ID = 'dshc'
const COMMANDS = ['dshc', 'jiejia']

/** 命令/场景重名时安静跳过（多个插件共存时不炸）。 */
function isDuplicate(error) {
  return /already registered|DUPLICATE/i.test(String(error?.message || error))
}

export function apply(ctx) {
  ctx.inject(['commands'], host => {
    const get = key => {
      try { return typeof host.get === 'function' ? host.get(key) : undefined } catch { return undefined }
    }

    let scenes
    let sceneDisposer
    let commandDisposer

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

    const open = () => {
      const api = ensureScene()
      if (!api || typeof api.open !== 'function') {
        console.warn('[dshc-tui] 当前宿主没有 tuiScenes，无法打开面板')
        return false
      }
      try { return api.open(SCENE_ID) === true } catch (error) {
        console.warn('[dshc-tui] 打开面板失败:', error?.message || error)
        return false
      }
    }

    const register = commands => {
      if (commandDisposer) return
      const definition = {
        description: '解甲面板：状态 / 姿态 / 补丁 / 诊断（需 dshc serve）',
        run: () => { if (!open()) return '打不开面板：宿主缺少 tuiScenes，或 daemon 未启动（dshc serve）' },
      }
      try {
        const disposers = COMMANDS.map(name => commands.register?.(name, definition) ?? commands.add?.(name, definition))
        commandDisposer = () => { for (const dispose of disposers) { try { dispose?.() } catch { /* 已释放 */ } } }
        if (typeof host.effect === 'function') host.effect(() => () => commandDisposer?.())
      } catch (error) {
        if (!isDuplicate(error)) console.warn('[dshc-tui] 命令注册失败:', error?.message || error)
      }
    }

    register(host.get('commands') || host)
    ensureScene()
  })
}
