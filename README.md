![42ANS Workshop](assets/brand/logo-horizontal-small.svg)

# Ipsenav

> 给 LLM 的人类等价浏览器 I/O 层。

**状态：MVP 可运行（v0.22.0，零依赖）。** 默认使用固定版本 Chromium，缺失时自动下载；设计文档仍是方向，实现、实测与限制见 [docs/mvp.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/mvp.md)。

---

## 一句话架构

**CDP 负责"懂"和"像"，隔离桌面负责"真实环境"，人头负责"监督"。**

> v0.8 修正：T1/T2/T3 已正式否决——输入只走浏览器内部管线（CDP），把键盘/IME/指针/拖拽/iframe 这些**页面能看见**的细节补齐，再用高阶工具把"移动到按钮并点击、等条件成立"封成一条动作。见 [docs/04-decisions.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/04-decisions.md) D14。

> v0.10 修正：`observe` 默认只给"页面地图 + 视口 20 个节点"，用 `focus` 在全页索引上按正则/角色/区域/ref 取数；canvas/图片文字用系统 OCR 读并可直接点击。默认路径不接模型。

> v0.11 修正：新增 `brief`——代码做确定性召回（关键词/IDF、OCR、正文摘录），LLM 只写自然语言摘要/分析；可点击的 `e*`/`o*` 由代码登记，不解析模型输出。默认不启用，需配置 `IPSENAV_LLM_*`。

> v0.12 修正：`--profile <name>` 让登录态与扩展数据跨会话保留（`<state>/profiles/<name>/`）；不给名字仍是 `profiles/temp/run-*`，关闭即删。同名并发报 `PROFILE_BUSY`，`profile list/rm` 管理，`cleanup` 不碰登录态。见 [docs/04-decisions.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/04-decisions.md) D21。

> v0.13 修正：浏览器崩溃/被杀后不再整条任务作废——下一次调用自动在同一 profile 上重启并回到中断前 URL；`act` 明确返回 `SESSION_LOST` + `executed: 0`，**绝不自动重放步骤**（防重复提交）。`recover:false` 可关，RPC `session.recover` 可显式恢复。见 [docs/04-decisions.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/04-decisions.md) D22。

> v0.14 改名：项目由 `browsim` 更名为 `ipsenav`（`ipse`「本人」+ `navis`「航行」）。包名 / 命令 / 环境变量前缀 / 状态目录 / 隔离世界名统一为新名；旧名保留一版兼容（`BROWSIM_*` 环境变量、`browsim` 命令别名、`BrowsimError` / `BrowsimClient` 别名、`.browsim` 状态目录），**已于 0.17.0 移除**（原定 0.15.0；0.15 用于缝合、0.16 用于登录态导入，两次顺延）。见 [docs/04-decisions.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/04-decisions.md) D23。
>
> v0.15 缝合：从同类项目抄三批——拟人（ghost-cursor 式过冲/修正 + 非均匀步进，`dt` 离散度 0.17 → 0.55）；契约（Stagehand 的 `extract` 动词 + `observe({level:"compact"})`）；身份（Notte 式凭据库 `vault`，DPAPI 加密、与 profile 分离）。全部保持零依赖、默认不接模型。见 D24–D26。
>
> v0.16 登录态导入：装一次扩展 `extensions/login-export`，点一下把**你日常 Chrome** 里已登录站点的 cookie 导出；`ipsenav login --profile <name>` 写进我们自己的 profile，之后 AI 不需要密码、也不需要接管你的窗口。直连/复制 profile 两条路已被 Chrome 封死（v20 App-Bound + 136+ 默认目录禁调试，实测 503 条 → 0 条可读），见 D27。
>
> v0.18 登录窗口：DSH 插件的 `ipsenav_login` 打开一个**可见**的无痕 Chrome 窗口让用户登录，`commit` 只复制 cookie；CLI 的 `ipsenav login --profile <name> --browser` 走同一形态。内嵌到 Web UI 的方案试过又撤了（帧 + 输入转发；卡的根源与登录态归属见 D31 / D32），其余所有会话仍跑在隔离桌面，不弹窗。
>
> v0.19 截图与录屏：`screenshot` 补齐**整页 / 单个元素 / 精确裁剪 / JPEG**（尺寸由图片头回填），DSH 插件多出 `ipsenav_screenshot` 与 `ipsenav_record` 两个工具。录屏用 Chrome 的 WebCodecs(VP8) 编码 + 自写 WebM 封装（带 `Duration`/`Cues`，时长正确、能拖进度条），编码器跑在同一个浏览器的**离屏窗口**里——不多标签、不抢焦点，也不依赖 ffmpeg。见 D33。
>
> v0.20 扩展 UI：`navigate` / `tab.open` 允许 `chrome-extension://`，扩展安装/列表返回 `pages`（popup/options/sidePanel）；DSH 插件新增 `ipsenav_extension {action:"popup"}`，能从扩展页调 `chrome.action.openPopup()` 并切到真正的工具栏弹窗（实测 viewport 244×114，可 observe/click/screenshot）。content script 的 DOM（含 open shadow root）和扩展页本来就是页面，照常操作。够不到：`chrome.commands` 快捷键、原生右键菜单、地址栏等产品外壳。活动标签被外部关掉（如弹窗失焦）时自动切目标，不再卡会话。见 D35。
>
> v0.21 LLM 使用手册：插件新增随包 skill **`ipsenav-browser`**（按需加载，不占每次调用的上下文），把默认工作流写成"先 `focus` 找、`compact` 拿 ref、`act` 按 ref 操作、`extract` 读数据；`eval` 只读数据"。`observe` 补 `maxChars` 字符预算；文本定位优先可交互控件，点到包裹层/被遮挡/多匹配时在 `hint` 里直接给出下一步（换 ref），而不是让模型猜。实测 `focus` 只回命中（示例页 4 条），`compact` 比 `outline` 小 3.5–7×。见 D36。
>
> v0.22 包拆分：仓库根目录包名定为 **`ipsenav-browser-core`**（浏览器引擎 + CLI），DSH 适配层独立成包 **`dsh-plugin-ipsenav-browser`**；插件在 DSH 里的显示名是 **Ipsenav 浏览器 / Ipsenav Browser**，与包名分开。

