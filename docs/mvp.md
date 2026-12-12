# Ipsenav MVP（v0.22.0）

> 状态：**可运行**。零依赖，Node ≥ 22，默认使用**固定版本 Chromium**（自下载），也可回退系统 Chrome。
> 本文记录 MVP 的实现边界、实测数字和下一条路；设计结论仍以 `docs/0*.md` 为准。

## 1. 它现在能做什么

一条命令启动一个**隔离的浏览器会话**，让调用方以"动作序列 + 语义观察"的方式操作页面：

```bash
node src/cli.js up            # 安装固定版本 Chromium（首次约 210MB，之后命中缓存）
node src/cli.js doctor        # 环境、运行时来源、启动模式、浏览器版本、指纹档位
node src/cli.js demo          # 轨迹点击 + 填表提交，产出 out/
node src/cli.js serve         # stdio JSON-RPC，给任意宿主用
```

五个动作面（与 `docs/03-contract.md` 同名）：

| 面 | 作用 |
|---|---|
| `act` | 一条带时间轴的动作序列：`mouse.*`、`key.*`、`navigate`、`reload`、`back`、`forward`、`waitFor`、`delay`、`eval`、`tab.*`、`frame.*`、`dialog`、`upload`、`download`、`viewport.set`，糖 `locate`/`moveTo`/`click`/`clickAndWait`/`runUntil`/`waitForStable`/`fill`/`hover`/`scrollTo`/`drag` |
| `observe` | `outline`（默认，地图 + 20 节点）/ `compact`（只列可交互，≤60 节点）/ `focus`（全页检索 + 分页，正则/角色/组合）/ `cursor`（分页）/ `semantic`（兼容档）/ `brief`（召回 + LLM 摘要）；`maxChars` 字符预算；`thumb`（L1，JPEG 缩略图）；`region`（L2，局部高清）；`ocr`（截图文字） |
| `extract` | 确定性抽取：`fields`（选择器/label）/ `table`（行×列）/ `links` / `text`，在隔离世界读，不接模型 |
| `state` | URL、标签、当前 frame、加载、对话框、下载、控制台摘要、**页面异常**、启动模式、`alive` / `profile` / `recovered` |
| `events` | 事件环：`navigation` / `network` / `console` / `dialog` / `download` / `error` / `session`，按 `seq` 增量读取 |

v0.17.0 新增——**内置登录窗口：不用装扩展，也不用密码**（登录态的第二种入口）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 入口 | CLI `ipsenav login --profile <name> --browser`；RPC `login.begin` / `login.commit` / `login.cancel`；`src/login-browser.js` | `test/login-browser.test.js` 4 项：捕获→写入→关窗删目录（1）、RPC 全链路（1）、无 cookie 保留窗口/取消（1）、CLI 非交互拒绝（1） |
| 流程 | 我们起一个**可见的临时浏览器**（`profiles/temp/run-*`，关闭即删）→ 用户在里面登录 → 回终端按回车（或 RPC `commit`）→ CDP `Storage.getCookies` 读 cookie → `Storage.setCookies` 写进持久 profile | HTTP `Set-Cookie` 2 条 → `commit` 后 **2/2 verified**，新会话页面收到 `lb=1; lb2=2`；窗口关闭后临时目录消失 |
| 无痕 | 一次性 profile，关闭整目录删除；不碰日常 Chrome、不保存用户名/密码、不复制历史；只读 cookie，键盘输入不经过 Ipsenav | 用例断言临时目录删除；CLI 在非交互终端直接拒绝，不会留下无人值守的窗口 |

同时，**旧名兼容层按 D23 在 0.17.0 移除**：旧环境变量前缀、旧 `browsim` bin、`BrowsimError` / `BrowsimClient` 别名、`.browsim` 状态目录与旧锁都不再识别；运行时旧名 0 处，只在历史文档保留记载。

v0.19.0 新增——**截图落盘 + 录屏**（DSH 插件补 `ipsenav_screenshot` / `ipsenav_record`）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 截图 | `screenshot` 支持视口 / `fullPage`（按 `Page.getLayoutMetrics` 的文档尺寸裁）/ `selector`（元素外框）/ `clip`（文档坐标）、PNG / JPEG、`saveTo`；`width/height` 由图片头解析（`src/image.js`，PNG IHDR / JPEG SOFn） | 视口 1280×800；`long.html` 整页 1265×12800（滚动条让宽度少 15px）；`#section-3` → 1280×320；`clip {10,20,300,120}` → 300×120 JPEG，文件头尺寸与返回值一致 |
| 录屏 | `record.start/stop/status`：CDP screencast 取帧 → 同一个浏览器的离屏窗口里 WebCodecs(VP8) 编码 → 编码块经 `Runtime.addBinding` 回传 → `src/webm.js` 自封 WebM（`Duration` + `Cues`） | 1100×780、10fps、录 2.5s：22–23 帧 / 37–39KB；预热 63–74ms；Chrome 解码回读 `duration 2.525s`、`1280×800`、`seekable 1`，拖到 1.2s 画面与 0.2s 不同 |
| 观感 | 不新增用户可见标签、不抢被录页面焦点；录屏窗口不在 `state.tabs` / `tab.list` 里；不开 ffmpeg、零依赖 | 录制期间 `document.hasFocus()` 仍在被录页面；关闭会话自动停录并清掉窗口 |

为什么不用 MediaRecorder（流式 WebM 没有 Duration、后台标签一个字节都不出）与为什么必须"离屏窗口"（后台标签的 `VideoEncoder` 只排队不出块）、首个编码器 4.6s → 软件编码 16ms 的预热数据，见 [04-decisions.md](04-decisions.md) D33。

插件 0.6.0 新增——**给会话浏览器装扩展**（`ipsenav_extension`；核心 RPC 仍复用 v0.9 的 `extensions.*`）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 工具 | `list` / `install` / `remove`；来源是解压目录 / `.zip` / `.crx` / 32 位 Web Store ID，`http(s)` URL 需 `allowUntrusted` | 系统 Chrome 158：本地目录装载 **7ms** 并返回 id；`.zip` 来源装/卸正常；缺 spec、坏路径报 `INVALID_ARGUMENT` |
| 会话 | 默认不装扩展；第一次 install 重开会话（`extensionRuntime`）并记住来源；会话重开时自动重装；插件进程重启后清单不保留 | 首次 `sessionReopened:true`、第二次安装不再重开；`session close` 后 `list` 自动重装（同一 unpacked id） |
| 效果与边界 | content script 在已打开页面上要 reload 才生效；不碰用户日常 Chrome；不做签名校验 | 本地页 `waitFor` 表达式 **968ms** 通过；`list` 显示 `state:ENABLED` / `location:UNPACKED`；卸载后 0 条 |

原因：系统 Chrome 137+ 移除了 `--load-extension`，只能走运行时 `Extensions.loadUnpacked`（Chrome 158 + `--enable-unsafe-extension-debugging` 实测可用），见 D34。

v0.23.0 新增——**判定与诊断：`assert` / `devtools` / 移动端视口 / 文案候选 / 打字换行**（插件 0.12.0）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 断言 | `act {op:"assert"}`：`text` / `absent` / `selector` / `count:{selector,eq\|min\|max}` / `url` / `urlRegex` / `title` / `expression` + 计数上限 `consoleErrors` / `pageErrors` / `cspViolations` / `networkFailures`；`timeout` 轮询；失败抛 `ASSERTION_FAILED`，`checks` 带逐条 expected / actual | 成立用例通过并回报 4 条检查；不成立报 `ASSERTION_FAILED` 且 `failed.length===1`；CLI 下非零退出 |
| 开发者工具 | `ipsenav_devtools`：`console` / `logs`（CDP `Log` 域：CSP 违规、被拦请求、弃用警告）/ `network`（失败 + 进行中）/ `clear`；`state` 增加 `logs` 与 `counts` | CSP 页面（`script-src 'none'`）：`cspViolations≥1`、`logs` 里有 `security` 条目；`clear` 后四个计数归零；缺失图片进 `failed` |
| 移动端 | `viewport.set` 支持 `device`（`iphone-13` / `iphone-se` / `pixel-5` / `ipad-mini`）、`mobile` / `touch` / `userAgent`；`reset` 回基础视口 | `iphone-13`：`innerWidth 390`、`maxTouchPoints 5`、`pointer:coarse true`；无 viewport meta 的页面布局宽度是 980（Chrome 规则），已在手册写明 |
| 文案定位 | `matches` 改成"去重后的不同目标数"（祖先容器不再计入）；多目标时回 `candidates`（`tag` / `role` / `text` / `path` / `box`），`path` 可直接当 `selector` | 同页一个「发布」→ `matches:1`（修复前报 4）；三个「引用」→ `matches:3` + 3 条候选，按 `path` 点中指定那一个 |
| 脚本 | `.ipsenav` 脚本允许 `assert` / `devtools` 步骤；空 `assert` 在保存时被拦下 | 纯函数测试 17 项全过；插件工具数 12 → 13 |
| 打字 | `fill` / `key.text` 的 `text` 是已解码明文，本层不解析反斜杠；真换行按一次完整回车（单行输入框提交、textarea 换行、富文本换段） | textarea 填两行 → 值为两行、回 `lines:2 / enters:1`；`fill "Ipsena\n"` 一次调用即触发提交；contenteditable 换段；`C:\temp` 原样落成反斜杠 + `temp`，`snake\n` 仍是两个字符且不提交 |

