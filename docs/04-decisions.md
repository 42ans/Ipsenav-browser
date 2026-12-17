# 04 · 决策记录

> 本文档回答：哪些已经定了、哪些已经排除、为什么。

格式：每条含**决策**、**理由**、**替代方案**、**状态**。状态为"已定"或"已否决"。已否决的条目请勿重开，除非有新证据。

---

## 已定

### D1 · 回合制，嵌入宿主工具

- **决策**：LLM 思考后发一条带时间轴的动作序列，执行器内部实时跑完，再返回结构化结果。
- **理由**：匹配主流 Agent（DSH 等）的调度方式；LLM 延迟与浏览器实时性解耦。
- **替代**：连续控制回路（LLM 逐帧决策）——不需要，也跟不上。
- **状态**：已定。

### D2 · 动作原语对齐 CDP 命令边界

- **决策**：原语粒度以 CDP 命令为锚，不以 DOM 事件类型、也不以人类意图为锚。
- **理由**：对齐 DOM 事件会爆炸成几十种；对齐人类意图无法穷尽；对齐 CDP 命令可穷举、稳定，约 20 个封顶。
- **替代**：按事件类型建原语（否决）、按高层意图建原语（否决）。
- **状态**：已定。

### D3 · ref 优先，坐标兜底

- **决策**：高层操作优先接受语义 ref；无 ref 时才用坐标。
- **理由**：坐标脆弱（布局变动、动画、懒加载）；ref 绑定语义，错误可结构化。但 canvas/游戏/视觉场景只有坐标。
- **替代**：只支持坐标（把定位负担推给 LLM，错误率高）、只支持 ref（无法处理 canvas）。
- **2026-12-03 补充**：第五级 `point:[x,y]` 不只服务 canvas。跨域 iframe（OOPIF）、封闭 shadow root 里的第三方组件（如 Turnstile）在顶层 `observe` 里可能完全不可见，`frame.list` 也可能只剩 `about:blank` 探针；此时坐标是唯一可用的兜底。坐标取顶层视口 CSS 像素，仍走拟人轨迹与真实按下/抬起。
- **状态**：已定。

### D4 · 视觉分层、按需调取、引用式

- **决策**：L0 语义树默认返回；L1/L2/L3 按需；用 `snapshotId` 做增量。
- **理由**：每步全量截图 + HTML 会爆 token；LLM 需要的是结构化阅读，不是像素。
- **替代**：每步截图（否决）、返回原始 HTML（否决，见 R7）。
- **状态**：已定。

### D5 · 一会话一容器一 Chromium

- **决策**：每个会话独立容器、独立浏览器实例、独立 profile；任务结束销毁。（v0.12 起：默认仍销毁；显式 `profile` 时该 profile 跨会话保留，见 D21）
- **理由**：状态隔离、资源可计量、崩溃可丢弃；避免 cookie/标签/焦点互串。
- **替代**：一容器多 Chrome（省内存但会互相遮挡、串 profile）、共享浏览器多 context（省资源但共享进程）。
- **状态**：已定。

### D6 · Xvfb + headed Chromium

- **决策**：容器内起 Xvfb，Chromium 以 headed 模式运行。
- **理由**：为了**真实 X11 输入栈**与真实窗口环境（焦点、可见性、光标、rAF、GPU），不是为了显示。
- **替代**：纯 headless（否决，见 R3）、Xvfb + 无头（无意义）。
- **状态**：已定。

### D7 · XTest 为主，CDP 兜底

- **决策**：常规输入走 XTest（真实 OS 事件）；iframe、JS 场景、精确元素操作走 CDP `Input.*`。
- **理由**：XTest 产生的事件由浏览器从输入栈自己生成，`timeStamp`、`screenX/Y`、光标、焦点全真实，是"痕迹真实"的根源；CDP 合成事件有破绽。
- **替代**：只用 CDP（痕迹假）、只用 XTest（iframe/精度受限）。
- **后续**：v0.8 的 D14 正式放弃 T1，输入只走 CDP；本条保留为历史设计意图。
- **状态**：已定。

### D8 · 感知用 DOMSnapshot + AXTree，不用 AT-SPI

- **决策**：页面布局与语义从 CDP 拿；浏览器外壳状态从 CDP 事件拿。
- **理由**：内核自己有布局树；AT-SPI 要读另一个进程的原生 UI，引入 D-Bus、焦点、坐标换算，且覆盖度不稳。
- **替代**：AT-SPI（否决，见 R1）。
- **状态**：已定。

### D9 · 浏览器外壳用结构化状态，不用像素

- **决策**：URL、标签、加载、弹窗、下载、权限用结构化的 `state` 对象表达，不做 UI 截图序列化。
- **理由**：AI 需要知道"当前是哪个网址、有几个标签、好了没"——这些是数据，不是布局；结构化数据不会被遮挡、不受 DPI 影响。
- **替代**：自绘浏览器外壳（iframe 被大量站点拒绝）、AT-SPI 读 UI（否决）。
- **状态**：已定。

### D10 · 关掉 `navigator.webdriver` 用浏览器开关，不用注入遮盖

- **决策**：默认以 `--disable-blink-features=AutomationControlled` 启动；`IPSENAV_NO_AUTOMATION_FLAG=1` 可关闭该开关做对照。
- **理由**：v0.5 实测确认 `webdriver=true` 由调试端口触发（与版本、有头/无头无关），Blink 特性开关能直接消除它，页面侧没有任何可反查的痕迹。注入脚本（改 `Navigator.prototype`）会被 `Function.prototype.toString` 识破，属于提高成本而非消除差异。
- **边界**：只关"自动化标志位"。CDP 连接存在性、时序规律性仍是可观测信号，如实写进 05-risks，不承诺"无痕"。
- **状态**：已定（v0.6）。

### D11 · 不做 T1（XTest / 真·OS 级输入）

- **决策**：T1 从默认路线移除，降级为"人头接管 / 平台层研究"时的可选项。
- **依据**：v0.6 残余指纹审计（[08-fingerprint.md](08-fingerprint.md)）——页面可读的输入层属性 0 告警（`isTrusted` 100%、coalesced 正常、`screenX` 与 `clientX` 一致）；环境类 3 项告警可用纯 CDP 修补归零；creepjs headless 判定 67% → 33%。OS 输入改变不了环境痕迹，而它又必须先有 X11 显示（= 有头）。
- **替代**：三项 CDP 修补（屏幕 / 窗口装饰 / UA）+ 补 Worker 的 UA；有头模式保留为可选，不默认。
- **后续**：v0.7 的 D13 用隔离桌面直接消除 headless，不再依赖这三项修补；v0.8 的 D14 进一步放弃整个 T1/T2/T3 路线。本条保留为"为什么要砍掉 headless"的原始依据。
- **状态**：已决（v0.6）。

### D12 · 关掉会在系统托盘/开始菜单留痕的 Chromium 特性

- **决策**：默认启动参数带 `--disable-features=...,OmniboxEverywhere`；`ipsenav cleanup` 顺带清理历史残留（通知区缓存项、开始菜单快捷方式），且只处理指向本项目 pinned 构建的项。
- **理由**：`OmniboxEverywhere`（界面名"使用 Chromium 搜索"）每启动一个全新 profile 就往 Windows 通知区加一个放大镜图标，并在开始菜单装一个 `chrome_proxy.exe --omnibox-everywhere` 快捷方式；`--headless=new` 也一样。我们一会话一 profile，等于每开一次多一个图标——直接违反"不干扰用户"的底线。
- **验证**：关掉后 `self-check` 的"系统无残留"项通过；通知区注册表项与开始菜单快捷方式都不再产生（`ipsenav cleanup` 对历史残留有效）。
- **边界**：只关这一个特性，不改用户自己的 Chrome；Chrome 仍会在 `HKCU` 写少量 Chrome for Testing 的指标/Beacon 键（不可见、无用户数据）。
- **状态**：已定（v0.6.1）。

### D13 · 默认改成「隔离桌面」，把 headless 从主路径里删掉

- **决策**：默认启动模式为 `isolated`——Chrome 以有头模式启动，窗口由 `CreateDesktop` + `STARTUPINFO.lpDesktop` 落在 Windows 的**非输入桌面**上。`--headless` 降为兜底/对照，`--headed` 仅用于演示与"人头接管"。
- **理由**：D11 的审计结论是"瓶颈是 headless 环境"。隔离桌面让页面读到的 UA / `screen` / `outerWidth` / 焦点 / GPU 全部变成浏览器自己的真实值，不需要任何 UA/屏幕覆盖；而非输入桌面不参与合成，所以操作者屏幕、任务栏、Alt+Tab、截屏里都不会出现它。"真有头 + 看不见"同时成立。
- **不改 Chromium 源码/二进制**：我们用的是预编译 Chrome for Testing（sha256 钉死）。重建 Chromium 需要 depot_tools + VS2022 + 100GB+ 与数小时，产物无法再与 pin 对齐；二进制改字符串也解决不了"没有窗口/屏幕 800×600/Worker UA"。隔离桌面是同一份二进制、零依赖（系统自带 PowerShell 5.1 + 内联 P/Invoke，不编译、不装东西）。
- **验证**：spike 与 `self-check` 实测——我们的 chrome 进程 `MainWindowHandle` 全 0、前台窗口不变；页面与 Worker 的 UA 无 `HeadlessChrome`；`screen 2560×1600 / avail 1528`、`outer 1296×951 > inner 1280×800`、`dpr=1`；截图仍 1280×800、`region` 仍 240×160；会话结束 0 进程 / 0 宿主 / 0 临时 profile（v0.12 起的命名 profile 是有意保留）。creepjs 同构建对照 **67% → 0%** headless。
- **兜底与失败语义**：宿主不可用时默认回退 `headless` 并显式告警（`doctor` 可见）；显式要求 `isolated` 则硬失败，绝不悄悄换环境。
- **边界**：仅 Windows；`--force-device-scale-factor=1` 让 dpr 恰为 1（等价"100% 缩放的 2560×1600 屏幕"）；Chrome for Testing 的 `chromium: true` 品牌仍在（creepjs `like headless` 25%）；窗口位置固定 `0,0`。
- **状态**：已定（v0.7.0）。

### D14 · 放弃 T1/T2/T3：输入只走浏览器内部管线

- **决策**：不再规划"OS 级输入（T1）/容器隔离（T2）/平台注入（T3）"作为输入档位；输入统一走 CDP（浏览器内部管线），把精力放在补齐 CDP 的细节与更高层的工具上。
- **理由**：
  1. Windows 上 `SendInput` 只投给**输入桌面**，与"窗口不可见"不可兼得；要不可见就得装驱动/另开会话，违反便携与"不干扰用户"；
  2. 页面能读到的输入属性在 v0.6 审计里已经 0 告警，OS 输入额外提供的（真实光标、`GetCursorPos`、内核时间戳）页面读不到；
  3. 本机没有 Docker、没有 WSL 发行版、没有 Chromium 构建环境；T2/T3 写出来也无法验证；
  4. 自建 Chromium 的收益未证（C 类已 0 告警），成本却是 100GB+、数小时构建与无法再与 CfT sha256 对齐。
