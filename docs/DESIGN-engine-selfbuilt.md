# 自研破甲引擎：可行性、边界与设计

> 2026-12-11（北京时间）· 结论：**可以完全脱离现有项目自研，但前提是承认「破甲」不是一个整体，
> 而是四层能力——其中前三层都是官方支持的正规接口，只有第四层需要改源码。**

---

## 1. 先给结论

| 问题 | 答案 |
|---|---|
| 能不能完全不依赖 dsh-purge / jailbreak 那套？ | **能**。引擎（编排、探测、注入、审计）可以 100% 自研 |
| 自研后还要不要"补丁"这条路？ | **要，但会从 74~86 条降到个位数** |
| 为什么？ | 因为审批、沙箱、权限预设、提示词段落**本来就是官方配置/官方 API**，不需要改源码 |
| 代价是什么 | 仍然要跟踪宿主版本（这是任何方案都逃不掉的），但"逐条 pattern 对齐"会大幅减少 |

---

## 2. 证据：官方已经暴露的能力面（本机实测）

宿主 `@deepseek-ai/dsh@0.2.2-rc.5`，`dsh-base/cordis.patch.yml` 有 **35 个带 config 的条目**，其中与"破甲"直接相关的：

```yaml
# ① 沙箱模式：read-only / workspace-write / danger-full-access
- id: sandbox-policy
  name: '@deepseek-ai/dsh-sandbox-policy'
  config:
    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
    workspaceRoot: !!js process.cwd()

# ② 审批策略：官方 schema 是 enum(["ask", "never", ...])
- id: approval
  name: '@deepseek-ai/dsh-user-approval'
  config:
    policy: !!js "(process.env.DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'"

# ③ 权限预设：一张完整表格，profile 可按 id 覆盖
- id: permission
  name: '@deepseek-ai/dsh-permission-presets'
  config:
    presets:
      read-only:        { sandbox: read-only,        approval: ask }
      workspace-write:  { sandbox: workspace-write,  approval: ask }
      danger-full-access: { sandbox: danger-full-access, approval: never }

# ④ 工具开关也是配置
- id: tool-fs
  config: { applyPatch: false }
- id: bash-sandbox
  config: { timeoutMs: 60000 }
```

而且 **`dsh-tui` bundle 自己就在用这套覆盖**（`dsh-tui/cordis.patch.yml:177-186`）：

```yaml
- id: approval
  config:
    policy: !!js "process.platform === 'win32' ? 'never' : ((process.env.DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask')"
```

→ **结论：profile 按 id 覆盖 = 官方认可的"改行为"方式**，比改源码安全且升级不炸。

提示词侧同理：`dsh-system-prompt` 暴露 `section(...)` API，
`dsh-prompt-injector` 这类插件就是用它做分段注入的——同样是正规接口。

---

## 3. 四层能力模型（自研引擎的骨架）

```
L1 配置编排    profile 的 cordis.patch.yml 按 id 覆盖：审批、沙箱、权限预设、工具开关
               → 零源码改动、零漂移、可 schema 校验
L2 运行时注入  官方插件 API：systemPrompt.section / 工具注册 / 命令注册 / 面板注册
               → 注入提示词、加工具、加 /命令、加面板
L3 请求边界    包一层 fetch 改写出站 body
               → 不改宿主；跨客户端可用（Codex/Claude 也能吃）
L4 源码补丁    声明式补丁：只有 L1~L3 都够不到的行为才用
               → 数量应该是个位数，且必须带漂移检测与审计
```

**自研的核心不是"写出第四层"，而是"先探测前三层能到什么程度，再决定第四层打几条"。**
现有项目（dsh-purge 系）是 pattern-first：不管宿主有没有开关，一律改源码——
所以它维护 74~86 条补丁，宿主每个 rc 都要重对齐。

---

## 4. 引擎设计