v0.22.0 拆包——**`ipsenav-browser-core` + `dsh-plugin-ipsenav-browser`**：根目录是核心包（浏览器引擎、CLI、RPC 与测试），`plugins/dsh-plugin-ipsenav-browser/` 是 DSH 适配层；插件通过 `repo` 设置或 `IPSENAV_DSH_REPO` 指向核心 checkout。DSH 显示名由 `locale/zh.json` / `locale/en.json` 的 `meta.title` 提供（Ipsenav 浏览器 / Ipsenav Browser），`package.json` 的 `./locale/*.json` 导出必须保留。`test/dsh-plugin.test.js` 增加包名、显示名和导出断言。

v0.21.2 补——**`clip` 数组语法糖**：`[x, y, width, height]` 与 `{x, y, width, height}` 等价。插件工具 schema 一直写的是数组（模型也按数组调用），但 CLI 的 `normalizeClip` 之前只读对象，导致 `INVALID_ARGUMENT`；现在两种写法都归一化成对象，报错文案也同时列出两种形式。`test/media.test.js` 新增 1 项，全量 **190 项**。

v0.21.1 补——**DOM 看不到的控件：`point` 第五级**（插件 0.8.1）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 手册第五级 | 找控件顺序补 `point:[x,y]`：顶层视口 CSS 像素，用于跨域 iframe（OOPIF）、Canvas、封闭 shadow root 里的第三方组件；截图 1:1 量坐标，`thumb` 要除以 `image.scale`；写成 `x`/`y` 会报 `INVALID_ARGUMENT` | skill 正文已加；`act` / `screenshot` / `observe` 工具描述同步指向 point |
| 观察提示 | `compact` 回 `interactive:0`、或 `focus` 零命中且页面没有可交互节点时，结果直接提示"先 frame.list，否则截图 + point"；`frame.list` 在 DOM 有 iframe 但只剩 `about:blank` 探针时也带同样提示 | 跨域 iframe fixture：compact `interactive:0` 且带 point hint；`frame.list` 只有顶层 1 个 frame，带 hint |
| 报错 | `{op:"click", x, y}` 直接报"坐标点击请写成 point:[x,y]" | `INVALID_ARGUMENT`，消息含 `point:[x,y]` |
| 验证 | 跨域 iframe 里的按钮，顶层 observe 看不到；`point:[250,150]` 用 29 个真实鼠标事件点中，子 frame `postMessage` 回 `clicked` | 测试 187 项（185 过 + 2 跳过，59.7s）；详见 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 16 节 |

v0.21.0 新增——**LLM 使用手册（skill）+ 检索优先的观察**（插件 0.8.0 随包 `ipsenav-browser` skill；`observe.maxChars`；文本定位优先控件；`click`/`fill` 结果带 `hint`）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 随包手册 | `plugins/dsh-plugin-ipsenav-browser/skills/ipsenav-browser/SKILL.md`，插件启动时 `ctx.skills.register(...)`；工具描述只留路由信息并指向它 | DSH 目录出现 `ipsenav-browser`，`skill` 工具可加载；加载前不占请求上下文 |
| 检索优先 | `focus` 字符串=正则源码（匹配 name/value），对象=结构化条件（role/text/ref/region/visible/interactive/all/any/not）；传 `focus` 不传 `level` 自动用 focus | 表单页 `focus:"登录|提交"` 只回 **4 条**；`focus:{role:"button",regex:"提交"}` 回 **1 条** |
| 字符预算 | `observe.maxChars`（≥500）从尾部裁节点，标 `truncated` 并把裁掉数量加进 `page.omitted` | dense 页 focus `maxChars:1500` → **6 节点 / 1372 字符**，`omitted:794` |
| 文本定位 | 优先可交互控件（按钮/链接/输入框或它们内部的文本），没有控件才退回最小元素；点到非交互元素/被遮挡/多匹配时结果带 `hint` | 同文标题+按钮的页面：修复前点 `<span>`（`matches:3`、按钮无反应）；修复后点按钮（`clicked=1`），hint 提示改用 ref |
| 观察体积 | `compact` 只列可交互元素；`outline` 是地图 | form：compact **651B** vs outline **2273B**（3.5×）；long：**756B** vs **5558B**（7.4×） |

细节见 [04-decisions.md](04-decisions.md) D36 与 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 15 节。

v0.20.0 新增——**扩展 UI 的操作面**（核心允许 `chrome-extension://`、返回 `pages`、活动标签被外部关掉时自动切目标；插件 0.7.0 补 `ipsenav_extension {action:"popup"}`）：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 能操作的面 | content script 注入的 DOM（含 open shadow root）、扩展页（popup.html / options.html 当标签页）、真正的工具栏弹窗（`chrome.action.openPopup()` 后切到新 target） | open shadow root 按钮 click 通过（waitFor 989ms）；扩展页 `chrome.runtime.id` 可读、observe/click 全通；工具栏弹窗 viewport **244×114**，click 生效（waitFor 584–1066ms），截图 **244×132 PNG / 2198B** |
| 够不到的面 | 浏览器级快捷键（`chrome.commands`）、原生右键菜单（`contextMenus`）、地址栏/书签栏等产品外壳；side panel 真面板需要用户手势 | `openPopup` 42ms 返回 `opened`；弹窗失焦即关，target 从 `tab.list` 消失 |
| 顺带修 | `chrome-extension://` 导航、`pages` 元数据、活动标签被外部关掉时自动切目标（之前会让会话卡在失效 CDP target 上） | `window.close()` 自关弹窗后，下一次 `observe` 自动切回扩展页标签并返回 4 个节点 |

细节见 [04-decisions.md](04-decisions.md) D35 与 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 14 节。

v0.16.0 新增——**登录态导入：不用密码，AI 也能用已登录的浏览器**：

| 项 | 内容 | 实测（本机） |
|---|---|---|
| 扩展 | `extensions/login-export`（MV3；`chrome.cookies` + `chrome.downloads`，`<all_urls>`）；在自己日常 Chrome 里点一下导出 cookie | Chrome 157（pinned CfT）加载扩展，popup 的 `chrome.cookies` 导出 2 条 → 导入另一个 profile **2/2 verified** |
| 入口 | CLI `ipsenav login --profile <name> [--file <json>]`（省略 `--file` 从 stdin 读）；RPC `profile.importCookies`；`src/login-state.js` 校验/归一化（sameSite、expires、CHIPS）| 2 条 cookie 写入后页面收到 `a=1; b=2`，关掉重开仍在；`--replace` 清旧；源文件默认删除 |
| 为什么不能 attach/复制 | Chrome 136+ 在默认 user-data-dir 上忽略调试开关；Chrome 127+ 的 v20 App-Bound Encryption 让复制 profile 解不开 | 源库 **503** 条 v20 → 复制后 `Storage.getCookies` **0** 条；换 binary / 换目录 / junction 均失败（D27） |

登录态导入的边界：只导 cookie，不导密码与 localStorage；扩展要手动装一次；导出 JSON 是明文凭证，导入后默认删文件。

v0.15.0 新增——**三批"缝合"**（对应 [11-landscape.md](11-landscape.md) 第 10 节的可抄点）：

| 批次 | 内容 | 实测（本机） |
|---|---|---|
| 拟人 | `human.js` 长距离过冲 + 小修正；步进改用对数正态间隔 + 偶发微停顿；`actions.js` 直接按计划时间轴发送，不再拍平成 16.7ms | `trace-report`：`dt` 离散度 **0.17 → 0.55**，p95 **21 → 35.1ms**，max **319.8 → 386ms**，192 事件 / 56 次 pointermove |
| 契约 | `extract`（fields/table/links/text，隔离世界、确定性、预算内截断）；`observe({level:"compact"})` | form：输入框与 `label` 两种定位；表格 3 行；800 按钮页 `count:800`；compact 60 节点、3,077B；本轮新增 **16 个用例**（3 human + 6 extract + 2 compact + 4 vault + 1 RPC） |
| 身份 | `vault`：凭据存 `<state>/vault.json`，DPAPI `CurrentUser` 加密，与 `profiles/` 分离；`fill({secret})` 执行时解密 | UTF-8 往返正常；凭据文件里**不含明文**；`act` 返回结果不带凭据；4 个用例 |

- 过冲可控：`planMove({overshoot:false})` 与 `curve:"linear"` 都不产生过冲；过冲点被视口边界夹住；**最后一点仍精确命中**（端点抖动仍归零）。
- 版本说明：D23 原定 0.15.0 移除旧名兼容层；0.15.0 用于三批缝合（D24–D26）、0.16.0 用于登录态导入（D27），0.17.0 完成移除（与内置登录窗口同版）。下面是 0.14 时期的残留清单，仅作历史记录：现在运行时不再识别任何旧名。

v0.14.0 完成——**改名 Ipsenav：工作区目录物理改名后复验**：

包名、命令、环境变量前缀、状态目录、锁文件、隔离世界名、桌面名前缀统一为 `ipsenav`；旧名按"新名优先、旧名兜底"保留一版（环境变量旧前缀、旧 bin 别名、错误类/客户端类别名、旧状态目录与旧锁文件名），**已于 0.17.0 移除**（原定 0.15.0；两次顺延：0.15 三批缝合、0.16 登录态导入），见 [04-decisions.md](04-decisions.md) D23。

工作区目录物理改名到 `<repo>` 后的复验（2026-11-24，本机）：

