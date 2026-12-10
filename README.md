# dsh-controller-v2

> DSH Controller 的 v2 架构：**一个常驻服务 + 任意多个瘦客户端**。
> 破甲（dsh-purge）与插件同时服务 **TUI** 与 **Web**，两端消费同一份状态、同一套操作契约。

零第三方依赖，只用 Node 内置模块。

## 快速开始

```bash
node packages/daemon/src/index.mjs --port 7788   # 起 daemon（唯一状态源）
node packages/cli/bin/dshc.mjs status           # 客户端（自动连 daemon，连不上直连 core）
node packages/cli/bin/dshc.mjs purge status
node packages/cli/bin/dshc.mjs ops              # 协议 op 表（前端据此生成菜单）
npm test                                         # 21 个单测
```

## 架构

```
dshc-tui    dshc-web(SPA)    dshc-cli         客户端（可同时 N 个）
     └──────────┬───────────────┘
       HTTP(REST) + SSE 事件流  ← 契约唯一
     ┌──────────▼──────────┐
     │  dshc-daemon        │  唯一状态源，缓存 + 广播
     │  core / adapters    │  纯逻辑 + 发现/执行
     └─────────────────────┘
```

三条硬规则：

1. `packages/core` 不 import adapter、不 print、不读 `process.env`（输入全部由参数传入）。
2. adapter 只做发现/读写/执行，不做业务判断。
3. 客户端不 import core，只认协议；**op 表只有一份**，CLI 参数、TUI 菜单、Web 按钮都由它生成。

详见 `docs/PLAN.md`。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 存活探针 |
| GET | `/api/schema` | op 表（协议 v1） |
| GET | `/api/state` | 全量状态快照（带 `fingerprint`） |
| GET | `/api/events` | SSE：`hello` / `state.changed` |
| POST | `/api/commands` | `{id, op, args}` → `{ok, result}` |

## 目录

```
packages/core/src/
  context.mjs            运行上下文（路径注入）
  protocol.mjs           op 表 + 参数校验（唯一契约）
  state.mjs              状态快照聚合
  registry/roots.mjs     安装根发现（realpath 去重、可写性）
  registry/profiles.mjs  profile 枚举（bundles/插件/MCP）
  registry/capabilities.mjs  能力矩阵（tui/web/headless/desktop）
  ops/purge.mjs          破甲只读状态（调用 vendored 内核 CLI）
  ops/plugins.mjs        插件清单 + 出口支持度
packages/daemon/src/     HTTP + SSE
packages/cli/            dshc 命令
test/                    单测（node:test）
```

## 环境变量

| 变量 | 作用 |
|---|---|
| `DSHC_DAEMON` | daemon 地址，默认 `http://127.0.0.1:7788` |
| `DSH_HOME` | dsh 数据目录，默认 `~/.dsh` |
| `DSH_BASE` / `DSH_AI_BASE` | 显式指定破甲作用域（优先于扫描） |
| `DSHC_PURGE_BIN` | 显式指定破甲内核 `dsh-purge.js` |
| `DSHC_REPO_ROOT` | 仓库根（用于发现仓库内 vendored 内核） |
