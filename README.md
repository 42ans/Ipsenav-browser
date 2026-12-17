![42ANS Workshop](assets/brand/logo-horizontal-small.svg)

# Ipsenav

> 给 LLM 的人类等价浏览器 I/O 层：**指纹仿真** + **拟人输入**。

Ipsenav 把浏览器当成 LLM 的输入输出设备，而不是一组零散的工具。它驱动一个真实的、固定版本的 Chromium，
跑在 Windows 的非输入桌面上，输入全部走浏览器内部管线，目标是让页面看到的交互序列、时序和环境
接近真人操作。

**运行时零依赖**：只需要 Node.js 22+；Chromium 由本项目钉版本，经 `ipsenav up` 下载，使用钉版本时不依赖系统 Chrome。

---

## 它解决什么问题

Playwright、Selenium、各类 `browser_*` 工具解决的是「能不能完成一个动作」：点一下、填一次、截一张图。
它们是离散、同步、一次往返的工具集，动作本身留下的痕迹不是它们关心的事。

Ipsenav 还要求 LLM 像真人一样在场：

- **事件序列完整**：`mousemove` → `mousedown` → `focus` → `mouseup` → `click`，而不是只发一个结果事件；
- **时序像人**：轨迹耗时、按键间隔、点击前停顿，而不是瞬间完成；
- **痕迹真实**：`isTrusted` 为真、`screenX/Y` 自洽、`navigator.webdriver` 为 `false`；
- **环境真实**：有窗口、有可见性、有 GPU 与字体、有持久化 profile，而不是一个「刚装好的空浏览器」。

## 核心能力

| 能力 | 说明 |
|---|---|
| **指纹仿真** | 钉版本 Chromium + 隔离桌面（非 `--headless` 的有头内核）；`navigator.webdriver` 为 `false`，页面与 Worker 的 UA 都不含 `HeadlessChrome`，`screen` / `outerWidth` / `availHeight` 是真值；creepjs 的 headless 判定 0%（同版本无头基线 67%） |
| **拟人输入** | 事件序列完整、长距离移动有过冲与小修正、步进非均匀、按键有间隔与长按重复、支持 IME 组合与双击/三击；全部走 CDP 内部管线，不移动系统光标 |
| **观察** | `outline`（页面地图 + 视口节点）/ `focus`（全页正则或角色检索）/ `compact`（只列可交互元素）/ `semantic` / `cursor`（分页）/ `thumb`、`region`（视觉）/ `ocr` |
| **定位** | `ref` → `selector` → `role+name` → `text` → `point:[x,y]` 五级；DOM 看不到的控件（跨域 iframe、Canvas）用 `point` 兜底 |
| **提取** | `extract`：fields / table / links / text，隔离世界执行、确定性、带预算截断，不接模型 |
| **媒体** | `screenshot` 支持视口 / 整页 / 元素 / 精确裁剪、PNG / JPEG；`record` 把页面录成 `.webm`（WebCodecs VP8 + 自写 WebM 封装，不需要 ffmpeg） |
| **扩展** | 目录 / `.zip` / `.crx` / Web Store ID 四种来源；可运行时安装；能打开并操作扩展的工具栏弹窗 |
| **身份** | 持久 profile 跨会话保留登录态；登录态只导 cookie、不导密码；凭据库 `vault` 用 DPAPI 加密，`fill({secret})` 在执行时解密 |
| **自愈** | 浏览器被杀或崩溃后，下一次调用自动在同一 profile 上重启并回到中断前 URL；绝不自动重放已执行的步骤 |
| **宿主** | stdio JSON-RPC 服务与参考 SDK；配套 DeepSeek Harness 插件（见下） |

## 安装

```bash
npm install -g ipsenav-browser-core   # 包名是 core，命令叫 ipsenav
ipsenav up                            # 下载钉版本的 Chromium（约 210MB，一次性）
```

不全局安装：`npx --package ipsenav-browser-core ipsenav up`。

离线安装用 `ipsenav up --from <zip>`；改用系统 Chrome 用 `ipsenav up --system`。

给 DeepSeek Harness 用：`dsh plugin --profile <profile> add dsh-plugin-ipsenav-browser`，
插件会把 `ipsenav-browser-core` 作为依赖一起装下来。

也可以从源码跑：克隆仓库后 `node src/cli.js <命令>`，行为与全局安装的 `ipsenav` 一致。

## 快速开始