| 项 | 实测 |
|---|---|
| `doctor` | workspace `<repo>`；state `<repo>\.ipsenav`（来源 package，可写）；runtime pinned `157.0.8103.38`（win64）；chrome 落在 `.ipsenav\cache\chromium\157.0.8103.38\win64\chrome-win64\chrome.exe`；installed 1；隔离桌面 `ipsenav-*` |
| 自动化测试 | **151/151 通过**，约 114s（首轮 `test/profile.test.js:170` 出现 1 次 CDP 连接瞬断，单跑该文件 10/10、11.8s，完整复跑全绿——偶发，不是 chromePath 解析问题；首轮失败路径遗留 1 个 headless Chrome 子进程，已清理，复跑未复现） |
| 能力自检 | **29/29 通过**（隔离桌面崩溃恢复 2444ms，桌面名 `ipsenav-kpond5z`） |
| 端到端 | `observe --url https://example.com`：8 节点 / 2,478B，`e1` "Learn more" 可交互 |
| 状态配置 | `.ipsenav/config.json` 里旧的 `chromePath`（指向已不存在的旧工作区绝对路径）已删除；`resolveChrome` 走 `resolvePinnedChrome` 自愈，doctor 仍是 pinned |
| 迁移残留 | 改名前的旧工作区目录已不存在；`~/.ipsenav` 与用户级旧状态目录也不存在；`.ipsenav` 下无旧状态目录名或旧锁文件；`.ipsenav/tmp` 与 `cache/tmp` 均为 0；`out/` 清掉 29 个临时截图/报告（6.6MB），保留 10 个文档引用与脚本产物；`%TEMP%` 下 2 个测试临时 HOME（10.6MB）已清 |

旧名残留（0.14 时期）**43 处 / 10 个文件**，全部是兼容层与历史记录（与 D23 白名单一致）；0.17.0 移除后运行时 0 处：

| 文件 | 处 | 性质 | 0.17.0 后 |
|---|---:|---|---|
| `src/identity.js` | 6 | `LEGACY_*` 常量与注释 | 删除 |
| `src/errors.js` | 2 | 旧错误类别名 | 删除 |
| `src/sdk.js` | 1 | 旧客户端类别名 | 删除 |
| `package.json` | 1 | 旧 bin 别名 | 删除 |
| `.gitignore` | 1 | 旧状态目录忽略行 | 删除 |
| `test/identity.test.js` | 7 | 兼容层断言 | 随测试重写删除 |
| `docs/04-decisions.md` | 9 | D23 决策记录 | 保留（历史） |
| `docs/11-landscape.md` | 2 | 撞名历史 | 保留（历史） |
| `docs/12-naming.md` | 8 | 命名历史 | 保留（历史） |
| `README.md` | 6 | 兼容说明 | 改为"已移除" |

v0.13.0 新增——**会话自愈：崩溃后自动重启，回原页面，不重放动作**：

| 问题 | 处置 |
|---|---|
| 浏览器一崩，整条任务作废 | 下一次 `act` / `observe` / `state` 先在同一 profile 上重启，再导航回中断前活跃标签的 URL |
| 自动重试会重复提交 | `act` 只重建会话，返回 `SESSION_LOST` + `executed: 0`；要不要重发由调用方决定（D22） |
| 崩溃后不知道自己"漂"到哪 | 结果与 `state` 带 `recovered`（次数/耗时/URL/尝试次数），事件流有 `session.lost` / `session.recovered` |
| 恢复失败无限重启 | 最多 2 次；失败后禁用自动恢复，直到显式 `session.recover` |
| 恢复后登录态/脚本丢了 | 命名 profile 的持久 cookie 与 localStorage、一次性目录的磁盘态都保留；`script.add` 在会话内重放 |

实测（2026-11-12，本地 fixture，无模型费用）：

| 场景 | 结果 |
|---|---|
| headless：杀进程后 `state` | **1583–1876ms** 恢复，回到 `/a` |
| headless：杀进程后 `act` | 返回 `SESSION_LOST`，`executed: 0`，服务端计数 0；显式重发后 1 |
| 隔离桌面：杀进程后 `state`（self-check） | **2264ms**，通过 29/29 |
| 真实站点（example.com）：杀进程后 `state` | **1830ms** 恢复，回到 `https://example.com/` |
| 恢复失败（profile 被占） | `PROFILE_BUSY`，之后 3 次调用 <300ms 直接报错，不再起浏览器 |

v0.12.0 新增——**持久 profile：一个名字一个文件夹，默认仍一次性**：

| 问题 | 处置 |
|---|---|
| 每次会话都是新电脑，登录态/扩展数据跨不了会话 | `--profile <name>`（或 `Session.open({profile})`、`IPSENAV_PROFILE`）落到 `<state>/profiles/<name>/`，关闭后保留 cookie / localStorage / IndexedDB 与扩展写入的数据 |
| 持久化不能变成默认，否则破坏 0 残留与"不打扰用户" | 不给名字仍然用 `<state>/profiles/temp/run-*`，关闭即删；磁盘上临时与持久分开放 |
| 两个会话用同一登录态会互相抢标签页/焦点 | `.ipsenav.lock` 互斥，第二个 1s 内报 `PROFILE_BUSY`（带持有者 pid 与开始时间），不排队、不静默复用 |
| 进程被强杀后锁会卡住下次启动 | pid 已死或锁文件损坏时自动接管，并清掉 Chrome 的 `SingletonLock` / `DevToolsActivePort` |
| 清理会误删登录态 | `cleanup` 与自动 sweep 只碰 `profiles/temp/run-*` 与旧版 `run-*`；删登录态必须显式 `profile rm` |
| 看不见有哪些身份、谁在用 | `profile list`（名字/最后使用/占用状态）、`doctor` 的"持久 N / 临时 M" |

```bash
node src/cli.js observe --url https://www.saucedemo.com/ --profile work   # 登录一次，存进 work
node src/cli.js state   --url https://www.saucedemo.com/inventory.html --profile work   # 下次直接是登录后
node src/cli.js profile list                                              # 有哪些身份、谁在用
node src/cli.js profile rm work                                           # 删登录态（占用时拒绝）
node src/cli.js observe --url https://example.com/                        # 不给名字：用完即删
```

实测（2026-11-12，saucedemo，真实站点、无模型费用）：

| 场景 | 结果 |
|---|---|
| `--profile demo` 登录（fill×2 + click + waitFor） | 4 步 **9.9s**（含启动，进程总 15s） |
| 同一 profile 再开会话，直接开 `/inventory.html` | 停在 **`/inventory.html`**，3.5s（登录态还在） |
| 同一 URL 的临时会话 | 被站点踢回 **`/`**，4.2s（新电脑） |
| 扩展跨会话 | 同一 profile 不带 `--extension` 重启：标记 `undefined`；带 flag：`string`——**扩展本身不会自启**，随 profile 保留的是数据 |

v0.11.0 新增——**LLM observe（brief）：代码找，模型读**：

| 问题 | 处置 |
|---|---|
| 大页面的证据太多，工作模型不想背 | `recall.js` 用任务关键词/IDF 在索引上召回 ≤30 个节点，证据包 ≤8KB；摘要模式改送页面正文摘录 |
| 让模型输出 JSON/工具调用太脆 | 不要求任何格式：模型只写自然语言摘要/分析；可点击的 `e*`/`o*` 由代码登记，与模型输出无关 |
| 模型失败会拖死观察 | 超时/HTTP/空答案 → `fallback:true` + 确定性摘录；未配置 key 直接 `UNSUPPORTED`，不发请求 |
| canvas 页面没有 DOM 文本 | 视觉页面自动补 OCR，OCR 行也进入召回与候选 |
| API 配置不统一 | OpenAI 兼容 `chat/completions`；`IPSENAV_LLM_*` 或 SDK `llm` 覆盖；CLI 不把 key 放命令行 |

```bash
IPSENAV_LLM_API_KEY=sk-... node src/cli.js ask --url https://example.com --task "这个页面是做什么的？"
IPSENAV_LLM_API_KEY=sk-... node src/cli.js observe --url https://example.com \
  --level brief --task "找订单 2500 的状态" --json
```

**状态**：已用真实 API 实测（2026-11-12，`deepseek-flash`，`thinking:disabled`，`max_tokens:300`）。当次 `example.com` 偶发超时、HN 被网络阻断，为省时后四项改用本地拟真页面；之后复测确认本机公网可达（saucedemo / chinanews / github 均通，详见下方"真实站点"）：

| 任务 | 页面 | tokens | 耗时 | 结果 |
|---|---|---|---|---|
| 概括用途 | 登录表单 | 499 | 0.78s | 正确说出登录/邮箱/密码/记住我/忘记密码 |
| 查 b799 | 800 按钮密集页 | 952 | 0.96s | 正确命中，并指出按钮在视口外 |
| 画布按钮 | canvas fixture | 353 | 1.82s | 正确列出开始/设置/帮助/退出（OCR） |
| 总结整页 | 800 按钮密集页 | 2,968 | 1.55s | 正确描述 800 个按钮的网格与用途 |
| 新闻检索 | 12 条新闻列表 | 1,341 | 0.85s | 正确找到“火星样本返回任务推迟到 2031 年” |
| 长文摘要 | 城市树木专栏 | 1,334 | 2.35s | 抓住降温/排涝/社会价值/养护等要点（旧 prompt 误称截断，已修正） |
| 深层条款 | 电商 FAQ（第 30 条） | 1,316 | 1.31s | 正确答出 15 天无理由 / 质量问题 30 天 |
| 负面问题 | 同电商页（问“退款专用电话”） | 1,316 | 1.53s | **没有编造**，明确说证据里没有 |

九次（8 本地 + 1 真实站点）合计 13,748 tokens；按 DeepSeek 高峰价（输入 2 元/M、输出 8 元/M）估算，**总成本约 3–4 分钱**，最坏上界 < 0.12 元。

**密钥**：这次实测用的 key 已由所有者删除（作废）；仓库与 `.ipsenav` 不保存 key，文档只有占位符 `sk-...`。复跑请自备。

**真实站点（2026-11-12 复测，不花模型费）**：

