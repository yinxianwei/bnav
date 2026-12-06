---
name: bnav
description: Control a real browser with the bnav CLI — navigate, click/fill by ref or coordinates, mock APIs, emulate viewports, debug console/network/traces, take screenshots, and reuse the user's live Chrome login through the bnav Auth Sync extension.
---

# Browser Navigator (`bnav`)

用 `bnav` 控制浏览器。核心优势：一次 `snap` 就带回 shadow DOM 和 iframe 的 ref、输出只列视口可交互节点（约 120 tokens）、收尾零残留、多 session 隔离。

## 行为准则

- **每次动作后 ref 会重置**，必须用最新一次命令输出里的 `e1` / `f1:e2`。
- **`snap` 只扫视口**；首屏外的元素先 `bnav snap --all`，不要盲猜 ref。
- **dialog 默认 `dismiss`**：`confirm()` 会被自动取消。需要确认时显式 `bnav click <ref> --accept-dialog`，或先 `bnav dialog auto accept`。
- **登录态靠扩展实时拉取**：`bnav open <url>` 时会向 bnav Auth Sync 扩展请求该 URL 的 cookie / localStorage。若 `bnav status` 显示 `Extension: not connected`，说明 Chrome 没开或扩展被禁用——此时只有 `~/.bnav/profile` 里的旧 cookie，别假设用户已登录。
- 任务结束 `bnav stop`；只是换个页面不必 stop。

## 定位与操作

```bash
bnav open <url>                 # 打开并返回视口节点（含 shadow DOM / iframe）
bnav snap [--text] [--all]      # 视口节点；--all 整页；--text 附带正文
bnav click <ref|x y> [--accept-dialog]
bnav fill <ref> <text>          # 真实输入，受控组件不会回滚
bnav select <ref> <value>
bnav hover <ref> / upload <ref> <file>
bnav press Enter / scroll up|down / back
bnav wait <ms|text|css:sel>
bnav eval "<js>"                # 返回 JSON；多行脚本用 bnav eval -
```

坐标点击用于纯视觉兜底：`bnav shot` 看图定位 → `bnav click 320 480`。

## 前端 debug

```bash
bnav logs [--clear]             # console + pageerror + 失败请求
bnav net [--failed] [--clear]   # 请求/状态/耗时
bnav net --body <n>             # 第 n 条响应体（配合 net 输出里的 [#n]）
bnav inspect <ref>              # attrs / rect / 计算样式 / outerHTML
bnav trace start | trace stop [path]   # Playwright trace，用 show-trace 打开
```

## 造数据 / 复现缺陷

```bash
bnav route "**/api/users" --body '{"items":[]}' --status 200 --type application/json
bnav route list | clear [pattern]
bnav emulate --viewport 390x760 [--device "iPhone 15"] [--color-scheme dark]
bnav dialog accept|dismiss|auto <accept|dismiss|none>|status
```

## 截图

```bash
bnav shot out.png               # 视口
bnav shot --som out.png         # 叠加红色 ref 编号框，适合图标按钮/Canvas
bnav shot --window out.png      # ScreenCaptureKit 抓整个 OS 窗口（含浏览器 UI）
```

## 登录态

- **默认自动**：`open` 时扩展按 URL 推送 cookie，无需手动操作。全新 session 也是登录态。
- 扩展未连接时：`bnav auth export <file>` / `bnav auth import <file>` 搬 storageState（一次性副本）。
- 想完全用用户那个 Chrome（含其标签页）：`bnav attach [port|url]`，需要该 Chrome 已开远程调试。

## 多 session（多 agent 并行）

```bash
bnav --session agent-a open https://example.com
bnav --session agent-b open https://news.ycombinator.com
bnav sessions                   # 各自独立 socket + profile，互不串页
bnav --session agent-a stop
```

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `BNAV_HEADLESS` | `true` 无头（CI/服务器）；macOS 默认 headed |
| `BNAV_DATA_DIR` | 持久化目录，默认 `~/.bnav/profile` |
| `BNAV_CDP_URL` | 接管已开调试端口的 Chrome |
| `BNAV_SESSION` | 等价于 `--session` |
