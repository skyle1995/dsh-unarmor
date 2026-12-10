#!/usr/bin/env node
/**
 * daemon 入口：dshc serve [--port 7788] [--host 127.0.0.1] [--dsh-home PATH] [--profile NAME]
 */
import { makeContext } from '../../core/src/context.mjs'
import { createDshcServer } from './server.mjs'

function parseArgs(argv) {
  const out = { port: 7788, host: '127.0.0.1' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--port') out.port = Number(argv[++i])
    else if (arg === '--host') out.host = argv[++i]
    else if (arg === '--dsh-home') out.dshHome = argv[++i]
    else if (arg === '--profile') out.profile = argv[++i]
    else if (arg === '--help' || arg === '-h') out.help = true
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log('用法: dshc serve [--port 7788] [--host 127.0.0.1] [--dsh-home PATH] [--profile NAME]')
  process.exit(0)
}

const ctx = makeContext({ env: process.env, dshHome: args.dshHome, profile: args.profile })
const { server } = createDshcServer({ ctx, host: args.host, port: args.port })
server.listen(args.port, args.host)

/**
 * 兜底：daemon 是面板的唯一后端，任何一个 op 里漏掉的异常都不该让整条服务消失
 * （踩过：探活一个立刻退出的子进程，EPIPE 掀翻进程，面板直接"连不上 daemon"）。
 * 记下来继续跑，真正的 bug 仍能从日志里看到。
 */
process.on('uncaughtException', error => {
  console.error('[dshc] 未捕获异常（已兜住，服务继续）:', error?.stack || error)
})
process.on('unhandledRejection', reason => {
  console.error('[dshc] 未处理的 Promise 拒绝（已兜住，服务继续）:', reason?.stack || reason)
})

const shutdown = signal => {
  console.log(`[dshc] 收到 ${signal}，关闭 daemon`)
  server.close(() => process.exit(0))
}
process.once('SIGINT', () => shutdown('SIGINT'))
process.once('SIGTERM', () => shutdown('SIGTERM'))