| 场景 | 结果 |
|---|---|
| `https://www.saucedemo.com/` 登录 | 4 步 `act`（两次 fill + click + waitFor）**14.2s**，输入 13/12 字符，跳到商品页 |
| `https://www.saucedemo.com/` 观察 | `outline` 16 节点 / 3,134B / 4.8s（含建索引） |
| `https://www.chinanews.com.cn/` 观察 | `outline` 933 节点（439 可交互）/ 3,298B / 4.4s |
| chinanews 上 `focus '孙中山'` | 25 个命中，返回 5 个 / 1,472B / 4.6s，离屏链接标 `[视口外]` |
| `https://news.ycombinator.com/` | 被网络阻断：`net::ERR_CONNECTION_TIMED_OUT`，不再空等 20s 后抛堆栈 |
| chinanews 首页摘要（LLM） | `ask` 7s / 3,669 tokens，正确抓住三条要闻；页脚栏目不在证据里就明说，没有编造 |

实测网络：`example.com` 0.9s、`github.com` 5.4s、`baidu.com` 0.4s 可通；`wikipedia.org`、`news.ycombinator.com`、`clients2.google.com` 的 TCP 被阻断（15–20s 超时）。所以"公网不可达"的说法不成立，是**部分境外站点被阻断**。

同批修掉的两个真实站点才暴露的问题：导航在 `Page.navigate` 立刻返回 `net::ERR_*` 时，加载等待的定时器没人取消，进程要多挂 20s 并把未处理拒绝打成堆栈（现在 `cancel()` + 人话错误信息）；`fill` 只认 `text`，写 `value` 会静默输入 0 个字符（现在两者都认）。

v0.10.0 新增——**观察 v2（焦点 + 渐进式披露）与 OCR**：

| 问题 | 处置 |
|---|---|
| 大页面默认把视口节点全倒出来，模型不知道没看见的部分有什么 | 默认 `outline`：只给页面地图（计数/区块/焦点元素）+ 20 个视口样本，≤6KB；`semantic` 保留为 200 节点兼容档 |
| 想找页面里的某个东西，只能自己在快照里翻 | `focus`：正则 / 字面量 / 角色 / 区域 / ref / 组合，在**全页索引**上匹配；离屏也能找到，返回 `total`、`next` 分页，不滚动页面 |
| 大页面每次观察都重新拉 3 万节点 | 会话内索引缓存 + 隔离世界的 MutationObserver 计数；首次约 1.4s，之后查询 6ms 级；`act`/导航自动失效，`fresh:true` 强制重建 |
| canvas / 图片里的文字 DOM 看不见 | `observe({level:"ocr"})` 用 Windows 自带 OCR（离线、零安装）读行/词与坐标；`focus + ocr:true` 返回 `ocrMatches`，`click({ref:"o1"})` 可点画布文字 |
| 想换 OCR 引擎 / 其它平台 | `IPSENAV_OCR_CMD` 接外部命令（统一 JSON 契约），`IPSENAV_OCR_ENGINE` 强制选择 |

实测（3,000 行表格，21,000 个 AX 节点）：默认 `outline` **20 节点 / 3,476B / 1.4s**（首次含建索引）；`semantic` **131 节点 / 17,366B**；`focus` 命中离屏行 **671B**，缓存后 **6ms**；`cursor` 3ms。canvas fixture 的 OCR 读出「开始/设置」并可点击。

示例：

```bash
node src/cli.js observe --url https://example.com --json                 # 默认地图
node src/cli.js observe --url https://example.com --focus '登录' --json   # 全页找
node src/cli.js observe --url https://example.com --focus '{"role":"button","regex":"提交"}'
node src/cli.js ocr --url https://example.com --json                     # 截图 OCR
```

v0.9.0 新增——**开发者脚本 + 扩展**：

| 问题 | 处置 |
|---|---|
| AI 需要在页面里跑一段脚本，又不能污染页面主世界 | `eval` 支持 `world:"isolated"`（`Page.createIsolatedWorld`）；页面主世界看不到这些全局变量 |
| 需要在页面脚本执行前注入辅助代码 | `script.add/remove/list`（`Page.addScriptToEvaluateOnNewDocument`，可指定 `worldName`，单脚本 ≤256KB）；RPC 与 `act` 都有 |
| 需要一个"能写代码调 SDK"的入口 | CLI `ipsenav eval --url … --expr …`；RPC `eval` |
| AI 要下载/安装扩展 | 四种来源（目录 / `.zip` / `.crx` / Web Store ID）；`ext install/list/remove`；`session.open({extensions})` 启动时用 `--load-extension` 加载 |
| 会话中途装插件 | `extensionRuntime: true` → `--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked/uninstall`；`extensions.install/remove/list` |
| 扩展清单与状态 | 临时打开 `chrome://extensions`，用 `chrome.developerPrivate.getExtensionsInfo` 读 `id/name/version/path/state/location` |

实测（pinned CfT 157）：`--load-extension` 在 headless 与隔离桌面都仍可用；`Extensions.loadUnpacked` 在 WebSocket 上可用并返回 id；运行时卸载生效；content script 在本地 fixture 页面上确实运行。**本机到 `clients2.google.com` 连接超时，Web Store 下载路径未联网验证；本地 `.crx/.zip/目录` 已完整验证。**

示例：

```bash
node src/cli.js eval --url https://example.com --expr 'document.title' --world isolated
node src/cli.js ext install ./my-extension
node src/cli.js act --url https://example.com --file steps.json --extension ./my-extension
```

v0.8.0 新增——**输入保真度 + 高阶工具**（放弃 T1/T2/T3，输入只走浏览器内部管线）：

| 问题 | 处置 |
|---|---|
| 键盘只发"按下+抬起"，没有 `rawKeyDown → char → keyUp` 的真实次序 | 改成三段式；补 `location`（左右 Ctrl/Shift）、`autoRepeat`、`isKeypad`、`commands`；Ctrl/Alt/Meta 组合不再插入字符，Shift 组合走大写 |
| 中文输入只有 `insertText`，没有组合过程 | 新增 `key.text mode:'ime'`：`Input.imeSetComposition` 组合 + 提交，页面看到 `compositionstart/update/end` 与 `isComposing` |
| 双击/三击、笔/触摸参数缺失 | `click` 支持 `clicks:1..3`（`detail`/`clickCount`）；指针透传 `pointerType`/`force`/`tiltX`/`tiltY`/`twist` |
| HTML5 原生拖拽做不到 | 实测合成鼠标在 headless 与隔离桌面都不会启动原生 drag 循环；改为 `drag mode:'html5'`：直接构造 DragData 向目标发 `dragEnter/dragOver/drop`（`dragstart/dragend` 无法合成，已记录） |
| iframe 里点不到 | 新增 `frame.list`/`frame.select`；selector/role+name/文本在 frame 内用 JS 量盒 + `frameElement` 偏移换算到顶层坐标；跨进程 iframe 明确 `UNSUPPORTED` |
| "移动到按钮并点击"要先自己查 ref | 新增目标解析：`{selector}`、`{role, name}`、`{text}`、`{ref}`、`{point}`；`click`/`hover`/`drag`/`locate`/`moveTo` 都接受同一套目标 |
| 点完还要自己轮询条件 | 新增 `clickAndWait`（点击 + 等待，超时明确告知"点击已发生"）、`runUntil`（跑到条件成立，最多重试 5 次）、`waitForStable`（网络空闲 + DOM 静默） |

示例：

```json
{"op":"click","text":"登录","curve":"human","duration":600}
{"op":"clickAndWait","role":"button","name":"提交","until":{"selector":".result"},"timeout":8000}
{"op":"runUntil","steps":[{"op":"click","text":"重试"}],"until":{"selector":".done"},"timeout":8000,"retries":2}
```

v0.7.0 新增——**隔离桌面（默认启动路径不再是 headless）**：

| 问题 | 处置 |
|---|---|
| headless 让页面看到 `HeadlessChrome`、`outer==inner`、`screen` 比视口小；Worker 的 UA 也盖不住 | 不再用 `--headless`：Chrome 以**有头**模式启动，但窗口由 `CreateDesktop` + `STARTUPINFO.lpDesktop` 落在 Windows 的**非输入桌面**上。窗口真实存在（真窗口、真 GPU、真 `screen`/焦点），但该桌面不参与合成，你的屏幕/任务栏/Alt+Tab 里都没有它 |
| 有头会不会弹窗打扰 | 不会：宿主是随包的 `src/win/hidden-desktop.ps1`（系统自带 PowerShell 5.1 + 内联 P/Invoke，零依赖、零编译），只对我们自己的 pinned Chrome 生效；Job 对象 + 命令行兜底保证会话结束不留进程 |
| 有头后视口/截图尺寸会不会变 | 不会：`--force-device-scale-factor=1` 让 dpr 恰好是 1，启动后按实测内框自适应调整窗口，视口仍是 **1280×800**，截图仍是 1280×800、`region` 仍是 240×160 |

启动模式三档（`--isolated` / `--headless` / `--headed`，或 `IPSENAV_LAUNCH_MODE`）：

| 模式 | 含义 | 窗口 |
|---|---|---|
| `isolated`（默认） | 有头跑在非输入桌面上 | 真实存在，但你看不见 |
| `headless` | 旧的无头路径 | 无窗口；UA 带 `HeadlessChrome` |
| `visible` | 有头跑在你的桌面上 | **会弹窗**，只用于演示 / 人头接管 |

v0.6.1 修复：


| 问题 | 处置 |
|---|---|
| 每启动一次会话，Windows 通知区就多一个放大镜图标，开始菜单还多一个"使用 Chromium 搜索"快捷方式（`chrome_proxy.exe --omnibox-everywhere`） | 原因是 Chromium 的 `OmniboxEverywhere` 特性；默认启动参数改为 `--disable-features=Translate,MediaRouter,OmniboxEverywhere`，`self-check` 新增"系统无残留"检查 |

v0.6 新增：

