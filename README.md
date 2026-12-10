# dshc · 解甲（Unarmor）

> **解甲** = 给 DSH 卸掉多余的铠甲（审批弹窗、沙箱限制、官方身份）。
> 一个常驻服务 + 任意多个瘦客户端（TUI / Web），两端消费同一份状态、同一套操作契约。

## 命名约定（重要）

| 名称 | 用在哪 | 说明 |
|---|---|---|
| **解甲 / Unarmor** | 产品名、面板、文档 | 本项目的正式名字 |
| `dshc` | 命令行 | 可执行文件名，不变 |
| `legacy` | 代码里的旧引擎部分 | op `legacy.status`、字段 `state.legacy`、环境变量 `DSHC_LEGACY_BIN` |
| `posture` | 姿态（配置意图） | `posture.json` / `posture.*` op：审批、沙箱、身份等人设 |
| ~~purge~~ | **不再使用** | 市面竞品同名（dsh-purge / jailbreak），本项目一律不用这个词命名 |

> 市场俗称仍是"破甲"，但产品自称一律 **解甲**，避免和竞品混淆。

零第三方依赖，只用 Node 内置模块。

## 快速开始（终端只留三步）

```bash
dshc install     # 初始化：写姿态文件（跟随当前配置，不改行为）+ 体检
dshc serve       # 起后台 + 面板 → http://127.0.0.1:7788/
dshc repair      # 出问题：体检 + 自动修复并复核
dshc uninstall   # 还原到"无 dshc 改动"
```

**设置类操作全部在面板里**：解甲姿态、技能安装/归档、插件安装/三查、补丁、诊断。

两种面板，同一套 API：

| 面板 | 打开方式 | 适合 |
|---|---|---|
| Web | `dshc serve` → http://127.0.0.1:7788/ | 完整操作（姿态/技能/插件/补丁/诊断） |
| TUI | `dsh plugin --profile dsh-tui add <repo>/plugins/dshc-tui`，重启后输入 `/dshc` | 在 dsh 会话里随手开 |

面板只连本机 daemon（`DSHC_DAEMON`，默认 127.0.0.1:7788），所以两边看到的是同一份状态。
CLI 只是"装 / 修 / 卸 + 起服务"，其余走 `dshc serve` 的网页面板。

高级/调试命令仍可用（不在 help 里）：`status` `state` `purge status` `probe`
`posture show|set|diff|apply|revert|verify` `skills *` `plugins *` `ops`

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
| GET | `/` | Web 面板（单页，无构建，六个页签） |
| GET | `/healthz` | 存活探针（含 `dshHome`，客户端据此避免连错目录） |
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
  ops/purge.mjs          解甲只读状态（调用 vendored 内核 CLI）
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
| `DSH_BASE` / `DSH_AI_BASE` | 显式指定解甲作用域（优先于扫描） |
| `DSHC_PURGE_BIN` | 显式指定解甲内核 `dsh-purge.js` |
| `DSHC_REPO_ROOT` | 仓库根（用于发现仓库内 vendored 内核） |
