# DSH Controller v2 计划书

> 立项：2026-12-11（北京时间）· 状态：**M0 已完成，M1 待开工**
> 目标一句话：**解甲与插件同时支持 web 端与 TUI 端**——把 dshc 从「一个 CLI 工具」
> 改成「一个常驻服务 + 任意多个瘦客户端」，两端消费同一份状态、同一套操作契约。

---

## 1. 目标与非目标

### 目标
1. TUI、Web、CLI 三种前端**能力对等**：解甲状态/应用/回滚、插件安装/校验、MCP、技能、会话，在任何一端可用，不支持的按能力**灰显**而不是删掉。
2. 同一份状态只有一个来源（daemon），多开窗口不再各自探测、各自 spawn。
3. 插件按**宿主（surface）**声明能力与安装目标：同一个包可装给 `dsh-tui`，也可装给 `web`。
4. 配置重新设计成一份带版本号的 `dshc.toml`；dsh 自己的 `mcp-servers.json` / `cordis.patch.yml` 只读写不改结构。

### 非目标（本阶段明确不做）
- 不重写解甲内核（`dsh-purge-self`），保持 vendored、只经参数与环境驱动。
- 不做 Electron / asar 桌面支持（`surfaces.desktop` 显式 `unsupported`）。
- 不把技能按 profile 复制（`$DSH_HOME/skills` 共享）。
- 不接管 dsh 本身的会话执行逻辑，只做控制面。

---

## 2. 已定决策（未拍板时采用推荐值，可随时改）

| # | 决策 | 取值 | 理由 |
|---|---|---|---|
| D1 | daemon 形态 | **常驻**（`dshc serve`；后续可挂 systemd/launchd） | 多窗口共享一个状态源 |
| D2 | 桌面 / asar | **不支持**，能力矩阵标 `unsupported` | 避免"半支持" |
| D3 | MCP 网关 | **并入 daemon**（M4） | 子进程数与窗口数解耦 |
| D4 | 旧命令兼容 | **保留** `dshc status/purge/plugins/mcp` 等命令与输出 | 脚本不破 |
| D5 | 零第三方依赖 | 只用 Node 内置模块；事件流用 **SSE**（先），需要双向时再上 WS | 与现有仓库风格一致；SSE 无依赖 |
| D6 | 姿态 / 体检的目标 | **按出口**（tui + web 一次全管，面板不做 profile 选择） | 与统一清单"一份清单渲染到两端"同一模型；"选 profile"会把问题带回面板 |
| D7 | P7 运行时上下文 | **保留**（`includeRuntimeContext=true`），契约标 `tradeoff` | 关掉会丢整段运行时上下文（cwd / 时间 / 平台 / GUI 地址 / 大脑索引），代价大于收益 |
| D8 | dsh web 进程 | daemon **托管启停**（pid 文件 + 端口探测兜底，杀前核对命令行） | 对应 `[surfaces.web] restart = "process"`；终端手动起的也能停 |

---

## 3. 架构

```
dshc-tui      dshc-web(SPA)     dshc-cli        ← 客户端，可同时开 N 个
      └────────────┬────────────────┘
       协议：HTTP(REST) + SSE 事件流（契约唯一）
      ┌────────────▼────────────────┐
      │  dshc-daemon（唯一状态源）   │
      │  core（纯逻辑）/ ports / adapters
      └─────────────────────────────┘
```

三条硬规则：
1. `core` 不 import adapter、不 print、不读 `process.env`（一切输入由参数传入）。
2. `adapter` 只做发现/读写/执行，不做业务判断。
3. `clients` 不 import core，只认协议；**op 表只有一份**，CLI 参数、TUI 菜单、Web 按钮都由它生成。

### 3.1 协议（v1）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/schema` | op 表（前端用来生成菜单/按钮） |
| GET | `/api/state` | 全量状态快照 |
| GET | `/api/events` | SSE 事件流（`state.changed` + 心跳） |
| POST | `/api/commands` | `{id, op, args}` → `{id, ok, result, error}` |
| GET | `/healthz` | 存活探针 |

op（M0 只读部分）：`state.get` `hosts.list` `profiles.list` `purge.status` `plugins.list` `capabilities.get`

### 3.2 配置（`$DSH_HOME/dshc/config.toml`，M2 起生效）

```toml
version = 1
[core]     default_surface = "tui"
[surfaces.tui]      enabled = true  profile = "dsh-tui"  restart = "session"
[surfaces.web]      enabled = true  profile = "web"      listen = "127.0.0.1:8080"  restart = "process"
[surfaces.headless] enabled = true  profile = "headless" restart = "none"
[surfaces.desktop]  enabled = false
[purge]    roots = "all"  patch_set = "1.7.26"  auto_apply = false
[plugins]  default_surfaces = ["tui", "web"]
```

### 3.3 插件声明（`dshc` 字段，纯增量，不影响 dsh 加载）

```jsonc
"dshc": {
  "engines": { "dshc": ">=2.0.0" },
  "surfaces": {
    "tui": { "load": true, "contributes": { "statusBar": "./ui/statusbar.js" } },
    "web": { "load": true, "contributes": { "panel": "./ui/panel.js" } }
  }
}
```