| 能力 | 行为 |
|---|---|
| 指纹收口 | 默认带 `--disable-blink-features=AutomationControlled`，`navigator.webdriver` 为 **false**；`IPSENAV_NO_AUTOMATION_FLAG=1` 可关掉该开关做对照实验 |

v0.5 新增：

| 能力 | 行为 |
|---|---|
| 视觉层 L1/L2 | `observe({level:"thumb"})` 输出 800×500 JPEG（`width` 可调）；`observe({level:"region", region:[x,y,w,h], scale})` 输出局部高清（默认 2x） |
| 事件订阅 | 环形缓冲 ≤500 条；`network` 需 `subscribe` 懒启用；页面异常也进环（`error`），并出现在 `state.errors` |
| 历史导航 | `reload` / `back` / `forward`，按 CDP 历史索引走，不靠 URL 猜；到期没历史报 `INVALID_ARGUMENT` |
| 视口控制 | `viewport.set({width,height,dpr})` 走 `Emulation.setDeviceMetricsOverride`，`{reset:true}` 复位 |
| 拖拽 | `drag({fromRef|from, toRef|to, duration})`：移动到起点 → 按下 → 带按键的贝塞尔轨迹 → 抬起 |
| 快速输入 | `key.text({mode:"fast"})` 走 `Input.insertText`（不逐键，也不触发 keydown） |
| 错误模型 | 导航期间的求值异常升级为 `NAVIGATION_INTERRUPTED`；焦点丢失以 `warnings:["FOCUS_LOST"]` 如实上报 |
| 可移植落盘 | `IPSENAV_HOME` 指定状态目录；默认包根 `.ipsenav`，包根不可写时自动退到 `~/.ipsenav`（`doctor` 打印来源与可写性） |

v0.3 的固定版本运行时保持：`runtime.json` pin 版本与 sha256，`up` 依次做下载 → 校验 → 零依赖解压 → 原子安装到 `<state>/cache/chromium/<version>/<platform>`；官方源失败自动回退镜像，支持 `--from <zip>` 离线安装、`--system` 回退系统 Chrome。当前 pin 的是 **Chrome for Testing 157.0.8103.38**（win64 的 sha256 已写入清单，其它平台首次安装按 TOFU 记录并告警）。

v0.2 新增（都有测试覆盖）：

| 能力 | 行为 |
|---|---|
| 增量观察 | `observe({base})` 返回 `added / changed / removed`；跨页面时返回全量并标 `reset: true` |
| `waitFor networkIdle` | 等网络空闲，空闲窗口可配（默认 500ms） |
| 原生对话框 | 对话框打开时 `act` 返回 `DIALOG_BLOCKING`；`{op:"dialog", accept}` 处理 alert/confirm/prompt |
| 文件上传 | `{op:"upload", ref 或 selector, files:[绝对路径]}`，走 `DOM.setFileInputFiles` |
| 多标签 | `tab.list` / `tab.open` / `tab.switch` / `tab.close`，切标签会清空 ref 并要求重新观察 |
| 下载落盘 | `enableDownloads(dir)` + `{op:"download", ref}`，等 `Browser.downloadProgress` 完成并校验文件 |
| 遮挡检测 | `observe({occlusion:true})` 对可交互节点做中心点命中测试，被覆盖的节点标 `covered: true`（最多 40 个、800ms 预算） |
| 截图 | `screenshot` RPC 与 `ipsenav shot`：PNG/JPEG、`saveTo` 落盘、`clip` 区域 |

## 2. 快速开始

```bash
# 环境
node -v            # >= 22
node src/cli.js doctor

# 本地演示（隔离桌面：有头渲染，无可见窗口）
node src/cli.js demo

# 29 项能力自检（导航/轨迹/增量/遮挡/多标签/对话框/上传/下载/截图/历史/拖拽/视觉层/事件/错误模型×2/指纹/隔离桌面/无 headless 字样/无头兜底/输入保真/HTML5 拖拽/iframe/按文本点击/开发者脚本/扩展加载/系统残留）
node scripts/self-check.js

# 痕迹体检（--human 20 录一段真人操作做对照，会开窗）
node scripts/trace-report.js

# 残余指纹审计（默认隔离桌面；--mode headless 是无头对照）
node scripts/fingerprint-audit.js --sites

# 开发者脚本与扩展
node src/cli.js eval --url https://example.com --expr 'document.title' --world isolated
node src/cli.js ext install ./my-extension
node src/cli.js act --url https://example.com --file steps.json --extension ./my-extension

# 跨平台 pin：在 linux64 / mac-arm64 上各跑一次，把 sha256 写回 runtime.json
node scripts/pin-runtime.js --write

# 真实网站
node scripts/real-site.js

# 登录态导入（一次性装扩展：chrome://extensions → 加载 extensions/login-export）
# 扩展里点「复制 JSON」后：
Get-Clipboard -Raw | node src/cli.js login --profile work
node src/cli.js login --profile work --file "$env:USERPROFILE\Downloads\ipsenav-login-xxx.json"
node src/cli.js observe --profile work --url https://www.saucedemo.com/   # 不用密码，已是登录态

# 宿主接入：一行 JSON-RPC
node src/cli.js serve
```

JSON-RPC 请求（一行一条，NDJSON）：

```json
{"jsonrpc":"2.0","id":1,"method":"session.open","params":{"url":"https://example.com"}}
{"jsonrpc":"2.0","id":2,"method":"act","params":{"sessionId":"sess_1_x","steps":[{"op":"mouse.move","to":[400,300],"duration":500},{"op":"mouse.down"},{"op":"mouse.up"}]}}
{"jsonrpc":"2.0","id":3,"method":"observe","params":{"sessionId":"sess_1_x"}}
{"jsonrpc":"2.0","id":4,"method":"observe","params":{"sessionId":"sess_1_x","level":"thumb","saveTo":"out/thumb.jpg"}}
{"jsonrpc":"2.0","id":5,"method":"events","params":{"sessionId":"sess_1_x","topics":["navigation"],"since":0}}
{"jsonrpc":"2.0","id":6,"method":"session.close","params":{"sessionId":"sess_1_x"}}
```

`src/sdk.js` 是 30 行的参考客户端；其它语言照抄协议即可。

## 3. 实测（本机）

