# 05 · 风险与待验证

> 本文档回答：哪些假设还没验证，失败了怎么办。

**当前状态：V2 已被 MVP 覆盖（观察预算有实测）；V3 已做完整审计——`navigator.webdriver` 关闭，v0.7 又把 headless 从默认路径删掉（隔离桌面），creepjs headless 67% → 0%；v0.8 把键盘/IME/指针/拖拽/iframe 等输入细节补齐，A/B/C 仍 0 告警；v0.9 加开发者脚本与扩展（会话能力，不改变输入/环境结论）；**结论：不需要真·OS 级输入**（见 [08-fingerprint.md](08-fingerprint.md)；T1/T2/T3 已在 D14 否决）；V1 / V4 / V5 未跑。**

> **2026-11 实测更新（V3，v0.6 → v0.7）**：
> v0.6 的结论是"瓶颈是 headless 环境"。v0.7 直接让 Chrome 以有头模式跑在 Windows 非输入桌面上
> （`CreateDesktop` + `STARTUPINFO.lpDesktop`）：页面与 Worker 的 UA 不再含 `HeadlessChrome`，
> `screen`/`outer`/`dpr` 全为真值，环境类告警 3 → 0。隔离桌面的窗口不在操作者屏幕、任务栏、
> Alt+Tab 与截屏里（`self-check` 断言 `MainWindowHandle == 0`、前台窗口不变）。
> **残余**：Chrome for Testing 的 `chromium: true` 品牌（creepjs `like headless` 25%）、窗口位置固定 `0,0`、
> `--force-device-scale-factor=1` 带来的 dpr=1 叙事。详见 [08-fingerprint.md](08-fingerprint.md)。

## P0 验证清单

### V1 · XTest 在 Xvfb 的焦点与坐标可靠性

- **假设**：XTest 能稳定地把鼠标/键盘事件送进 Xvfb 里的 Chromium 窗口，且坐标可预测。
- **验证方法**：
  1. 起 Xvfb + headed Chromium；
  2. 不设焦点，发一次 XTest 点击，看页面是否响应（预期：不响应）；
  3. `xdotool windowfocus` 后再发，看是否响应；
  4. 在已知位置放一个按钮，点击后确认命中；
  5. 改变窗口位置/大小，重复，确认坐标换算正确。
- **通过标准**：焦点设置后 100 次点击命中率 ≥ 99%；坐标误差 ≤ 1px。
- **失败降级**：全部动作退回 CDP `Input.*`（痕迹变差，但可用）；或引入窗口管理器（如 openbox）自动聚焦。

### V2 · DOMSnapshot 在复杂页面的耗时与 token 量

- **假设**：`DOMSnapshot.captureSnapshot` + 裁剪后的语义树，在真实电商/社交页面上耗时可接受、体积可控。
- **验证方法**：
  1. 选 3 类页面：简单表单、电商列表、复杂 SPA；
  2. 分别测 `captureSnapshot` 耗时、原始体积、裁剪后节点数与 JSON 体积；
  3. 估算 token（约 4 字符/token）。
- **通过标准**：裁剪后 ≤ 200 节点、≤ 20KB；单次耗时 ≤ 300ms。
- **失败降级**：加增量 diff（`base: snapshotId`）；或按视口/区域分段观察；或提高裁剪阈值。

### V3 · 痕迹真实性 vs 检测

- **假设**：XTest + headed + 持久化 profile 的痕迹，在主流检测下接近真人。
- **已测**：`navigator.webdriver` 在 v0.5 为 `true`，v0.6 通过 `--disable-blink-features=AutomationControlled` 关闭为 `false`（`scripts/trace-report.js` 可复测）。
- **审计结果（v0.6，`scripts/fingerprint-audit.js`）**：A 环境 3 项告警（UA 的 HeadlessChrome、outer==inner、screen 800×600），B 输入层 0 项告警，C CDP 存在性 0 项告警；三项纯 CDP 修补后 A 类告警归零，creepjs headless 判定 67% → 33%；残余是 Worker 内 UA 仍为 HeadlessChrome、`avail==screen`、Chromium 品牌。
- **审计结果（v0.7，隔离桌面）**：同构建对照——隔离桌面 A/B/C 全 0 告警，无头 A 类 3 告警；creepjs headless **67% → 0%**、stealth 0%、`like headless` 25%（`chromium: true` 品牌）；sannysoft 全 pass。页面与 Worker 的 UA、`screen 2560×1600/avail 1528`、`outer 1296×951 > inner 1280×800`、`dpr=1` 均为真值。
- **未测**：其它 CDP 探测手法（除 console stack / debugger 之外）；`visible` 模式与真人操作的 A/B；隔离桌面在锁屏、UAC 安全桌面、多显示器切换下的表现。
- **验证方法**：
  1. 用公开的 bot 检测页（如 `bot.sannysoft.com`、`abrahamjuliot.github.io/creepjs`）跑一遍；
  2. 对比：headless / headed+CDP / headed+XTest 三种模式的检测结果；
  3. 记录差异项，区分"输入层能修"与"输入层修不了"。