---

## 4. 里程碑

### M0 — core + daemon 只读（已完成 2026-12-11）
- [x] 项目骨架（monorepo，零第三方依赖）
- [x] `core/registry/roots`：安装根发现（多根、realpath 去重、可写性）
- [x] `core/registry/profiles`：profile 枚举（bundles / 插件 / MCP 计数）
- [x] `core/registry/capabilities`：能力矩阵
- [x] `core/protocol`：op 表（唯一契约）
- [x] `core/state`：状态快照聚合
- [x] `core/ops/purge`：只读 status（按安装根）
- [x] `core/ops/plugins`：按 profile 列出已装插件
- [x] `daemon`：HTTP + SSE + `/api/commands`
- [x] `cli`：`status` / `state` / `serve` / `ops` / `version`
- [x] 单测：roots / protocol / state / server
- 验收：`curl :7788/api/state` 与 `dshc status` 信息一致；N 个客户端只触发一次探测

#### M0 交付记录（2026-12-11）
- 单测 21 个全绿（roots / protocol / state / server）。
- 实测：daemon `:7788` → `/api/state` 指纹 `b6ba5b65e5de`；`dshc status` 直连与走 daemon 两种模式都通；
  `/api/commands` 调 `purge.status` 返回 `59/74`；SSE `hello` 事件正常。
- **发现（需你知悉）**：机器上存在两份解甲内核，同名版本 `1.7.26-tui.2`：
  1. 已安装插件 `~/.dsh/profiles/dsh-tui/node_modules/dsh-purge-community` → 报 `59/74`；
  2. 旧仓库 `dsh-controller-tui/dsh-purge-self`（带未提交改动）→ 报 `60/74`。
  旧 `dshc` 用的是第 2 份，所以数字差 1。
- **决策**：v2 默认用**已安装插件**那份（与正在运行的插件一致），并在 `dshc status` 里显示
  `引擎 <包名> <版本>`；需要指定时用 `DSHC_PURGE_BIN`。M1 做输出对齐时按这个口径核对。
- **偏差**：事件流用 SSE（零依赖）而不是 WS；需要双向推送时再补 WS 通道。

### 竞品借鉴（2026-12-11 调研）
详见 [`RESEARCH-jailbreak-plugins.md`](./RESEARCH-jailbreak-plugins.md)。已确认要吸收的三块：

- **插件体检**：依赖 / `dsh.profile.bundles` / `cordis insert` 三项分开报（两个主流项目都踩过"装了不加载"）；
  所有 op 的错误带 `stage`（mount / match / emit），前端按 stage 给建议。
- **解甲四态 + 漂移**：`applied / pending / drifted / carrier_missing` 四态；
  锚点覆盖走 daemon 单一来源；写操作 fail-closed（原子写 + 失败回滚计数 + `baseline_lost` 单列）。
- **注入通道互斥**：配置里 `injection = patch | fetch | none`，UI 禁止两边同开；
  另提供"当前注入装配快照"视图（分段 + 体积），不用抓包。

### M1 — CLI 走 daemon（输出不变）
- [ ] `dshc status` 优先走 `/api/state`，daemon 不可达时降级直连 core
- [ ] `dshc purge status` 同形迁移
- 验收：与现仓库 `dshc status` 逐行对比一致

### M2 — TUI 客户端化（含解甲四态）
- [ ] 菜单由 `/api/schema` 生成
- [ ] 多开 5 个 TUI，daemon 侧 `purge --status` 只跑一次（缓存 TTL）
- 验收：`ps` 里不出现 N 份探测进程

### M3 — Web SPA（只读 → 写，含注入通道互斥与装配快照）
- [ ] 静态页 + `/api/state` 渲染（宿主/解甲/插件/能力矩阵）
- [ ] 写操作（purge apply/revert、插件安装）走同一 op 表
- 验收：浏览器与 TUI 状态实时一致

### M4 — MCP 网关并入 daemon
- [ ] 13 个 stdio 服务由 daemon 托管、单例
- [ ] 客户端连 `/mcp`（多会话复用）
- 验收：N=5 时 MCP 子进程数 = 13

### M5 — contributes 渲染
- [ ] 状态栏 / 面板 / 设置页三种槽位
- 验收：`dsh-quota` 在 TUI 出状态栏、在 web 出面板

---

## 5. 目录

```
packages/
  core/            @dshc/core        domain（registry / protocol / state / ops）
  daemon/          @dshc/daemon      HTTP+SSE 服务，组装 core
  cli/             @dshc/cli         argv → daemon（不可达时直连 core）
  tui/  web/       （M2 / M3 新增）
engine/            dsh-purge-self（M4 前不入库，运行时按路径发现）
```

## 6. 红线

1. 解甲内核不改，只经参数/环境驱动；补丁按安装根去重，不按 profile。
2. 技能共享、插件按 profile、重启语义按出口分派。
3. Web 写操作只允许 loopback + 同源。
4. op 定义只有一份；禁止三端各写一遍。

## 7. 回滚

每个里程碑独立提交、独立可回滚；daemon 起不来时 CLI 自动降级直连 core，不阻塞日常使用。