| 项 | 数字 |
|---|---|
| 浏览器 | Chrome for Testing **157.0.8103.38**（pinned，隔离 profile） |
| 启动模式 | 默认 **isolated**（隔离桌面）；`headless` / `visible` 可选。宿主就绪 ~0.9s（含 PowerShell 内联编译）、会话打开 ~1.3s、关闭 ~0.8s；浏览器 13–16 个进程 |
| 视口 | 默认钉在 **1280×800 @1**：有头模式用真实窗口自适应（实测内框 1280×800、外框 1296×951、dpr=1），无头与 `viewport.set` 用 `Emulation` |
| 窗口可见性 | 会话期间我们的 chrome 进程 `MainWindowHandle` 全为 0，前台窗口前后不变（`self-check` 断言） |
| 截图（v0.19） | 视口 **1280×800 PNG**；整页 **1265×12800**（滚动条占 15px）；元素 `#section-3` → **1280×320**；`clip {10,20,300,120}` → **300×120 JPEG**；返回的 `width/height` 与文件头一致 |
| 录屏（v0.19） | 1100×780 / 10fps / 2.5s → **22–23 帧 / 37–39KB**；预热 **63–74ms**；Chrome 回读 `duration 2.525s`、`seekable 1`，0.2s 与 1.2s 两帧像素和不同（确实在动）；1.6s 的录制从 `start` 到 `stop` 约 **1.8s** |
| 运行时安装 | 210,600,182 字节 / 305 个文件；sha256 `ae0deef2…a0586`；命中缓存后零网络 |
| 本地演示 | 63 事件 / 29 次 `mousemove` / 全部 `isTrusted` / 点击命中；p50 0.68ms、p95 1.32ms |
| 真实站点登录 | saucedemo 登录成功，商品页 8 个按钮，快照 39–45 节点 / 6.6–7.6KB |
| 真实站点时序 | p95 **1.9ms**，max 10.6ms |
| 密集页面裁剪 | 800 个可见按钮 → 默认地图 20 节点 / 3.5KB；`semantic` 仍 ≤200 节点 / 20KB |
| 观察 v2（v0.10） | 3,000 行 / 21,000 个 AX 节点：`outline` 20 节点 / **3,476B** / 1.4s（首次含建索引）；`focus` **671B**、缓存后 **6ms**；`cursor` 3ms；`semantic` 131 节点 / 17,366B |
| OCR（v0.10） | canvas fixture：Windows OCR 读出「开始/设置/状态」，单次约 0.4–0.8s；`focus + ocr` 命中后 `click(ref:"o1")` 成功 |
| 增量观察 | 登录后跨页 → `reset: true` + 全量；同页改值 → `changed` 只带变化节点 |
| 视觉层 L1 | 1280×800 视口 → **恰好 800×500** JPEG，**8.1KB**，耗时 ~180ms |
| 视觉层 L2 | `region:[10,10,120,80]` @2x → 240×160 PNG，**5.3KB**；滚动后取到正确区域 |
| 历史 / 视口 / 拖拽 | back-forward 正确；`viewport.set(900×600@2)` 生效并可复位；drag 21 次 `mousemove`、按键掩码正确 |
| 事件订阅 | 一次填表流程 38 条事件（nav / console / error 均有） |
| 输入保真（v0.8） | 键盘 `keydown→keypress→beforeinput→input→keyup`；Ctrl+A 不插字符；IME `compositionstart/update/end`；双击 `detail=1/2` 且触发 `dblclick`；指针参数透传 |
| HTML5 拖拽（v0.8） | 合成鼠标不启动原生 drag 循环；`drag mode:'html5'` 直接发 `dragEnter/dragOver/drop`，`dataTransfer.getData` 正确；`dragstart/dragend` 无法合成（已知限制） |
| iframe（v0.8） | 同进程 iframe：`frame.list/select`、frame 内 eval、selector/role/文本定位与点击均可用；坐标按 frame 元素内容偏移换算；跨进程 iframe 明确 `UNSUPPORTED` |
| 高阶工具（v0.8） | `locate`/`moveTo`/`clickAndWait`/`runUntil`（重试≤5）/`waitForStable`；目标支持 ref/selector/role+name/text/point |
| 开发者脚本（v0.9） | 预注入脚本先于页面脚本执行；隔离世界对主世界不可见；移除后新文档不再执行；单脚本 ≤256KB |
| 扩展（v0.9） | 本地 fixture 扩展启动时加载：content script 生效、`listExtensions` 读到 `id/name/state`；运行时 `loadUnpacked` 安装后 content script 生效、卸载后清单为空 |
| 指纹（v0.6） | `navigator.webdriver` = **false**；`hasFocus` 仍为 true |
| 指纹（v0.7 隔离桌面） | 页面 UA / Worker UA 都不含 `HeadlessChrome`；`screen` 2560×1600（avail 1528，有任务栏）；`outer 1296×951 > inner 1280×800`；`hasFocus=true`；WebGL 仍为真 GPU |
| 系统残留（v0.6.1） | 会话启动后通知区无本项目图标、开始菜单无 "使用 Chromium 搜索" 快捷方式（`self-check` 断言） |
| 残余指纹审计（v0.7） | 隔离桌面：环境 0 告警 / 输入层 0 告警 / CDP 0 告警；同版本无头对照：环境 3 告警（UA、`outer==inner`、`screen 800×600`）。creepjs headless **67% → 0%**，stealth 0%，`like headless` 25%（剩的是 Chrome for Testing 的 `chromium: true` 品牌） |
| Agent 示例 | observe → 决策 → act 循环：saucedemo 登录 + 加购，`badge = 1` |
| 结构化抽取（v0.15） | `fields`：form 的 `#email`/`#submit` 与 `label:"密码"` 均命中；`table`：3 行 × 4 列；`links`：`scope:"#orders"` 内 3 条；`text` 含「键盘」；800 按钮页 `count:800`；预算 600B 时截断为 6 条 / 523B |
| 观察 compact（v0.15） | 800 按钮页：可交互 **248** 个 → 输出 **60 节点 / 3,077B**，`ref` 可直接 `click`；form 页含 `value` 与 `disabled` 标记 |
| 凭据库（v0.15） | `vault set/list/rm` 往返正常（含中文）；`vault.json` 内无明文；`fill({secret})` 输入后页面值正确，`act` 返回值不含凭据；单次 DPAPI 加解密约 0.4s |
| 登录态导入（v0.16） | 导入 2 条 cookie → 页面收到 `a=1; b=2`、重开 profile 仍在；`--replace` 清旧；CLI 导入后默认删源文件；Chrome 157（pinned CfT）里扩展 `chrome.cookies` 导出 2 条并再导入另一个 profile 2/2 |
| 复制 profile 的实测（v0.16，反证） | 源 `Network/Cookies` 327,680B / **503 条 v20**；复制到新目录后同一 `chrome.exe` 启动：`Storage.getCookies` **0 条**，库文件字节数不变；junction（`mklink /J`）与 CfT 二进制结果相同 |
| 登录窗口（v0.17） | 内置可见临时浏览器里 2 条 `Set-Cookie` → 回车/`commit` 后 **2/2 verified**，新会话页面收到 `lb=1; lb2=2`；窗口关闭后 `profiles/temp/run-*` 目录消失；CLI 在非交互终端明确拒绝 |
| session cookie（v0.17） | 没有过期时间的 cookie 导入时改成 30 天后过期（`sessionConverted` 计数）；不改的话 Chrome 正常退出就会丢掉，重开 profile 等于没登录 |
| 自动化测试 | **191 项**（189 过 + 2 跳过——扩展加载需要 pinned Chrome for Testing；删掉 pinned 缓存后标准版 Chrome 137+ 禁 `--load-extension`）。跑法 `node --test --test-concurrency=4` 约 60–130s（默认并发在这台 22 核机器上会同时起十几个 Chrome，偶发 `DevToolsActivePort` 超时/崩溃观察超时；单文件与 4 并发均稳定）。v0.22 新增 1 项（DSH 包名 / 双语显示名 / locale 导出）；v0.21.2 新增 1 项（`clip` 数组语法糖）；v0.9.0 新增 2 项（`test/dsh-plugin.test.js`：五字段 volatile、volatile 保存重建运行时与工具清理）；v0.21 新增 4 项（文本定位优先控件、非交互文本提示、`focus` 的 `maxChars` 截断、跨域 iframe 的 `point` 兜底）；v0.20 的扩展 UI 用真实工具调用验证（popup 弹窗、扩展页、shadow DOM），核心只扩展了 `test/extensions.test.js` 的运行时安装用例（`pages` / `chrome-extension://` 导航 / 弹窗页点击），未新增用例数；v0.19 新增 `test/media.test.js` **8 项**（截图 6 + 录屏 2，含让 Chrome 自己解码并拖动比对画面）；0.4.0 撤回内嵌视图（删 2 项 login-viewer，D32）、新增 1 项调试端口参数；2026-12-02 修掉"CDP 连接失败: ws://127.0.0.1:1719"这种偶发——Chrome 自选端口撞上 Chromium 受限端口（1719 / 6679 实测各一次），而 Node 的 WebSocket 拒连它们；现在由 `pickDebugPort` 指定 ≥20000 的端口。v0.17 新增 4 项 login-browser；2026-12-01 新增 1 项有头参数（`--disable-infobars`）、1 项登录窗口无痕（OTR 上下文，D30）、修掉一个测试端口偶发（Windows 动态端口从 1024 起，`listen(0)` 会撞上 Chrome 受限端口 → `ERR_UNSAFE_PORT`，改用 `test-support/listen.js` 的 `listenSafe`，一次全量曾因此挂 12 项）。v0.16 新增 6 项 login-state；v0.15 新增 16 项；v0.14 新增 8 项 identity；含 9 项崩溃恢复；focus / observe-focus / ocr 共 26 项；v0.11 的 LLM 路径按要求未写 mock 测试，已用真实 API 跑 4 个任务） |
| 能力自检 | **29/29 通过**，约 30s（新增 焦点观察 / OCR 文字定位 / 崩溃恢复） |
| 依赖 | 0（只用 Node 内置 `fetch` / `WebSocket` / `node:test`） |

## 4. 输入通路（只有 T0）

| 档 | 本 MVP | 说明 |
|---|---|---|
| **T0（唯一）** | ✅ | CDP 输入：事件进入浏览器输入管线，`isTrusted` 为真；**不移动系统光标**；v0.8 起补齐键盘/IME/指针/拖拽细节 |
| T1 原生输入 | ✗（否决） | Windows 上 `SendInput` 只投给输入桌面，与"窗口不可见"不可兼得；Linux XTest 本机无环境。见 [04-decisions.md](04-decisions.md) D14 |
| T2 容器隔离 | ✗（否决） | 本机无 Docker/WSL 发行版；且它只是"环境"，不是另一种输入通路 |
| T3 平台注入 | ✗（否决） | 需要自建 Chromium；页面侧收益为 0（C 类已 0 告警），成本与可移植性都不成立 |

`doctor` 会明确打印输入通路与指纹状态，避免把 T0 误当"像人"。

## 5. 不干扰用户（硬约束的落地）

- 默认每次会话用**新建的临时 profile**（`<state>/profiles/temp/run-*`），不碰用户自己的 Chrome 数据与登录态；`--profile <name>` 时才用 `<state>/profiles/<name>/` 跨会话保留（v0.12，D21）；
- 默认 **隔离桌面**：Chrome 以有头模式启动，窗口落在 Windows 的非输入桌面上——窗口真实存在（因此页面看到真实 `screen`/焦点/GPU），但该桌面不参与合成，也不在你屏幕、任务栏、Alt+Tab 或截屏里；真实键鼠只投给输入桌面，不会误触它。只有显式 `--headed` 才在你桌面开窗；
- 宿主是随包的 `src/win/hidden-desktop.ps1`（系统自带 PowerShell 5.1 + 内联 P/Invoke，不编译、不装东西），只对我们自己的 pinned Chrome 生效；Job 对象 + 按 profile 命令行兜底，会话结束不留进程；桌面对象本身由系统在最后一个窗口销毁后回收（实测数秒到数分钟自行消失，不是常驻资源）；
- 有头模式下会拦截原生文件选择器（`Page.setInterceptFileChooserDialog`），并通过 `--deny-permission-prompts` 拒掉权限弹窗，避免不可见的模态窗口卡住页面；`--mute-audio` 保证不出声；
- 关闭优先走 CDP `Browser.close`；兜底只杀命令行里带**我们自己的 profile 路径**的进程，绝不做全局 `taskkill chrome.exe`；
- 进程被强杀后可能留下临时 profile 目录：`ipsenav cleanup` 显式清理，并会先收掉残留的桌面宿主；`up`/新会话也会顺手清掉 10 分钟以上的 `run-*`。**命名 profile 不在清理范围内**，删登录态用 `profile rm`；
- 输出管道被提前关闭（`| head`、编辑器预览）不会崩：CLI 吞掉 `EPIPE`，`finally` 里照常关会话；若宿主直接 kill 进程，残留同样由 `cleanup` 兜底；
- 不写系统目录、PATH；不装全局包；不需要管理员。Chrome 自身会在 `HKCU` 写少量 Chrome for Testing 的指标/Beacon 键（不可见、无用户数据），除此之外不碰注册表；
- **不往通知区/开始菜单留痕**：Chromium 的 `OmniboxEverywhere`（"使用 Chromium 搜索"）默认会给每个新 profile 加一个放大镜托盘图标，并在开始菜单装 `chrome_proxy.exe --omnibox-everywhere` 快捷方式——headless 也触发。v0.6.1 起默认用 `--disable-features=...,OmniboxEverywhere` 关掉；历史残留用 `ipsenav cleanup` 清理；`self-check` 会断言通知区与开始菜单都没有本项目的项；
- 落盘位置由 `IPSENAV_HOME` 决定，默认包根 `.ipsenav/`，产物在 `out/`；包根不可写时自动改用 `~/.ipsenav`。

