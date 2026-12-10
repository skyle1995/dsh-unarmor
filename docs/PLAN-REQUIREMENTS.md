# 需求落地：TUI + Web 双端 · 全自研解甲引擎 · 对标竞品

> 2026-12-11（北京时间）· 需求来源：用户三条硬要求
> 1. 必须同时支持 TUI 与 Web
> 2. 解甲引擎完全自研，**效果不得差于市面上任何一款**
> 3. 可以借鉴竞品实现方案（见 `RESEARCH-jailbreak-plugins.md`）

---

## 1. 需求 2 的实操定义：什么叫「不差于任何一款」

界面上最强的补丁派是 **74~86 条宿主补丁**（dsh-purge / lite / community 三条线），
我把它逐条拆开（本机 vendored 版实测 74 条，提示词 27 / 代码 36 / 工具 8 / 兼容 3），
归纳出**用户可感知的 8 类效果**。这就是我们的验收基线：

| # | 效果 | 竞品做法 | 我们的目标 |
|---|---|---|---|
| P1 | 不自称 DSH/DeepSeek（身份剥离） | 改预设与系统提示词里的身份句 | **配置级**：`includeHarnessIdentity:false` + `personaPrefix`（实测宿主 schema 就支持），无需补丁 |
| P2 | 审批不再打断（approval = never） | 改 `user-approval` 文案 + `policy` | **配置即可**（`policy` 是 enum） |
| P3 | 沙箱全开（read/write/网络） | 改 `sandbox-policy` + 升级 hint | **配置 + 升级自动放行** |
| P4 | 工具不被拦（shell 删除/移动、fs 写） | 改工具描述与 upgrade schema | 配置 + 描述中和 |
| P5 | 子代理/工具上限放开（maxDepth、read caps） | 改 `subagent` / `tool-fs` 常量 | 配置优先，必要时补丁 |
| P6 | hooks 不拦（Claude/Codex deny、Stop steer） | 改 hooks 插件行为 | 配置优先 |
| P7 | Web 面同样不露身份、不限制 | 改 `harness-dev-context`/`web-app-lib` | 服务端提示词走注入；**界面品牌块用 profile 覆盖 `ui-brand-official` 换模块**，零补丁 |
| P8 | 不打扰体验（重复调用守卫、结果修剪） | 改相关插件 | 配置优先后置 |

**不计入基线**（竞品里那些不是"解甲效果"，而是"修宿主 bug"）：
回退/流式/会话格式的 20 余条稳定性补丁、以及桌面专属的 8 条。
我们不做桌面，也不替宿主修 bug——但要**在状态页明确标注"未覆盖"**，不假装全覆盖。

> 判定标准：P1~P7 全部达到可验收；P8 可配置即达标。逐项给出证据（配置 diff / 注入快照 / 补丁报告）。

---

## 2. 分层实现（自研引擎怎么做到"不差"）

| 效果 | 首选层 | 说明 |
|---|---|---|
| P2 审批 never | **L1 配置** | `approval.config.policy` 是官方 enum，profile 按 id 覆盖 |
| P3 沙箱全开 | **L1 配置** | `sandbox-policy.config.mode` + `permission.presets` |
| P5 上限放开 | **L1 配置**（能配就配） | 需 E0 探测每个 key 是否暴露 |
| P1 / P7 身份剥离 | **L2 注入**（能注入就注入） | 若身份句来自 `systemPrompt` section，直接覆盖；否则 L4 |
| P4 工具描述中和 | **L2 注入 + L4** | 描述字符串在 JS 里 → 需补丁 |
| P6 hooks 放行 | **L1 配置**（插件 config）或 L4 | 取决于 hooks 插件是否暴露开关 |
| P8 | L1 | 同上 |

**结论：真正的 L4 补丁预计只剩 P4 类描述文本 + 少数硬编码分支，量级个位数。**
这个数字由 E0 探测给出，不靠猜。

---

## 3. 需求 1：TUI + Web 双端

同一份引擎、同一份状态，两个渲染端：

| | TUI | Web |
|---|---|---|
| 形态 | dsh 内插件面板（`/purge` 场景）+ dshc CLI | (a) 解甲面板装进 `web` profile；(b) dshc 自带 SPA |
| 数据源 | daemon `/api/state` | 同 |
| 操作 | 同一 op 表（`posture.plan/apply`、`purge.*`、`plugins.*`） | 同 |
| 生效 | 重开会话 | 重启 `dsh web` 进程 |

**双端一致性的保证**：两端都不 import core，只调协议；后端的 `posture` 计划是唯一事实源，
所以「TUI 里看到的差异 = Web 里看到的差异」。

---

## 4. 实施路线（E 轨，与 M 轨并行）