- **替代**：v0.8 补齐 CDP 输入细节（键盘三段式、IME、指针参数、双击/三击、HTML5 投放、iframe、焦点）并加高阶工具；v0.9 做开发者脚本与扩展。
- **验证**：`test/fidelity.test.js`、`self-check` 的输入保真/拖拽/iframe/文本点击项；`fingerprint-audit` 仍 A/B/C 0 告警。
- **状态**：已定（v0.8.0）。

### D15 · 高阶工具是"糖"，必须有统一的 target 规格

- **决策**：`locate`/`moveTo`/`click`/`clickAndWait`/`runUntil`/`waitForStable` 等是糖，必须能降级为原语；所有接受元素的操作共用 `ref / selector / role+name / text / point` 五种目标写法。
- **理由**：AI 不需要先 `observe` 再记 ref；但糖不能引入页面无法解释的新语义，也不能隐藏失败。找不到报 `TARGET_NOT_FOUND`，多匹配且 `strict` 报 `TARGET_AMBIGUOUS`，`clickAndWait` 超时要明说"点击已发生"，`runUntil` 上限 5 次重试并返回 attempts。
- **边界**：`text` 用一次页面求值定位（`DOM.performSearch` 在 157 上返回 nodeId=0，不可用）；文本定位在 iframe 内同样走 frame 求值 + 偏移换算。
- **状态**：已定（v0.8.0）。

### D16 · 开发者脚本：主世界/隔离世界/预注入

- **决策**：`eval` 增加 `world: "main" | "isolated"` 与 `frameId`；新增 `script.add/remove/list`（`Page.addScriptToEvaluateOnNewDocument`，可指定 `worldName`）。脚本只在会话内有效，单脚本上限 256KB。
- **理由**：AI 需要"跑一段脚本看看/做点辅助计算"，但又不想污染页面主世界；隔离世界（worldName `ipsenav`）能让页面看不到这些全局变量，预注入保证页面脚本执行前就绪。
- **依据**：`test/scripts.test.js` 实测预注入先于页面脚本、隔离世界对主世界不可见、移除后新文档不再执行。
- **边界**：这是任意代码执行，与页面同权；只跑在一次性 profile 里；`script.add` 对当前文档不生效（除非 `runImmediately`），不能按 frame 限制（Chrome 协议不接受 frameId）。
- **状态**：已定（v0.9.0）。

### D17 · 扩展：启动时加载为主，运行时安装需显式开启

- **决策**：支持四种来源（目录 / `.zip` / `.crx` / Web Store ID）；默认在会话启动时用 `--load-extension` 加载；运行时安装/卸载需要 `extensionRuntime: true`（`--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked/uninstall`）。
- **依据（v0.9 探针，CfT 157）**：`--load-extension` 在 headless 与隔离桌面都仍可用（Chrome 142 的移除不涉及 CfT）；`Extensions.loadUnpacked` 在 WebSocket 上可用并返回 id；`chrome://extensions` + `chrome.developerPrivate` 能补全扩展清单与状态；运行时卸载生效。
- **理由**：启动时加载确定、简单、页面渲染前就位；运行时安装覆盖"会话中途让 AI 装插件"，但依赖实验性 CDP 域，必须显式开启。
- **安全**：只装进一次性 profile；默认不装；官方 Web Store 端点优先，任意 URL 需 `allowUntrustedExtensions`；**不做 CRX 签名校验**，来源可信由调用方负责；扩展存储默认不跨会话（v0.12 命名 profile 下随 profile 保留，扩展本身仍需每次加载）。
- **边界**：本机到 `clients2.google.com` 连接超时，Web Store 下载路径未联网验证；本地 `.crx/.zip/目录` 已完整验证。运行时模式会打开扩展系统（组件扩展的 SW 也会出现）。
- **状态**：已定（v0.9.0）。

### D18 · 观察默认渐进披露，焦点是检索语法而非"让模型看正则"

- **决策**：`observe()` 默认 `outline`（地图 + 视口 ≤20 节点 / ≤6KB），不再默认倾倒 200 节点；新增 `focus`（正则/字面量/角色/区域/ref/组合）、`cursor`（分页）与 `semantic`（兼容档，≤200 / ≤20KB）；全页索引在会话内缓存，`act`/导航失效，页面自更新由隔离世界的 MutationObserver 计数触发重建。
- **理由**：3 万节点的页面里，200 节点快照既不知道没看见什么、又占 17KB；"地图 + 按焦点取数"把上下文压到 3–4KB，且能命中视口外的任何节点。
- **坐标**：`focus.region` 用**文档坐标**（可覆盖整页）；节点 `box` 仍是视口坐标，离屏节点额外给 `docBox` 与 `visible:false`。
- **边界**：正则源码 ≤256 字符、flags 白名单，未上 worker（残余 ReDoS 风险已记录）；`base` 仍走 semantic 兼容路径。
- **后续（2026-12-02，D36）**：检索语法已写进随包 skill `ipsenav-browser`，允许模型直接提交正则/结构化条件；核心仍只做确定性匹配，不解析自然语言。
- **状态**：已定（v0.10.0）。

### D19 · OCR 用系统能力，核心不内置模型；观察者接口留在宿主

- **决策**：`observe` 增加 `ocr` 级别与 `ocr:true` 摘要；Windows 用系统 `Windows.Media.Ocr`（PowerShell 5.1 + WinRT，离线、零安装），其它平台通过 `IPSENAV_OCR_CMD` 接外部命令；OCR 结果给行/词框与 `docBox`，`ocrMatches` 的 `o1..` ref 可直接 `click`。
- **接口**：核心不调用 LLM、不读模型 key；宿主若要摘要/选焦，用 `outline`/`focus`/`cursor`/`ocr` 四个确定性原语自己编排。`brief`/observer 回调留到后续版本，且只作为宿主侧可选层。
- **理由**：OCR 补的是"DOM 看不见的像素文字"这一确定缺口；模型判断属于宿主，塞进核心会带来 key、计费、网络、可测试性与可移植性问题（v0.10 讨论结论）。
- **边界**：OCR 不保证准确率，不处理图标/布局语义；默认不自动开启；只做视口内区域；本机语言包为 zh-Hans-CN，非 Windows 需外部命令。
- **状态**：已定（v0.10.0）。

### D20 · LLM observe：代码负责找，模型只负责读

- **决策**：新增 `observe({level:"brief", task})`。召回（关键词/短语 + IDF、OCR、正文摘录、候选 ref 登记）全部是确定性代码；LLM 只接收 ≤8KB 证据并输出**自由文本**摘要/分析。不要求、也不解析 JSON、工具调用或 refs。
- **理由**：强制模型输出结构化协议会把失败点从"内容判断"转移到"格式遵守"，不同端点/中文长上下文下格式漂移常见，重试放大延迟与成本；把结构还给代码后，答案可以是自然段落，`candidates` 始终可点击，失败可确定性降级。
- **边界**：一次模型调用，不做"模型决定下一步查什么"的循环；页面证据会发送到配置端点；未配置 `IPSENAV_LLM_API_KEY` 直接 `UNSUPPORTED`；模型失败返回 `fallback:true` + 摘录；不做图片理解（canvas 只 OCR 文字）。
- **验证**：v0.11 按用户要求盲写、未做 mock 测试；已用 `deepseek-flash` 跑 8 个任务（合计 10,079 tokens，约 2–3 分钱）：登录页概括、800 按钮页查 b799、canvas OCR、整页总结、新闻检索、长文摘要、深层条款、负面问题；均正确，负面问题未编造。样本仍小，待扩面。
- **状态**：已定（v0.11.0）。

### D21 · 持久 profile：一个名字一个文件夹，默认一次性

- **决策**：`--profile <name>`（或 `Session.open({profile})`、`IPSENAV_PROFILE`）把会话落到 `<state>/profiles/<name>/` 并跨会话保留；不给名字时仍用 `<state>/profiles/temp/run-*`，关闭即删。同名同时只允许一个会话，第二个报 `PROFILE_BUSY`；死进程留下的锁在下次打开时自动接管（一并清 `SingletonLock` / `DevToolsActivePort`）。
- **理由**：真实互联网的一半是"登录后的页面"，而 v0.11 的"一会话一 profile、用完销毁"每次都是新电脑；扩展存储、cookie 都无法跨会话。但把它做成默认会破坏"0 残留"与"不打扰用户"，还会让用户莫名其妙被记住登录，所以只做**显式开关**。
- **用户区分**：不做 Windows 账号分层，也不做应用级账号/密码/配额。profile 就是一个名字一个文件夹；多人/多身份的场景由使用者用不同名字、不同 `IPSENAV_HOME` 或不同 Windows 账号自行隔离。共享 `.ipsenav` 时目录名互相可见，但 Windows 的 cookie 用 DPAPI 按账号加密，跨账号本来也解不开。
- **替代**：默认持久（否决：破坏 0 残留承诺、登录态被动累积）、按 OS 用户自动分层（否决：多一层隐式路径、对单用户机器无收益）、账号系统（否决：ipsenav 没有认证概念，会变成半成品）。
- **边界**：不导入用户自己的 Chrome profile；不加密 profile（依赖系统 ACL 与 DPAPI）；不并发共享、不排队；崩溃自动重启不在本决策内（v0.13 由 D22 承接）。扩展本身仍需每次 `--extension` 显式加载（实测：同一 profile 不带 flag 重启后 content script 不出现），profile 保留的是 cookie/localStorage 与扩展写入的数据。
- **验证**：v0.12 新增 `test/profile.test.js` 10 个用例（cookie 跨会话、临时不保留、同名并发、死锁接管、cleanup 边界、CLI/serve）；真实站点登录持久化实测见 [mvp.md](mvp.md)。
- **状态**：已定（v0.12.0）。

### D22 · 崩溃自愈：恢复浏览器，不重放动作

- **决策**：浏览器进程被杀/崩溃（CDP 断开、端口不可达）后，下一次 `act` / `observe` / `state` / `screenshot` / `events.subscribe` 自动在同一 profile 上重启（一次性会话复用原 `run-*` 目录），回到中断前活跃标签的 URL；`act` 返回 `SESSION_LOST` + `executed: 0` + `resumeUrl`，**不自动重发步骤**。`recover:false` 可关；RPC `session.recover` 可显式恢复。连续失败后置"恢复禁用"，不再反复起浏览器。
- **理由**：真实站点上 Chrome 崩、OOM、手滑关掉都是常态，一次崩溃让整条任务作废太贵。但自动重放动作可能重复提交/重复点击——比崩溃更严重；所以只恢复容器，把"要不要重试"留给调用方。
- **边界**：只处理浏览器级丢失；渲染进程崩溃、单标签被关仍是既有 `TARGET_GONE`。只恢复活跃标签，其它标签只报告不重开；会话级 cookie、表单、滚动/历史、下载与对话框不恢复。只恢复同一 `mode`，不静默换 profile。恢复默认开，代价是 1–3 秒且会重建窗口/桌面。
- **替代**：自动重试整段 `act`（否决：重复副作用）；恢复所有标签（否决：半截页面制造幻觉）；崩溃后静默换新 profile（否决：登录态丢失且不可预期）。
- **验证**：v0.13 新增 `test/recovery.test.js` 9 个用例（服务端计数器证明未重放、锁重新持有、`PROFILE_BUSY`、失败不风暴、脚本重放、视口保留、事件流、RPC）；`self-check` 增加杀进程恢复演练；实测 headless 1.6–1.9s、隔离桌面 2.3s、真实站点 1.8s。
- **状态**：已定（v0.13.0）。