## 6. 痕迹体检（v0.5 引入，v0.6 收口 webdriver，仍是 T0）

`scripts/trace-report.js` 在探针页上做一遍"人类会做的事"（移动 → 停顿 → 按下 → 抬起 → 聚焦 → 打字），然后**只拿页面能观测到的素材**逐项判定。这不是合规性结论，是当前档位的客观指纹。

| 检查 | 实测（T0 / CDP） | 判定 |
|---|---|---|
| `isTrusted` 比例 | 100%（203/203 事件） | ✓ |
| `pointerrawupdate` | 61 次 | ✓ |
| 带 coalesced 的移动 | 60/60 | ✓ |
| 移动 dt 离散度 | 不同值/样本 = **0.17**（多次运行在 0.17–0.24 之间） | · 偏均匀 |
| `movementX` 累计 vs 位移 | 309 / 309.0 | ✓ |
| `screenX` 增量 vs `clientX` 增量 | 309.0 / 309.0 | ✓ |
| `timeStamp - performance.now` 抖动 | 18.8ms | · 有抖动 |
| `navigator.webdriver` | **false**（v0.6 起，见下） | ✓ |
| `document.hasFocus()` | true | ✓ |

其它数字：60 次 `pointermove`，路径 502px / 直线 408px（密度 11.96 次/100px），dt p50 16.9ms / p95 21ms / max 319.8ms（含两次停顿）。

**关于 `navigator.webdriver`**（v0.6 已关闭）：

- **归因**（v0.5 实测）：只要以 `--remote-debugging-port` 启动就是 `true`——最小启动（只有 `--remote-debugging-port=0 --headless=new`）也是 true；系统 Chrome 156 与 pinned 157 一致；有头 / 无头一致。`Emulation.setAutomationOverride({enabled:false})` 返回成功但不改值。
- **处置**：启动参数加 `--disable-blink-features=AutomationControlled`，实测 `navigator.webdriver === false`，同时 `document.hasFocus()` 仍为 true、视口仍是 1280×800、`isTrusted` 比例仍为 100%。这是浏览器自身的 Blink 特性开关，不是注入脚本，页面侧没有 `Function.prototype.toString` 之类的破绽。
- **因果已锁进测试**：`test/fingerprint.test.js` 断言默认启动是 `false`，并断言 `IPSENAV_NO_AUTOMATION_FLAG=1` 时会回到 `true`（证明确实是这个开关在起作用，而不是别的东西）。
- **残余**：它只关掉"自动化标志位"这一项。v0.7 起默认的隔离桌面把环境类痕迹也清零了（UA / 窗口装饰 / 屏幕），输入层与 CDP 存在性仍 0 告警；剩余的是 Chrome for Testing 的品牌差异，见 [08-fingerprint.md](08-fingerprint.md)。不承诺"无痕"。

真人对照怎么跑：`node scripts/trace-report.js --human 20`（会开一个窗口让你操作 20 秒，然后输出同样的表）。这是唯一需要人参与的测量，不参与时它就是 T0 自检。

## 7. 代码结构

```
src/
  cli.js       命令面：up / doctor / demo / serve / act / observe / ask / ocr / eval / ext / events / state / shot / profile / login / vault / cleanup
  session.js   会话：隔离浏览器 + 页面 target + 历史/视口/事件环/对话框/下载 + 崩溃恢复（ensureAlive/recover）
  actions.js   时间轴执行器：计划时刻 vs 实际时刻，逐步记录偏差
  human.js     拟人模型：Fitts 时长、三次贝塞尔、微抖动、打字节奏（可复现种子）
  observe.js   观察 v2：索引 / outline / focus / cursor / semantic / OCR 接入
  record.js    录屏：screencast 取帧 → 离屏窗口 WebCodecs(VP8) → 编码块回收 → 交给 webm.js
  webm.js      零依赖 WebM 封装（EBML / Cluster / Cues / Duration），给录屏用
  image.js     图片头解析：PNG IHDR / JPEG SOFn 取宽高（截图返回值用）
  focus.js     焦点规格：正则 / 字面量 / 角色 / 区域 / ref / 组合
  ocr.js       OCR 引擎：Windows WinRT / 外部命令 / 探测与缓存
  recall.js    确定性召回：关键词/IDF、OCR 证据、正文摘录、候选 ref
  observer.js  brief：证据包装配 + 一次自由文本 LLM 调用 + 降级
  llm.js       OpenAI 兼容 chat 客户端（无 SDK、无 key 落盘）
  targets.js   目标解析：ref / selector / role+name / text / point / OCR ref
  input-cdp.js T0 输入（CDP）：键盘三段式 + IME + 指针参数 + HTML5 拖拽投放
  crx.js        CRX v2/v3 头解析（剥头得到 ZIP）
  extensions.js 扩展来源准备：目录 / zip / crx / Web Store ID，缓存与清单
  cdp.js       零依赖 CDP 客户端（含 sendFast 管线、onClose 回调）
  chrome.js    启动/关闭/abandon（恢复时保留目录）、启动模式解析与参数、安全的进程与 profile 管理
  profile.js   持久 profile：名字校验、目录、锁（同名互斥/死锁接管）、list/rm
  login-state.js   登录态导入：解析/归一化导出、session cookie 持久化、CDP 批量写入与回读验证
  login-browser.js 内置登录窗口：一次性可见 profile、读取 cookie、关窗即删（D28）
  vault.js     凭据库：DPAPI 加密、名字校验、读取（与 profile 分开存）
  desktop.js   隔离桌面宿主（Windows 非输入桌面）：可用性探测、启动、收尾
  win/hidden-desktop.ps1  宿主脚本（PowerShell 5.1 + 内联 P/Invoke，纯 ASCII）
  win/ocr.ps1  Windows OCR 宿主（WinRT，UTF-8 JSON 输出）
  runtime.js   固定版本运行时：manifest → 下载（curl/镜像）→ sha256 → 安装
  zip.js       零依赖 ZIP 解压（store/deflate + 路径穿越与 CRC 校验）
  paths.js     状态目录解析（IPSENAV_HOME / 包根 / 家目录）
  server.js    stdio JSON-RPC
  sdk.js       参考客户端
scripts/
  self-check.js    29 项能力自检
  trace-report.js  痕迹体检（T0 与人类对照）
  fingerprint-audit.js 残余指纹审计（隔离桌面 / 无头对照，环境 / 输入层 / CDP 三类 + 公开检测页）
  pin-runtime.js   跨平台 sha256 采集与写回
```

## 8. 已知限制（按优先级）