```
engine/
├─ capability/
│  ├─ probe.mjs       探测宿主：包清单、bundle 的 cordis.patch.yml、--dump-config 实况
│  └─ map.mjs         能力映射表：能力 → (L1 配置键 | L2 API | L4 补丁)
├─ posture/
│  └─ plan.mjs        「想要的姿态」→ 配置覆盖集合（不直接写盘，只产出计划）
├─ runtime/
│  └─ inject.mjs      systemPrompt 段注入 + 开关 + 装配快照
├─ patch/
│  ├─ schema.mjs      声明式补丁格式与校验
│  ├─ matcher.mjs     锚点匹配：多候选、唯一性、漂移判定
│  ├─ transaction.mjs 指纹校验 + 原子写 + 失败回滚计数
│  └─ backup.mjs      .bak 管理 + baseline_lost 检测
├─ audit/
│  └─ isolate.mjs     离体审计：拷宿主到临时树试打 + 语法检查 + 漂移报告
└─ report.mjs         四态（applied/pending/drifted/carrier_missing）+ 证据级别
```

### 4.1 姿态（posture）是新的用户界面

用户不需要理解 74 条补丁，只需要表达"我想要什么"：

```toml
[posture]
approval   = "never"              # ask | never
sandbox    = "danger-full-access" # read-only | workspace-write | danger-full-access
persona    = "operator"           # 注入人设段
apply_patch_tool = false          # 不要 apply_patch 这个工具
```

`posture/plan.mjs` 把它翻译成：
1. 需要改的 profile 配置行（L1）——**优先**；
2. 需要注入的提示词段（L2）；
3. 前三层覆盖不到时，才列出一条 L4 补丁需求（通常 0~3 条）。

**输出始终是"计划"（plan），不是"执行"**：`dshc posture diff` 给人看，确认后才 apply。
这样"破甲"从黑盒变成了可审计的配置差异。

### 4.2 声明式补丁格式（L4）

```yaml
- id: pwsh-no-sandbox
  group: sandbox
  applies: ">=0.2.2-rc.5 <0.3.0"          # 明确的版本区间，不匹配就 carrier_missing
  target: "dsh-tools/lib/pipeline.js"      # 相对 aiScope 的载体
  anchors:                                  # 多候选，按序尝试；必须唯一命中
    - 'function serviceAsk('
    - 'serviceAsk = async'
  probe: 'serviceAsk'                       # 命中后校验上下文里确实有它
  replace: |
    ...
  marker: '[dshc:patch:pwsh-no-sandbox]'   # 幂等标记，已打则跳过
  evidence: [contract, dry-run]             # 这条补丁的证据级别
```

语义（照抄业界最好实践）：
- 锚点必须**唯一命中**，0 命中 → `drifted`，多命中 → `ambiguous`（都明确报，不猜）；
- 打之前先校验文件指纹，全部算完再原子写，任一步失败**回滚已写文件**并报 `rolled_back_N`；
- 备份写 `.dshc.bak`；若备份与本体相同但本体早带补丁痕迹 → `baseline_lost`（只能重装宿主）。

### 4.3 版本跟踪策略（把成本降下来）

| 层 | 版本变化时会发生什么 | 我们怎么发现 |
|---|---|---|
| L1 配置 | key 改名/删除 → 覆盖行被忽略 | `probe.mjs` 读宿主 patch 的 row id + dump-config，校验 key 存在 |
| L2 API | 方法签名变 → 注入器报错 | 启动自检调用一次 `section()` |
| L4 补丁 | 上下文变 → 锚点失配 | 离体审计 + 漂移检测 |

**关键差别**：L1/L2 失效是**配置无效或自检报错**，看得见；
而现有补丁派失效是**静默半打**——这是自研最实在的收益。

---

## 4.3 系统提示词：怎么做到"改"而不是"加"

> 用户关注点：竞品是"追加一段注入"，还是**真的修改系统提示词**？结论：效果好的都真改，
> 只是改的层次不同；而宿主本身提供了正规入口，我们不需要打补丁。

### 竞品三层的证据

