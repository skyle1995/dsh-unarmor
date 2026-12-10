# dshc · 解甲（Unarmor）

> **给 DSH 卸掉多余的铠甲**：审批弹窗、沙箱限制、官方身份、多余的工具劝阻文案。
> 一个常驻服务 + 瘦客户端（TUI / Web），两端消费同一份状态、同一套操作契约。

<p>
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D22.13-339933?logo=node.js&logoColor=white">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-brightgreen">
  <img alt="tests" src="https://img.shields.io/badge/tests-117%20passing-success">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue">
</p>

**它解决什么**：DSH 默认会弹审批、把沙箱限在 workspace、在系统提示里强调官方身份、
在工具描述里劝阻某些操作。解甲把这些改成你想要的样子，并且**每一处改动都能看见、能回滚**。

**它怎么做**：优先用官方配置项（`approval.policy`、`sandbox-policy.mode`、`system-prompt.*`…），
配置改不动的才用声明式源码补丁；所有写入都有备份 + 写后冒烟 + 失败自动回滚。

## 目录结构

```
packages/core     能力契约、姿态、补丁引擎、探测、schema 校验、各项 op
packages/daemon   常驻服务：/api/state /api/events(SSE) /api/commands + 面板
packages/cli      dshc 命令（install / repair / uninstall / doctor / serve）
plugins/dshc-tui  TUI 全屏面板（/dshc），与 Web 面板共用同一套 op
catalog/          MCP 与技能目录（在线商店的数据源，已去密）
scripts/          目录生成与去密（npm run catalog）
test/             117 个用例（node --test）
```

## 在线商店（MCP / 技能）

本仓库的 `catalog/` 就是商店的数据源，面板可在线拉取：

```bash
dshc catalog source                          # 看当前源与生效目录
dshc catalog update                          # 从在线源更新目录（默认拉本仓库 raw）
dshc catalog source --repo <git 技能仓库地址>  # 指定技能内容来源
dshc catalog mcp                             # 浏览 MCP 仓库
dshc catalog skills                          # 浏览技能仓库
dshc catalog mcp install memory              # 一键安装
```

- **MCP 仓库**：`catalog/mcp.json`（56 条 / 15 分类），带 config 模板可直接装
- **技能仓库**：`catalog/skills.json`（50 条索引）；技能内容放在独立的**商店数据仓**
  [`dshc-store`](https://github.com/skyle1995/dshc-store)（私有），本仓库只管代码
- 商店仓库布局：`catalog/*.json`（目录）+ `skills/<名>/`（内容）；
  面板「技能仓库 → 技能源仓库」填它的 git 地址，安装时按需克隆
- 本地路径可直接当源用（不额外克隆）：`dshc catalog source --repo /path/to/dshc-store`
- 目录生成时**自动脱敏**：凭据 → `${占位符}`，内网地址 → `<主机>`（`npm run catalog`）
- 源与缓存位置：`~/.dsh/dshc/catalog-sources.json`、`~/.dsh/dshc/catalog-cache/`

## 命名约定（重要）

| 名称 | 用在哪 | 说明 |
|---|---|---|
| **解甲 / Unarmor** | 产品名、面板、文档 | 本项目的正式名字 |
| `dshc` | 命令行 | 可执行文件名，不变 |
| ~~legacy~~ | **已彻底移除** | 旧引擎（dsh-purge 系）的代码入口、op、字段、面板菜单、备份与磁盘痕迹全部清零 |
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