### D23 · 改名 Ipsenav：`ipse`（本人）+ `nav(is)`（航行）

- **决策**：包名、命令、环境变量前缀、状态目录、锁文件、隔离世界名、桌面名前缀统一为 `ipsenav`（v0.14.0）。旧名按"新名优先、旧名兜底"保留一版：`BROWSIM_*` 环境变量仍被读取、`browsim` 命令别名仍在、`BrowsimError` / `BrowsimClient` 是同一对象的别名、`.browsim` 状态目录与 `.browsim.lock` 仍被识别；原定 **0.15.0 移除**，后因 0.15.0 用于 D24–D26、0.16.0 用于 D27 而顺延至 0.17.0，并**已在 v0.17.0 执行移除**。
- **理由**：旧名撞上两个同名物（一家商业 AI Web 自动化产品、一篇 MUNI 硕士论文），检索前缀已经脏了，改名等于把检索面清零。新名由两个拉丁语素拼成——`ipse`「本人、亲自」（*ipse dixit*）+ `navis / navigare`「船、航行 → navigate」——同时说了"是谁"和"上网"；7 个字母与旧名等长，`Browsim`→`Ipsenav` 的批量替换零排版成本；npm、GitHub、常见品牌检索在当前实测下均为空。
- **取舍**：`ipsenav` 字面只有"本人 + 航行"，**没有独立的"人"语素**（`hominipse`、`ipsona` 才有）。"像人"这条主张由定位句（"人类等价的浏览器 I/O 层"）承担，不由名字承担；而 `ipse` 本身已经排掉"代理 / 云 / 脚本替身"三种读法。
- **边界**：不改 Git 历史（本仓库没有 Git）；不自动搬用户已有的 `.browsim` 数据——0.14/0.15 只做回落识别，0.17.0 移除后不再识别，需要旧数据就手动改名目录；工作区目录名由所有者本人更改——代码里 0 处绝对路径，`ROOT` 由 `import.meta.url` 推导，改目录名不影响运行。
- **替代**：`praesens`（语义最准，但 GitHub 与两家公司撞名）、`hominipse` / `ipsona`（含"人"语素，但更长、更难读）、不改名只加前缀（`browsim-core`，检索前缀仍然是脏的）——均否决。
- **验证**：v0.14.0 测试 151 项全过（新增 `test/identity.test.js` 8 项：新名优先、旧名兜底、空值、`envLabel`、错误类/SDK 类别名同一性、状态目录按环境变量新旧名解析）；`self-check` 29 项全过；`doctor` 显示新名与新状态目录。更名前后全仓残留见白名单（`identity.js`、`errors.js`、`sdk.js`、`package.json`、`.gitignore`、`test/identity.test.js` 与本文档及 11/12 两篇历史文档）。工作区目录物理改名后（`<repo>`，2026-11-24）复验：doctor 新 workspace/.ipsenav 与 pinned 157.0.8103.38、测试 151/151、self-check 29/29、`observe example.com` 8 节点/2,478B；`.ipsenav/config.json` 的旧绝对 `chromePath` 已删；旧名残留 43 处/10 个文件，均在上列白名单内。**v0.17.0 移除后**：运行时 0 处（`test/identity.test.js` 从 8 项缩到 4 项，只测新名；`paths.js`/`profile.js` 不再识别旧目录/旧锁；`errors.js`/`sdk.js` 旧类名别名删除；`package.json` 旧 bin 删除；`.gitignore` 旧目录行删除）；仅历史文档与测试注释保留记载。
- **状态**：已定（v0.14.0）。兼容层已于 **v0.17.0 移除**（原定 0.15.0，因 0.15 三批缝合、0.16 登录态导入顺延）。

### D24 · 拟人层：过冲修正 + 非均匀步进

- **决策**：`planMove` 在 human 曲线、距离 ≥90px 时按概率（≥200px 约 45%）越过目标 0.8–6px，再用 3–5 个点修正回精确落点；步进间隔改为对数正态抖动（σ=0.28），并给约 30% 的路径加一次 1.8× 微停顿；`actions.js` 直接按 `intervalsMs` 发送，不再把整条轨迹拍平成均匀 16.7ms。过冲点被视口边界夹住；`overshoot:false` 与 `curve:"linear"` 保留旧行为。
- **理由**：均匀步进是机器特征——v0.15 前的痕迹报告 `dt` 离散度只有 **0.17**，p95 恰在 16.7ms 附近；人类是"先冲后修 + 速度不稳"，这两点都直接写在页面能看到的 `mousemove` 时间差里。做法取自 ghost-cursor（过冲/修正）与 WindMouse 一系的间隔抖动，但没有引入它们的依赖。
- **边界**：这是概率行为，不保证每次过冲；**真人基线仍未采集**，所以只能证明"更不均匀、更像修正"，不能证明"与人类不可区分"。鼠标端点精度不变（最后一点抖动仍归零）。
- **替代**：只加坐标抖动（否决：dt 仍均匀）；用模型生成轨迹（否决：不可复现、多一层依赖）。
- **验证**：v0.15 新增 3 个用例（间隔非均匀且总和等于时长、过冲后落点精确、`overshoot:false`/`linear` 不过冲且不出视口）；`trace-report` 实测 `dt` 离散度 **0.17 → 0.55**、p95 **21 → 35.1ms**、max **319.8 → 386ms**。
- **状态**：已定（v0.15.0）。

### D25 · `extract`：确定性抽取，不接模型

- **决策**：新增第三个读动词 `extract`（RPC `extract`、CLI `ipsenav extract`），支持 `fields`（选择器 / label）、`table`（行 × 列）、`links`、`text`；在隔离世界执行，输出有字节预算，超预算从尾部丢弃并标 `truncated`。不调用模型，也不解析模型输出。
- **理由**：Stagehand 的 `act`/`observe`/`extract` 三动词里，`extract` 是明确缺口——"从页面取结构化数据"和"看页面长什么样"是两件事；但把模型放进抽取会把失败点从内容判断挪到格式遵守（D20 的结论），所以只做确定性那半，理解页面仍走 `brief`/`ask`。
- **边界**：没有自然语言 → 选择器的推断，也不做视觉定位；`label` 按文本包含匹配，重复文本取第一个；表格不推断表头语义。读操作走隔离世界，不改页面状态。
- **替代**：LLM + JSON schema（否决：默认路径要零依赖、可复现、可断言）；把 `extract` 做成 `act` 的一步（否决：读操作不属于动作时间轴，且失败语义不同）。
- **验证**：`test/extract.test.js` 6 项（规格校验、label/选择器、800 按钮计数、表格/链接/文本、预算截断、scope 缺失报 `TARGET_GONE`）。
- **状态**：已定（v0.15.0）。

### D26 · 凭据库：与 profile 分开，DPAPI 加密

- **决策**：新增 `<state>/vault.json`（DPAPI `CurrentUser` 加密），RPC `vault.set/list/remove`、CLI `vault set/list/rm`；`fill({secret})` 在执行时解密并输入。CLI 只从 stdin 读明文（不进命令行参数）；`vault.list` 永不返回明文。
- **理由**：`profiles/` 是"用完即删、可清理、可打包"的目录（D21 的默认一次性），凭据混进去，一次 `profile rm`、一次 `cleanup` 或一次分享就把密码带走了。Notte 的 vault 思路是对的：身份数据（cookie）与凭据（口令）分开存，各自的生命周期不同。
- **边界**：仅 Windows（DPAPI 绑定当前用户，换账号/换机解不开）；不做审计、权限模型、跨机器同步；凭据 ≤8KB；RPC 的 `vault.set` 值走本地管道，会短暂出现在宿主内存，不要写进日志。
- **替代**：放进 `profiles/`（否决：生命周期冲突、清理会误删）；整库主密码加密（否决：等于再造一套密码管理，用户还得记住它）；Windows 凭据管理器（否决：需要 P/Invoke/cmdkey，收益与 DPAPI 文件相同，复杂度更高）。
- **验证**：`test/vault.test.js` 4 项（名字校验、往返且文件无明文、缺失报 `SECRET_MISSING`、`fill({secret})` 输入正确且 `act` 结果不含凭据）；CLI 冒烟通过。
- **状态**：已定（v0.15.0）。

### D27 · 登录态导入：浏览器扩展导出，写进我们自己的 profile

- **决策**：新增 `ipsenav login --profile <name> [--file <json>]`（省略 `--file` 从 stdin 读）、RPC `profile.importCookies`、`src/login-state.js`；配套 MV3 扩展 `extensions/login-export`（`cookies` + `downloads` + `<all_urls>`）把用户日常 Chrome 里已登录站点的 cookie 导出为 JSON。导入时短暂起一个 headless Chrome，用 CDP `Storage.setCookies` 写进持久 profile 后立即关闭；默认导入成功后删除源文件（`--keep-file` 保留）。
- **理由**：目标是"AI 不知道密码也能拿到已登录状态"。两条更直接的路线本机实测都不通：
  1. **复制 profile**：源 `Default/Network/Cookies` 327,680B、503 条 v20；复制到新目录后用同一个 `chrome.exe`（157.0.8103.80）启动，`Storage.getCookies` 返回 **0 条**，库文件一个字节都没被改；换 pinned CfT 二进制、换目录、用 junction（`mklink /J`）结果相同。
  2. **直接 attach**：Chrome 136+ 起，`--remote-debugging-port` / `--remote-debugging-pipe` 在默认 user-data-dir 上**被忽略**（官方博客明确）；对用户日常 Chrome 开不了调试端口。
  根因是 Chrome 127+ 的 App-Bound Encryption：cookie 是 v20，密钥在 `Local State` 的 `app_bound_encrypted_key`，绑定 Chrome 安装 + Windows 账户 + profile 身份。唯一还能拿到明文的，是页面所在的浏览器自己；`chrome.cookies` 就是那个出口。
