# @local/dshc-tui

解甲（dshc）在 dsh TUI 里的全屏面板。装完重启 dsh-tui，输入 `/dshc` 打开。

数据与操作都走本机 daemon（`dshc serve`，默认 127.0.0.1:7788），和 Web 面板完全同源：
姿态、补丁、诊断、技能、插件在两边看到的是同一份状态。

插件还会在本机 `127.0.0.1` 随机端口启动一个带 token 的**官方会话桥**
（握手文件 `~/.dsh/dshc/session-bridge.json`，仅本机可读）：把 dsh 官方
`workspaceRegistry`（归档/还原/固定/移除工作区登记）、`sessionController`（改名）等
能力交给卸甲面板 daemon 调用，运行中的 dsh-tui 不再与面板互相覆盖文件。

```bash
dsh plugin --profile dsh-tui add 'github:skyle1995/dsh-unarmor#path:/plugins/dshc-tui'
dshc serve              # 面板需要它
```
