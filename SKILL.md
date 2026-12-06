---
name: bnav
description: Use the bnav CLI to navigate web pages, inspect viewport/iframe/Shadow DOM elements, debug console/network/traces, take Set-of-Mark screenshots, and sync auth sessions.
---

# Browser Navigator (`bnav`)

使用 `bnav` CLI 控制真实浏览器。

## 核心工作流

1. **打开页面**：用 `bnav open <url>` 打开目标页面，输出包含 `URL`、`Title` 以及 `[e1]`、`[f1:e1]`（iframe 内）等当前视口可交互节点。
2. **定位与操作**：
   - `bnav click e1` / `bnav fill e2 "内容"` / `bnav select e3 val` / `bnav hover e4` / `bnav upload e5 ./file.png` / `bnav press Enter`
   - 等待异步加载：`bnav wait "加载完成"` 或 `bnav wait css:#result`
   - 多标签页：`bnav tabs` 查看列表，`bnav tab <index>` 切换
3. **Ref 时效性**：每次页面跳转、点击或滚动后节点 ID (`e1`, `f1:e1`...) 会重置，必须以**最新一次命令输出**为准。
4. **滚动与视觉兜底**：
   - 找不到元素时，先执行 `bnav scroll down` 或 `bnav snap --text`。
   - 遇到图标按钮、Canvas 或复杂布局时，用 `bnav shot --som` 截图查看红色编号框。
5. **开发者调试与数据提取**：
   - 排查报错：`bnav logs` 查看控制台与异常，`bnav net --failed` 查看失败请求，`bnav inspect <ref>` 查看元素样式与定位。
   - 录制回放：`bnav trace start` → 操作 → `bnav trace stop` 生成 Playwright Trace。
   - 批量提取数据：`bnav eval "<js>"`（或 `bnav eval -` 从 stdin 传入多行脚本）。
6. **登录态与清理**：`bnav auth export/import` 跨机同步，或通过 `bnav bridge` + Chrome 扩展一键同步日常 Chrome 登录态；任务完成后可执行 `bnav stop`。
