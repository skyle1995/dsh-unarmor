# dshc · 解甲（Unarmor）

> **给 DSH 卸掉多余的铠甲**：审批弹窗、沙箱限制、官方身份、多余的工具劝阻文案。
> 一个常驻服务 + 瘦客户端（TUI / Web），两端消费同一份状态、同一套操作契约。

<p>
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D22.13-339933?logo=node.js&logoColor=white">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-brightgreen">
  <img alt="tests" src="https://img.shields.io/badge/tests-155%20passing-success">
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
test/             155 个用例（node --test）
```

## 在线商店（MCP / 技能 / 插件）

商店只有**一个数据源**，而且固定：[`dshc-store`](https://github.com/skyle1995/dshc-store)（私有）。
目录（`catalog/*.json`）与插件安装规格都按这个仓写死，所以不提供改源入口——换源只会让半套东西失效；
要换就改代码里的 `DEFAULT_STORE_REPO` / `STORE_GH_SPEC`，测试或离线用 `DSHC_STORE_LOCAL` 指本地克隆目录。
`catalog/*.json`（目录）+ `skills/<名>/`（技能内容）+ `plugins/<名>/`（插件包）都在它里面。
本仓库只管代码，`catalog/` 下是生成出来的**离线兜底副本**。

```bash
dshc catalog source                          # 看当前商店仓与生效目录
dshc catalog update                          # git 拉取商店仓并把 catalog/*.json 导入缓存
dshc catalog mcp | skills | plugins           # 浏览目录
dshc catalog mcp install memory               # 一键安装
```

- 面板里的「在线商店」分组在各页之内（MCP / 技能 / 插件各一个），不是单独页签
- 目录生成时**自动脱敏**：凭据 → `${占位符}`，内网地址 → `<主机>`（`npm run catalog`）
- 配置与缓存：`~/.dsh/dshc/catalog-sources.json`、`~/.dsh/dshc/catalog-cache/`

### 零本地依赖（硬规则）

**本项目产出的任何东西都不许指向本机路径。** 插件安装规格一律写成
`github:<owner>/<repo>#path:/plugins/<名>`；MCP / 技能 / 插件的数据一律来自商店仓的 git 地址。

- 不许出现 `file:` / `link:` / `.tgz` 之类的本地依赖（`package.json` 里也不行）
- 不许把 `localhost` / `127.0.0.1` / `/home/...` 写进目录、插件包或默认配置
- 换机器只需 `dshc install` + 面板里点安装，不必先把某个目录搬过去

改完 `package.json` 请自查（应该没有任何输出）：

```bash
grep -RE '"(file|link):' ~/.dsh/profiles/*/package.json
```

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

**怎么确认它工作正常**：`dshc selftest`（只读，秒级）；发版前 `dshc selftest --write --probe`；
想确认真实对话里生效（不是只看配置），用 `dshc livecheck --arm <id>` 或面板「诊断 → 演练」：
它会给你一句探针原话，你发进正在用的会话，工具去会话仓里读那条回复自动判卷。
完整测法见 [`docs/TESTING.md`](docs/TESTING.md)。

两种面板，同一套 API：

| 面板 | 打开方式 | 适合 |
|---|---|---|
| Web | `dshc serve` → http://127.0.0.1:7788/ | 完整操作（姿态/技能/插件/补丁/诊断） |
| TUI | `dsh plugin --profile dsh-tui add <repo>/plugins/dshc-tui`，重启后输入 `/dshc` | 在 dsh 会话里随手开 |

面板里的**会话**页按 dsh 官方会话管理语义工作：列表读官方 `workspace.json`（工作区顺序、归档集、
固定集）与 `session_projcache`（标题/轮数/blank/最后提问时间），按工作区分组（含未登记目录），
空白会话标为「新建会话（空白）」并可一键清理；支持查看对话、改名（写官方 `session/title` 事件）、
固定/取消固定、归档/还原（只改官方 `archivedSessionIds`，保留工作区槽位）、导出 Markdown、
永久删除（清目录、投影缓存与官方记账）。运行中的 dsh 宿主由 `dshc-tui` 插件的本机**官方会话桥**
直接调用官方 `workspaceRegistry` / `sessionController` 等服务，TUI 开着也能立即生效；
宿主没跑时走冷文件回退（原子写 + 备份 + 校验）。

面板只连本机 daemon（`DSHC_DAEMON`，默认 127.0.0.1:7788），所以两边看到的是同一份状态。
CLI 只是"装 / 修 / 卸 + 起服务"，其余走 `dshc serve` 的网页面板。

### 按出口落地：一份姿态，同时管 tui 与 web

面板里没有"选 profile"这回事（和插件"默认两端都装"同一思路）。姿态是**一份意图**（`posture.json`），
「解甲：打开 / 回滚 / 复核」一次作用到全部受管出口（`tui → dsh-tui`、`web → web`，桌面版永不在此列）；
`dshc doctor` / `dshc repair` 同样按出口各跑一遍、分组展示，某一端写后组装失败只回滚那一端。
`dshc posture <子命令> profile=web` 可以只看单端（调试用）。

**WEB 端启停**：总览页的「WEB 端」区块能直接启动 / 停止 / 重启 `dsh web`（默认 3080 端口，不自动弹浏览器），
不用回终端。面板起的进程 pid 记在 `~/.dsh/dshc/web.pid`、日志在 `~/.dsh/dshc/logs/web.log`；
终端手动起的也能认出来（按监听端口找），停止前会核对命令行确属 `dsh web`。
**停止会杀掉所有浏览器里的会话（包括正在进行的）**，面板会先让你确认。

P7「Web 面不再自我介绍」是**权衡项**：契约要 `includeRuntimeContext=false`，但那会去掉整段运行时上下文
（cwd / 时间 / 平台 / GUI 地址 / 大脑索引），解甲预设默认保留（`true`），体检对它按"设计如此"报 ok。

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
| GET | `/` | Web 面板（单页，无构建，八个页签） |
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
  registry/capabilities.mjs  能力矩阵（tui/web/headless；桌面版永不支持）
  ops/registry.mjs       统一清单（一份数据 + 作用域 tui/web）
  ops/mcp.mjs            MCP 增删改 + 审计/归一 + 凭据 + 探活
  ops/catalog.mjs        商店仓同步与目录安装
  ops/plugins.mjs        插件清单 + 出口支持度 + 安装/卸载/更新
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
| `DSHC_REPO_ROOT` | 仓库根（用于发现仓库内 vendored 内核） |