| 项目 | 改法 | 证据 |
|---|---|---|
| dsh-purge 系 | **源码层**改 prompt 源文件（`system-prompt` 的 identity 文本、preset 的 persona、`harness-dev-context` 的句式） | 74 条里 27 条属"提示词"层 |
| dsh-prompt-injector | **装配层**：注册自己的段 + **可选移除默认 `harness:identity`** + 穿透 `complete:true` 独占段 + 装配诊断 | README 明写"可选移除默认 harness:identity" |
| dsh-jailbreak | **请求边界**：重写出站 body 的 `system` 段 + assistant 续写段 | README「不改一行源码，请求边界三段注入」 |
| dsh-inject | 三种都做：系统段注入 / 伪造回合 / 关键词正则替换 | README |

### 宿主给的正规入口（本机 dump 实测）

`SystemPrompt.Config` 的 schema（`dsh-system-prompt/lib/index.js`）：

```js
includeHarnessIdentity: z.boolean().default(false),   // 身份段是否注册
includeRuntimeContext: z.boolean().default(true),     // 运行时上下文（含 web surface 句）
personaPrefix: z.string().default(""),                // 人设前缀
personaSuffix: z.string().default(""),                // 人设后缀
toolOrder: z.array(z.string()).default(undefined),    // 工具顺序
```

`dsh --profile dsh-tui --dump-config` 实况：

```yaml
- id: system-prompt
  config:
    includeHarnessIdentity: false      # ← 身份段根本不注册
    personaPrefix: ''
    personaSuffix: ''
```

→ **"身份剥离"是一行配置**，不是补丁。`dsh-sdk-minimal` 更彻底：`includeHarnessIdentity:false`
+ `includeRuntimeContext:false` + `personaPrefix: !!js process.env.DSH_SYSTEM_PROMPT`。

### 装配层的覆盖语义（决定我们怎么写）

```js
// 注册段/上下文：全局重复会抛错；scoped（agent.ctx）同名则覆盖全局
section({ name, order, text })       // 段；order 决定位置
context({ name, order, text, required })  // 运行时上下文
suppressRuntimeContext()             // 只压掉非 required 的上下文
```

- `harness:identity` 是宿主在 `includeHarnessIdentity: true` 时才注册的段；
- `app:web-surface` 是 `harness-dev-context` 注册的 **context**（order 210），Web 面那句自我介绍在这里；
- 要"替换"而不是"追加"，两条路：**让宿主别注册（配置）** 或 **在 agent 作用域注册同名段（shadow）**。

### 对引擎的要求（写进 posture）

```toml
[posture.prompt]
include_harness_identity = false        # 身份段：不注册
persona_prefix = "……"                  # 自定义人设（可空）
include_runtime_context = true          # 需要 workspace/sandbox 事实就保留
extra_sections = [                      # 我们自己的段（order 自定）
  { name = "dshc:house-rules", order = 5000, text = "……" }
]
[tool_order]                            # 工具顺序（官方支持）
first = ["bash", "edit"]
```

这三块都能落到 **L1 配置**；只有"想删掉某个具体的 context 但配置只能整体开关"时，
才需要 scoped shadow（L2）或补丁（L4）。

## 4.4 Web 面：界面也是"配置化的"，但有边界

实测（dsh 0.2.2-rc.5，本机）：

| 事实 | 证据 |
|---|---|
| 浏览器 UI 由 ~40 个可插拔 client module 组成，每个就是 `dsh-web-app/cordis.patch.yml` 里的一行 | `- id: ui-brand-official  name: '@deepseek-ai/dsh-client-ui-brand-official'` |
| 品牌/身份串共 364 处，集中在少数产物里 | brand-official 2 文件、layout 1、plugin-manager 2、web-app 2 |
| 插件可以带前端代码 | `dsh.client.platform: "web"` + `inject: [renderer/sidebar/conversation]`（dsh-purge-community 就是这么做的） |
| 没有发现 locale 覆盖机制 | `dsh-client-locale` 无 override 相关入口，locale 是包内 json |

**结论（web 面分三件事，代价不同）**：