```bash
ipsenav up                   # 下载并安装钉版本的 Chromium（一次性）
ipsenav doctor               # 环境、运行时来源、启动模式与指纹状态
ipsenav demo                 # 轨迹点击 + 填表提交（隔离桌面，无可见窗口）

ipsenav observe --url https://example.com --json            # 页面地图 + 视口节点
ipsenav observe --url https://example.com --focus '登录'     # 全页检索
ipsenav observe --url https://example.com --level compact    # 只列可交互元素

ipsenav act --url https://example.com --file steps.json      # 按步骤操作
ipsenav extract --url https://example.com --spec '{"mode":"links"}'
ipsenav shot --url https://example.com --out shot.png        # 当前视口截图
ipsenav serve                                                # stdio JSON-RPC
```

CLI 的 `shot` 只输出当前视口的 PNG。整页、元素、裁剪、JPEG 和录屏由 RPC 或插件的 `ipsenav_screenshot`、`ipsenav_record` 提供。

更完整的示例（持久 profile、登录态导入、扩展、录屏、OCR、凭据库）：

```bash
ipsenav observe --url https://www.saucedemo.com/ --profile work   # 登录态跨会话保留
cat ipsenav-login.json | ipsenav login --profile work             # 扩展导出的 cookie 写进 profile
ipsenav login --profile work --browser                            # 在可见的无痕窗口里登录，只复制 cookie
cat pass.txt | ipsenav vault set saucedemo                        # 凭据加密存放，不回显
ipsenav ext install ./my-extension                                # 或 Web Store ID / .crx / .zip
ipsenav cleanup                                                   # 清理临时 profile 与系统痕迹
```

## 安全声明

Ipsenav 会在本机运行 Node.js 进程和 Chromium，按调用访问网页、执行页面脚本、读写文件并保存登录态。它不是沙箱，不能用来隔离不可信网页或第三方代码。

- `ipsenav up` 会下载固定版本的 Chromium 并校验，也可以改用本地归档或系统 Chrome。状态目录保存浏览器文件、profile、缓存与下载文件；截图和录屏写到调用指定的位置。状态目录默认是包根目录下的 `.ipsenav/`，不可写时改用用户主目录下的 `.ipsenav/`。
- 持久 profile 保存 cookie、localStorage、IndexedDB、缓存和扩展数据。登录导入只复制 cookie，不读取密码。`vault` 使用 Windows DPAPI 按当前用户加密，不抵御以同一用户身份运行的代码。
- 页面会执行站点自己的脚本。`eval` 执行调用方给出的表达式；扩展代码获得 Chrome 授予的权限。上传的文件、下载的内容和扩展来源由调用方负责。
- 配置 `IPSENAV_LLM_API_KEY` 等变量并调用 `brief` 或 `ask` 时，页面摘录会发往指定的模型服务。仓库没有遥测或使用统计上报；下载 Chromium、按 Web Store ID 获取扩展会连接 Google 的相应服务。
- 浏览器仿真减少部分可观测差异，不保证通过人机验证、不被识别或保持匿名。GPL-3.0-or-later 是许可条款，不是安全审计或担保。

## 对索引站失实条目的申辩

Ipsenav 的核心包是 `ipsenav-browser-core`，DSH 插件是另一个仓库的 `dsh-plugin-ipsenav-browser`。核心包按设计不声明 `dsh.bundle`，可安装的插件包才声明。一些索引站拿核心包代替插件包，把“核心不是插件”当成“Ipsenav 不是插件”，又用核心包的数据给插件下安装结论和安全结论。对象都读错了，后面的判断不成立。

- **dsh.so** 把 `ipsenav-browser-core@0.23.0` 写成“插件版本”，安装入口指向核心包或核心 tag，再以未声明 `dsh.bundle` 为由称“装上也用不了插件功能”。所谓“低风险”同样绑定在核心包上，不能代表插件。
- **dshfind** 只看了核心仓库根目录的 `package.json`，没有检查真正的插件包，就宣告“这不是可安装的插件包”。
- **dshplugin.online** 在 Tools 插件页展示 `ipsenav-browser-core` 的包名、版本和安装命令，README 也抓自核心仓库，工具数停在 10。当前插件注册 13 个工具。
- **dshku** 停在 0.10.1，把关闭时等待子进程退出的定时器称为“时序规避”，把启动自身核心后端的子进程称为“子进程调用”，页面同时给出风险分 15。顶部写“启动通过”，结论区又保留“运行时异常”“非零退出”的提示。这些标签和分数是对正常实现的误读，不构成安全缺陷的证据。
- **dshhub**、**findharness** 与 **awesome-dsh-plugin** 仍在展示旧版本、旧插件路径、旧 DSH 版本范围或九个工具的描述。仓库中的当前插件为 0.13.0，声明 DSH `^0.3.0-rc.3`，代码在独立仓库根目录，注册 13 个工具。