> v0.7 修正：默认不再跑 `--headless`，而是让 Chrome **真有窗口**、跑在 Windows 的一个非输入桌面（隔离桌面）上——内核按有头渲染，窗口从不参与你屏幕的合成。详见 [docs/mvp.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/mvp.md) 与 [docs/08-fingerprint.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/08-fingerprint.md)。

> v0.6 修正：残余指纹审计显示"像"的瓶颈在 headless 环境，不在输入通路——输入层 0 告警。

## 它解决什么问题

现有浏览器自动化（Playwright、Selenium、各类 `browser_*` MCP 工具）解决的是"**能不能做一个动作**"：点一下、填一次、截一张图。它们是离散、同步、一次往返的工具集。

Ipsenav 还要求 LLM 像真人一样在场：

- 事件序列完整（`mousemove` → `mousedown` → `focus` → `mouseup` → `click`），不是只发一个结果事件；
- 时序像人（轨迹耗时、按键间隔、点击前停顿），而不是瞬间完成；
- 痕迹真实（`isTrusted` 为真、`screenX/Y` 自洽、`navigator.webdriver` 为 false；剩余痕迹见 [docs/08-fingerprint.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/08-fingerprint.md)）；
- 环境真实（窗口、可见性、GPU、字体、持久化 profile），而不是一个"刚装好的空浏览器"。

## 文档地图

| 文件 | 回答什么问题 |
|---|---|
| [docs/mvp.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/mvp.md) | **现在能跑什么**、实测数字、边界与已知限制 |
| [docs/00-context.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/00-context.md) | 项目从哪来，为什么不是"再加一个浏览器插件" |
| [docs/01-goal.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/01-goal.md) | 要达成什么，什么不算成功，验收基准是什么 |
| [docs/02-architecture.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/02-architecture.md) | 由哪些部分组成，它们如何协作，部署成什么形态 |
| [docs/03-contract.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/03-contract.md) | 对外暴露什么，实现者必须遵守什么（**核心**） |
| [docs/04-decisions.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/04-decisions.md) | 哪些已经定了、哪些已经排除、为什么 |
| [docs/05-risks.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/05-risks.md) | 哪些假设还没验证，失败了怎么办 |
| [docs/06-roadmap.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/06-roadmap.md) | 从零到可用的分阶段计划与退出条件 |
| [docs/07-handoff.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/07-handoff.md) | 下个接手的 LLM 该读什么、先做什么、别做什么 |
| [docs/08-fingerprint.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/08-fingerprint.md) | **残余指纹审计**：还剩哪些痕迹、要不要上真·OS 级输入（结论：不需要） |
| [docs/09-extensions.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/09-extensions.md) | **开发者脚本与扩展**：隔离世界/预注入、四种扩展来源、运行时安装、安全边界 |
| [docs/10-observer.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/10-observer.md) | **LLM observe（brief）**：为什么不让模型输出格式、召回怎么工作、配置与边界 |
| [docs/14-release.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/14-release.md) | **怎么发布**：发到哪几个平台、每个平台传什么、顺序与自检清单 |

