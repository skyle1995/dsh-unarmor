# dshc-redteam · 卸甲红队模式

红队模式的**无宿主补丁**实现，集成在卸甲仓库 `plugins/dshc-redteam` 中：

- **TUI 支持**：`dsh-tui` 新建会话选择「红队模式」即可用。包含：
  - 红队指挥预设（原 dsh-purge 红队人设 + anchor-gate 锚点门）
  - 5 个执行角色：`recon` / `assess` / `vuln-scan` / `exploit` / `internal`（派活 `subagent` 任务第一行写 `redteamRole: <code>`，角色稿自动注入子会话）
  - `redteam_*` 工具（64 个：开靶/绑定/预检/并发闸/资产/漏洞/凭据/WebShell/隧道/攻击链/计分/证据/报告/角色稿）
  - SQLite 资产库（Node 内置 `node:sqlite`，数据目录 `$DSH_HOME/redteam`）
  - 随包技能同步到 `$DSH_HOME/redteam/skills`（只补缺失文件，不覆盖用户修改）
- **工程与安全**：
  - 全部通过 DSH 官方插件接口装载（`@deepseek-ai/dsh-agent-preset`、`systemPrompt.section`、`webServer.register`、`tools.register`），**不需要修改 DSH 宿主或重新打包**
  - 宿主插件 `lib/index.js` 提供 `ctx.redteam` 服务 + 角色提示词注入；Web 组合有 `webServer` 时自动挂载演练台 `/redteam/api`
  - 浏览器半区 `lib/client.js` 是原红队控制台（右侧栏/页脚入口），仅在 Web 端加载；TUI 没有侧栏 UI，不影响模式/工具/数据使用
  - `lib/redteam/tools.js` 通过 PATH 中的 `dsh` 定位当前 DSH 安装的 `@deepseek-ai/dsh-tools`，无需在 profile 里解析第三方包

## 上游与许可

红队引擎移植自 `dsh-redteam-mode`（Jueze-2019，MIT）经 `dsh-purge-community` 整合的版本；许可见 `docs/redteam-upstream-LICENSE`，披露见 `docs/redteam-upstream-DISCLOSURE`。仅限**授权靶标**的攻防演练/安全评估使用。

## 数据目录

`$DSH_HOME/redteam/`：

- `engagements/<靶标>/`：每个靶标一个 SQLite 库 `redteam.db` + `agents/*.md` 角色稿 + 证据/导出文件
- `skills/`：随包技能（35 份）
- `session-bindings.json`：根会话 → 靶标绑定（角色稿注入与多会话隔离用）
- `current`：最近活跃靶标（兼容旧行为）
- `setup.sh` / `config.json`：演练机工具安装脚本与环境配置（`redteam_preflight` 会提示缺口）

## 注意

- 该插件不装演练台也能在 TUI 工作；Web 端演练台通过页面右侧入口打开。
- 浏览器半区沿用 DSH 客户端的 `slots` 接口注册 `sidebar.footer.action` / `shell.overlay` 等入口。
- 上游红队引擎含真实发包/拿权限/隧道等工具，请只在明确授权的靶标与隔离演练环境使用。
