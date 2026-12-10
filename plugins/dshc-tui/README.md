# @local/dshc-tui

解甲（dshc）在 dsh TUI 里的全屏面板。装完重启 dsh-tui，输入 `/dshc` 打开。

数据与操作都走本机 daemon（`dshc serve`，默认 127.0.0.1:7788），和 Web 面板完全同源：
姿态、补丁、诊断、技能、插件在两边看到的是同一份状态。

```bash
dsh plugin --profile dsh-tui add 'github:skyle1995/dsh-unarmor#path:/plugins/dshc-tui'
dshc serve              # 面板需要它
```