- **边界**：只导 cookie，不导密码、不导 localStorage/IndexedDB（纯 JWT 站点仍可能要求登录）；扩展需用户手动装一次；导出 JSON/剪贴板是明文凭证，导入后默认删源文件，剪贴板需用户自理；`login` 会起一次 headless Chrome（本机 2–4s），同名 profile 被占用时报 `PROFILE_BUSY`；**不 attach 任何正在运行的浏览器**，因此不抢焦点、不改用户 profile。v0.17 起 session cookie 统一改成 30 天过期（否则关浏览器就丢，见 D28）。
- **替代**：直接 attach（否决：Chrome 136+ 封死默认 profile，而且共用用户浏览器会让 D13 的隔离桌面与"不干扰"承诺失效）；复制 profile（否决：App-Bound 解不开，已实测证伪）；让用户在我们的 profile 里手动登录一次（保留为兜底，D21；`login` 只是把它自动化）；改内核/PAK 绕过（否决：维护成本与可审计性）。
- **验证**：v0.16.0 新增 `test/login-state.test.js` 6 项——解析/去重/丢弃/上限、导入后页面收到 cookie 且跨重启保留、`--replace` 清旧、CLI 导入并删源文件、Chrome 157（pinned CfT）加载扩展并 `chrome.cookies` 导出 2 条再导入另一个 profile（2/2 verified）、扩展导出函数排序/字段；6 项合计 12.4s。
- **状态**：已定（v0.16.0）。

### D28 · 登录窗口：临时浏览器里手动登录，复制 cookie（第二种入口）

- **决策**：新增 `ipsenav login --profile <name> --browser`、RPC `login.begin` / `login.commit` / `login.cancel`（`src/login-browser.js`）：打开一个**我们自己的可见临时浏览器**（`profiles/temp/run-*`，关闭即删），用户在里面登录需要的网站；终端里按回车（RPC 里 `commit`）后用 CDP `Storage.getCookies` 读出 cookie，`Storage.setCookies` 写进目标持久 profile，然后关窗删目录。`--replace` 语义与扩展导入一致；扩展入口（D27）完全不变。
- **理由**：D27 要求用户装扩展、把 JSON 倒出来；对"只想登一次"的人成本偏高。而 App-Bound 之后唯一还能拿到明文的就是"浏览器自己"，那就由我们启动那个浏览器——它是我们的进程、我们的临时 profile，CDP 直接可读，不绕过任何加密。用户强调"复制登录态不是保存用户名密码"：密码只输入给网站，本模块不读取键值、不落盘；窗口关闭后临时 profile 整目录删除，不留历史/缓存/密码，等价于无痕。
- **边界**：仅 cookie（localStorage/IndexedDB 不复制）；窗口必须可见（会出现在用户桌面上，但只在显式 `--browser` / `login.begin` 时；默认会话仍是隔离桌面，不弹窗）；CLI 需要交互终端，非交互走 RPC；session cookie 导入时改成 30 天后过期；≤8000 条，超出截断并计数；目标 profile 被占用报 `PROFILE_BUSY`（CLI 可关掉占用后按回车重试）；不保证站点风控/二次验证；不做扩展商店上架。
- **替代**：让用户在持久 profile 里直接登录（否决：登录态与 profile 生命周期绑死，无法"只复制"，清理/分享时容易连带带走）；在 DSH GUI 里嵌入 webview（否决：第三方存储隔离，读不到 cookie，也过不了站点对 webview 的检查）；复用/attach 日常 Chrome（D27 已实测证伪）；改内核或 PAK 绕过（否决：维护成本与可审计性）。
- **验证**：v0.17.0 新增 `test/login-browser.test.js` 4 项——捕获→写入→目标会话可见、登录窗口关闭删临时目录；RPC `login.begin`→`login.commit` 全链路（pinned CfT）；无 cookie 时 `commit` 报错且窗口保留、`cancel` 清理；CLI `--browser` 在非交互终端明确拒绝。session cookie 持久化由第一条覆盖（HTTP `Set-Cookie` 无过期 → 导入后新会话仍能读到）。全量测试数见 [mvp.md](mvp.md)。**2026-12-01 真实站点实测**（www.42ans.com）：用户在窗口里登录后 `commit` 导入 2 条 cookie（`verified 2`、`sessionConverted 1`、1 个域名），随后新会话直接打开即为登录态（页面右上角用户菜单显示账号）；窗口关闭、临时 profile 删除。
- **状态**：已定（v0.17.0）。

### D29 · 有头模式关掉 Chrome for Testing 的"测试版"横幅

- **决策**：`HEADED_FLAGS` 增加 `--disable-infobars`（隔离桌面与 `visible` 都带；`--headless` 不带）。
- **理由**：CfT 启动时会在窗口顶部挂一条"Chrome 测试版 v… 仅适用于自动测试。若要常规浏览，请使用可自动更新的标准版 Chrome。"登录窗口是**给人用**的：这条横幅会让人以为工具在做可疑的事，也会让人怀疑"这是不是真浏览器"。
- **依据（2026-12-01 实测，CfT 157.0.8103.38）**：`PrintWindow` 截图对比——不带参数时横幅在窗口顶部；带 `--disable-infobars` 后横幅消失，页面区与标签栏不变。Chromium 自 2023-11 起重新支持该开关，专门用于关掉 CfT 横幅；对标准版 Chrome / Edge 无效，无副作用。
- **未采用**：`--test-type`（也能隐藏横幅，但会顺带关掉"不受支持的开关"警告与部分测试专用检查，副作用更大）；登录窗口改用系统 Chrome（否决：CfT 版本钉死、行为可复现，系统 Chrome 会自动更新，cookie 写入路径随版本漂移；`login.begin` 仍保留 `chromePath` 参数，真要换可在 RPC 层显式指定）。
- **坑**：改完 `src/chrome.js` 后，**已经在跑的 `ipsenav serve` 子进程仍用旧模块**（命令行里没有新参数），必须卸载重装插件（或重启 DSH）才会生效。第一次验证"开关无效"就是这个原因，不是开关失效——先看进程命令行里有没有这个参数，再判断。
- **验证**：`test/chrome-args.test.js` 增加用例（`isolated` / `visible` 带、`headless` 不带）；带参数直接启动的 CfT 窗口经截图确认横幅消失；插件新会话的 Chrome 命令行已确认带该参数（为不打扰用户，没有再弹一次登录窗口截图）。
- **状态**：已定（v0.17.0 之后，2026-12-01）。

### D30 · 登录窗口跑在无痕（OTR）上下文里

- **决策**：登录窗口不再用普通 `Target.createTarget`，而是先 `Target.createBrowserContext` 拿一个 OTR 上下文，再在其中建页面（`Session.open({incognito:true})`，`src/session.js`）；`captureLoginCookies` 用 `Storage.getCookies({browserContextId})` 读该上下文；关闭时先 `Target.disposeBrowserContext` 再关浏览器，临时 profile 目录照旧整目录删除。
- **理由**：用户要求"给用户转移登录态的那个浏览器用无痕且关闭即清理"。cookie 就是登录凭证，即使临时目录最终会删，运行期间也不该有落盘窗口。
- **为什么不是 `--incognito` 开关（2026-12-01 实测）**：把 `--incognito` 加进启动参数后，真实命令行里确实有（`Get-CimInstance` 核对过），但 `Session` 自己 `Target.createTarget` 出来的页面总落在**默认（持久）上下文**。用 `node:sqlite` 读关闭后的 `Default/Network/Cookies`：带 `--incognito` 仍有 1 行，与无痕预期相反；换成 CDP 上下文后同一测法为 0 行（对照组：普通会话确实写 1 行）。`--incognito` 只影响 Chrome 自己开的初始窗口，管不到我们新建的 target，所以没有采用。
- **边界**：OTR 上下文内的 cookie / 缓存 / 历史只在内存，浏览器退出后必消失，`disposeBrowserContext` 只是让它更早消失；localStorage/IndexedDB 同样只在内存，但本模块本来就只复制 cookie（D28）。
- **未采用**：`--incognito` 开关（见上，对新建 target 无效）；"普通 profile + 关闭即删"（否决：运行期间 cookie 仍在盘上）。
- **验证**：`test/login-browser.test.js` 新增用例——无痕窗口里读得到 2 条 cookie、`browserContextId` 非空、关闭后目录删除且 id 清空；同一 profile 用无痕写入**持久** cookie 后重开普通会话读不到（对照组：普通会话写入后重开读得到）。全量测试见 [mvp.md](mvp.md)。
- **状态**：已定（v0.17.0 之后，2026-12-01）。

### D31 · 登录窗口嵌进 DSH Web UI：帧 + 输入转发

- **决策**：登录窗口默认不再弹 OS 窗口。`Session` 用**隔离桌面**（不可见、有头、真实渲染）跑无痕页面（D30 的 OTR 上下文）；`src/login-viewer.js` 提供 `login.view`（`Page.captureScreenshot` 读一帧）与 `login.input`（鼠标/控制键/文本经 `Input.dispatchMouseEvent` / `dispatchKeyEvent` / `insertText` 转发）、`login.navigate`（地址栏，只允许 http(s)）。插件 Host 半边起一个**只监听 127.0.0.1** 的小 HTTP 服务（默认端口 18321，`IPSENAV_VIEWER_PORT` 可改，`IPSENAV_VIEWER_ORIGIN` 限定调用方 origin），把帧和输入接起来；Client 半边（`client.js`）在 `shell.overlay` 里轮询 `/active`，有待登录窗口时浮一个 iframe 面板。CLI 的 `login --browser` 仍走可见窗口，行为不变。
- **理由**：用户要求"把给用户转移登录态的浏览器内嵌到 DSH Web UI"。DSH 本身是 Web 应用，用户已经在这里工作；把登录页面的帧送进 DSH、把页面里的输入转发回去，是唯一既能保留"我们自己的浏览器、自己的 cookie"、又不弹窗的形态。
- **为什么不用 `@deepseek-ai/dsh-client-ui-sidebar-browser` 的 iframe**：它是把 URL 交给**用户自己的浏览器**加载（Web 用 iframe，Desktop 用 `<webview>`）。cookie 会落在用户的浏览器里，我们读不到；用它做"登录态复制"是南辕北辙。但它证明了"sidebar 里放浏览器页面"这件事本身可行，也提供了 tab API 参考（`ctx.sidebarRight.openTab('browser', {params:{url}})`）。
- **为什么不用 headless**：headless 也能喂帧，但页面拿到的是无头环境（UA 含 HeadlessChrome、`screen`/窗口特征不同），登录站点可能因此拒绝或走不同的风控分支；隔离桌面是真实有头环境，帧与真实窗口一致，且用户看不到。headless 仍保留给自动化测试。
- **实测（2026-12-02，系统 Chrome 158.0.8127.37；pinned 运行时已删，走兜底）**：`login.begin` 返回 `mode: "isolated"`、`incognito: true`、`surface: "embedded"`、`viewerUrl: http://127.0.0.1:18321/view?token=…`、`desktop: ipsenav-…`；`/view` 8237 字节 HTML（含 canvas）；`/frame` 返回 JPEG（base64 42788 字节，视口 1100×780，标题正确）；`/input` 转发文本返回 `{applied:1}`；无 token 访问 `/frame` 得 403；`/cancel` 后 `/active` 立即 `{active:false}`。
- **信任边界（必须说清）**：走面板时，密码按键会经过 DSH Host 进程内存（帧编码、输入转发都在这里），而真实 OS 窗口里密码只进 Chrome。输入不落盘、不打印、不进日志；viewer 只绑回环、每次登录一个随机 token、跨域只允许配置的 DSH origin（默认 `http://127.0.0.1:2026`）。是否用这条通道由用户决定——CLI 可见窗口仍是完全等价的替代。
- **边界**：帧是 ~5–8fps 的 JPEG 快照轮询，不是视频流；动画/滚动会疏；文本用 `insertText`，控制键用真实按键，**IME 组字不支持**（中文建议粘贴或先在地址栏导航）；HTTPS 部署的 DSH 页面会把 http 的 viewer 当混合内容拦截，这种情况下退回可见窗口。
- **未采用**：把 viewer 页面挂到 DSH 的 `ctx.webServer` 路由（能省一个端口，但要多处理整站鉴权与 SPA fallback 的边界；本机回环 + token 已足够，且失败时不影响主应用）；纯 WebSocket 推帧（要多写握手与背压，5fps 的轮询已够登录）。
- **验证**：`test/login-viewer.test.js`（鼠标/按键映射单测 + RPC 全链路：读帧 → 点输入框 → 转发文本 → 页面 title 反映输入 → 导航 → 非法 URL/空 events 拒绝 → 取消）；HTTP 端点见上面的实测记录；面板渲染需要用户刷新 DSH 页面后肉眼确认（Client 半边是 iframe，不进入模型会话）。
- **状态**：已撤回（见 D32）。

