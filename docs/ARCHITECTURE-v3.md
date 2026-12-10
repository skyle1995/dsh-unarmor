# v3 架构：可维护优先（应对 dsh 架构变动 · 技能与扩展支持）

> 2026-12-11（北京时间）· 需求：**方便维护、后期更新（哪怕 dsh 架构变动）、技能支持、扩展支持**
> 结论：把"能力"从代码里抽出来，变成**可声明、可探测、可降级、可自检**的东西。

---

## 1. 四个设计原则

| 原则 | 具体做法 | 为什么能抗变动 |
|---|---|---|
| **① 能力契约** | 每个解甲效果声明为一条 `capability`，带**四层实现链**（配置 → 运行时 → 请求边界 → 源码补丁），每层自己声明 `detect()` | dsh 改了实现，只要还有任意一层活着，能力就不丢；全丢时 `doctor` 会明确报"失效" |
| **② 探测优先于假设** | 任何写入前先探测；任何状态都来自探测结果而非写死 | dsh 换 key、换 API、换目录，探测能发现，不会静默半打 |
| **③ 写入声明化** | 不写"if 是 dsh 0.2.2 就打这条"，只写"我要 approval=never"；由 planner 翻译成当前版本能用的手段 | 版本适配只发生在 planner，不在业务代码 |
| **④ 失效要响** | 补丁打不上→`drifted`；配置键消失→`key-absent`；插件没加载→`not-loaded`；全部进 `doctor` | 竞品最大的坑是"看着成功其实没生效"，我们把它做成硬性检查 |

---

## 2. 四层实现链（能力如何抗架构变动）

```
capability: approval.never
  ├─ L1 config      approval.config.policy = never            ← 官方 enum，最稳
  ├─ L2 runtime     （无）                                     ← 不需要
  ├─ L3 request     （无）                                     ← 不需要
  └─ L4 patch       （无）                                     ← 不需要

capability: tool.description.neutral
  ├─ L1 config      （宿主没暴露）                              ← 不可用
  ├─ L2 runtime     （描述字符串不在 prompt 段里）               ← 不可用
  ├─ L3 request     （可以改写 system，但改不了工具 schema 描述）  ← 部分
  └─ L4 patch       pattern/replacement                        ← 兜底
```

引擎规则：

1. **从上往下取第一个可用的层**（planner 决定，不写死）。
2. 每层执行前 `detect()`；返回 `full / partial / unavailable`。
3. 打不上的层不静默跳过：记 `drifted` / `key-absent`，进 `doctor` 报告。
4. **降级不降效果**：L4 失效时若 L3 可覆盖，自动切 L3（并告知"效果可能打折"）。

> 这就是"dsh 大改架构"时的生存策略：它改得再狠，也不太可能同时废掉配置、运行时 API、网络请求三层。

---

## 3. 模块划分

```
packages/core/src/engine/
  contract.mjs   能力契约：capability → 分层实现 + detect()
  probe.mjs      宿主探测（已有）
  posture.mjs    姿态 → 计划 → 落盘/回滚/复核（已有）
  steps.mjs      执行单元：config-step / inject-step / patch-step（扩展点）
  patch/         声明式补丁：schema / matcher / transaction / backup / reanchor
  doctor.mjs     体检：把"哪里坏了、怎么修"一次说清
```

**扩展点（第三件需求）**：新能力 = 新增一条 `contract` 条目 + 若干 `step`，**不改核心**。
外部插件也能注册能力：`dshc.capabilities[]` 字段 + 一个 step 模块路径。

---

## 4. dsh 升级时的完整流程（维护主场景）

```
dsh 升级（npm i -g）
   │
   ├─ dshc doctor
   │     ├─ 宿主版本变了？ → 对照 compat 矩阵，给出"已验证/未验证"
   │     ├─ 配置层：行/键还在吗？        → key-absent 就报，计划里自动换层
   │     ├─ 运行时层：systemPrompt API？ → 自检调用一次
   │     ├─ 补丁层：锚点还命中吗？      → drifted，给出候选锚点
   │     └─ 插件/技能：装了但没加载？    → not-loaded / broken-link
   │
   ├─ dshc posture diff     → 看计划怎么变（可能从 L4 降到 L1，或反之）
   ├─ dshc posture apply    → 重新落地（托管段替换，幂等）
   └─ dshc postture verify  → dump-config 核对
```