- **通过标准**：主要检测项不出现"自动化"标记；与真人浏览器的差异项可解释、可修复。
- **失败降级**：逐项修补（UA、GPU、字体、`navigator.webdriver`）；承认无法完全消除。

### V4 · 容器冷启动与池化

- **假设**：容器 + Xvfb + Chromium 的冷启动可被池化掩盖。
- **验证方法**：
  1. 测冷启动到 CDP 可用的时间；
  2. 测预热池命中时的获取时间；
  3. 测 10 并发时的内存与启动时间分布。
- **通过标准**：池命中 < 200ms；冷启动 < 5s；10 并发内存可控。
- **失败降级**：加池、加容器复用（按会话重置而非销毁）、或降级为进程级隔离。

### V5 · 多会话资源与隔离边界

- **假设**：一会话一容器在目标并发下资源可接受。
- **验证方法**：起 N 个会话，测内存、CPU、启动时间；并发跑同一网站，确认 cookie/标签不串。
- **通过标准**：单会话内存 ≤ 500MB；N 个会话线性可控。
- **失败降级**：一容器多会话（context 隔离）；或按需启停。

## 已知技术坑

| 坑 | 表现 | 应对 |
|---|---|---|
| 窗口焦点丢失 | XTest 输入无响应 | 每步前确认焦点；用 `xdotool windowfocus` |
| DPI 偏移 | 点击偏一半 | 统一 CSS 像素；换算时除 DPR |
| iframe | 元素坐标对不上、事件发不进 | 按 frame 换算；或走 CDP |
| HTML5 拖放 | mouse down/move/up 无效 | 用 `Input.dispatchDragEvent`，需处理 drag 数据 |
| 中文 IME | 输入法组合过程缺失 | `Input.imeSetComposition` 或至少保证 composition 事件顺序 |
| 原生对话框 | 页面卡住、后续动作全超时 | 监听 `Page.javascriptDialogOpening` 并处理 |
| 文件上传 | `<input type=file>` 点不开 | `DOM.setFileInputFiles` |
| 滚动惯性 | 页面滚得太"硬" | 自己拆多次 wheel 并衰减 |
| profile 锁 | 容器重启/进程被强杀后浏览器打不开，或两个会话互抢同一目录 | 一会话一 profile（默认临时）；命名 profile 用 `.ipsenav.lock` 互斥，死 pid 自动接管并清 `SingletonLock` / `DevToolsActivePort` |
| 持久 profile 里的登录态 | 目录里就是 cookie（Windows 用 DPAPI 加密），误删即掉登录，误用即串身份 | 命名 profile 只跨会话保留、不加密；`cleanup` 不碰它；删除必须显式 `profile rm`；同名并发直接 `PROFILE_BUSY` |
| 跨账号共用状态目录 | 同一台机器两个 Windows 账号共用一个 `.ipsenav` 时，目录名互相可见 | 登录态按账号加密、跨账号解不开；需要彻底隔离时用不同 `IPSENAV_HOME` 或不同 Windows 账号 |
| 直接复用日常 Chrome 的登录态 | 复制 profile 后 cookie 全废；对默认 profile 开调试端口被忽略 | Chrome 127+ v20 App-Bound + Chrome 136+ 默认目录限制，已实测证伪（D27）；只能由扩展 `chrome.cookies` 导出，或在 `login --browser` 的内置窗口里登录后复制（D27/D28） |
| `login` 的明文导出物 | 导出 JSON / 剪贴板就是会话凭证，可能被文件历史、聊天、终端滚动留存 | 扩展只在本机导出；`login` 导入成功后默认删源文件；文档与帮助反复提示清剪贴板；不写日志、不进仓库 |
| 内置登录窗口里的密码 | 用户在窗口里输入密码，Chrome 可能提示"保存密码" | 窗口用一次性 profile，关闭整目录删除；启动参数关掉保存密码气泡；Ipsenav 不读键值、不落盘；文档写清"密码只输入给网站" |
| 登录窗口的 session cookie | Chrome 正常退出会丢掉 session cookie，导入后重开等于没登录 | 导入时把无过期时间的 cookie 改成 30 天后过期（`sessionConverted` 计数）；到期需重新登录 |
| 登录窗口被当成日常浏览器 | 用户可能在里面顺手浏览别的站点，cookie 一起被复制 | 起始页写明用途；只读 cookie、不读历史；`--replace` 可控制覆盖；关闭即删 |
| 容器 shm | 标签一多就崩 | `--shm-size=1g` 或 `--disable-dev-shm-usage` |
| Chromium 系统副作用 | 每个新 profile 都触发 `OmniboxEverywhere`：通知区多一个放大镜图标、开始菜单多一个"使用 Chromium 搜索"快捷方式 | 默认 `--disable-features=...,OmniboxEverywhere`；`ipsenav cleanup` 清历史残留；`self-check` 校验 |
| 隔离桌面依赖 PowerShell | 系统 PowerShell 被策略禁用时 `Add-Type` 失败 | 默认回退 headless 并告警；显式 `isolated` 硬失败；`doctor` 打印原因 |
| 隐藏桌面上的渲染节流 | 窗口"看不见"，遮挡判定可能把页面当后台 | 默认关 `CalculateNativeWinOcclusion` + `--disable-backgrounding-occluded-windows` 等；实测 rAF 122fps、50ms 计时器漂移 51ms |
| Chromium 沙箱子进程逃出 Job | 会话结束可能漏杀渲染进程 | Job 带 `BREAKAWAY_OK` 让 Chrome 正常工作；权威兜底是按 profile 命令行杀（`killChromeProcesses`） |
| 崩溃恢复被误读成"任务还在继续" | 浏览器重启了，但页面/表单/会话 cookie 已不是原来那份 | 结果、`state`、事件流都带 `recovered`/`lost`；`act` 返回 `executed:0` 且不重放；恢复失败置禁用，不无限重启 |
| 恢复时的孤儿进程 | 旧浏览器没死透，新浏览器抢同一 profile | 先 `abandon()`：停宿主、按 profileDir 杀进程树、等端口消失、清 `SingletonLock`/`DevToolsActivePort`，再释放锁；测试断言无孤儿、无残留锁 |
| 恢复后 URL 回不去 | 站点挂了或需要登录，`navigate(resumeUrl)` 失败 | 恢复仍算成功（浏览器已回来），另给 `resumeError`；不因为回不到原页就报恢复失败 |
| 隐藏桌面上的原生弹窗 | 权限弹窗/文件选择器会卡住页面（虽然看不见） | `--deny-permission-prompts` + `Page.setInterceptFileChooserDialog`；`--mute-audio` |
| 有头 dpr 与操作者缩放不一致 | 强制 dpr=1（100% 缩放叙事），操作者桌面可能是 150% | 已知边界，记录；改它会影响截图尺寸契约，需单独决定 |
| 隔离桌面名可枚举 | 系统级进程能看到 `ipsenav-*` 桌面 | 随机后缀；页面不可见；实测会话结束后系统异步回收桌面对象（数秒到数分钟），不承诺瞬时消失 |
| HTML5 拖拽的 dragstart 无法合成 | 合成鼠标在 headless 与隔离桌面都不启动原生 drag 循环 | 只保证目标侧 `dragEnter/dragOver/drop` 与 dataTransfer；`dragstart/dragend` 如实标为不支持 |
| 跨进程 iframe（OOPIF） | 父页面拿不到 `contentDocument`，坐标/求值断链 | 同进程 iframe 已支持；OOPIF 明确 `UNSUPPORTED`，不做猜测 |
| 文本定位依赖页面求值 | `DOM.performSearch` 在 157 上返回 nodeId=0 | 用一次 `Runtime.evaluate` 找"包含文本的最小可见元素"，返回 matches 与 covered |
| 目标多匹配 | 按文本/角色可能命中多个 | 默认取第一个；`strict:true` 报 `TARGET_AMBIGUOUS` 并给候选摘要 |
| 键盘/IME 依赖焦点 | 输入事件只进当前聚焦元素 | `fill` 先点击；直接 `key.text` 需要调用方先点输入框；失败可由页面事件确证 |
| 扩展不做签名校验 | 任意 `.crx` 都会被当作 unpacked 加载 | 默认装进一次性 profile（命名 profile 下会随该 profile 保留）；官方端点优先；任意 URL 需要显式 allowUntrusted；文档写明"来源可信由调用方负责" |
| Web Store 端点不可达 | 本机到 `clients2.google.com` 连接超时 | 支持本地 `.crx/.zip/目录`；下载优先走系统 curl（尊重代理变量），并给出可执行错误 |
| 扩展存储不跨会话 | 默认 profile 用完即删，`chrome.storage` 重置 | v0.12：命名 profile 下扩展写入的数据随 profile 保留；扩展本身仍需每次 `--extension` 加载（实测不带 flag 时 content script 不出现）；一次性会话仍重置 |
| 运行时扩展模式打开扩展系统 | 组件扩展的 service worker 也会出现 | 只在 `extensionRuntime: true` 时发生；默认会话仍 `--disable-extensions` |
| 脚本是任意代码执行 | AI 写的脚本与页面同权 | 只在会话内生效、不持久；单脚本 ≤256KB；文档与禁令写明 |

## 预期管理

- **痕迹真实是"提高成本"，不是"消除差异"**。TLS 指纹、JS 引擎细微差异、CDP 连接存在、网络行为模式，这些不是输入层能解决的。
- **拟人化不是万能**：过度随机会降低可复现性，调试成本上升。随机要可设种子。
- **容器不是银弹**：它解决隔离与环境一致性，不解决保真与检测。
- **游戏是压力测试，不是产品**：不要为了游戏把通用架构做特化。

## 待用户确认的假设

> 假设 1：首版 Windows 可用即可（隔离桌面），Linux 走 Xvfb/容器后续再补。
> 假设 2：不要求通过所有反自动化检测，只要求"主要检测项不出现明显自动化标记"。
> 假设 3：不要求跨机器分布式调度，单机多会话即可。