### D32 · 撤回内嵌登录视图：登录窗口回到可见 Chrome 窗口

- **决策**：删掉 D31 的内嵌链路——`src/login-viewer.js`、插件 `viewer.js` / `client.js`、`login.view` / `login.input` / `login.navigate` 三个 RPC、`IPSENAV_VIEWER_PORT` / `IPSENAV_VIEWER_ORIGIN`、`login-browser.js` 的 `isolated` 模式、`test/login-viewer.test.js` 与面板起始页。`login.begin` 只返回 `surface: "window"`，登录窗口就是 v0.17 的**可见**无痕窗口；插件回到纯 Host 半边（0.4.0，无 Client UI）。
- **理由一：目标值不上代价。** 实测取帧 `login.view` 单帧 mean 42.1ms（min 36.3 / max 50.1），其中约 38ms 是 `Page.captureScreenshot`，每帧 42,788 字符 base64；面板实际 5–8fps。换成 screencast 能把变化后首帧压到 14–22ms，但 IME 组字、坐标映射、焦点/剪贴板、背压、断开停泵、HTTPS 混合内容这些都要我们长期维护，换来的唯一收益是"登录不弹窗"。
- **理由二：登录态归属是硬约束。** 在 WebUI 里"原生渲染 HTML"（iframe）意味着页面在**用户自己的浏览器**里跑，登录态就落在那儿；而插件的两侧都读不到它：Client 半边的 JS 只能读自己 origin 的 `document.cookie`（跨域与 `HttpOnly` 一律不行），Host 半边只能读浏览器磁盘上的 cookie 库，而 Chrome 的 App-Bound Encryption（v20）已实测挡住（本机 503 条 → 0 条可读），浏览器运行时还会锁定 profile。要"原生渲染 + 我们拿到 cookie"，只剩浏览器扩展（用户装一次）或本地改写代理。
- **理由三：站点会拒绝被嵌入。** 实测一个真实站点直接回 `x-frame-options: DENY`，CSP 里 `frame-src 'self'`；这类站点在任何非改写代理下都无法进 iframe。而通用工具不能按站点写改写规则：改写代理要处理绝对 URL、CSP nonce、`Secure` cookie、重定向、XHR/WebSocket，还要把密码与会话全流量收进我们进程，比像素流更脆。
- **为什么不装现成插件**（`dsh-sidebar-cdp-browser` / `@linxin666/dsh-client-ui-browser-view`）：它们确实做到了"侧栏里的浏览器"，但本质都是 CDP screencast 像素流（后者还是只读视图），解决不了上面第 2、3 条；引入 peer 依赖与新的本机端口，只为"登录不弹窗"，不划算。
- **代价与边界**：登录时会出现一个窗口，占用户桌面；这是"用户明确要求登录"时才发生的动作，且窗口是无痕、关闭即删。其余所有会话仍在隔离桌面，不打扰用户。
- **验证**：全量测试通过（原 `login-viewer` 2 项随之删除）；`login.begin` 返回 `surface:"window"`；可见窗口里登录 → `commit` 复制 cookie 的链路未改动（v0.17 已测）。
- **状态**：已定（2026-12-02，插件 0.4.0）。

### D33 · 截图与录屏：截图落盘；录屏用 WebCodecs 编码 + 自写 WebM 封装

- **决策**：新增两个能力（v0.19，插件 0.5.0）。截图：`screenshot` 增加 `selector` / `clip` / `scale` / `jpeg`，`fullPage` 改为按 `Page.getLayoutMetrics` 的文档尺寸裁（原来是 `captureBeyondViewport` 不带 clip）；尺寸由图片头解析（`src/image.js`）。录屏：`record.start/stop/status`，帧源是 CDP screencast，编码用 Chrome 的 **WebCodecs `VideoEncoder`（VP8，`prefer-software` + `realtime`）**，跑在同一个浏览器里一个**移出屏幕的后台窗口**中；编码块经 `Runtime.addBinding` 实时推回 Node，stop 时由 `src/webm.js` 自己封 WebM（带 `Duration` 与 `Cues`）。
- **为什么不用 MediaRecorder（实测，系统 Chrome 158.0.8127.37）**：它产出的 WebM 是流式的——Chrome 读出来 `duration = Infinity`、没有 `loadedmetadata`（`video.duration` 是 `null`/`∞`）、`seekable` 为空，播放器显示不出时长、拖不动进度。而且**后台标签里的 MediaRecorder 一个字节都不出**（2.2s 里 `ondataavailable` 0 次），只能靠"再开一个可见窗口"喂。
- **为什么不用后台标签 + WebCodecs（实测）**：后台标签里 `VideoEncoder` 不报错、`encodeQueueSize` 一直涨，但**不出块**（30 帧推完 `chunks = 0`），直到 `flush()` 才一次性吐出来；对实时录屏等于不可用。
- **为什么是"离屏的后台窗口"**：`Target.createTarget({newWindow:true, background:true})` 的窗口 `visibilityState` 是 `visible`、编码器实时出块（推 10fps，队列始终 0）；再把它挪到屏幕外（`Browser.setWindowBounds({left:-2400,top:-2400})`），编码照跑，但不挡页面、不进操作者视线。窗口用 `background:true` 创建，不抢被录页面的焦点；随后对主页面 `Page.bringToFront` 把焦点还回去，编码不受影响。
- **为什么要预热**：Chrome 里**第一个** `VideoEncoder`（默认配置）要 ~4.6s 才吐出第一块——`flush()` 一次才把它踢起来（预热）。改成 `hardwareAcceleration: "prefer-software"` 后首次 `flush` 只要 14ms（`latencyMode:"realtime"` 单独用是 946ms，两个一起 16ms），所以固定用软件编码 + 实时延迟模式，预热缩到 ~63–74ms。
- **为什么自己封 WebM**：WebCodecs 只给裸 VP8 帧，容器得自己写。`src/webm.js` 约 200 行：EBML header → Segment{Info(TimecodeScale/Duration), Tracks(V_VP8/PixelWidth/PixelHeight), Cluster*(按关键帧分簇), Cues}。Chrome 解码验证：时长 2.525s、1280×800、`seekable` 1 段、拖动到 1.2s 能拿到不同的一帧。
- **实测**：headless 1100×780、10fps 录 2.5s → 22–23 帧、约 37–39KB、`dropped` 60+（screencast 实际 30+ fps，按 fps 上限丢掉多余的）、预热 63–74ms；录制 1.6s 的用例从 `start` 到 `stop` 端到端约 1.8s。编码块平均 ~1–2KB、关键帧 ~10–14KB（每 2s 一个）。
- **边界**：帧源是页面重绘（页面静止时录出来就是静止画面）；录屏窗口不出现在 `state.tabs` / `tab.list` 里；`maxMs` 到点自动停、数据留在会话里等 `stop` 落盘；`visible` 模式下录屏期间会短暂多一个离屏窗口（在操作者桌面上不可见，但任务栏可能有一项）；不录声音；`file://` 的 recorder 页是本机 fixture，不联网。
- **未采用**：MediaRecorder（没时长、后台不出数据）；后台标签 + WebCodecs（不出块）；页面内注入编码器（污染被录页面的主世界、导航即失效，与 `docs/08-fingerprint.md` 的保真目标冲突）；MJPEG AVI（零依赖、但浏览器放不了、体积大）；ffmpeg（外部二进制依赖，违背零依赖）；APNG（浏览器能放但没有音轨/进度条，仍不是视频）。
- **验证**：`test/media.test.js` 7 项——视口/整页/元素/裁剪截图与尺寸自洽、未知选择器 `TARGET_NOT_FOUND`、坏 clip `INVALID_ARGUMENT`、录一段后 Chrome 自己解码并拖动两个时间点比对画面、非录制状态 `stop` 与重复 `start` 报错；全量测试数见 [mvp.md](mvp.md)。
- **状态**：已定（2026-12-02，插件 0.5.0）。

### D34 · 把"装扩展"开放成插件工具（会话级、运行时加载）

