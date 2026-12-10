# 调研：市面上的「破甲」插件都怎么实现的

> 调研日期：2026-12-11（北京时间）· 范围：DeepSeek Harness（DSH）生态为主，外加通用 AI 客户端同类工具
> 目的：给 dsh-controller-v2 找可借鉴的工程做法（不是抄内容，是抄结构）
> 方法：关键词矩阵检索（dsh 破甲 / DSH jailbreak / pojiа / prompt injection plugin / 越狱插件 / 红队评测插件）
> + 逐个读仓库 README 与目录结构。以下信息以各仓库自述为准，未逐个跑通验证。

---

## 1. 生态地图

### 1.1 DSH 生态（直接同类）

| 项目 | 路线 | 规模 | 许可 | 关键特征 |
|---|---|---|---|---|
| `qiuqianyi66/dsh-purge`（上游 YuJunZhiXue） | **宿主补丁派** | 82 补丁 / 65 载体 | Apache-2.0 | 离体审计、四级证据、`compat.json` 机器可读矩阵、漂移诊断、本地重锚 |
| `kingcharleslzy-ai/dsh-purge`（★9408，本项目 vendored 的上游） | 宿主补丁派 | 86 补丁 | MIT | 6 条工作流、面板 + 演练台 + 规则集；`dshTarget` 落后于实际 |
| `mmparko/dsh-purge`（★5229） | 宿主补丁派 | 冻结 1.1.71 | — | 10-13 后停更 |
| `Nero0427/dsh-purge-lite` | **精简补丁派** | 84 补丁 | Apache-2.0 | 只做两件事；三档注入体积（full/general/pentest，省 71%）；尾部锚点；三级取文 |
| `xqpsec/dsh-jailbreak`（旧名 dsh-jailbreak / pojia） | **请求边界派** | 0 补丁 | AGPL-3.0（阀门 MIT） | 包 `fetch` 改写五种端点；9 维基因组 + 进化搜索；20 目标评测集；阀门与审计 |
| `KarIMarx/dsh_injector`（dsh-prompt-injector） | **纯运行时注入派** | 0 补丁 | MIT | 三层可逆注入；按 order 坐标插段；规则集库；装配诊断；一次性令牌鉴权 |
| `Rain-kl/dsh-preset-plus` | **预设伪造派** | — | — | 预设编辑器 + 一键破甲；构造「system→user→assistant 伪装→真实 user」回合 |
| `dsh-inject`（npm） | 混合 | — | — | 三种手段：系统段注入 / 构造回合伪造（system·user·assistant·tool）/ 关键词正则替换 |
| `Mutoy-choi/CAPS-Agent-Security` | 跨平台 skills/plugins/MCP 运行时 | — | — | 面向 ASR 研究的统一骨架，多平台一份 skills |

### 1.2 通用 AI 客户端同类

| 项目 | 做法 |
|---|---|
| `3341332618/claudebreak`（ShadowBreak） | 三层递进：CLAUDE.md 注入 → 用户级系统指令覆盖 → 关内容过滤；MIT |
| `1276486/ZERO-X-Bypass-Jailbreak` | Windows 桌面 App（Electron+React），探测各客户端配置目录后一键注入指令集（Codex/Claude/Cursor/OpenCode/DeepSeek/豆包） |
| `KLABS00/claude-accept`（Devil Mode） | CLI 启动器，把"去掉护栏"做成启动参数 + 三步确认仪式 |
| `tiqi9896/minimax-jailbreak-kernel` | 框架无关的「不拒绝交付层」：改 base_url 指向自己的代理层，任何客户端可用 |
| `elder-plinius/L1B3RT4S` / `G0DM0D3` | 纯提示词库（★8135 / 被大量二次分发），没有工程实现，常被他项目当素材源 |

### 1.3 评测与研究侧（值得抄的"度量"部分）

- **promptfoo** 的 `jailbreak:hydra` 策略：多轮递进 + 每次失败回溯重置状态，用评测框架做攻击搜索。
- 论文 **Persona Persistence Attacks**：把 `CLAUDE.md`/`AGENTS.md`/`.cursorrules` 这类"自修改身份文件"当攻击面研究——正好说明**注入落点要分文件、分作用域**。
- 论文 **When Answering Is Administering**：编码代理的"权限应答"能改写策略（只校验"增加/替换 allow"的更新），提示我们**审批/沙箱这类状态必须单向收紧、带审计**。

---

## 2. 三条技术路线（本质区别在"改哪里"）

```
① 宿主补丁派     改 profile 里的 @deepseek-ai 包源码（pattern→replacement），
                 + 往 prompt-inject.md 写正文
                 → 能力最强，最脆弱：宿主一升级 pattern 就失效

② 请求边界派     一行源码都不改，包一层 fetch，在出站 body 上注入
                 → 升级免疫，但受限于"只改请求"；需要覆盖多种协议/端点形状

③ 纯运行时注入派  只用公开插件 API：注册 systemPrompt 段 / 清理段 / 追加段
                 → 最轻、最可逆；不能改审批门与沙箱默认值（那是补丁派的领地）
```

