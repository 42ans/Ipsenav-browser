![42ANS Workshop](assets/brand/logo-horizontal-small.svg)

# Ipsenav 浏览器核心

`ipsenav-browser-core` 是 Ipsenav 的浏览器引擎和自动化包。它把真实浏览器提供给脚本、流水线和自建宿主，入口是 `ipsenav` 命令和 stdio JSON-RPC。默认沿用固定版本 Chromium 的选择顺序，也可以显式选择系统 Chrome、固定 Chromium、系统 Firefox 或固定版本 Firefox。Firefox 的两个模式当前只在 Linux x64 开放，Windows 与其他平台暂时禁用。

运行时零第三方依赖，只要求 Node.js 22+；支持 Windows 10/11 与使用 glibc 的 Linux x64。Chromium 与 Firefox 固定运行时的版本与校验值都固定在包内，分别由 `ipsenav up` 与 `ipsenav up --firefox` 获取；Firefox 条目当前只包含 Linux x64。

按任务组织的完整操作说明见[用户手册](https://github.com/42ans/Ipsenav-browser/blob/main/MANUAL.md)，覆盖基本概念、安装、配置、命令行、stdio JSON-RPC、各动作原语的字段与示例、观察、抽取、登录、扩展、恢复、Firefox 边界、易错点与完整示例。安装后可运行 `ipsenav help` 查看章节目录，运行 `ipsenav help <paramid>` 读取单个章节。

> npm 最新版与 `v0.24.0` 标签对应当前已发布的 `0.24.0`，已于 2026-12-20 发布到 npm 与 GitHub Releases；下文的 `0.24.0` 安装包、标签与升级步骤对应这个已发布版本。`main` 与 `package.json` 当前为待发布的 `0.24.1`，包含共享 profile 主机与发布后修复，尚未发布到 npm、创建标签或 GitHub Release，见 [变更记录](https://github.com/42ans/Ipsenav-browser/blob/main/CHANGELOG.md)。

从 `0.24.1` 起，命名 profile 可以由同一 Profile 根上的多个 `serve` 进程共享；一次性 CLI 会话的行为不变。命名 profile 的持有方式、空闲回收与多客户端协作规则见[共享 Profile 与多客户端](#共享-profile-与多客户端)。

## 能力

| 方向 | 内容 |
|---|---|
| **Chromium 指纹与输入** | Chromium 跑在 Windows 隐藏桌面或 Linux 私有 Xvfb，内核为有头模式。`navigator.webdriver` 为 `false`，页面与 Worker 的 UA 不含 `HeadlessChrome`。移动带轨迹、过冲与小修正，按键有间隔，支持 IME、双击、三击与拖拽；输入走 CDP，不移动系统光标 |
| **Firefox 后端** | 当前仅 Linux x64 可用。通过 WebDriver BiDi 驱动固定版本 Firefox 与 geckodriver，由 `browser_mode` 或 `IPSENAV_BROWSER_MODE` 显式选择。支持导航、观察与 `ref`、点击与填表、抽取、上传下载、对话框、诊断、截图、原生 WebM 录屏、本地 WebExtension 与登录窗口。能力边界见下文 |
| **动作** | `act` 按时间轴执行导航、鼠标、键盘、填表、等待、滚动、拖拽、对话框、上传下载、标签页、iframe、视口与 `eval` |
| **观察** | `observe` 提供 `outline`、`compact`、`focus`、`semantic`、`cursor`、`thumb`、`region` 与 `ocr`。定位级别为 `ref`、`selector`、`role+name`、`text`、`point:[x,y]` |
| **抽取** | `extract` 读取 `fields`、`table`、`links` 与 `text`，在隔离世界执行，不调用模型，可按字符预算截断 |
| **断言与诊断** | `assert` 检查文本、节点、URL、标题、表达式与控制台、CSP、网络错误计数；`devtools` 查看控制台、未捕获异常、CSP 违规与失败请求；`state` 和 `events` 提供会话状态与增量事件 |
| **会话与身份** | 临时或持久 profile；Chromium 登录态由扩展导出或可见窗口导入，只导 cookie；Firefox 使用独立 profile 与克隆式登录窗口。`vault` 凭据由 Windows DPAPI 或 Linux Secret Service 保护，`fill({secret})` 在执行时解密 |
| **媒体与扩展** | 截图支持视口、整页、元素与裁剪；录屏输出带正确时长的 `.webm`，不依赖 ffmpeg。Chromium 扩展来源包括目录、`.zip`、`.crx` 与 Web Store ID；Firefox 加载本地原生 WebExtension |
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

以下数字来自 Windows 隔离桌面和 Chrome for Testing 157 的既有测量，页面、网络、机器和并发都会影响结果。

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

全量测试由 `node --test` 启动真实 Chromium，覆盖输入、观察、抽取、指纹、登录态、媒体、扩展、恢复、RPC、Linux 显示与凭据、浏览器模式、配置、帮助、Profile 主机与 SDK。需要真实 Firefox 的纵向用例仅在 Linux x64 上且 `IPSENAV_FIREFOX` 与 `IPSENAV_GECKODRIVER` 指向可执行文件时运行，其他平台或未设置时跳过。默认并发会同时启动多个 Chrome，偶发 `DevToolsActivePort` 超时或崩溃观察超时；与 CI 一样使用 `node --test --test-concurrency=2` 较稳定，单文件重跑可以区分偶发与稳定失败。

```bash
node --test --test-concurrency=2
node scripts/self-check.js       # 29 项能力自检，约 30 秒
node scripts/trace-report.js     # 从页面可观测事件检查输入与痕迹
node scripts/fingerprint-audit.js
```

## 安装

核心包要求 Node.js 22 或更高版本，运行时零第三方依赖，支持 Windows 10/11 与使用 glibc 的 Linux x64。安装分为两步：先选择以下任一方式安装 `ipsenav-browser-core`，再安装浏览器运行时。

### 方式一：npm 全局安装

适合在终端直接使用 `ipsenav` 命令。

```bash
npm install -g ipsenav-browser-core
ipsenav up
ipsenav doctor
```

`ipsenav up` 下载并校验约 210 MB 的固定版本 Chromium，安装到当前主目录的 `.ipsenav/cache/chromium/`。

### 方式二：npx 临时运行

不全局安装时，通过 npx 使用指定包：

```bash
npx --yes --package ipsenav-browser-core ipsenav up
npx --yes --package ipsenav-browser-core ipsenav doctor
npx --yes --package ipsenav-browser-core ipsenav observe --url https://example.com
```

### 方式三：安装 GitHub Release 包

离线分发、内网镜像或固定某次构建时，从 [GitHub Releases](https://github.com/42ans/Ipsenav-browser/releases) 下载对应版本的 `ipsenav-browser-core-<版本>.tgz`，再安装。`0.24.0` 的发布包名是 `ipsenav-browser-core-0.24.0.tgz`。

全局安装下载到本机的包：

```bash
npm install -g .\ipsenav-browser-core-0.24.0.tgz
ipsenav up
```

也可以把 `.tgz` 放到项目依赖中：

```bash
npm install ./ipsenav-browser-core-0.24.0.tgz
npx ipsenav up
npx ipsenav doctor
```

### 方式四：从源码运行

源码运行不需要构建，CLI 行为与全局安装一致。在核心仓库根目录执行：

```bash
node src/cli.js up
node src/cli.js doctor
node src/cli.js help
```

后续示例中的 `ipsenav` 都可以替换为 `node src/cli.js`，宿主也可以把 `serve` 指向 `node src/cli.js serve`。

### 安装浏览器运行时

安装核心包不会下载浏览器。完成包安装后，按使用场景选择运行时：

| 场景 | 命令 | 结果 |
|---|---|---|
| 默认自动化 | `ipsenav up` | 下载、校验并安装固定版本 Chromium |
| 已有本地 Chromium 归档 | `ipsenav up --from <chrome-平台.zip>` | 离线校验并安装固定版本 Chromium |
| 使用已安装的 Chrome | `ipsenav up --system` 或 `ipsenav up --chrome <路径>` | 登记系统浏览器，不下载 |
| 运行 Firefox 后端（仅 Linux x64） | `ipsenav up --firefox` | 下载并解包固定版本 Firefox 162.0.1 与 geckodriver 0.37.1 |
| 离线解包 Firefox（仅 Linux x64） | `ipsenav up --firefox --from <firefox-归档> --from-driver <geckodriver-归档>` | 从本地 Firefox 归档与驱动归档解包 |

`ipsenav up --firefox` 只在 Linux x64 可用，下载并解包运行时，不改变浏览器后端。Linux 使用官方 Firefox 162.0.1 `tar.xz` 归档与 geckodriver 0.37.1 `tar.gz` 归档，校验固定摘要后解包到状态目录的缓存；也支持本地归档与已解包目录。Windows 与其他平台暂时禁用 Firefox：`up --firefox` 以错误退出，不下载也不创建运行时缓存；选择 `firefox` 或 `system-firefox` 也会直接报错，不查找系统 Firefox，也不回退 Chromium。启用 Firefox 时在 `config.json` 写入 `"browser_mode": "firefox"`，或设置环境变量 `IPSENAV_BROWSER_MODE=firefox`。系统 Chrome 自动选择与 `browser_mode` 的完整规则见用户手册。

Linux 需要先安装 Chromium 的系统运行库与字体，默认 `isolated` 模式还需要 Xvfb。Linux 的 OCR 通过 `IPSENAV_OCR_CMD` 接入外部命令，凭据库使用系统 Secret Service；`ipsenav doctor` 会列出缺少的运行库与不可用的能力。

### 升级

核心包与浏览器运行时分开更新。全局安装使用同一命令安装新版本；已经安装的固定运行时继续复用。npx 每次按指定的或最新版本解析，项目依赖按所用包管理器更新。DeepSeek Harness 插件把核心包作为依赖，更新插件时会取得匹配的核心版本，步骤见[插件 README 的升级说明](https://github.com/42ans/dsh-plugin-ipsenav-browser#升级)。

```bash
npm install -g ipsenav-browser-core@latest
ipsenav doctor
```

0.24.0 的主目录含义与 0.23.0 不同：`IPSENAV_HOME` 现在指向主目录，状态位于其 `.ipsenav/` 子目录。0.23.0 及更早版本中该变量直接指向状态目录，未设置时状态默认位于核心包根目录。升级前需要保留命名 Profile 与登录态时，把旧 Profile 中的命名目录复制到新的 Profile 根，通常为 `<主目录>/.ipsenav/profiles/<名字>/`。旧 `IPSENAV_HOME` 指向状态目录时，把该变量改为希望使用的主目录，并把旧状态目录内容移到新主目录的 `.ipsenav/`；旧目录本身名为 `.ipsenav` 时，也可以直接把变量改为它的父目录。`profileHome` 与 `IPSENAV_PROFILE_HOME` 可以把新核心指向已有的 Profile 目录。升级不会自动搬运 Profile。

`0.24.1` 不改变 Profile 布局、配置字段或状态目录，从 `0.24.0` 升级无需迁移。命名 profile 改由 profile 主机持有后，同一 Profile 根上的多个会话可以同时链接它；一次性 CLI 命令仍直接打开并关闭自己的浏览器。

各版本的用户可见变化见[核心变更记录](https://github.com/42ans/Ipsenav-browser/blob/main/CHANGELOG.md)。

### 验证安装

```bash
ipsenav doctor
ipsenav demo
```

`doctor` 会实际启动一次所选浏览器，报告主目录、配置、后端、运行时路径、显示模式、输入能力、OCR、LLM 与凭据库状态；`demo` 用本地页面验证轨迹点击与填表提交，并在状态目录的 `out/` 下写出截图与报告。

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
ipsenav login --profile work --browser   # 可见窗口登录并写入 profile（Chromium 复制 cookie；Linux x64 Firefox 克隆 profile）
ipsenav vault set saucedemo               # 从标准输入读取凭据，存入系统密钥库
ipsenav ext install ./my-extension        # 也接受 Web Store ID、.crx 与 .zip
ipsenav cleanup                           # 清理临时 profile 与系统痕迹
```

从扩展导出的 JSON 导入 cookie：

```powershell
Get-Content -Raw .\ipsenav-login.json | ipsenav login --profile work
```

## 主目录、配置与 Profile

Ipsenav 以“主目录”为基准保存状态。状态目录是 `<主目录>/.ipsenav/`，配置、缓存、下载、临时文件与默认 profile 都从这里展开。核心进程启动时确定主目录，之后读取同一主目录下的配置。

### 主目录的选择

1. 设置了非空的 `IPSENAV_HOME` 时，使用它指定的目录；相对路径按启动进程的当前目录解析。
2. 未设置时，CLI 与直接启动的核心进程继承当前工作目录。
3. 当前主目录的 `.ipsenav` 不可读写时，退化到核心包根目录下的 `.ipsenav`。
4. 包根下的 `.ipsenav` 也不可读写时，退化到系统临时目录下的 `.ipsenav`。
5. 三处都不可用时，命令报错退出。

DSH 插件的每次浏览器工具调用都会把 `IPSENAV_HOME` 设为该会话的工作区目录。当前工作区可读写时，插件状态位于该工作区的 `.ipsenav/`。退化后，生效的主目录是包根或系统临时目录，默认 profile 位置也随之落在该目录的 `.ipsenav/profiles` 下。`ipsenav doctor` 会列出实际生效的主目录、来源、状态目录、配置文件与 profile 根。

### `config.json`

第一次运行命令或调用工具时，`<状态目录>/config.json` 会以默认值创建：

```json
{
  "profileHome": "<生效主目录>/.ipsenav/profiles"
}
```

实际写入的是解析后的绝对路径，等值于“主目录下的 `.ipsenav/profiles`”。`profileHome` 可以是绝对路径，也可以相对生效主目录填写。`ipsenav up` 写入的运行时登记字段 `mode`、`chromePath` 等与它保存在同一文件，更新运行时信息时会保留 `profileHome`。已有旧配置缺少 `profileHome` 时，下次使用会补上默认值，其它字段保持不变。

配置文件只在启动时读取，修改在重新运行命令或重启正在使用它的插件运行时后生效。JSON 损坏或 `profileHome` 不是非空字符串时，核心报 `CONFIG_INVALID` 并指出文件位置。该文件修正或删除后，下次启动会重新生成默认配置。

### 浏览器模式

浏览器后端由环境变量 `IPSENAV_BROWSER_MODE` 与 `config.json` 的 `browser_mode` 选择。优先级从高到低：

1. 非空环境变量 `IPSENAV_BROWSER_MODE`；
2. `config.json` 的 `browser_mode`；
3. 两者都未设置时沿用既有自动顺序：已登记的 `up --system` 系统 Chrome、已安装的固定 Chromium，否则系统 Chrome。

`browser_mode` 可写入与 `profileHome` 相同的配置文件：

```json
{
  "profileHome": "<生效主目录>/.ipsenav/profiles",
  "browser_mode": "firefox"
}
```

四个取值与回退范围如下。`system-firefox` 与 `firefox` 当前只在 Linux x64 可用：

| 值 | 使用的后端 | 不可用时 |
|---|---|---|
| `system-chrome` | 系统 Chrome 或 Chromium 系浏览器 | 回退到固定版本 Chromium；两者都没有则报错 |
| `chromium` | 固定版本 Chromium | 直接报错，不回退系统 Chrome；先运行 `ipsenav up` |
| `system-firefox` | 系统 Firefox，驱动使用 `geckodriver` | 系统 Firefox 缺失时回退到固定版本 Firefox；两者都没有则报错。找到系统 Firefox 但完全没有 geckodriver 时明确报错，提示运行 `ipsenav up --firefox` |
| `firefox` | 固定版本 Firefox 与 geckodriver | 直接报错，不回退系统 Firefox；先运行 `ipsenav up --firefox` |

Windows、macOS 与 Linux arm64 选择 `system-firefox` 或 `firefox` 时直接报 `CONTAINER_ERROR`。即使系统装有 Firefox 或设置了 `IPSENAV_FIREFOX`、`IPSENAV_GECKODRIVER`，这些平台也不会查找、下载、解压或启动 Firefox，并且不会静默回退到 Chromium；需要改用 Chromium 模式。

显式设置 `browser_mode` 或 `IPSENAV_BROWSER_MODE` 时，旧的运行时登记字段 `mode`、`chromePath` 不再决定后端。两者都不设置时继续按旧字段与固定版本缓存选择，因此不会因升级改变已有默认行为。`browser_mode` 在核心进程启动时读取，修改后需要重新运行命令或重启使用它的插件运行时。非法取值报 `CONFIG_INVALID`，不会静默回退到另一个后端。

在 Linux x64 上启用 Firefox 后端的示例：

```bash
IPSENAV_BROWSER_MODE=system-firefox ipsenav doctor
IPSENAV_BROWSER_MODE=firefox ipsenav doctor
```

Windows 与其他平台继续使用 `chromium`、`system-chrome` 或默认自动选择。`IPSENAV_FIREFOX` 与 `IPSENAV_GECKODRIVER` 只在 Linux x64 生效，可以把固定版本 Firefox 的查找指向本地已解包的可执行文件，用于离线安装与测试；它们不改变所选后端，也不能在其他平台绕过限制。`ipsenav doctor` 会显示生效的模式、请求值、来源与是否发生回退。

### Firefox 后端的优势与已知缺陷

Firefox 后端目前只在 Linux x64 开放，直接驱动固定版本 Firefox 162.0.1 与 geckodriver 0.37.1，通过 WebDriver BiDi 工作，不经过 CDP；Zen、Waterfox 等其他 Gecko 浏览器不在支持范围内。选择该后端前可按下文判断适用范围，逐项限制与替代见本节及用户手册的 `firefox` 章节。

#### 优势

- 引擎真实。验证页面在 Firefox 中的布局、事件、UA 与 Web API 行为时，使用的是桌面 Firefox 本体。
- 输入与录制经过浏览器自身。可信鼠标、键盘和触摸事件进入 Firefox 输入管线；`click` 的 `clicks:2/3` 在一条动作链中完成，可产生 `dblclick` 与递增 `detail`；录屏由 Firefox 原生 WebM 编码器写出。
- 隔离与复用方式完整。支持 Linux 私有 Xvfb 与无头模式；命名 profile、登录窗口与 Firefox 原生 WebExtension 可复用登录态和扩展，profile 目录与 Chromium 分离。
- 登录窗口复用已有 profile。Firefox 登录窗口克隆目标 profile 后登录，提交时替换目标并保留目标已有数据、持久 Cookie、Partitioned 分区属性、localStorage 与 IndexedDB；取消登录不修改目标。Secure 状态的 session Cookie 会跳过并报告。
- 原生扩展可验证。本地未打包 WebExtension 可临时安装并验证 content script，本地签名 XPI 可由持久 profile 永久安装。
- WSL2 Ubuntu 24.04 x64 已实测；Windows 的 Firefox 能力暂时关闭，不使用 Windows 隐藏桌面运行 Firefox。触摸会话在配置启动偏好后保持 5 个触点、`pointer: coarse`、`hover: none` 与触摸事件一致。

#### 已知缺陷与替代

- 显式输入法组合不可用。固定版本 Firefox 没有可信的组合事件命令，`mode:"ime"` 报 `UNSUPPORTED`。输入最终文本使用默认 `commit` 或 `fast`；必须验证输入法组合时，由用户在可见窗口使用系统输入法，或改用 Chromium 后端。
- 可信 HTML5 拖放不可用。BiDi 与 classic WebDriver 都只触发 `dragstart`，无法完成 `drop`。画布、滑块与自定义指针拖拽继续使用默认 `drag`；必须验证 HTML5 `drop` 或 `dataTransfer` 时改用 Chromium 后端。
- Chrome 扩展不能直接运行。`.crx`、Web Store URL 与 Web Store ID 不会安装到 Firefox。替代方式是将扩展移植为 Firefox 原生 WebExtension，或改用 Chromium 后端。`moz-extension://` 扩展页的顶层访问不默认开启。
- 触摸模拟受启动期限制。普通会话调用 `viewport.set` 的 `device` 或 `touch` 会报 `UNSUPPORTED`。需要触摸时，由宿主设置 `IPSENAV_FIREFOX_TOUCH=1` 并重启运行时，或由核心调用方传 `touch:true` 后新建会话；触点固定为 5，会话中不能切换。需要动态切换或其它触点数时使用 Chromium 后端。该方案提供 Firefox 触摸会话，不等同于 iPhone 或 Chrome 手机。
- Secure 状态的 session Cookie 无法安全持久化。Firefox BiDi 不返回 CHIPS 分区位，这类 Cookie 会被跳过并在结果中报告 `skippedSecureSession`；仅剩这类 Cookie 时登录提交报错并保留窗口。需要这类登录态时使用 Chromium 后端，或在持久 Firefox profile 中手动登录。CLI `login --file` 导入带 `partitionKey` 的条目同样跳过并报告 `skippedPartitioned`。
- 自动化标志不可关闭。`navigator.webdriver` 在 Firefox 中为 `true`，标准开关与偏好不能关闭，本仓库不注入伪装；需要该值为 false 的场景应作为独立反检测项目评估。
- 显示与可访问性存在边界。Linux 私有 Xvfb 的 WebGL 由 Mesa llvmpipe 提供；封闭 shadow root 不能枚举，完整辅助功能树需要逐节点调用 classic 端点补齐，跨源 iframe 不保证顶层坐标点击；截图 `scale` 只接受 1。

### Profile 的存储位置

Profile 根按以下优先级确定：

1. 非空的环境变量 `IPSENAV_PROFILE_HOME`；
2. `config.json` 的 `profileHome`；
3. 默认的 `<生效主目录>/.ipsenav/profiles`。

相对路径按生效主目录解析。Chromium 的命名 profile 保存在 `<Profile 根>/<名字>/`，保存 cookie、localStorage、IndexedDB、缓存与扩展数据；Firefox 的命名 profile 保存在 `<Profile 根>/.firefox/<名字>/`，与 Chromium 目录隔离。一次性 Chromium 会话保存在 `<Profile 根>/temp/run-*`，一次性 Firefox 会话使用同一临时根下的 `ff-run-*`，关闭即删。插件设置里的“默认 Profile”和 `ipsenav_session` 选择的都是名字，不改变 Profile 根。

更改 `IPSENAV_PROFILE_HOME` 或 `profileHome` 不会搬运已有 profile。迁移已有 profile 前需关闭使用它们的会话，再移动所需目录。工作区的 `.ipsenav/` 同时保存可复用脚本与登录态、配置，运行态目录应排除在版本控制、同步与分享范围之外。

### 共享 Profile 与多客户端

- `ipsenav serve` 打开命名 profile 时，核心按 Profile 根的绝对路径找到或唤起 profile 主机；`ipsenav host` 也可以手动运行。主机持有该 profile 唯一的浏览器会话与目录锁，同一 Profile 根上的多个 `serve` 进程、多个 DSH 会话通过本机 IPC 链接它，共享标签页、cookie、登录态与扩展。未指定 profile 的一次性会话仍各自打开浏览器，绕过主机的进程直接打开同一个 profile 会得到 `PROFILE_BUSY`。
- 同一 profile 的工具调用按到达顺序串行执行；一次 `act` 或一次 `script` 执行是一个不可插入的整体。成功结果顶层带 `revision`；写入类调用可带 `expectRevision`，与当前 revision 不一致时返回 `STALE_REVISION` 且不执行该批步骤。每个链接的 `ref`、快照与 OCR 引用独立保存；其他链接写入后，本链接的旧 `ref` 失效，只读观察不会互相覆盖。
- `session.close` 只解除当前链接。最后一个链接显式关闭时，浏览器立即关闭并释放锁；`serve` 退出或连接断开只解除链接，浏览器保留到空闲超时后关闭，默认 5 分钟，可用 `IPSENAV_PROFILE_IDLE_MS` 以毫秒调整。只有没有链接客户端时才进入空闲倒计时，仍链接但暂时不操作的会话不会触发回收。主机在不再有连接与 profile 后退出。
- 不同工作区默认的 Profile 根不同，同名 `work` 是不同 profile；跨工作区共享需要把 `profileHome` 或 `IPSENAV_PROFILE_HOME` 指向同一目录。主机按 profile 串行，不提供标签页级并行或跨调用事务；扩展安装或登录提交导致浏览器重开时，同一 profile 的其他链接会丢失当前页面。

## 安全声明

Ipsenav 在本机运行 Node.js 进程以及 Chromium 或 Firefox 后端，按调用访问网页、执行页面脚本、读写文件并保存登录态。它不是沙箱，不用于隔离不可信网页或第三方代码。

- `ipsenav up` 下载并校验钉版本 Chromium，`ipsenav up --firefox` 只在 Linux x64 从 Mozilla 官方归档下载并校验 Firefox 归档与 geckodriver，解包到缓存；两者都支持本地归档。Windows 与其他平台暂时禁用 Firefox 的下载、解压与启动，选择 Firefox 模式会报错。状态目录保存配置、缓存、下载、临时文件与 profile；截图和录屏写到调用指定的位置。
- 持久 profile 保存 cookie、localStorage、IndexedDB、缓存和扩展数据；工作区被同步、提交或分享时，其中的登录态可能一起泄露。Chromium 的登录导入只复制 cookie；Firefox 登录窗口通过克隆 profile 保留已有的 cookie 与站点存储，两者都不读取密码。`vault` 在 Windows 使用 DPAPI 按当前用户加密，在 Linux 使用系统 Secret Service；两者都不抵御以同一用户身份运行的代码。Windows DPAPI 条目不能在 Linux 解开。
- 页面会执行自己的脚本。`eval` 执行调用方给出的表达式；扩展代码获得对应 Chromium 或 Firefox 授予的权限。上传的文件、下载的内容和扩展来源由调用方负责。
- 配置 `IPSENAV_LLM_API_KEY` 并调用 `brief` 或 `ask` 时，页面摘录会发往指定的模型服务。仓库没有遥测或使用统计上报；下载 Chromium、按 Web Store ID 获取扩展会连接 Google 的相应服务。在 Linux x64 安装 Firefox 固定运行时，会从 Mozilla 官方归档下载 Firefox 归档，并从 Mozilla GitHub Release 下载 geckodriver；其他平台不会下载 Firefox。
- 浏览器仿真减少部分可观测差异，不保证通过人机验证、不被识别或保持匿名。GPL-3.0-or-later 是许可条款，不是安全审计或担保。

## 源码结构

```
src/          引擎：Chromium 的 CDP、Firefox 的 BiDi、输入、观察、截图录屏、profile、登录、凭据、CLI、RPC
scripts/      自检与体检：self-check、trace-report、fingerprint-audit、agent-demo
fixtures/     测试用的本地页面
extensions/   login-export：把 Chrome 的已登录 cookie 导出成 JSON
test/         node --test 用例
test-support/ 测试辅助
MANUAL.md     用户手册；ipsenav help 读取由它生成的随包帮助数据
CHANGELOG.md  公开版本变更与升级要点
```

内部设计记录不随本仓库或 npm 包发布。

## 系统要求与边界

- **系统**：Windows 10 / 11 或 Linux x64。Linux 构建使用 glibc，已在 Ubuntu 24.04 验证。Node.js 22+，运行时零第三方依赖。磁盘约 300 MB，其中钉版本 Chromium 约 210 MB。Linux 需要 Chromium 的系统运行库、字体和 Xvfb；无需提前安装 Chrome。Chromium 不以 root 运行，沙箱保持开启；`ipsenav doctor` 检查缺库、Xvfb 和当前用户。
- **运行方式**：不需要管理员权限，不干扰日常使用的浏览器。默认的 `isolated` 在 Windows 使用隐藏桌面，在 Linux 使用每会话独立的私有 Xvfb；窗口不出现在屏幕、任务栏或 Alt+Tab。`--headed` 在当前桌面开窗，`--headless` 是无头兜底，指纹会退化。Xvfb 通常只监听带一次性 cookie 的 Unix 套接字；`/tmp/.X11-unix` 在 WSLg 等环境中不可写时，隔离模式默认失败。目录权限修复后隔离模式可用；显式设置 `IPSENAV_XVFB_TCP=1` 时接受带随机 cookie 的 TCP 回退。Xvfb 的 TCP 监听覆盖本机接口，不能只绑定回环地址，启用时需用防火墙限制这些端口。
- **Linux 差异**：Xvfb 没有完整窗口管理器，窗口装饰和 `outerWidth` 可能不同于桌面 Chrome；渲染通常走软件 GPU。会话仍然是真实的有头 Chromium，但页面指纹不等同于 Windows 隐藏桌面或原生 Linux 桌面。Linux 没有 WinRT OCR，需要设置 `IPSENAV_OCR_CMD` 指向实现约定 JSON 接口的外部命令。
- **登录态**：不连接日常浏览器，不复制日常 profile。Chromium 的登录态通过扩展导出或内置可见窗口进入，只导 cookie、不导密码；Firefox 使用独立的登录窗口克隆目标 profile，保留的站点数据与已知限制见 Firefox 一节。
- **Chromium 拖拽**：HTML5 拖拽可以投放，`dragstart` 与 `dragend` 无法合成。
- **未实现**：帧级流式输出、跨进程 iframe 的原生定位、容器隔离。
- **录屏**：编码器跑在同一浏览器的离屏窗口里，因此不额外开标签、不抢焦点；录屏期间会话不能关闭。
- **Firefox 后端**：当前只在 Linux x64 开放，Windows 与其他平台选择 Firefox 模式会报错，不下载也不启动。该后端基于 geckodriver 的 WebDriver BiDi，支持私有 Xvfb 隔离显示与无头启动、导航与历史、标签与跨源 frame、可信鼠标键盘与触摸输入、原子双击、观察与 ref、填表、抽取、上传下载、对话框、网络与控制台诊断、截图、原生 WebM 录屏、本地 WebExtension、内置登录窗口与 Cookie 往返。Firefox 的 profile 使用独立命名空间，不能与 Chromium 共用。当前仍不支持显式输入法组合、可信 HTML5 `drop`、Chrome CRX 与 Web Store 扩展、同一会话动态切换触摸、`navigator.webdriver=false`；完整辅助功能树仍需逐节点调用 classic 端点补齐，封闭 shadow root 不能枚举。Firefox 上的 `frame.select` 后用子 frame 上下文直接操作与输入，可处理跨源 iframe；不保证顶层坐标落入跨源 iframe。

## 相关插件

DeepSeek Harness 用户可以通过 [`dsh-plugin-ipsenav-browser`](https://github.com/42ans/dsh-plugin-ipsenav-browser) 直接使用核心。已发布的插件 `0.13.0` 要求 DSH `^0.3.0-rc.3`；待发布的 `0.14.0` 适配 DSH `0.4.0-rc.1`，要求 `^0.4.0-rc.1`，并依赖核心 `0.24.1` 使用共享 profile 主机、会话链接状态注入与 `expectRevision`。两个版本都提供 14 个工具，其中 `ipsenav_manual` 按需返回面向模型的操作手册；另有一份 `ipsenav` skill 用于显式要求本次任务使用浏览器。安装、升级与用法见[插件仓库 README](https://github.com/42ans/dsh-plugin-ipsenav-browser#readme)。

## 许可证

Ipsenav 以 **GNU GPL v3 或更高版本**发布，SPDX 标识为 `GPL-3.0-or-later`，完整文本见 [LICENSE](LICENSE)。允许按 GPLv3 或任何更高版本再分发分支。

Copyright (C) 2026 42ANS WORKSHOP

本程序是自由软件：允许按自由软件基金会发布的 GNU 通用公共许可证条款再分发和/或修改它，条款为第 3 版或任何更高版本。本程序按「原样」分发，不附带任何担保；详见 [LICENSE](LICENSE)。