- **决策**：插件 0.6.0 新增 `ipsenav_extension`（`list` / `install` / `remove`），底层复用 v0.9 的 `extensions.list/install/remove` RPC，核心代码不动。来源：解压目录 / `.zip` / `.crx` / 32 位 Chrome Web Store ID；`http(s)` URL 需显式 `allowUntrusted:true`。
- **会话策略**：默认会话仍然不装扩展（`--disable-extensions`）。第一次 `install` 时把当前会话关掉、用 `extensionRuntime:true` 重开（`--enable-unsafe-extension-debugging`），并记住装过的来源；之后安装/卸载不再重开。会话重开（`ipsenav_session close` 后再调用、或换 profile）时自动重装记住的来源——运行时装的扩展不跨浏览器进程；插件进程重启后清单不保留，需要重新安装。
- **为什么必须走运行时**：系统 Chrome 137+ 移除了 `--load-extension`（pinned CfT 仍支持，但本机已删缓存、实际用的是系统 Chrome 158）；`Extensions.loadUnpacked` 在 Chrome 158 + `--enable-unsafe-extension-debugging` 下实测可用。
- **实测（2026-12-02，Chrome 158.0.8127.37，isolated desktop）**：`install` 7ms 并返回 id `ohemppiafjhhfglnjfnfdelpcggifdha`；本地页 content script 生效（`waitFor` 表达式 968ms 通过）；`list` 读到 `state:ENABLED` / `location:UNPACKED`；`uninstall` 后 0 条；`.zip` 来源装/卸正常；缺 `spec`、坏路径都回 `INVALID_ARGUMENT`，未知 id 回 Chrome 原文 `Uninstall failed. Reason: could not find extension.`（包成 `INTERNAL`）；第一次安装返回 `sessionReopened:true`，第二次安装不再重开；`session close` 后 `list` 自动重装，id 相同。
- **理由**：用户明确要求"LLM 能给虚拟浏览器装扩展"；工具名/描述显式，模型能直接调用；不碰用户日常 Chrome（往那里装仍然只能手动加载一次）。
- **安全**：扩展是任意代码，来源是否可信由调用方负责（与 D17 一致，不做签名校验）；默认只允许本地来源，URL 需显式 `allowUntrusted`；只装进当前会话的浏览器。
- **边界**：第一次安装会重开会话（页面丢失，profile/cookie 保留）；已打开页面需 reload 才有 content script；Web Store ID 依赖网络（本机到 `clients2.google.com` 可能超时）；插件重启后需重新安装。
- **状态**：已定（2026-12-02，插件 0.6.0；核心版本不变）。

---

### D35 · 扩展 UI 的操作面：页面级全可驱动，浏览器级只到工具栏弹窗

- **决策**：核心 0.20.0 允许 `chrome-extension://` 作为 `navigate` / `tab.open` 的目标——之前只允许 `http(s)`/`file`/`data`/`about`，扩展页被挡在 `INVALID_ARGUMENT`，模型根本无法打开扩展 UI。`extensions.install` / `list` 返回 `pages`（`popup` / `options` / `sidePanel`，从 manifest 读）。活动标签被外部关掉时（例如扩展工具栏弹窗失焦自动关闭）自动切到另一个还活着的标签并报 `TARGET_GONE`，不再让会话卡在失效 target 上。插件 0.7.0 给 `ipsenav_extension` 增加 `popup`：先在扩展页上下文里调用 `chrome.action.openPopup()`，再找到新弹窗 target 并切过去；`ipsenav_act` 描述补上 `tab.list/open/switch/close` 与 `eval` 步骤（这些步骤本来就支持，只是模型看不到）。
- **实测矩阵（2026-12-02，Chrome 158.0.8127.37，isolated desktop；fixture 扩展含 content script、open shadow root、popup、options、service worker、contextMenus、commands）**：
  - content script 注入的按钮：`observe` 看到、`click` 生效（目标盒 46.7×15），`waitFor` 564ms 通过；
  - open shadow root 里的按钮：`observe` 看到 `Shadow button`、`click` 生效，`waitFor` 989ms 通过；
  - 扩展页当标签页打开：`tab.open chrome-extension://<id>/popup.html` 成功，`chrome.runtime.id` 读得到，`observe` / `click` / `eval` 全通（扩展页 CSP 禁 inline script，fixture 用外部 `popup.js`；这不是工具限制）；
  - **真正的工具栏弹窗**：从扩展页 `eval chrome.action.openPopup()` 返回 `opened`（42ms，无需用户手势），弹窗作为独立 page target 出现在 `tab.list`（viewport **244×114**）；`tab.switch` 过去后 `observe` 看到按钮、`click` 生效（`waitFor` 584–1066ms）、`screenshot` 抓到 **244×132 PNG / 2198B**；弹窗失焦（切走标签、或它自己 `window.close()`）即关，target 从 `tab.list` 消失；
  - 键盘命令（`chrome.commands`）：`act` 的按键步骤不带 modifiers，且 CDP 注入的事件到不了浏览器级快捷键——触发不了（未实现）；
  - 原生右键菜单（`contextMenus`）：浏览器 UI，CDP 页面域点不到菜单项（未实现）；
  - side panel：未验证；`sidepanel.html` 可以当标签页打开，但 `chrome.sidePanel.open()` 需要用户手势。
- **为什么不做浏览器外壳自动化**：同 R2；工具栏图标本身没有 CDP 点击接口，但扩展自带的 "打开弹窗" 语义（`chrome.action.openPopup`）覆盖同一个入口。
- **兜底**：`popup` 找不到 target 或 `openPopup` 报错（更老的 Chrome 可能要求用户手势）时，回退 `tab.open chrome-extension://<id>/popup.html`；弹窗关闭后下一次 `observe` / `act` 报 `TARGET_GONE` 并自动切到另一个标签，需要时再调 `popup`。
- **踩到的坑**：弹窗关闭的瞬间恢复出来的标签，AX 树可能返回空快照（`observe` 0 个节点、`outline` 只剩兜底文本）——原因是 `Page.bringToFront` 在弹窗窗口仍持有焦点时被无视。恢复流程里加 80ms 等待 + 二次 `Page.bringToFront` 后，弹窗自关 → 下一次 `observe` 直接拿到 4 个节点。
- **边界**：同一时刻只有一个工具栏弹窗；每次 `openPopup` 新 target id，旧 id 失效；弹窗与页面操作串行（同一会话）；扩展页导航后 content script 仍需 reload；`pages` 只读 manifest 声明，扩展自己动态打开的页面不在其中。
- **验证**：`test/extensions.test.js` 的运行时安装用例新增 `pages.popup` 断言、导航到 popup 页读 `chrome.runtime.id` 并点按钮；全量测试数见 [mvp.md](mvp.md)。
- **状态**：已定（2026-12-02，核心 0.20.0 / 插件 0.7.0）。

---

### D36 · 给 LLM 的使用手册：按需 skill + 检索优先的观察 + 结果内提示

- **决策**：插件 0.8.0 随包带一个 skill **`ipsenav-browser`**（`plugins/dsh-plugin-ipsenav-browser/skills/ipsenav-browser/SKILL.md`），插件启动时用 `ctx.skills.register(...)` 注册；工具描述只保留路由信息并指向它。手册把默认工作流写成"先 `focus` 找、`compact` 拿 ref、`act` 按 ref 操作、`extract` 读数据；`eval` 只读数据，不用来点击/填表"，并列出错误→下一步、扩展/登录边界。核心 0.21.0 同步补三件事：`observe` 支持 `maxChars`（≥500，按字符裁节点并标 `truncated`）；文本定位优先可交互控件（按钮/链接/输入框，或它们内部的文本），没有控件才退回最小元素；`click` / `fill` 结果带 `hint`，覆盖"文本点到非交互元素""点击点被遮挡""文本/角色/选择器多匹配"。
- **理由**：2026-12-02 测试 LLM 的反馈是——它绕开 `ipsenav_act` 的点击，直接 `eval` DOM，因为"按文本点会匹配上百个节点、点了没反应（同名标题/包裹层）"，且"有些控件是隐藏的 `<input>`，工具捕捉不到"。但正确做法是 `observe` 拿 ref 按 ref 点，CDP 只用来读 localStorage 这类工具不提供的数据。问题不在能力，在**引导**：工具描述把 text/selector/ref 并列，没有告诉模型哪条最省、失败时下一步是什么。手册按需加载（DSH 目录可见，模型判断是浏览器任务才读），比把整本手册塞进每次请求便宜；结果内 `hint` 则保证模型即使没读手册，第一次点空后也能拿到可执行的下一步。
- **实测（2026-12-02，Chrome 158.0.8127.37，headless/隔离桌面）**：
  - 观察体积（fixture）：`form.html` compact **651B** / outline **2273B**（3.5×）；`long.html` compact **756B** / outline **5558B**（7.4×）；`dense.html` compact 3077B / semantic 17587B；
  - `focus:"登录|提交"` 在表单页只回 **4 条**命中，且不传 `level` 自动走 focus；
  - 文本定位：同文标题 + 按钮各一个的页面上，修复前点到 `<span>`（`matches:3`，按钮无反应）；修复后选中按钮（`box:[63.6,29,42.7,25]`，按钮 `clicked=1`），结果带"按文本匹配到 3 个元素…改用 ref"的 hint；只有非交互 `<p>` 时 hint 明确说"命中的不是可交互控件"；
  - `maxChars:1500` 把 dense 页 focus 输出从 20 节点压到 **6 节点 / 1372 字符**，标 `truncated`、`omitted:794`。
- **边界**：skill 正文在插件注册时读入，改 `SKILL.md` 后要重载插件（或重启 DSH）才生效；`focus` 仍是"检索语法"（正则/字面量/角色/区域/ref/组合），没有 CSS selector 字段，自定义脚本只能走 `act {op:"eval",world:"isolated"}` 且只读；文本定位仍是启发式，`hint` 是提示不是保证；`maxChars` 只裁 `page.nodes`，不裁 `sections`/OCR/brief。
- **验证**：全量测试见 [mvp.md](mvp.md)（新增文本定位 2 项、`maxChars` 1 项）；skill 在 DSH 目录可见、`skill` 工具可加载。
- **状态**：已定（2026-12-02，核心 0.21.0 / 插件 0.8.0）。

### D37 · 插件设置页、GPL 许可与 42ANS 品牌