## 推荐阅读顺序

给下个接手的 LLM：

```
README.md → docs/07-handoff.md → docs/01-goal.md → docs/02-architecture.md
         → docs/03-contract.md → docs/04-decisions.md → docs/05-risks.md
```

先读交接说明，它会告诉你当前进度和第一件该做的事；契约文档是实现的地基，务必逐字读完。

## 当前边界

- 可运行：`act`（轨迹/点击/输入/导航/历史/视口/拖拽/对话框/上传/下载/多标签/frame）、`observe`（默认地图 + `focus` 全页检索 + `cursor` 分页 + `semantic` 兼容档 + L1 缩略图 + L2 局部高清 + OCR）、`state`（含页面异常）、`events`（导航/网络/控制台/对话框/下载/异常）、`screenshot`、stdio JSON-RPC、参考 SDK；
- **截图与录屏（v0.19）**：`screenshot` 支持视口 / 整页 / 元素 / 精确裁剪、PNG / JPEG、`saveTo` 落盘，`width/height` 由图片头回填；`record.start/stop/status` 把页面录成 `.webm`（CDP screencast 取帧 → WebCodecs VP8 编码 → 自写 WebM 封装，带 `Duration`/`Cues`，时长正确、可拖动），编码器在同一个浏览器的**离屏窗口**里，不多标签、不抢焦点、不需要 ffmpeg（D33）；
- **输入保真（v0.8）**：键盘 `keydown→keypress→beforeinput→input→keyup`、左右修饰键、长按重复、IME 组合、双击/三击、指针参数；HTML5 拖拽支持投放侧事件（`dragstart/dragend` 无法合成，已记录）；同进程 iframe 可定位/点击/求值；
- **高阶工具（v0.8）**：目标支持 `ref / selector / role+name / text / point`；`locate`、`moveTo`、`clickAndWait`（点击已发生会明说）、`runUntil`（最多重试 5 次）、`waitForStable`（网络空闲 + DOM 静默）；
- **开发者脚本（v0.9）**：`eval` 支持隔离世界（页面看不到）与 frame；`script.add/remove/list` 预注入，先于页面脚本执行；CLI `ipsenav eval`；
- **扩展（v0.9）**：目录 / `.zip` / `.crx` / Web Store ID 四种来源；启动时 `--load-extension` 加载；`extensionRuntime: true` 可运行时安装/卸载；`ipsenav ext install/list/remove`；不做签名校验、只装进一次性 profile、默认不装；
- **观察 v2（v0.10）**：默认 `observe()` 只回地图 + 20 个视口节点（≤6KB）；`focus` 支持正则/字面量/角色/区域/ref/组合，全页命中、离屏可见、分页；`cursor` 分页；`semantic` 保留 200 节点兼容；索引会话内缓存，页面自更新自动失效；
- **OCR（v0.10）**：Windows 用系统 WinRT（离线零安装），其它平台用 `IPSENAV_OCR_CMD`；`observe({level:"ocr"})` 返回行/词坐标，`focus + ocr` 的 `ocrMatches` 可直接 `click`；默认不自动开启；
- **LLM observe（v0.11）**：`observe({level:"brief", task})` / `ipsenav ask`——确定性召回 ≤8KB 证据，模型只做自由文本摘要/分析；`candidates` 是代码登记的 ref，不解析模型输出；未配置 key 报 `UNSUPPORTED`；失败降级为摘录；
- **持久 profile（v0.12）**：`--profile <name>` / `Session.open({profile})` / `IPSENAV_PROFILE` 让登录态与扩展数据跨会话保留；不给名字仍是一次性 `profiles/temp/run-*`；同名并发 `PROFILE_BUSY`，死锁自动接管；`profile list/rm`、`cleanup` 不碰登录态；
- **登录态导入（v0.16 / v0.17）**：两种入口——扩展 `extensions/login-export` 把日常 Chrome 的已登录 cookie 导出，或 `login --browser` 在我们自己的**可见无痕窗口**（页面在 CDP 的 OTR 上下文，关闭即销毁）里登录后直接复制；`ipsenav login --profile <name>` 写进持久 profile（RPC `profile.importCookies` / `login.begin`+`login.commit`）；只导 cookie、不导密码；导入后源文件默认删除。**不 attach 用户浏览器、不复制 profile**——Chrome 136+ 默认目录禁调试端口，Chrome 127+ 的 v20 App-Bound 让复制品解不开（本机实测 503 → 0），见 D27/D28/D30；
- **崩溃自愈（v0.13）**：浏览器被杀/崩溃后，下一次调用自动在同一 profile 上重启并回到中断前 URL；`act` 返回 `SESSION_LOST` + `executed:0`，**不自动重放步骤**；`recover:false` 可关，`session.recover` 可显式恢复；只恢复活跃标签，会话级 cookie/表单不恢复（D22）；
- **缝合三批（v0.15）**：拟人（长距离过冲 + 小修正、步进非均匀；`trace-report` 的 `dt` 离散度 0.17 → 0.55）；契约（`extract`：fields/table/links/text，隔离世界、确定性、预算内截断；`observe({level:"compact"})`：只列可交互元素，≤60 节点）；身份（`vault`：凭据 DPAPI 加密存 `<state>/vault.json`，与 profile 分离，`fill({secret})` 执行时解密）；见 D24–D26；
- 输入走 CDP（T0）：事件可信、不移动系统光标；T1/T2/T3 已否决（D14）；
- **默认隔离桌面**：Chrome 以有头模式跑在 Windows 非输入桌面上，窗口真实存在但不在你的屏幕/任务栏/Alt+Tab 里；`--headless` 是无头兜底，`--headed` 才会在你桌面开窗（演示/人头接管用）；
- 每会话独立浏览器进程、不需要管理员，不干扰用户自己的浏览器；默认一次性 profile，状态目录可用 `IPSENAV_HOME` 指定；
- **默认不在操作者桌面留痕**：默认关掉 Chromium 的 `OmniboxEverywhere`（否则每开一个会话就多一个通知区放大镜图标，并往开始菜单装"使用 Chromium 搜索"快捷方式）；`ipsenav cleanup` 可清历史残留，`self-check` 有"系统无残留"检查；
- **指纹现状**：`navigator.webdriver` 已为 `false`；隔离桌面下页面与 Worker 的 UA 都不含 `HeadlessChrome`，`screen`/`outerWidth`/`availHeight` 是真值，creepjs 的 headless 判定 **0%**（同版本无头基线 67%），详见 [docs/08-fingerprint.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/08-fingerprint.md)；
- 未实现：L3 帧流、跨进程 iframe、容器隔离；
- **DSH 插件（v0.10.0）**：`plugins/dsh-plugin-ipsenav-browser/`（包名 `dsh-plugin-ipsenav-browser`，显示名 **Ipsenav 浏览器** / **Ipsenav Browser**），Host 插件 + 一个设置页（Plugins 页的 row config）；9 个工具（`ipsenav_state` / `observe` / `screenshot` / `record` / `act` / `extract` / `session` / `extension` / `login`）+ 1 个随包 skill（`ipsenav-browser`，按需加载的使用手册）。
  - `ipsenav_extension` 能给会话浏览器装目录 / `.zip` / `.crx` / Web Store 扩展（首次安装重开一次会话），`popup` 能打开并操作扩展的工具栏弹窗；跨域 iframe / Canvas 里 DOM 看不到的控件用 `point:[x,y]` 兜底。
  - 普通会话跑在隔离桌面；只有 `ipsenav_login` 会开可见窗口（仅用户明确要求时）。
  - 设置页可改核心目录、默认 Profile、截图/录屏目录、动作超时与是否预打开浏览器；插件以 GPL-3.0-or-later 发布。