**关键**：升级后不需要人肉判断"哪条补丁失效"，`doctor` 直接列出，并提供修复命令。

---

## 5. 技能支持（skills）

| 能力 | 命令 | 说明 |
|---|---|---|
| 清单 | `dshc skills list` | 按 profile 列已装技能 + 来源（本地/仓库/git） |
| 体检 | `dshc skills doctor` | 软链断了、目标不存在、跨 profile 重复、体积异常 |
| 安装/归档 | `dshc skills install/archive` | 走 `$DSH_HOME/skills` 共享目录，不按 profile 复制 |

设计要点：技能是**共享资源**（`$DSH_HOME/skills`），插件才按 profile 装。doctor 要把这条规则检查出来
（例如发现某 profile 下重复放了技能 → 报 warn）。

## 6. 扩展支持（plugins / steps）

插件声明（纯增量，不影响 dsh 加载）：

```jsonc
"dshc": {
  "engines": { "dshc": ">=0.2.0", "dsh": ">=0.2.2-rc.5" },
  "surfaces": {
    "tui": { "load": true, "contributes": { "commands": ["./ui/cmd.js"] } },
    "web": { "load": true, "contributes": { "panel": "./ui/panel.js" } }
  },
  "capabilities": [                     // 插件可以贡献解甲能力（扩展点）
    { "id": "hooks.deny.bypass", "layer": "config", "step": "./steps/hooks.mjs" }
  ]
}
```

`dshc plugins verify` 检查三件事（竞品都踩过）：依赖在不在、`dsh.profile.bundles` 有没有、
`cordis insert` 能不能生效。

---

## 6.5 D1/D2 交付记录（2026-12-11）

`dshc doctor` 已可用，本机实测输出：

```
结果 ok=9 warn=8 error=0  ·  能力 full=2 partial=5 none=0
✔ 数据目录 /home/agent/.dsh
✔ 宿主 dsh 0.2.2-rc.5
✔ 配置层 base:99 行 → bundle:48 行 → profile:8 行
✔ P2 审批不打断       走 config（full）
✔ P3 沙箱全开         走 config（full）
! P1 身份剥离         走 config（partial）：行在，可写键，待 verify
! P4 工具描述         走 fetch（partial）
! P7 Web 面           走 config（partial）
✔ 技能目录 52 个技能
✔ 插件装载 10 条依赖
· L4 补丁引擎 未实现
```

其中「partial」是**有意设计**：宿主有那一行（能写），但当前配置里还没写这个键 → doctor 报
"可达成、待 verify"，而不是假装 ok 或假装失败。

**能力契约**（`engine/contract.mjs`）已把 8 条效果声明成"分层链"，`doctor` 与 `posture` 共用同一份数据；
新增能力＝加一条契约，不改引擎代码。

## 6.6 产品形态：CLI 只留三步，其余进面板（2026-12-11）

| 终端 | 面板（`dshc serve` → http://127.0.0.1:7788/） |
|---|---|
| `dshc install` 初始化 | 概览：宿主 / profile / 解甲内核 / 日志 |
| `dshc repair` 体检+自修 | 解甲能力：8 条效果的层次与状态 |
| `dshc uninstall` 还原 | 姿态设置：审批 / 沙箱 / 身份 / 人设 / 运行时上下文 + 预览·应用·回滚·复核 |
| `dshc serve` 起服务 | 技能：列表 / 安装 / 归档（含断链标记） |
| `dshc doctor` 只诊断 | 插件：列表 / 安装 / 三查 |
| | 诊断：doctor 全量结果 + 修复建议 |

**安全约束（实测踩坑后加的）**：daemon 在 `/healthz` 暴露自己的 `dshHome`；
客户端的 `DSH_HOME` 与它不一致时**拒绝走 daemon、改为直连**，
避免"命令行指向 A 目录、后台在改 B 目录"（这个坑已经踩过一次，真实配置被误改后已自动回滚）。