- **决策**：插件 0.9.0 增加一个 **Client 设置页**，注册在 DSH Plugins 页的 `plugins.row.config`（键 `dsh-plugin-ipsenav-browser#ipsenav-browser`），行页面负责标题/图标/面包屑，页面只画表单。暴露五个字段：`repo`（Ipsenav 仓库绝对路径）、`profile`（默认 Profile）、`mediaDir`（截图/录屏目录）、`actTimeoutSeconds`（10–600，默认 180）、`openOnStart`（默认关闭）。Host 用 `@deepseek-ai/schemastery` 声明 `Config`；设置值优先于环境变量，留空回落到 `IPSENAV_DSH_*` 与内置默认值。五个字段全部声明为 **volatile**：DSH 的 `settings.describe` 只把 volatile 字段投影进 `form.state`，普通字段根本不会出现在设置页；保存只更新运行中的配置引用并触发 `loader/volatile-update`，Host 不重挂插件。插件收到事件后重建运行时（关闭旧浏览器会话、重新注册工具）；`openOnStart` 开着就立即重开，否则下次调用按新配置打开。
- **理由**：用户要求"开一个设置页，允许用户配置地址和默认行为，并提供许可证与品牌 Logo"。DSH 的约定是插件自己的配置放在 Plugins 页而不是 Settings（`ui-plugin-manager` 的 `plugins.row.config`），这样不需要新增设置命名空间，也能复用 `form.state` / `form.mutate` 的保存与校验语义。字段选的是插件里真实存在的全局量：仓库路径、默认 profile、媒体目录、act 超时与预打开行为；没有把只读的浏览器状态或每次调用参数伪装成设置。初期把字段写成普通 Config，实测 `form` 恒为 `undefined`，才确认必须 volatile。
- **许可**：项目改为 **GPL-3.0-or-later**（GNU GPL v3，或由被许可人选择任何更高版本），根目录与插件目录各放一份 GPLv3 全文 `LICENSE`，`package.json` 写 `"license": "GPL-3.0-or-later"`，README 写标准"or later"声明。插件当时保持 `private: true`、未发布到 npm（该限制已在 D40 解除，许可不变）。
- **品牌**：42ANS WORKSHOP 的横向单行 Logo 放在设置页页脚（`logo-horizontal.svg` 的内联路径，跟随 `currentColor`），README 顶部用 180×21.74 的小尺寸横向版（`logo-horizontal-small.svg`）；不用位图、不引入外部 CDN。
- **实现**：`package.json` 增 `dsh.client`（`platform: "web"`、`immediately: true`、`inject: ["@deepseek-ai/dsh-client-ui-plugin-manager"]`）与 `./client` 导出；`client.js` 用 `window.__ModuleLoader__.load` 注册、`ctx.locale` 提供中英文字典；`index.js` 把 `REPO` / `DEFAULT_PROFILE` / 媒体目录 / act 超时改为运行时配置，并保留 `openOnStart` 的后台预热。样式只用 `--dsw-alias-*` 令牌，表单有标签、`aria-describedby`、错误文字与焦点回填。
- **边界**：volatile 字段保存不会重挂插件，但会让正在使用的浏览器会话关闭并在下次调用时重建（运行时要换 repo/profile）；页面离开会丢草稿；`openOnStart` 只影响保存/加载后的预热，不改变工具惰性打开的默认；GPL 的"or later"写在程序声明与 README，GPLv3 许可证正文本身保持逐字不改。
- **验证**：`Config.listConfigs` 返回该条目与五个字段；Client `plugins.row.config` 的 `dsh-plugin-ipsenav-browser#ipsenav-browser` 占用 active；禁用再启用插件后 `ipsenav_state` 能按 `work` profile 打开、`ipsenav_session close` 正常；新增 `test/dsh-plugin.test.js` 两项固定住"五字段 volatile"与"volatile 保存重建运行时、工具不重复、卸载后清空"；全量测试 **189 项**（187 过 + 2 跳过）。设置页表单的实际渲染仍需在已登录的 DSH 页面刷新后确认（本机浏览器会话没有 DSH 的认证 cookie，无法代替用户页面截图）。
- **状态**：已定（2026-12-05，插件 0.9.0；未发布）。

### D38 · `clip` 数组语法糖与插件详情页横向 Logo 居中

- **决策**：`ipsenav_screenshot` 的 `clip` 同时接受对象 `{x, y, width, height}` 与数组 `[x, y, width, height]`（文档坐标、CSS 像素），两种写法等价；数组在 `normalizeClip` 里归一化成对象，`scale` 仍从对象字段读。报错文案改为同时列出两种形式。
- **理由**：插件工具 schema 从 v0.19 起就把 `clip` 写成 `type: "array"`，模型按 schema 传数组，但 CLI 的 `normalizeClip` 只读 `clip.x` 等对象字段，于是合法调用被 `INVALID_ARGUMENT` 拒绝（用户截图里正是 `[0, 820, 420, 130]`）。这是 schema 与实现相反，不是模型犯错；`observe` 的 `region` 本来就用数组，接受数组也让工具族一致。
- **品牌**：插件详情页 README 顶部保留横向 Logo，但改为居中，不特意放大——视觉宽度约等于内容栏的 1/4（内容栏 950px 时约 240px 宽、29px 高），比正文大一点，接近原来的 180px 小 Logo。DSH 的 `DetailDocument` 以 `omitHtml:!0` 渲染，裸 HTML 会被省略，Markdown 图片也不能单独设居中；所以新增 `assets/brand/logo-horizontal-banner.svg`：1600×90 的透明画布，把横向 Logo 画在正中；图片按内容宽缩放时，Logo 自然居中。
- **实现**：`src/session.js` 的 `normalizeClip` 增加 `Array.isArray` 分支；`screenshot` 的 JSDoc、[03-contract.md](03-contract.md) 的 `clip` 行同步；`test/media.test.js` 增加数组写法用例；插件 README 首行换成 `logo-horizontal-banner.svg`，插件版本到 0.9.1。
- **边界**：数组只取前 4 个数，多余项忽略；数组里不能带 `scale`（要倍率仍传 `scale` 参数）；非法长度/非数字仍报 `INVALID_ARGUMENT`。Logo 横幅是 `<img>`，`currentColor` 在图片上下文里是黑色，深色主题下不可见（与既有横向 Logo 相同）；没有为此引入位图或外部 CDN。
- **验证**：`node --test test/media.test.js` 8 项全过（原对象 clip + 新数组 clip 尺寸与 `clip` 回报一致）；全量测试 **190 项**（188 过 + 2 跳过）。插件详情页的最终视觉仍需用户在已登录页面刷新后确认。
- **状态**：已定（2026-12-05，核心 0.21.2 / 插件 0.9.1；未发布）。

### D39 · 拆成 `ipsenav-browser-core` 与 `dsh-plugin-ipsenav-browser`

> 历史：这一条只拆了 npm 包，源码当时仍在 monorepo。2026-12-17 已由 D44 改为两个独立仓库。

- **决策**：仓库根目录是 **`ipsenav-browser-core`**（浏览器引擎、CLI、RPC、测试）；`plugins/dsh-plugin-ipsenav-browser/` 是 **`dsh-plugin-ipsenav-browser`**（DSH Host 适配层）。插件把 core 声明成自己的依赖，运行时按「设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 core → 同仓库的 core」解析（D40 起不再有硬编码的 `<repo>`）。
- **显示名**：DSH 列表与设置页读 `locale/zh.json` / `locale/en.json` 的 `meta.title`，分别为 **Ipsenav 浏览器** 与 **Ipsenav Browser**；包名、目录名和内部 `name = "ipsenav-browser"` 只做标识符。
- **理由**：浏览器实现和 DSH 适配的发布节奏不同；包名带 `dsh-plugin-` 前缀能让 DSH 插件一眼可辨，核心包名则明确它是浏览器引擎而不是整个产品。显示名与包名分开，避免短包名与品牌名互相绑架。
- **关键约束**：插件的 `package.json` 必须导出 `./locale/*.json` 并把它放进 `files`；缺这一行 DSH 不报错，只静默回退显示包名。`client.js` 的模块 id 和 `plugins.row.config` 键必须使用 `<package name>#<row id>`，即 `dsh-plugin-ipsenav-browser#ipsenav-browser`。
- **验证**：`require.resolve('dsh-plugin-ipsenav-browser/locale/zh.json')` 指向插件目录；Host `Config.listConfigs` 返回新包名；Client `plugins.row.config` 的 `dsh-plugin-ipsenav-browser#ipsenav-browser` 占用 active；全量 **191 项**（189 过 + 2 跳过）。
- **状态**：已定（2026-12-06，核心 0.22.0 / 插件 0.10.0）。分发方式见 D40。

### D40 · 分发到 GitHub + npm +（可选）DSH 插件索引

> 历史：当时的“两个包同仓、先 core 后插件”的发布方式已被 D44 的两仓发布取代。

- **决策**：源码放 GitHub（仓库根就是 core，插件在其子目录）；两个包分别发 npm ——先 `ipsenav-browser-core`，再 `dsh-plugin-ipsenav-browser`；可选做一个静态插件索引给 DSH 的「发现」标签页。插件去掉 `private`、补 `engines.dsh` 与 core 依赖，从"本机专用"改成"能装"。
- **理由**：`dsh plugin add` 认 npm、tarball、git 三种来源；npm 是唯一"装完即用、不需要构建授权"的路径。插件原先靠硬编码 `<repo>` 找核心，别人装上必然失败；把 core 声明成依赖并优先从 `node_modules` 解析，才可能被别人装成功。
- **顺序**：core 必须先发——插件的 `dependencies` 指向 `ipsenav-browser-core@^0.22.0`，反过来装会解析失败。
- **兼容边界**：当时 `engines.dsh` 写 `>=0.2.2-rc.5 <0.3.0`，按 DSH 文档的语义在安装和 profile 启动时检查。**2026-12-16 更新**：已在 DSH 0.3.0-rc.3 实测，范围改为 `^0.3.0-rc.3`（见 D42）；上文是 0.2.x 时的原始记录。
- **索引**：DSH 不内置任何索引源，也没有第三方提交入口。要做就是自己写 `index.json`（format 1）+ `icons/`，放静态主机（GitHub Pages 等），用户打开实验性「自定义插件索引」后填 URL。`publishTimestamp` 取 npm 发布时间（Unix 秒），`engines.dsh` 与包内保持一致。
- **不做**：不上架 Chrome Web Store（`extensions/login-export` 是可选辅助，加载解压目录即可）；不发 Docker 镜像、不做独立官网。
- **清理**：`out/` 是评审/构建脚手架，指纹证据迁到 `docs/evidence/fingerprint/`（不进 npm 包），其余删除；`.ipsenav/` 是运行期数据（含真实登录 Cookie），只清 `cleanup` 能清的部分，不入库、不发布。
- **状态**：已定（2026-12-06）。发布步骤见 [14-release.md](14-release.md)。

### D41 · 断言与诊断进动作层，不做测试框架

- **背景**：另一个 LLM 拿 Ipsenav 对照 Playwright e2e 时提了四条：没有断言层/CI 入口、init script 注不进、没有移动端视口仿真、文案定位都回 `matches:10~11`。
- **核对**：init script 本来就能注（`script.add`），页面 `console.error` 与未捕获异常本来就有（`state.console` / `state.errors`）；真正缺的是浏览器级日志（CDP `Log` 域：CSP 违规、被拦请求），以及"这些事实怎么变成判定"。`matches` 那一条是**报数口径**问题：它数的是"innerText 含这段字的元素数"，祖先容器也算，所以一个按钮也报 10——不是定位能力差。
- **决策**：`act` 增加 `assert`（条件不成立抛 `ASSERTION_FAILED`，带逐条 expected / actual）与 `devtools`（console / logs / network / clear）；插件增加 `ipsenav_devtools`。README / skill 只描述"能判定"，不宣称能替代 Playwright。
- **为什么不做测试框架**：断言是"页面应该是什么样"的声明，放在动作序列里就能同时服务 agent 与 CI（CLI 失败即非零退出）；再往上做 runner、用例树、报告，就是另一个产品，且与 R4（Playwright 不进热路径）冲突。
- **为什么不做 UA 预设**：移动端预设只给几何 + touch。换 UA 而不换 Client Hints 会造出比"不换"更假的指纹；需要时让调用方显式传 `userAgent`，并由它自己承担一致性。
- **文案定位的修正**：`matches` 改成去重后的不同目标数；多目标回 `candidates`（含可直接当 `selector` 的 `path`），不再用祖先容器的数量当"歧义提示"。
- **状态**：已定（2026-12-12，核心 0.23.0 / 插件 0.12.0）。