## 安装

```bash
npm install -g ipsenav-browser-core   # 装的是 core，命令叫 ipsenav
ipsenav up                            # 下载固定版本 Chromium（约 210MB，一次性）
```

不想全局装：`npx --package ipsenav-browser-core ipsenav up`。要给 DSH 用：`dsh plugin --profile <profile> add dsh-plugin-ipsenav-browser`，插件会把 core 作为依赖一起装下来。

> 两条命令要等核心与插件发到 npm 之后才可用（发布步骤见 [docs/14-release.md](https://github.com/42ans/Ipsenav-browser/blob/main/docs/14-release.md)）；在那之前用下一节的源码方式跑。

## 快速开始

命令用全局安装的 `ipsenav`；在源码 checkout 里，把 `ipsenav` 换成 `node src/cli.js`，`scripts/` 下的脚本照旧用 `node scripts/...`。

```bash
ipsenav up                    # 下载并安装固定版本 Chromium（约 210MB，一次性）
ipsenav doctor                # 环境、运行时来源、启动模式与指纹状态
ipsenav demo                  # 轨迹点击 + 填表提交（隔离桌面，无可见窗口）
ipsenav serve                 # stdio JSON-RPC
node scripts/self-check.js    # 29 项能力自检（本地、无网络、无可见窗口）
node scripts/trace-report.js  # 痕迹体检（--human 20 可录真人对照，会开窗）
node scripts/fingerprint-audit.js --sites  # 残余指纹审计（隔离桌面，公开检测页对照）
ipsenav observe --url https://example.com --json          # 默认：地图 + 20 节点
ipsenav observe --url https://example.com --focus '登录'   # 全页找
ipsenav observe --url https://example.com --level compact  # 只列可交互元素（≤60）
ipsenav extract --url https://example.com --spec '{"mode":"links"}'   # 确定性抽取：fields/table/links/text
cat pass.txt | ipsenav vault set saucedemo                 # 凭据加密存 <state>/vault.json（不进 profile，不回显）
ipsenav ocr --url https://example.com --json               # 截图 OCR（Windows）
IPSENAV_LLM_API_KEY=sk-... ipsenav ask --url https://example.com --task "这页是做什么的？"
ipsenav eval --url https://example.com --expr 'document.title' --world isolated
ipsenav ext install ./my-extension   # 或 Web Store ID / .crx / .zip
ipsenav act --url https://example.com --file steps.json --extension ./my-extension
ipsenav observe --url https://www.saucedemo.com/ --profile work   # 持久 profile：登录态跨会话
ipsenav profile list                 # 有哪些持久 profile、谁在用
ipsenav profile rm work              # 删登录态（被占用时拒绝）
cat ipsenav-login.json | ipsenav login --profile work   # 扩展导出的 cookie → 持久 profile（不用密码）
ipsenav login --profile work --browser                 # 内置无痕浏览器里登录 → 只复制 cookie（关闭即销毁上下文并删目录）
node scripts/agent-demo.js    # observe → 决策 → act 循环（真实站点）
ipsenav cleanup               # 清理临时 profile / 桌面宿主 / 通知区与开始菜单痕迹（不动持久 profile）
```

不想下载可以 `ipsenav up --system`（用系统 Chrome），或用 `--from <zip>` 离线安装。

## 术语

| 术语 | 含义 |
|---|---|
| **I/O 层** | 把浏览器当成 LLM 的输入输出设备，而不是一组工具 |
| **人头** | human-in-the-loop：人可以看画面、可以接管操作，人在环时产生真实操作痕迹 |
| **痕迹** | 网站能观测到的交互残留：事件序列、时序、光标、焦点、环境指纹 |
| **三原语** | 鼠标、键盘、观察——完备的最小动作集 |

## 许可证

Ipsenav 以 **GNU GPL v3 或更高版本**（`GPL-3.0-or-later`）发布，完整文本见 [LICENSE](LICENSE)。你可以按 GPLv3 或任何更高版本再分发分支。

Copyright (C) 2026 42ANS WORKSHOP

本程序是自由软件：你可以按自由软件基金会发布的 GNU 通用公共许可证条款再分发和/或修改它，条款为第 3 版或（由你选择）任何更高版本。本程序按“原样”分发，不附带任何担保；详见 [LICENSE](LICENSE)。