1. **剩余指纹是品牌与平台差异**：Chrome for Testing 的 UA-CH 品牌仍是 `Chromium / Not_A.Brand`（creepjs 的 `like headless` 25% 来自 `chromium: true`）；隔离桌面把 dpr 钉成 1（`--force-device-scale-factor=1`），相当于"100% 缩放的 2560×1600 屏幕"，与操作者 150% 缩放的真实桌面不同；`screen.avail` 与任务栏状态跟随隐藏桌面（实测 avail < height，正常）；
2. 隔离桌面**仅 Windows**：非 Windows 平台默认回退无头（Linux 要真环境得用 Xvfb，未纳入本版）；
3. 隔离桌面的窗口位置固定 `0,0`（启动参数写死），真实用户窗口位置通常不固定；
4. **跨进程 iframe（OOPIF）**：同进程 iframe 的定位/点击/求值可用；OOPIF 没有父页面可访问的 `contentDocument`，明确报 `UNSUPPORTED`，留给后续 auto-attach；
5. **HTML5 拖拽只能合成投放侧**：合成鼠标在 headless 与隔离桌面都不会启动原生 drag 循环，因此 `dragstart/dragend` 与拖动图标无法产生；`drag mode:'html5'` 提供目标侧 `dragEnter/dragOver/drop` + dataTransfer；
6. 视觉分层 L3（实时帧流）未实现；L1/L2 是按需截图，录屏（v0.19）是按需采集、不是持续流；
7. 非 win64 平台的 sha256 未 pin（首次安装 TOFU + 告警），需要在对应平台各跑一次 `scripts/pin-runtime.js --write`；
8. 无自动重试/补偿策略（`runUntil` 是显式重试糖，不是全局策略）；崩溃恢复（v0.13）只重建浏览器、不重放动作；`stopOnError` 后仍由调用方决定补偿；
9. 增量观察跨页面时只返回全量（`reset: true`），不做跨导航的语义对齐；
10. SDK 只有 JS 版；其它语言需要照协议自己包一层；
11. T1/T2/T3 已否决（见 [04-decisions.md](04-decisions.md) D14）：输入只走浏览器内部管线，不再追求 OS 级输入；
12. **扩展不做签名校验**：CRX 头只剥不验，来源可信由调用方负责；扩展是任意代码，默认只装进一次性 profile；
13. **扩展存储默认不跨会话**：一次性 profile 关闭即删，`chrome.storage` 会重置；v0.12 起 `--profile <name>` 下扩展写入的数据随 profile 保留（扩展仍需每次加载）；
14. **Web Store 下载依赖网络**：本机到 `clients2.google.com` 连接超时，该路径未联网验证；本地 `.crx/.zip/目录` 已验证；
15. **运行时安装会打开扩展系统**：组件扩展的 SW 也会出现（默认 `--disable-extensions` 的会话没有），这是环境差异；
16. `script.add` 只对之后的文档生效，且不能按 frame 限制（Chrome 协议不支持）；
17. **默认 observe 变成 outline**：要 200 节点全量需显式 `level:"semantic"`；`base` 仍自动走 semantic；
18. **OCR 以 Windows 为主**：Windows 用系统 WinRT（本机 zh-Hans-CN），其它平台需 `IPSENAV_OCR_CMD`；OCR 只给文字与框，不懂图标语义，小字/艺术字会掉字；
19. **OCR region 是视口坐标**（与 `focus.region` 的文档坐标不同）；只做视口内区域，不做整页长截图；
20. **索引缓存依赖页面 MutationObserver 计数**：页面自更新会重建；极端频繁变动的页面可能退化为每次重建（首次 1s 级）；
21. **焦点正则不可中断**：源码 ≤256 字符 + flags 白名单，仍有灾难性回溯的理论风险（Node 单线程，未上 worker）；
22. **LLM observe 需要外部 API**：页面证据会发送到配置的模型端点；默认不启用，未配置 key 直接报 `UNSUPPORTED`；只发一次自由文本请求，不做多轮工具循环；
23. **LLM 只做摘要/分析**：不要求模型输出结构化 refs，`candidates` 由代码召回；模型可能误读证据，答案需用候选/页面复核；不做图片理解（canvas 仅 OCR 文字）。
24. **持久 profile 不加密、不做跨账号隔离**：目录里就是 cookie（Windows 由 DPAPI 按账号加密），安全性取决于系统文件权限；`cleanup` 不删它，删登录态必须 `profile rm`；同一 state 目录被多个 Windows 账号共用时目录名互相可见；同名并发 `PROFILE_BUSY`，不排队；崩溃后会自动重启（v0.13），但会话级 cookie / 表单不恢复；
25. **崩溃恢复只恢复活跃标签**：其它标签只报告 URL 不重开；会话级 cookie、页面内存、表单、滚动/历史、下载与对话框不恢复；渲染进程崩溃、单标签被关仍报 `TARGET_GONE`，不触发浏览器重启（避免把"页面坏了"误判成"浏览器没了"）。
26. **extract 只做确定性抽取**：没有"自然语言 → 选择器"的推断，也不做视觉；`label` 按文本包含匹配，重复文本取第一个；表格只按行×列读，不推断表头语义；
27. **compact 只列可交互元素**：没有可交互元素的页面会退化成空列表（该用 `outline`/`semantic`）；短标签截到 80 字符，长按钮文案会丢尾巴；
28. **凭据库仅 Windows**：DPAPI 绑定当前用户，换账号/换机解不开；不做审计、权限模型与跨机器同步；凭据 ≤8KB，非 Windows 报 `UNSUPPORTED`；
29. **拟人层仍是概率行为**：过冲在长距离约 45%、微停顿约 30% 的路径出现一次；**真人基线尚未采集**（`trace-report.js --human 20` 需要真人参与），"与人类无法区分"目前只有 T0 侧数字，没有对照组；
30. **`vault` 不放进程列表**：CLI 只从 stdin 读明文；RPC 的 `vault.set` 值走本地管道，会短暂存在于宿主内存，不要把它写进日志；
31. **登录态导入只覆盖 cookie**：纯 JWT 站点若把 token 放 localStorage / IndexedDB，两种入口（扩展导出、内置窗口）都不会复制它们，导入后仍可能未登录；
32. **登录态导入依赖手动装扩展**：`chrome://extensions` → 加载已解压，一次；Chrome 商店上架未做。导出 JSON / 剪贴板是明文凭证，导入后默认删源文件，但剪贴板要用户自己清；
33. **直接 attach / 复制 profile 已证伪**：Chrome 136+ 默认 profile 禁调试端口；Chrome 127+ 的 v20 App-Bound Encryption 让复制品解不开（本机 503 → 0）。所以 "驱动用户真正在用的那个 Chrome 窗口" 仍不做（D27 边界；会破坏隔离桌面与不干扰承诺）；
34. **内置登录窗口会占用户桌面**：只在显式 `login --browser` / `login.begin` 时弹出，默认会话仍不弹窗；CLI 路径需要交互终端，非交互宿主必须用 RPC 并提供"完成/取消"入口；
35. **登录窗口的 session cookie 变成 30 天持久 cookie**：不这样改，Chrome 正常退出就会丢掉它们；30 天后需重新登录。窗口关闭后临时 profile 整目录删除，不留历史/缓存/密码；
36. **旧名兼容层已按 D23 移除**：`BROWSIM_*` 环境变量、`browsim` 命令、`.browsim` 状态目录与旧锁、旧类名别名都不再识别；0.13 及以前的旧目录不会自动迁移，需要就手动改名；
37. **录屏有采集边界**：帧源是页面重绘（页面静止时录出来就是静止画面），`fps` 是上限；编码器在同一个浏览器的离屏窗口里（后台标签会把编码器挂起），`visible` 模式下录制期间任务栏可能多一个离屏窗口；不录声音；视频是 VP8 WebM（Chrome/Edge/Firefox/VLC 可放，Windows 自带播放器要装解码器）；整页截图超过 16384px 单边或 64M 像素会截断并标 `clamped`。

## 9. 下一条路

1. **真人基线 + 拟人验收**：`trace-report.js --human 20` 采一段真人操作，把 `dt` 分布、密度、停顿时长与 T0 做统计对照——这是 P3 退出条件唯一缺的一手数据；
2. **游戏验收 harness**：选恐龙或自建 canvas fixture，做 30 秒存活 + 回放事件序列对比，顺带量"感知-决策-动作"闭环频率（至今未测）；
3. **L3 帧流**：canvas/游戏/动画的前提；没有它，`observe` 只能靠 L1/L2 截图，游戏验收只能盲打；
4. **核心稳健性**：并发多会话实测、代理配置——会话崩溃自愈已在 v0.13 落地；
5. **扩展常驻**：插件 0.6.0 已能让模型给会话装扩展（运行时），0.7.0 起还能操作扩展 UI（content script / 扩展页 / 工具栏弹窗，D35），但插件进程重启后清单不保留；命名 profile 已能保留扩展数据，Chrome 仍不会在不带 `--extension` / `--load-extension` 时加载 unpacked 扩展；让"装一次可复用"真正成立，需要扩展缓存 + 启动参数策略，并补 Web Store 可达环境的验证；
6. **跨平台**：Linux 用 Xvfb、macOS 用无窗口合成，先做可行性 spike，不预设；
7. **跨平台 pin**：在 linux64 / mac-arm64 上各装一次，把 sha256 写回 `runtime.json`（`pin-runtime.js` 已就绪）；
8. **DSH 适配器**：**已落地**——0.1.0 Host-only（6 个 `ipsenav_*` 工具，单会话、默认 profile `work`）；0.2.0 曾加内嵌登录面板，0.4.0 按 D32 撤回，`login.begin` 回到 `surface:"window"`（可见无痕窗口）；0.5.0 补截图/录屏（8 个工具），0.6.0 补扩展安装，0.7.0 补扩展 UI（9 个工具，`popup` / `pages` / `tab.*`），0.8.0 补随包使用手册 skill 与检索优先的观察（`focus` / `maxChars` / 结果 `hint`），0.9.0 补 `plugins.row.config` 设置页（仓库地址 / 默认 Profile / 截图录屏目录 / act 超时 / 预打开）与 GPL-3.0-or-later（D37），0.9.1 补 `clip` 数组语法糖（190 项测试），0.10.0 拆出 `ipsenav-browser-core` 并改用 `Ipsenav 浏览器 / Ipsenav Browser` 显示名（191 项测试）。已实测 `state`/`observe`/`act`/`extract`/`session` 与 `login begin→commit→cancel`，真实站点登录态转移通过（2 条 cookie，新会话即登录态）；截图/录屏/扩展安装/扩展 UI/使用手册/设置页 Config 与 volatile 热更新重建均实测（设置页表单的视觉渲染待用户刷新已登录页面确认）。仍缺：多会话、会话面板 / 登录按钮；细节见 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 11–17 节；
9. **观察者接口（可选，宿主侧）**：用 outline/compact/focus/cursor/ocr 驱动一个外部摘要/选焦模型；核心保持零模型、零依赖；
10. **LLM observe 真实 API 验证扩面**：v0.11 已跑 8 个任务；下一步扩大页面类型与问题类型，重点看证据截断时的召回质量；
11. **登录态补全**：内置窗口（v0.17）已覆盖"不想装扩展"的场景；仍缺 localStorage/IndexedDB 复制、扩展上架 Web Store、以及导入后"哪些站点已登录"的只读探测。

## 10. 与设计文档的差异

| 设计文档 | 现状 | 原因 |
|---|---|---|
| Xvfb + XTest 为输入主路径 | CDP（T0）+ Windows 隔离桌面 | Windows 上"真 OS 输入"与"窗口不可见"不可兼得；页面侧可读痕迹已 0 告警；D14 正式否决 T1/T2/T3 |
| 一会话一容器 | 一会话一进程 + 独立 profile + 独立桌面 | 容器依赖 WSL/Docker，且用户要求便携 |
| 平台层接管 | 未开始（S1） | 需要自建 Chromium 构建，收益未证 |
| "痕迹真实" | T0 已审计；webdriver 已关；隔离桌面把环境类告警清零；v0.8 补输入细节 | 见 08；不需要 OS 级输入 |