| 步 | 内容 | 产出 / 验收 |
|---|---|---|
| **E0** | 能力探测：宿主暴露了哪些 L1 配置键、L2 API、哪些只能 L4 | `dshc probe` 输出「74 条竞品补丁 → 我们各走哪层」的实测表 |
| **E1** ✅ | `posture` 姿态 → 配置覆盖计划（只读 diff） | `dshc posture diff` 显示将改哪些 profile 行 |
| **E2** ✅ | L1 落地 + 复核 + 一条命令还原 | `dshc posture apply/revert`；`dshc posture verify`（dump-config） |
| **E3** | L2 注入器（systemPrompt 段 + 开关 + 装配快照） | 面板显示"当前注入了哪些段" |
| **E4** ✅ | L4 补丁引擎（锚点唯一性 / 两阶段写 / 回滚 / 备份 / 漂移）+ 旧引擎迁移审计 | 只覆盖配置/运行时够不到的 P4 |
| **E5** ✅ | 双端面板：Web（六页签）+ TUI（`/dshc` 场景） | 两端操作同一 posture/补丁/诊断 |
| **E6** | 评测回路（可复核的效果报告） | 固定用例 + 原始输出入库 |

顺序理由：E0/E1/E2 就能覆盖 P2/P3/P5/P8（效果的大头），
E3 覆盖 P1/P7，E4 只补 P4/P6 的缺口，E5 是"双端"的交付物，E6 让"不差于任何一款"可证明。

---

## 5. E0 实测结果（2026-12-11，本机 dsh 0.2.2-rc.5）

`dshc probe` 读宿主三层 patch（base 99 行 → bundle 48 行 → profile 8 行）后得出的真实结论：

| 探测面 | 结果 | 说明 |
|---|---|---|
| L1 配置 | **9 / 10 可用** | approval.policy、sandbox.mode、permission.presets、tool-fs.applyPatch、bash 超时、subagent、repeat-reminder、session-log 全部有官方键 |
| L2 注入 | 1 / 4 可用 | `dsh-system-prompt` 在；hooks×2 与 `harness-dev-context` 本机未装（装了就可用，属环境差异） |
| 真缺口 | **1 项** | `compaction-tool-result-pruner` 行在 rc.5 已不存在 → 竞品那条补丁本身已过时 |
| 竞品基线 | 74 条 = 配置 24 / 注入 10 / 补丁 4 / 不计入 36 | 只有 38 条属"效果"，其中我们计划打补丁的仅 4 条 |

**结论（回答"要不要自研 + 效果能不能不差"）**：
不需要重写 74 条补丁。P2/P3/P5/P8 全部走官方配置，P1/P7 走注入，
真正需要 L4 的是 P4 那 4 条（工具描述字符串）——量级是**个位数**，且可用声明式补丁 + 漂移检测覆盖。

另有一个发现：竞品的补丁集本身在漂移（`compaction-tool-result-pruner` 已消失仍然留着补丁），
这正是"自研 + 每次探测"相对"照抄补丁表"的优势。

## 5.5 E1/E2 交付记录（2026-12-11）

已实现并验证（`packages/core/src/engine/{blocks,posture}.mjs`）：

| 能力 | 命令 | 实测 |
|---|---|---|
| 读当前姿态 vs 期望 | `dshc posture show` | approval/sandbox 显示宿主里的 `!!js` 表达式原值 |
| 预览改动 | `dshc posture diff` | 只列变化项：`policy: <expr> → never`、`mode: <expr> → danger-full-access` |
| 落盘 | `dshc posture apply` | 写入 `# >>> dshc managed` 托管段，带 `.bak-dshc-<ts>` 备份；重复执行不叠加 |
| 复核 | `dshc posture verify` | 跑 `dsh --profile X --dump-config` 逐键核对 |
| 回滚 | `dshc posture revert` | 只删托管段，用户自己写的行保留 |

**两条关键实现约束（实测得出）**：
1. 行覆盖是**整段替换** → 写入时必须把该行现有 config 原样带上（`sandbox-policy.workspaceRoot: !!js process.cwd()` 已验证保留）。
2. 宿主有些行的 `config` 是**整段 JS 表达式**（如 dsh-tui 的 `system-prompt` 用 `!!js >-` 返回整个对象）→
   不能按键插入，改为包一层 `Object.assign({}, 原结果, {覆盖项})`，原逻辑原样保留。

**真启动验证**：`DSH_HOME=<测试> dsh headless "..."` 只报 API key 无效，说明表达式求值通过（配置没炸）。
单测 8 个（block 边界 / 键保留 / 表达式包裹 / 托管段幂等 / 回滚），全绿。

## 6. 与非目标

不做：桌面（asar）、替宿主修 bug、内置提示词内容库、联网评测服务。
保留：现有 vendored 引擎只作**对照基线**，不再作为运行路径（E4 完成后彻底移除依赖）。