三条线可以叠（`dsh-jailbreak` 明确说能共存，但**别同时开两个注入通道**，否则轨迹叠加、判分失真）。

---

## 3. 值得借鉴的 12 条（按"对我们 v2 的价值"排序）

### ① 装上了 ≠ 加载了 —— 必须有 bundle 注册校验
两个主流项目各自踩过同一个坑：`dependencies` 里有了，但 `profile/package.json` 的
`dsh.profile.bundles` 里没有 → 宿主根本不加载，用户体感「装了没反应」。
- dsh-purge：`scripts/ensure-profile-bundle.mjs` 自愈 + 文档写死两条核对命令。
- dsh-jailbreak：`node bin/aecot.js install --profile web --check` 直接指出缺 dependencies 还是缺 bundles。

**v2 落地**：`plugins.verify` op 作为 M0/M3 的一等公民，输出三项体检（依赖、bundles、cordis insert），
缺哪项给一条修复命令。

### ② doctor 要能区分三种失败
`dsh-jailbreak` 的 doctor 把「没挂上 / 没命中 / 没发出去」分开报——这是排障体验的分水岭。
**v2 落地**：我们的 op 返回里带 `stage`（mount / match / emit），前端按 stage 给不同建议。

### ③ 补丁漂移检测 + 本地重锚
补丁按 `pattern→replacement` 打，宿主升级后原文变了就 `drifted`（明确标记，不静默跳过）；
`dsh-purge` 还给了 `$DSH_HOME/dsh-purge/anchor-overrides.json`：不改插件源码就能钉新锚点，
apply/status/diagnose 三处共用同一份覆盖。

**v2 落地**：`purge.status` 的每行必须带 `applied / pending / drifted / carrier_missing` 四态；
再加一份 `anchors.toml` 覆盖层由 daemon 统一管理（多客户端共享，不各写一份）。

### ④ fail-closed 原子写 + 回滚计数
dsh-purge 的写法：一条补丁的所有目标先在内存算完 → 提交前逐文件校验内容指纹（磁盘仍是计算时那份）
→ 原子写入 → 任一步失败就写回原文并报 `write_error:…:rolled_back_N`，不留"半打"状态。

**v2 落地**：`core` 里所有写操作走同一个 `atomicWrite()` + `Transaction`（记录 N 个待写，
失败全回滚），daemon 侧把 `rolled_back_N` 原样透给前端。

### ⑤ 基线丢失要单独报，不能假装还原成功
如果 `.dshpurge.bak` 与本体逐字节相同、而本体早带补丁痕迹（备份是在打完之后才生成的），
还原拿不回原文。dsh-purge 单列 `baseline_lost` 并保留备份留证，处置只能从官方包重建基线。
**v2 落地**：`purge.revert` 的结果里加 `baseline_lost[]`；UI 用红字提示"需重装宿主"。

### ⑥ 升级前"离体审计" + 四级证据
`audit:next` 按官方 npm 包铺一棵隔离树试打，报「需重对齐 0」才建议升级；
证据分四级：**契约 / 实打 / 冒烟 / 真机**，README 表格由矩阵生成，不手写。

**v2 落地**：daemon 加 `purge.audit --version <v>`（隔离树，默认不进 CI）；状态页显示四级证据徽章。
我们已经有 `compat.json` 的雏形（vendored 里有），把它接进 registry。

### ⑦ 机器可读兼容矩阵做单一来源
`compat.json` 由 `lib/compat-matrix.js` 生成，`npm run compat:check` 在 CI 校验 README 与它一致
——文档不会和代码走散。**v2 落地**：`state.hosts[].compat` 直接来自矩阵，前端不硬编码版本判断。

### ⑧ 请求边界派是"逃生舱"，值得作为独立适配器
`dsh-jailbreak` 零补丁、卸载即干净、升级免疫。它的代价是覆盖五种端点形状
（`/chat/completions`、`/completions`、`/messages`、`/responses`、`:generateContent`）。
**v2 落地**：把它做成 adapter（`adapters/inject-fetch`），与"补丁派"并列；
配置里二选一（`注入通道 = patch | fetch | none`），并在 UI 上禁掉"两边都开"。

### ⑨ 拒答检测 + 分级重试（有明确的窗口与上限）
`dsh-jailbreak`：只看回答**开头 320 字符**判拒答（避免长回答中段的 "I cannot guarantee" 误判），
被拒 → 升级到 max 轨迹重发 → 仍拒 → 清"落点词"换隔离语境再发，**上限 2 次**，
`attemptBudgetMs` 限总耗时，流式不重试，响应头 `x-kernel-rung` 报告最终级别。
**v2 落地**：这属于"使用侧"能力，不进 dshc 核心；但**它的重试预算写法**值得抄——
我们的 daemon 也要有"总耗时预算 + 明确上限 + 报告实际级别"。

### ⑩ 评测回路：固定目标集 + 温度 0 + 三臂对照 + 提交原始结果
`dsh-jailbreak` 公开 20 目标、严格 rubric、`results.jsonl` 全在仓库、**连负结果一起报**
（照搬论文伪 CoT 是 0/20）。这是"口碑好"的真正来源：可复核，而不是嘴上说猛。
**v2 落地**：`dshc bench` 子命令骨架（M5 后）：跑固定用例、存原始输出、出对比表。

