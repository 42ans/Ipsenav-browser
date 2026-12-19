![42ANS Workshop](assets/brand/logo-horizontal-small.svg)

# Ipsenav 浏览器核心

`ipsenav-browser-core` 是 Ipsenav 的浏览器引擎和自动化包。它把一个真实、固定版本的 Chromium 提供给脚本、流水线和自建宿主，入口是 `ipsenav` 命令和 stdio JSON-RPC。

运行时零第三方依赖，只要求 Node.js 22+；支持 Windows 10/11 与 Linux x64（glibc）。Chromium 的版本与校验值固定在包内，由 `ipsenav up` 获取。

## 能力

| 方向 | 内容 |
|---|---|
| **指纹与输入** | Chromium 跑在 Windows 隐藏桌面或 Linux 私有 Xvfb，内核为有头模式。`navigator.webdriver` 为 `false`，页面与 Worker 的 UA 不含 `HeadlessChrome`。移动带轨迹、过冲与小修正，按键有间隔，支持 IME、双击、三击与拖拽；输入走 CDP，不移动系统光标 |
| **动作** | `act` 按时间轴执行导航、鼠标、键盘、填表、等待、滚动、拖拽、对话框、上传下载、标签页、iframe、视口与 `eval` |
| **观察** | `observe` 提供 `outline`、`compact`、`focus`、`semantic`、`cursor`、`thumb`、`region` 与 `ocr`。定位级别为 `ref`、`selector`、`role+name`、`text`、`point:[x,y]` |
| **抽取** | `extract` 读取 `fields`、`table`、`links` 与 `text`，在隔离世界执行，不调用模型，可按字符预算截断 |
| **断言与诊断** | `assert` 检查文本、节点、URL、标题、表达式与控制台、CSP、网络错误计数；`devtools` 查看控制台、未捕获异常、CSP 违规与失败请求；`state` 和 `events` 提供会话状态与增量事件 |
| **会话与身份** | 临时或持久 profile；登录态由扩展导出或可见窗口导入，只导 cookie；`vault` 凭据由 Windows DPAPI 或 Linux Secret Service 保护，`fill({secret})` 在执行时解密 |
| **媒体与扩展** | 截图支持视口、整页、元素与裁剪；录屏输出带正确时长的 `.webm`，不依赖 ffmpeg；扩展来源包括目录、`.zip`、`.crx` 与 Web Store ID |
| **恢复** | 浏览器被杀或崩溃后，下一次调用会在同一 profile 上重启并回到原 URL，不重放已执行的步骤 |

## 自动化与测试

`act` 的步骤文件让重复流程进入脚本或 CI；`assert` 是同一序列里的成功判据，在 CLI 下失败会非零退出。Ipsenav 不提供测试框架，负责运行浏览器、执行动作并返回可判定的结果。

```bash
ipsenav act --url https://example.com --file steps.json
ipsenav observe --url https://example.com --level compact
ipsenav extract --url https://example.com --spec '{"mode":"links"}'
ipsenav shot --url https://example.com --out shot.png
```

步骤可以包含 `waitFor`、`assert` 与 `devtools`。例如用 `{ "op": "devtools", "action": "clear" }` 清零计数，执行操作后用 `{ "op": "assert", "consoleErrors": 0, "cspViolations": 0 }` 检查结果。CLI 的 `shot` 只输出当前视口 PNG；整页、元素、裁剪、JPEG 与录屏走 RPC。

### 实测表现

以下数字来自 Windows 本机和 Chrome for Testing 157 的既有测量，页面、网络、机器和并发都会影响结果。完整口径见 [实测记录](../docs/mvp.md)。

| 场景 | 结果 |
|---|---|
| 启动与关闭 | 宿主就绪约 0.9 秒，含 PowerShell 内联编译；会话打开约 1.3 秒，关闭约 0.8 秒 |
| 大页面观察 | 3,000 行、21,000 个 AX 节点：`outline` 20 节点、3,476 B、首次含建索引 1.4 秒；`focus` 命中 671 B，缓存后 6 毫秒；`cursor` 3 毫秒 |
| 密集控件 | 800 个可见按钮：`outline` 20 节点、约 3.5 KB；`compact` 在 248 个可交互节点的页面上输出 60 节点、3,077 B |
| 输入 | 演示的 63 个事件、29 次 `mousemove` 全部 `isTrusted`，点击命中；真实站点的动作发送时刻相对计划时刻偏差，95 分位 1.9 毫秒、最大 10.6 毫秒 |
| 恢复 | 杀进程后 `state` 在隔离桌面约 2.3 秒恢复，无头模式 1.6–1.9 秒，回到原 URL |
| 视觉 | 1280×800 视口缩成 800×500 JPEG 约 180 毫秒、8.1 KB；Windows OCR 单次约 0.4–0.8 秒 |
| 录屏 | 1100×780、10fps 录 2.5 秒得到 22–23 帧、37–39 KB；预热 63–74 毫秒，Chrome 回读时长 2.525 秒并可拖动定位 |