## 6.7 旧引擎彻底移除（2026-12-11）

| 面 | 清理内容 |
|---|---|
| 代码 | 删 `ops/legacy.mjs`、op `legacy.status` / `legacy.run`、`state.legacy`、`findLegacyBin`、环境变量 `DSHC_LEGACY_BIN`、`patches.audit`（旧引擎残留审计） |
| 面板 | TUI 菜单「补丁：状态 + 旧引擎残留」→「补丁：状态」；Web 概览去掉旧引擎两行、补丁页去掉残留文案 |
| 磁盘 | 删 `~/.dsh/dshc-backups/`（19 MB：旧引擎还原源 tar、旧数据目录、配置快照）与宿主内全部 `.dshpurge.bak`（18 个） |
| 验收 | `grep -r "legacy\|dshpurge"` 代码零命中；`/api/state` 无 `legacy` 字段；面板 0 处「旧引擎」；单测 65/65 |

> 保留项：`~/.dsh/prompt-inject.md`（现行注入正文，用户文件）与 `prompt-inject.md.disabled-123143`
> （旧注入文本，之前明确要求保留）。除这两份用户文件外，旧引擎在本机已无任何痕迹。

## 7. 里程碑（按你的优先级重排）

| 步 | 内容 | 为什么这个顺序 |
|---|---|---|
| **D1** ✅ | `doctor` 体检（宿主/配置层/姿态/技能/插件/能力分层） | 维护的主入口，先有"哪里坏了" |
| **D2** ✅ | `contract` 能力契约（8 条效果 × 分层链） | 扩展点；`posture`/`doctor` 共用一份数据 |
| **D3** ✅ | `skills` 列表/安装/归档/恢复/删除 + 断链体检 | 你的第三件需求 |
| **D4** ✅ | `plugins` 安装/卸载 + 三查（依赖 / bundle patch / insert 行） | 扩展支持落地 |
| **D5** ✅ | L4 补丁引擎（锚点唯一性 / 两阶段写 / 回滚 / 备份 / 漂移）/ 旧引擎迁移审计 | 补上配置够不到的 P4 |
| **D6** ✅ | 双端面板：Web（六页签）+ TUI（`/dshc` 全屏场景） | 展示层，数据都走同一套 API |

E3（自研注入器）暂缓：身份/人设已能用配置解决，等真的需要"自己的提示词段"再做。

### D5/D6 交付记录（2026-12-11）

补丁引擎（`engine/patch.mjs`）：

| 机制 | 实现 |
|---|---|
| 锚点唯一性 | 0 命中 → `drifted`（并区分"宿主改版"与"旧引擎已改过"），多命中 → `ambiguous`，都不写 |
| 幂等 | 替换文本已在 → `applied`，重复 apply 不叠加 |
| 两阶段写 | 先全部校验，再逐文件原子写；失败回滚本次已写文件并计数 |
| 备份 | `<file>.dshc.bak`，`revert` 还原；旧引擎的 `.dshpurge.bak` 单独审计不计入 |
| 迁移审计 | 扫 `.dshpurge.bak` 对当前文件逐行比，报"旧引擎改了哪些、多少行" |

实测（本机）：两条 P4 补丁均为 `drifted`，原因正确识别为**旧引擎已改过这些文件**；
审计显示"旧引擎残留 44/62 个文件仍有差异"，并给出"先 legacy revert 再 apply"的路径。

面板：Web 增加「补丁」页（状态/应用/还原 + 残留审计）；TUI 插件 `plugins/dshc-tui`
（`/dshc` 全屏菜单：打开/关闭解甲、复核、补丁、诊断），与 Web 共用 `/api/commands`。
单测 54/54。

---

## 8. 不变的底线

- 不改 dsh 的发布物；补丁只作为最后一层，且必须可还原、可检测。
- 技能共享、插件按 profile、补丁按安装根（三件事的粒度不能混）。
- 所有写入都有备份、幂等、可回滚。
- 报告口径：`ok / warn / error` + 一句人话 + 一条修复命令。
