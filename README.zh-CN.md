# bnav (Browser Navigator)

[English](./README.md) | 中文

极简、跨平台的浏览器控制 CLI + 常驻 Daemon（TypeScript + `playwright-core` + Unix Domain Socket），兼顾 **AI Agent 自动化** 与 **开发者本地/服务器 Debug**。

## 特性

- **极简架构**：仅依赖 `playwright-core`，无重型框架，Unix Socket 常驻 Daemon 毫秒级响应。
- **双端一致与零抢焦点**：macOS 与 Linux 默认均以 `--headless=new` 运行（零抢焦点）；macOS 按需加 `--headed` 打开有头窗口，并自动归还焦点、支持系统原生 ScreenCaptureKit 共享标识与整窗截图（`shot --window`）。
- **完整感知**：支持主文档、**open Shadow DOM** 与 **同源 `iframe`**（`[f1:e1]`）扫描与 Set-of-Mark (`shot --som`) 编号截图。
- **日常 Chrome 登录态实时同步**：内置 `extension/`（Chrome MV3 扩展），执行 `bnav open <url>` 时按需从日常 Chrome 拉取当前站点的 Cookie 与 `localStorage`（支持域名与 `host:port` 白名单）。
- **多 Session 隔离**：通过 `--session <name>` 隔离 Daemon、Socket 与浏览器 Profile，多 Agent 并行不串页。
- **开发者调试套件**：内置 `logs`（Console/PageError）、`net`（请求与 `--body` 响应体）、`route`（接口 Mock）、`emulate`（视口/设备/暗黑模式）、`inspect`（DOM/样式诊断）与 `trace`（Playwright Trace 录制）。

## 安装与构建

```bash
npm install
npm run build
npm link
```

### Ubuntu 服务器一次性初始化

```bash
sudo apt-get update && sudo apt-get install -y xvfb fonts-noto-cjk
npx playwright-core install chromium
npx playwright-core install-deps chromium
```

## 命令速查

### 导航与交互
```bash
bnav open <url>                         # 打开页面并返回视口可交互节点
bnav snap [--text] [--all]              # 返回视口节点（--all 扫描整页，--text 附带正文）
bnav click <ref|x y> [--accept-dialog]  # 点击节点（e1/f1:e2）或坐标，可选自动确认弹窗
bnav fill <ref> <text>                  # 清空并输入文本
bnav select <ref> <value>               # 选择下拉框选项
bnav hover <ref>                        # 悬停元素
bnav upload <ref> <file>                # 上传文件
bnav press <key>                        # 发送按键（Enter, Escape, Tab 等）
bnav back                               # 后退一页
bnav scroll <up|down>                   # 滚动一屏并返回新 snapshot
bnav wait <ms|text|css:sel>             # 等待毫秒、文本或 CSS 选择器出现
bnav tabs                               # 列出所有打开的标签页
bnav tab <index>                        # 切换到指定标签页
bnav shot [--som] [--window] [path]     # 截图（--som 叠加编号框，--window 截完整 macOS 窗口）
bnav eval <js|->                        # 执行 JS 并输出 JSON（'-' 从 stdin 读取）
```

### CDP 接管、接口 Mock、设备模拟与弹窗
```bash
bnav attach [url|port] [--launch]       # 一等接管 CDP Chrome（--launch 自动拉起调试实例）
bnav route <pattern> --body <json|@f>   # 接口 Mock（--status 200 --type application/json）
bnav route list | clear [pattern]       # 查看或清除路由 Mock
bnav emulate [--viewport WxH] [--device "iPhone 15"] [--color-scheme dark|light]
bnav dialog <accept|dismiss|auto|status> [text]  # 处理 alert/confirm/prompt 弹窗
```

### 登录态与 Chrome 扩展同步
```bash
bnav auth export <file>       # 导出 storageState（Cookie + LocalStorage）
bnav auth import <file>       # 导入 storageState（Ubuntu 复用 Mac 登录态）
bnav bridge [--port 19223]    # 开启本地桥接服务供 Chrome 扩展一键同步
```

**安装 Chrome 同步扩展：**
1. 打开 Chrome 访问 `chrome://extensions`，开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本项目的 `extension/` 目录。
3. 装好后，`bnav open <url>` 会自动从日常 Chrome 拉取 Cookie 与 `localStorage`（可在扩展弹窗 **Allowlist** 配置域名或 `host:port` 如 `localhost:7807`）。

### 开发者 Debug 与诊断
```bash
bnav logs [--clear]                       # 查看页面 console 输出、未捕获异常与失败请求
bnav net [--failed] [--clear] [--body n]  # 查看网络请求或第 n 条响应体
bnav inspect <ref>                        # 查看元素属性、坐标尺寸、计算样式与 outerHTML
bnav trace <start|stop> [out]             # 录制 Playwright Trace (.zip)，用 show-trace 查看
bnav status                               # 查看 Daemon 状态、模式、扩展连接状态与当前标签页
bnav sessions                             # 列出当前所有活跃 session
bnav doctor                               # 检查本机或 Ubuntu 浏览器/字体/xvfb 环境
bnav stop                                 # 关闭浏览器/断开 CDP 并退出常驻 Daemon
```

### 多 Session 隔离（多 Agent 并行）
```bash
bnav --session agent-a open https://example.com
bnav --session agent-b open https://news.ycombinator.com
bnav sessions                   # 查看两个完全隔离的 Daemon/Socket/Profile
bnav --session agent-a stop
bnav --session agent-b stop
```

## 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `BNAV_HEADLESS` | 是否无头运行 (`true` / `false`) | 默认 `true`（传 `--headed` 可打开有头窗口） |
| `BNAV_CDP_URL` | 接管已打开的 Chrome（如 `http://127.0.0.1:9222`） | 未设置（使用持久化 Context） |
| `BNAV_CHROME_PATH` | 自定义 Chrome/Chromium 可执行文件路径 | macOS 自动探测系统 Chrome |
| `BNAV_DATA_DIR` | 持久化浏览器配置目录 | `~/.bnav/profile` |
| `BNAV_SOCKET` | Unix Domain Socket 路径 | `/tmp/bnav-<uid>.sock` |
| `BNAV_BRIDGE_PORT` | Chrome 扩展桥接 HTTP 端口 | `19223` |
| `BNAV_INDICATOR` | macOS 有头模式启用系统原生窗口共享标识 (`true` / `false`) | macOS 有头默认 `true` |
| `BNAV_SESSION` | 多会话隔离名称（等价于 `--session <name>`） | `default` |

## License

[MIT](./LICENSE)