### 测试

全量测试由 `node --test` 启动真实 Chromium，覆盖输入、观察、抽取、指纹、登录态、媒体、扩展、恢复与 RPC。默认并发会同时启动多个 Chrome，偶发 `DevToolsActivePort` 超时或崩溃观察超时；`node --test --test-concurrency=4` 较稳定，单文件重跑可以区分偶发与稳定失败。

```bash
node --test
node scripts/self-check.js       # 29 项能力自检，约 30 秒
node scripts/trace-report.js     # 从页面可观测事件检查输入与痕迹
node scripts/fingerprint-audit.js
```

## 安装

以下任一方式安装核心包后，还需要执行 `ipsenav up` 下载并校验约 210 MB 的钉版本 Chromium。

### npm

```bash
npm install -g ipsenav-browser-core
ipsenav up
```

不全局安装时：

```bash
npx --yes --package ipsenav-browser-core ipsenav up
npx --yes --package ipsenav-browser-core ipsenav doctor
```

### 手动下载核心包

离线分发或固定某次构建时，从 [GitHub Releases](https://github.com/42ans/Ipsenav-browser/releases) 下载对应版本的 `ipsenav-browser-core-<版本>.tgz`，再安装。0.23.0 的附件名是 `ipsenav-browser-core-0.23.0.tgz`。

```bash
npm install -g .\ipsenav-browser-core-0.23.0.tgz
ipsenav up
```

离线环境下 Chromium 可由 `ipsenav up --from <chrome-平台.zip>` 安装，或由 `ipsenav up --system` 登记系统浏览器。Linux 需要先安装 Chromium 的系统运行库和字体；`isolated` 还需要 Xvfb。`ipsenav doctor` 会列出缺少的运行库。

### 源码

```bash
node src/cli.js up
node src/cli.js doctor
```

源码运行不需要构建，CLI 行为与全局安装的 `ipsenav` 一致。

## 快速开始

```bash
ipsenav doctor
ipsenav demo                                                 # 轨迹点击与填表提交
ipsenav observe --url https://example.com --json             # 页面地图与视口节点
ipsenav observe --url https://example.com --focus '登录'      # 全页检索
ipsenav observe --url https://example.com --level compact     # 可交互元素
ipsenav act --url https://example.com --file steps.json
ipsenav extract --url https://example.com --spec '{"mode":"links"}'
ipsenav shot --url https://example.com --out shot.png
ipsenav serve                                                # stdio JSON-RPC
```

持久 profile、登录态、凭据与扩展的示例：

```bash
ipsenav observe --url https://www.saucedemo.com/ --profile work
ipsenav login --profile work --browser   # 可见窗口中登录，只把 cookie 写进 profile
ipsenav vault set saucedemo               # 从标准输入读取凭据，存入系统密钥库
ipsenav ext install ./my-extension        # 也接受 Web Store ID、.crx 与 .zip
ipsenav cleanup                           # 清理临时 profile 与系统痕迹
```

从扩展导出的 JSON 导入 cookie：

```powershell
Get-Content -Raw .\ipsenav-login.json | ipsenav login --profile work
```

## 安全声明

Ipsenav 在本机运行 Node.js 进程和 Chromium，按调用访问网页、执行页面脚本、读写文件并保存登录态。它不是沙箱，不用于隔离不可信网页或第三方代码。

- `ipsenav up` 下载并校验钉版本 Chromium，也支持本地归档与系统浏览器。状态目录保存浏览器文件、profile、缓存与下载文件；截图和录屏写到调用指定的位置。默认状态目录是包根下的 `.ipsenav/`，包根不可写时改用用户主目录下的 `.ipsenav/`。
- 持久 profile 保存 cookie、localStorage、IndexedDB、缓存和扩展数据。登录导入只复制 cookie，不读取密码。`vault` 在 Windows 使用 DPAPI 按当前用户加密，在 Linux 使用系统 Secret Service；两者都不抵御以同一用户身份运行的代码。Windows DPAPI 条目不能在 Linux 解开。
- 页面会执行自己的脚本。`eval` 执行调用方给出的表达式；扩展代码获得 Chrome 授予的权限。上传的文件、下载的内容和扩展来源由调用方负责。
- 配置 `IPSENAV_LLM_API_KEY` 并调用 `brief` 或 `ask` 时，页面摘录会发往指定的模型服务。仓库没有遥测或使用统计上报；下载 Chromium、按 Web Store ID 获取扩展会连接 Google 的相应服务。
- 浏览器仿真减少部分可观测差异，不保证通过人机验证、不被识别或保持匿名。GPL-3.0-or-later 是许可条款，不是安全审计或担保。

## 源码结构

```
src/          引擎：CDP、输入、观察、截图录屏、profile、登录、凭据、CLI、RPC
scripts/      自检与体检：self-check、trace-report、fingerprint-audit、agent-demo
fixtures/     测试用的本地页面
extensions/   login-export：把 Chrome 的已登录 cookie 导出成 JSON
test/         node --test 用例
test-support/ 测试辅助
```

设计文档、测量记录与核查证据维护在工作区 [docs/](../docs/README.md)，不随本仓库或 npm 包发布。

## 系统要求与边界

- **系统**：Windows 10 / 11 或 Linux x64（glibc，已在 Ubuntu 24.04 验证）。Node.js 22+，运行时零第三方依赖。磁盘约 300 MB，其中钉版本 Chromium 约 210 MB。Linux 需要 Chromium 的系统运行库、字体和 Xvfb；无需提前安装 Chrome。不要把 Chromium 以 root 运行，也不要关闭它的沙箱；`ipsenav doctor` 检查缺库、Xvfb 和当前用户。
- **运行方式**：不需要管理员权限，不干扰日常使用的浏览器。默认的 `isolated` 在 Windows 使用隐藏桌面，在 Linux 使用每会话独立的私有 Xvfb；窗口不出现在屏幕、任务栏或 Alt+Tab。`--headed` 在当前桌面开窗，`--headless` 是无头兜底，指纹会退化。Xvfb 通常只监听带一次性 cookie 的 Unix 套接字；`/tmp/.X11-unix` 不可写时（例如 WSLg）隔离模式默认失败，修复目录权限，或显式设置 `IPSENAV_XVFB_TCP=1` 才使用带随机 cookie 的 TCP 回退。Xvfb 的 TCP 监听覆盖本机接口，不能只绑定回环地址，启用时应让防火墙限制这些端口。
- **Linux 差异**：Xvfb 没有完整窗口管理器，窗口装饰和 `outerWidth` 可能不同于桌面 Chrome；渲染通常走软件 GPU。会话仍然是真实的有头 Chromium，但页面指纹不等同于 Windows 隐藏桌面或原生 Linux 桌面。Linux 没有 WinRT OCR，需要设置 `IPSENAV_OCR_CMD` 指向实现约定 JSON 接口的外部命令。
- **登录态**：不连接日常浏览器，不复制日常 profile。登录态只通过扩展导出或内置可见窗口进入，且只导 cookie、不导密码。
- **拖拽**：HTML5 拖拽可以投放，`dragstart` 与 `dragend` 无法合成。
- **未实现**：帧级流式输出、跨进程 iframe 的原生定位、容器隔离。
- **录屏**：编码器跑在同一浏览器的离屏窗口里，因此不额外开标签、不抢焦点；录屏期间会话不能关闭。

## 相关插件

DeepSeek Harness 用户可以通过 [`dsh-plugin-ipsenav-browser`](https://github.com/42ans/dsh-plugin-ipsenav-browser) 直接使用核心，插件提供 13 个工具与一份按需加载的 skill。安装与用法见[插件仓库 README](https://github.com/42ans/dsh-plugin-ipsenav-browser#readme)。

## 许可证

Ipsenav 以 **GNU GPL v3 或更高版本**发布，SPDX 标识为 `GPL-3.0-or-later`，完整文本见 [LICENSE](LICENSE)。允许按 GPLv3 或任何更高版本再分发分支。

Copyright (C) 2026 42ANS WORKSHOP

本程序是自由软件：允许按自由软件基金会发布的 GNU 通用公共许可证条款再分发和/或修改它，条款为第 3 版或任何更高版本。本程序按「原样」分发，不附带任何担保；详见 [LICENSE](LICENSE)。