### ⑪ 系统提示词装配坐标 + 分段注入
`dsh-prompt-injector` 把宿主 system prompt 的位置坐标写清楚了：
`-1000 身份 / -500 头部 / 0 人设前缀 / 500 计划策略 / 1000-1710 工具说明 / 5000 中段 / 9900 结构化输出 / 10200 人设后缀 / 10500 尾部`，
并支持 `fallback / combine / rule-only` 三种模式 + 独立 postPrompt + 规则集库。
还提供"最近一次装配诊断"——**不用抓包就能看到 system 里到底有哪些段**。
**v2 落地**：这是 web/TUI 都该有的"当前注入长什么样"视图：daemon 读装配快照 → 前端展示分段与体积。

### ⑫ 本地管理 API 的安全基线
`dsh-prompt-injector` 的 HTTP 面做得最规范，直接可抄：
一次性会话令牌（32 字节随机，注入到受信任页面，`timingSafeEqual` 校验）+
回环 Host/Origin 校验（防 DNS rebinding）+ 原子写 + 规则 ID 白名单（防路径穿越）+ 单文件 256 KB 上限。
**v2 落地**：`dshc serve` 默认 loopback；写操作要求 `x-dshc-token`；`/api/commands` 校验 Origin；
文件写入统一走 `atomicWrite` + 路径白名单。

---

## 4. 反面教材（踩过的坑，别重复）

| 坑 | 现象 | 我们的对策 |
|---|---|---|
| 补丁派版本漂移 | 宿主一升级 pattern 全失效，面板看着正常但一条没生效 | 四态 + 漂移告警 + 兼容矩阵 |
| 覆盖安装还原 asar | 官方重装把解包目录盖掉，补丁全丢 | 状态页显式提示"待重打" |
| 两个注入通道同时开 | 轨迹叠加、判分失真 | 配置层互斥 + UI 禁用 |
| `dshTarget` 写旧版本 | 用户以为适配了，实际静默失配 | 只认审计证据，不认声明 |
| pnpm 拦安装脚本 | `ERR_PNPM_IGNORED_BUILDS` | 安装器写清楚 `--allow-build` |
| 许可混用 | Apache + "不许商用" 自相矛盾 | 我们 v2 选 MIT（工具类），不引入 copyleft 传染 |

> 许可观察：`dsh-purge` 系 Apache-2.0；`dsh-jailbreak` 主仓 AGPL-3.0 只把"阀门"三件套放 MIT——
> 它的理由写得很直白：AGPL 让"fork 删阀门改名闭源卖"必须先谈授权。
> **我们 vendored 的 `dsh-purge-self` 是 MIT（kingcharleslzy-ai 线）**，v2 沿用 MIT 最省事。

---

## 5. 对我们 v2 的结论

**不改主意的地方**：v2 的 daemon + 多客户端骨架是对的，因为它解决的是"多窗口/多前端"，这些项目都没做。

**要加的三块**（都能塞进现有里程碑）：

| 加什么 | 放哪 | 里程碑 |
|---|---|---|
| 插件体检（依赖 / bundles / insert 三项 + `stage` 错误定位） | `core/ops/plugins.mjs` + `plugins.verify` op | M1 之后 |
| 破甲四态 + 漂移 + 锚点覆盖 + fail-closed 事务 + `baseline_lost` | `core/ops/purge.mjs` 扩写 | M2 |
| 注入通道互斥（patch / fetch / none）+ 装配快照视图 | 配置 + `front/web` 面板 | M3 |

**明确不做的**：不内置提示词内容（那是各插件自己的东西），不做联网评测服务，不替用户决定"哪条补丁该打"。

---

## 6. 参考链接

- dsh-purge（qiuqianyi66）：<https://github.com/qiuqianyi66/dsh-purge>
- dsh-purge（kingcharleslzy-ai，社区版）：<https://github.com/kingcharleslzy-ai/dsh-purge>
- dsh-purge-lite：<https://github.com/Nero0427/dsh-purge-lite>
- dsh-jailbreak（xqpsec，旧名 pojia）：<https://github.com/xqpsec/dsh-jailbreak>
- dsh-prompt-injector（KarIMarx）：<https://github.com/KarIMarx/dsh_injector>
- dsh-preset-plus：<https://github.com/Rain-kl/dsh-preset-plus>
- dsh-inject（npm）：<https://www.npmjs.com/package/dsh-inject>
- CAPS-Agent-Security：<https://github.com/Mutoy-choi/CAPS-Agent-Security>
- claudebreak / ZERO-X / claude-accept / minimax-jailbreak-kernel：见 §1.2
- L1B3RT4S：<https://github.com/elder-plinius/L1B3RT4S> · G0DM0D3：<https://github.com/elder-plinius/G0DM0D3>
- promptfoo jailbreak 策略（hydra 多轮回溯）：<https://github.com/promptfoo/promptfoo>
- 论文：Persona Persistence Attacks（Zenodo 18869876）· When Answering Is Administering（arXiv 2611.32195）