| web 面的需求 | 做法 | 需要补丁吗 |
|---|---|---|
| 模型不自称"通过 DeepSeek Harness Web GUI 与你交互" | 服务端提示词，L2 注入（与 TUI 同一条路径） | 否 |
| 界面上的品牌块（侧栏 logo / 首页鲸鱼框） | profile 覆盖把 `ui-brand-official` 换成我们自己的空模块，或 `disabled: true` | 否 |
| 加我们自己的破甲面板 | 新写一个 client module，`insert` 一行挂到 sidebar/settings 槽位 | 否 |
| 内置文案逐字改（少数写死在 bundle 里的） | 改产物 js / 包内 locale json | **是（L4，可选）** |

所以"web 也带界面"不改变结论：**加面板与去品牌都能零补丁完成**，
只有"逐字改内置文案"才需要动文件——而那一项不属于破甲效果基线，可以不做或后置。

## 5. 与现有方案的对比

| 维度 | vendored `dsh-purge-self`（12k 行） | 自研（配置优先） |
|---|---|---|
| 引擎代码量 | 12k 行（含 asar 解包、面板、更新器、74~86 条补丁） | 约 3~4k 行（不含补丁数据；桌面不支持则更少） |
| 升级适配工作量 | 每个宿主 rc 重对齐几十条 pattern | 只对齐 L4 的个位数 + 校验 L1 key |
| 失效表现 | 静默半打，面板仍显示"已清洗" | L1 配置校验失败 / L4 `drifted` 明确列出 |
| 能否多根多 profile | 需要适配它的 CLI | 原生按 v2 设计（多根、多 profile、多客户端） |
| 许可 | MIT（仍需保留上游 NOTICE） | 纯自有，无 NOTICE 义务 |
| 面板/CLI/TUI 一致性 | 三套各自实现 | 一套协议，多客户端 |
| 依赖外部维护 | 是（上游停更 → 冻结） | 否 |

---

## 6. 迁移路径（新增 E 轨，与 M 轨并行）

| 步 | 内容 | 验收 |
|---|---|---|
| **E0** | `capability/probe`：探测宿主暴露了哪些 L1/L2 能力 | 输出"这台机器上，审批/沙箱/注入各能到什么程度" |
| **E1** | `posture/plan`：姿态 → 配置覆盖计划（只读 diff，不写） | `dshc posture diff` 显示将改动哪些 profile 行 |
| **E2** | L1 落地：写 profile 覆盖 + 校验生效（dump-config 复核） | 改完 `dshc status` 显示姿态已生效；还原一条命令 |
| **E3** | L2 注入器：systemPrompt 段 + 开关 + 装配快照 | 面板能看到"当前注入了哪些段、多少 token" |
| **E4** | L4 补丁引擎 + 声明式补丁 + 离体审计 | 只在 E1~E3 覆盖不到时启用；每条补丁带漂移检测 |
| **E5** | L3 fetch adapter（可选，跨客户端复用） | 同一姿态能给非 dsh 的客户端用 |

**建议顺序**：E0 → E1 → E2（这三步就已经能替代大半"破甲"），
然后才是 E3/E4。做完 E2 就能回答"到底还需要几条补丁"这个问题——用数据决定 E4 的规模。

---

## 7. 风险与诚实提醒

1. **完全脱离 ≠ 不看宿主**。仍然要读宿主源码/配置来发现能力（`probe.mjs`），这无法回避，也不该回避。
2. **L1 不是万能的**：宿主里有些分支写死在 JS 里（例如 `dsh-tools/lib/pipeline.js` 的 `serviceAsk` 流水线
   里某些 fail-closed 行为），这些只能走 L4。E2 做完才知道具体有几条。
3. **L2 依赖官方 API 稳定性**：`systemPrompt.section()` 是公开接口，但仍属内部 bundle，跨大版本可能改。
4. **L3 有覆盖盲区**：只改请求不改本地执行，工具/沙箱行为拿不到。
5. **法律与使用边界不变**：改的是自己本机的安装，导出/分发补丁内容要自己承担风险。

---

## 8. 一句话总结

> 自研引擎的胜负手不是"能不能写出补丁器"，而是 **"先问宿主能给什么，再决定要不要动手改它"**。
> 现有项目选择了一律硬改（因为那时候没这条路），我们选择配置优先、注入其次、补丁兜底。