### D42 · 修复 `ipsenav_search`，适配 DSH 0.3

- **背景**：`ipsenav_search` 的 `auto` 经常从 Bing 一路回退到所有引擎，用户侧看到连续超时或空结果。
- **根因**：旧 URL 对查询做了 `encodeURIComponent`（空格是 `%20`）又给 Bing 加 `count`，会让 Bing 误解或改写多词查询；只有一次 `innerText` 读取，既可能早于新结果渲染，也会在 `content-visibility` 下读空；不可达引擎排在顺序里，会逐个吃满导航超时。旧的 `waitFor` 选择器还可能命中上一次导航留下的 DOM。
- **决定**：搜索逻辑拆到纯 ESM 的 `search.js`，每次运行时独立保存健康度。`auto` 只按 **bing → chinaso → brave → duckduckgo → ecosia → google** 尝试；URL 用 `URLSearchParams`，Bing 只带 `q`、不带 `count`；用 `textContent` 读结果，导航后每 200ms 读一次、最多等 3 秒；失败冷却 10 分钟，成功的引擎下次排第一；显式 `engine` 只试一个。全部失败时返回每个引擎的分类原因。工作脚本另补 `{{param:plus}}`，直接拼 Bing URL 时把空格编码成 `+`。
- **DSH 兼容**：插件 `engines.dsh` 从 `>=0.2.2-rc.5 <0.3.0` 改为 `^0.3.0-rc.3`。在 DSH 0.3.0-rc.3 实测：13 个工具、随包 skill、设置槽与 volatile 重建均正常；DSH 的兼容检查包含预发布版本，旧范围会接受 rc.3，但会拒绝 0.3.0 正式版，因此不能继续沿用。
- **验证**：修复后原截图里的中文壁纸查询经 `auto → bing` 返回 9 条相关结果，后续查询约 0.8 秒；显式 `chinaso` 也返回 3 条新闻结果。本次网络里 `brave`、`duckduckgo` 超时，`google` 连接被重置，`ecosia` 重定向到 Bing 首页；Brave 与 Ecosia 的解析器按公开页面结构编写，未取得真实结果页，尚未端到端验证。单元测试新增 `test/search.test.js` 9 项；全量 225 项（首轮 212 过 / 8 项浏览器启动超时、录屏帧数与 OCR 可用性失败 / 5 跳过）。失败文件串行重跑后原失败用例都通过；串行重跑里另有一条 `PROFILE_BUSY` 用例失败，`test/recovery.test.js` 单跑 9/9 通过。
- **状态**：已实现（2026-12-16，插件 0.13.0，未发布；核心 0.23.0 未改）。

### D43 · 搜索 / 抓取在浏览器自动恢复后重试一次

- **现象**：2026-12-17 一次 `ipsenav_search`（显式 `engine:"bing"`）返回 `SEARCH_UNAVAILABLE`，括号里只有 `bing：打不开：导航失败`，没有“无结果”或解析失败的信息。
- **根因**：同一秒内 `session.recovered` 的 `lastAt` 已更新（`reason: cdp-closed`），浏览器在步骤执行前断开并被 core 自动恢复。`Session.act` 此时返回 `executed:0`、`steps:[]`、顶层 `SESSION_LOST + recovered:true`；`search.js` 只读 `steps[]` 里的错误，于是丢弃真实原因、兜底成“导航失败”，而且没有利用“这一步未执行”的安全重试条件。这不是 Bing 或网络错误。
- **复现**：只结束 work profile 的那个 Chrome 主进程，下一次 `ipsenav_search` 立即复现同样的“导航失败”；`ipsenav_state` 同时显示恢复次数增加。修复后同样操作返回 5 条结果，带 `recovered:true` 与 `attempts[0].recovered:true`。`ipsenav_webfetch` 的导航前恢复也实测返回 example.com 的标题与 `recovered:true`。
- **决定**：新增 `act-result.js`，区分“步骤内失败”和“步骤前恢复”；只有 `ok:false && executed:0 && steps 为空 && SESSION_LOST && recovered:true` 才视为可安全重试。`ipsenav_search` 在导航或结果求值阶段遇到它时，整段只读搜索重发一次（恢复回来的是旧页，求值阶段中断也要重新导航），成功时结果与 attempt 都标 `recovered:true`；连续第二次中断则停止，保留 core 的“步骤未执行且已重启”原因。`ipsenav_webfetch` 的只读导航做同样的一次重试。两者共用 `actFailureMessage`，不再把顶层错误吞成“导航失败”；搜索聚合文案也改为“没有拿到搜索结果”，显式单引擎时不再误说“所有引擎”。一般 `ipsenav_act` 仍不自动重放，带副作用的步骤不能套用。
- **边界**：能确认的是 CDP 断开并触发自动恢复；浏览器为什么断开，core 只记了 `cdp-closed`，当时 Windows Application / System 日志没有对应应用错误事件，profile 也未见到新的崩溃转储，不能声称已经定位到 Chrome 的具体崩溃原因。这里修掉的是错误被误报的机会与可安全恢复的只读搜索；并非阻止浏览器崩溃。新增 6 个单测（搜索与结果分类共 15 个）。
- **验证**：`node --test` 共 231 项：222 通过 / 4 失败 / 5 跳过。失败是录屏帧数、Windows OCR 此时不可用、恢复测试等待 CDP 断开超时、轨迹时序 p95 超阈值；四个失败文件按 `--test-concurrency=1` 串行重跑 39/39 通过，搜索与结果分类聚焦 15/15 通过。未在修正后再跑第二轮全量。
- **状态**：已实现（2026-12-17，插件 0.13.0 仍未发布；核心 0.23.0 未改）。

### D44 · 拆成两个独立仓库

- **背景**：仓库根是 `ipsenav-browser-core`，按设计不声明 `dsh.bundle`；DSH 插件在 `plugins/dsh-plugin-ipsenav-browser/`，有 `dsh.bundle.patch`。多个外部索引按仓库根读取 `package.json`，于是把 core 当成 DSH 插件，页面出现“没有声明 `dsh.bundle` / 不是可安装插件”的结论，并把 core 的 npm 包和插件能力混用。只改索引无法消除这种结构歧义。
- **决定**：本仓库只保留并发布 `ipsenav-browser-core`；`42ans/dsh-plugin-ipsenav-browser` 是新插件仓库，插件位于其根目录，同时承载 Host 插件、Client 设置页、随包 skill、插件测试与 CI、`market/index.json` 与图标。`plugins/dsh-plugin-ipsenav-browser/`、`market/`、`test/dsh-plugin.test.js` 从本仓库删除。
- **历史**：插件历史从原提交中只取插件树重写（兼容早期的 `dsh/` 与后来的 `plugins/dsh-plugin-ipsenav-browser/` 两个路径），保留提交说明、作者与日期。旧的合并式提交、旧 tag、旧 Release 留在本仓库作为历史，不改写；插件仓库将使用自己的 tag。插件包的 `repository` / `bugs` 与索引的 `repository` 指向插件仓库，去掉 `directory`。
- **运行时**：插件不再有“同仓库的 core”回退；核心目录只按「设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 `ipsenav-browser-core`」解析。插件源码安装必须先 `npm ci`，目录 `link:` 安装不会替它装依赖。
- **验证边界**：插件仓库的 32 项测试全部通过，覆盖独立 manifest / 索引、与锁文件对齐的依赖版本、五个 volatile 设置字段、volatile 保存重建，以及从核心迁走的搜索、工作脚本与 `act-result` 用例；CI 跑 `npm ci`、`npm test`、`npm pack --dry-run`。核心仓库全量 **199 项**：首轮 191 过 / 3 失败 / 5 跳过；三个失败文件（OCR、恢复超时、轨迹时序 p95）按串行重跑 **31/31** 通过。核心仓库的全量测试不再包含插件用例。此次拆分不改 core 行为、不发 npm、不建 Release。
- **状态**：已定并完成本地拆分（2026-12-17）；GitHub 建仓、推送与 npm 发布留待周末统一进行。当前提交号、验证结果与本机待办见 [15-repository-split.md](15-repository-split.md)。

---

## 已否决

### R1 · AT-SPI / D-Bus 读浏览器 UI

- **否决理由**：为读布局去接另一套进程的可访问性总线，引入 D-Bus 依赖、焦点管理、跨进程坐标换算；内核自己就有 `DOMSnapshot`。且 Chrome 版本间命名不稳定。
- **当时的问题**：把"读布局"做成了"跨进程 UI 自动化"。
- **状态**：已否决，不再考虑。

### R2 · Chrome 产品外壳

- **否决理由**：地址栏、标签栏、下载条对"AI 操作网页"没有价值；它们的引入会拖来 AT-SPI、X11 窗口管理、原生对话框处理。
- **状态**：已否决。

### R3 · 纯 headless

- **否决理由**：没有 X11 输入栈，事件只能合成；环境痕迹（窗口尺寸、`screen`、焦点、`visibilityState`、GPU、字体）大面积缺失；无法支撑"人头"。
- **例外**：批量抓取、CI 测试等非"像人"场景仍可用 headless（`--headless` 仍保留），但不是本项目主路径。
- **状态**：已否决（作为主路径）；v0.7 起主路径由 D13「隔离桌面」承接。

### R4 · Playwright 热路径

- **否决理由**：每次动作一次往返，不适合"一条时间轴批量执行"；抽象层会遮蔽 CDP 的批量能力。
- **例外**：开发期参考实现、非热路径的辅助脚本。
- **状态**：已否决（热路径）。

### R5 · browser-use 类自主 agent

- **否决理由**：不确定性高、调试难、token 消耗大、失败不可复现；不适合作为"便捷操作"的产品能力。
- **例外**：可作为 Ipsenav 之上的应用层实验。
- **状态**：已否决（作为核心）。

### R6 · Windows `SendInput` 全局输入

- **否决理由**：全局输入抢焦点、不可并行、无法按窗口定向；Windows 没有 Xvfb 等价物。
- **替代**：WSL2 里跑 Linux 那套，或每会话一 VM/容器。
- **状态**：已否决（作为 Windows 主方案）。

### R7 · 原始 HTML 作为观察输出

- **否决理由**：体积大（MB 级）、信噪比低（script/style/隐藏节点）、LLM 在噪音里迷路；人眼也看不到这些。
- **替代**：可见语义树（见 [03-contract.md](03-contract.md) 的裁剪规则）。
- **状态**：已否决。

---

## 待定（需要用户或后续实验拍板）

| 编号 | 议题 | 当前倾向 |
|---|---|---|
| Q1 | 首版是否只做 Linux | 设计跨平台，实现先 Linux |
| Q2 | `click(ref)` 是否默认带移动停顿 | 是，50–150ms |
| Q3 | `act` 是单条序列还是可累积 | 单条，简单明确 |
| Q4 | 是否第一版就做"人头"通道 | 否，P5 再说 |
| Q5 | 容器池的预热数量与回收策略 | 待压测 |