这些条目没有如实反映 Ipsenav 的当前状态，也不足以用作安装或安全判断的依据。页面原文、字段、核查方法与源码位置见 [索引站勘误与核查](https://github.com/42ans/Ipsenav-browser/blob/main/docs/16-index-site-corrections.md)。

## 源码结构

```
src/         引擎（CDP、输入、观察、截图录屏、profile、登录、凭据、CLI、RPC）
scripts/     自检与体检脚本（self-check、trace-report、fingerprint-audit、agent-demo）
fixtures/    测试用的本地页面
extensions/  login-export：把日常 Chrome 的已登录 cookie 导出成 JSON
docs/        设计文档、发布说明与实测记录
test/        node --test 用例
test-support/ 测试辅助
```

## 系统要求

- **Windows 10 / 11**：隔离桌面（非输入桌面）与系统 OCR 是 Windows 特性；其它平台可以跑，但这两项不可用。
- **Node.js ≥ 22**。
- 磁盘约 300MB：钉版本 Chromium（约 210MB）+ profile 与缓存。
- 不需要管理员权限；不干扰日常使用的浏览器。

## 已知边界

- **默认隔离桌面**：Chrome 以有头模式运行在 Windows 的非输入桌面上——窗口真实存在，但不出现在当前屏幕、任务栏或 Alt+Tab 里。
  `--headed` 才会在当前桌面开窗（演示或人工接管用），`--headless` 是无头兜底（指纹会退化）。
- **不连接日常浏览器、不复制日常 profile**：Chrome 136+ 禁止对默认 profile 开调试端口，Chrome 127+ 的
  v20 App-Bound 加密让复制出来的 cookie 解不开。所以登录态只能通过扩展导出或内置无痕窗口重新登录，且**只导 cookie，不导密码**。
- **HTML5 拖拽**：可以投放，但 `dragstart` / `dragend` 无法合成。
- **未实现**：帧级流式输出、跨进程 iframe 的原生定位、容器隔离。
- **录屏**：编码器跑在同一个浏览器的离屏窗口里，因此不额外开标签、不抢焦点，但也意味着录屏期间该会话不能关闭。

## 术语

| 术语 | 含义 |
|---|---|
| **I/O 层** | 把浏览器当成 LLM 的输入输出设备，而不是一组工具 |
| **人头** | human-in-the-loop：人可以看画面、可以接管操作，人在环时产生真实操作痕迹 |
| **痕迹** | 网站能观测到的交互残留：事件序列、时序、光标、焦点、环境指纹 |
| **隔离桌面** | Windows 上不参与输入与合成的桌面；窗口在那里渲染，但不打扰使用者 |

## DeepSeek Harness 插件

DSH Host 插件 `dsh-plugin-ipsenav-browser` 维护在独立仓库
[42ans/dsh-plugin-ipsenav-browser](https://github.com/42ans/dsh-plugin-ipsenav-browser)，不在本仓库里。
它在 DSH 里显示为 **Ipsenav 浏览器 / Ipsenav Browser**，把上面的能力封成 13 个工具
（`webfetch` / `search` / `script` / `state` / `devtools` / `observe` / `screenshot` / `record` /
`act` / `extract` / `session` / `extension` / `login`，全名都带 `ipsenav_` 前缀）并带一份按需加载的使用手册；
会话浏览器默认跑在隔离桌面，只有 `ipsenav_login` 会开可见窗口。
`ipsenav_webfetch` / `ipsenav_search` 是给"内置 `web_fetch` / `web_search` 被拦或拿不到内容"
准备的入口，`ipsenav_script` 跑工作区 `.ipsenav/` 里的可复用脚本，`ipsenav_devtools` 把
控制台、CSP 违规、被拦请求和失败网络暴露给模型（`act` 里的 `assert` 让页面状态可判定）。
安装、工具与边界见 [插件 README](https://github.com/42ans/dsh-plugin-ipsenav-browser#readme)；
插件仓库自带 `market/` 索引，核心包按设计不声明 `dsh.bundle`。

## 许可证

Ipsenav 以 **GNU GPL v3 或更高版本**（`GPL-3.0-or-later`）发布，完整文本见 [LICENSE](LICENSE)。
允许按 GPLv3 或任何更高版本再分发分支。

Copyright (C) 2026 42ANS WORKSHOP

本程序是自由软件：允许按自由软件基金会发布的 GNU 通用公共许可证条款再分发和/或修改它，
条款为第 3 版或（由使用者选择）任何更高版本。本程序按「原样」分发，不附带任何担保；详见 [LICENSE](LICENSE)。
