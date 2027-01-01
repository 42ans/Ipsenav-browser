// 由 scripts/sync-help.js 从 MANUAL.md 生成，请勿直接编辑。
/** 随运行时发布的用户手册正文，供 ipsenav help 离线读取。 */
export const MANUAL_TEXT = `# Ipsenav 浏览器核心用户手册

本手册说明 \`ipsenav-browser-core\` 的安装、配置、命令行、stdio JSON-RPC、页面操作与排错。手册面向直接使用核心的脚本作者和宿主开发者；DSH 插件通过自己的工具调用核心，工具用法见插件手册。仓库 [README](README.md) 保留项目定位、安装入口与能力概览。

0.24.1 包含 Windows 与 Linux 的 Chromium 后端、当前只在 Linux x64 开放的 Firefox 后端，以及按 Profile 根共享的 profile 主机；Windows 与其他平台的 Firefox 暂时禁用。0.23.0 及更早的公开发布版本缺少 Linux、Firefox 与分章帮助能力，升级前后的实际行为以 \`ipsenav doctor\` 和 \`ipsenav --help\` 首行输出的版本为准。

## scope · 手册范围与使用方式

手册按任务和操作拆分章节。\`ipsenav help\` 输出章节目录，\`ipsenav help <paramid>\` 输出一个章节的完整正文，\`ipsenav --help\` 输出命令行选项摘要。章节检索不启动浏览器，也不创建状态目录。

章节标题中的英文标识就是 \`paramid\`，例如 \`click\`、\`key.text\` 与 \`firefox\`。动作原语各占一章，字段名称、默认值与返回结构以当前源码为准。表中的“默认”表示字段省略时的取值，“范围”表示核心接受或夹取到的边界。

文档中的 \`<名字>\`、\`<路径>\`、\`<网址>\` 是调用时需要替换的占位符。JSON 示例中的字符串已经完成一次 JSON 解码；示例没有展示的字段沿用对应章节的默认值。

## concepts · 基本概念

| 概念 | 含义 | 对调用的影响 |
|---|---|---|
| 核心 | \`ipsenav-browser-core\` 包，提供浏览器进程、CDP、WebDriver BiDi、CLI 与 stdio JSON-RPC | 插件不是核心的一部分，核心可以独立运行 |
| 浏览器后端 | 当前会话实际驱动的浏览器与自动化协议，取值为 Chromium 系或 Firefox | 后端在进程启动时选择，能力与部分字段存在差异 |
| 运行时 | 固定版本 Chromium，或固定版本 Firefox 与 geckodriver，位于状态目录的缓存中 | \`ipsenav up\` 与 \`ipsenav up --firefox\` 分别下载解包 |
| 主目录 | 核心保存状态的基准目录，来源包括 \`IPSENAV_HOME\`、当前工作目录与退化目录 | 状态位于 \`<主目录>/.ipsenav/\` |
| Profile | 浏览器身份与用户数据的抽象。一个命名 profile 对应一个由核心持有的浏览器；一次性 profile 在会话关闭时删除 | 多个会话可以链接同一个命名 profile；登录态、扩展数据与站点存储跟随 profile |
| 会话 | 一个浏览器进程及其页面的控制单元，由 CLI 命令或 RPC 的 \`sessionId\` 标识 | CLI 每次调用创建新会话，RPC 可保持多个会话 |
| 显示模式 | 浏览器窗口的呈现方式，取值为 \`isolated\`、\`visible\` 或 \`headless\` | 默认隔离模式使用有头内核与私有显示环境 |
| \`ref\` | 一次观察为节点分配的临时引用，形如 \`e3\` | 每次观察替换旧引用，页面变化后也可能失效 |
| 快照 | 一次 \`observe\` 返回的结构化页面描述，带 \`snapshotId\` 与节点列表 | 快照不跨调用保存；索引与 OCR 缓存只在会话内存中 |
| 动作序列 | \`act\` 接收的非空步骤数组，按顺序执行 | 失败不回滚已执行步骤，崩溃恢复不重放序列 |
| 步骤 | 一个对象，\`op\` 指定动作原语，其余字段是该原语的参数 | 每个原语的字段与示例见对应章节 |
| 抽取规格 | \`extract\` 的 \`mode\`、\`scope\` 与模式专属字段 | 在隔离世界执行确定性 DOM 读取，不调用模型 |
| 观察级别 | \`outline\`、\`compact\`、\`focus\`、\`cursor\`、\`semantic\`、\`thumb\`、\`region\`、\`ocr\` 与 \`brief\` | 不同级别返回结构、预算与用途不同 |
| 诊断计数 | 当前会话累计的控制台错误、未捕获异常、CSP 违规与失败网络请求数量 | \`devtools\` 的 \`clear\` 清零，\`assert\` 可检查上限 |
| 崩溃恢复 | 浏览器进程或连接丢失后，在同一 profile 上重建浏览器并回到先前 URL | 恢复不执行尚未执行或执行到一半的步骤 |

核心有两种长期使用方式。命令行适合一次性任务，每个带浏览器的命令自行打开和关闭会话，页面状态通过命名 profile 保留。宿主通过 \`ipsenav serve\` 使用 NDJSON 管道，一个进程可以保持多个会话、多个标签页、事件增量与录屏状态。\`serve\` 打开的命名 profile 由该 profile 对应的 profile 主机持有，多个 \`serve\` 进程可以同时链接同一个 profile 并共享同一个浏览器。

## install · 安装与运行时

核心要求 Node.js 22 或更高版本，支持 Windows 10/11 与使用 glibc 的 Linux x64。Chromium 与 Firefox 固定运行时按平台固定在包内 \`runtime.json\` 中，其中 Firefox 条目当前只包含 Linux x64；安装核心包不会自动下载浏览器。Firefox 后端与 \`up --firefox\` 目前只在 Linux x64 可用。

| 场景 | 命令 |
|---|---|
| 全局安装核心 CLI | \`npm install -g ipsenav-browser-core\` |
| 不全局安装并运行 | \`npx --yes --package ipsenav-browser-core ipsenav up\` |
| 安装下载到本机的发布包 | \`npm install -g .\\ipsenav-browser-core-<版本>.tgz\` |
| 从源码安装运行时 | \`node src/cli.js up\` |
| 安装固定版本 Chromium | \`ipsenav up\` |
| 下载并解包固定版本 Firefox 与 geckodriver（仅 Linux x64） | \`ipsenav up --firefox\` |
| 登记系统 Chrome | \`ipsenav up --system\` |
| 从本地 Chromium 归档安装 | \`ipsenav up --from <chrome-平台.zip>\` |
| 从本地 Firefox 归档解包（仅 Linux x64） | \`ipsenav up --firefox --from <firefox-归档> --from-driver <geckodriver-归档>\` |

升级核心包使用安装时相同的包管理器更新到新版本。\`IPSENAV_HOME\` 在 0.24.0 表示主目录，状态位于其 \`.ipsenav/\`；0.23.0 及更早版本中该变量直接表示状态目录。需要保留旧命名 Profile 时，在升级前把旧 \`<Profile 根>/<名字>/\` 复制到新的 \`<Profile 根>/<名字>/\`，或在 \`profileHome\`、\`IPSENAV_PROFILE_HOME\` 中指向旧目录。旧 \`IPSENAV_HOME\` 指向状态目录时，改为希望使用的主目录并把旧状态目录内容移到新主目录的 \`.ipsenav/\`；旧目录本身名为 \`.ipsenav\` 时，也可以直接把变量改为它的父目录。升级不自动搬运 Profile。

\`0.24.1\` 不改变 Profile 布局、配置字段或状态目录，从 \`0.24.0\` 升级无需迁移。命名 profile 改由 profile 主机持有后，同一 Profile 根上的多个 \`serve\` 进程可以同时链接它；命令行一次性会话仍直接打开并关闭自己的浏览器。

\`ipsenav up\` 默认从固定来源下载 Chromium，校验 \`runtime.json\` 中的 SHA-256，解压到 \`<状态目录>/cache/chromium/<版本>/<平台>/\`。已经安装且可执行文件存在时复用缓存；当前状态目录缺少安装而核心包根缓存中存在同一固定版本时，也可复用包根缓存。下载与安装失败不会留下半成品。\`--from\` 接受版本匹配的归档，用于离线安装。

\`--system\` 与命令行选项 \`--chrome <路径>\` 会把系统可执行文件登记到 \`config.json\` 的运行时字段，不下载 Chromium。\`ipsenav up --chrome <路径>\` 的行为等价于登记该 Chrome。\`--chrome\` 在浏览器命令上只覆盖本次 Chromium 启动，不修改持久配置。

\`ipsenav up --firefox\` 只在 Linux x64 可用，下载固定版本 Firefox 162.0.1 与 geckodriver 0.37.1，校验各自的固定摘要，并解包到 \`<状态目录>/cache/firefox/<版本>/<平台>/\` 与 \`<状态目录>/cache/geckodriver/<版本>/<平台>/\`。Linux 解包 Mozilla 官方的 Firefox \`tar.xz\` 归档与 geckodriver \`tar.gz\` 归档。\`--from <归档>\` 与 \`--from-driver <归档>\` 接受已经下载的 Firefox 归档、驱动归档，也接受已解包的目录。\`IPSENAV_FIREFOX\` 与 \`IPSENAV_GECKODRIVER\` 只在 Linux x64 生效，指向本地可执行文件时优先于缓存。该命令只下载解包运行时，不改变浏览器后端。

Windows、macOS 与 Linux arm64 上，\`ipsenav up --firefox\` 在创建运行时缓存前以非零状态退出，不下载、不解包；这些平台的 \`browser_mode:"firefox"\` 与 \`browser_mode:"system-firefox"\` 直接报 \`CONTAINER_ERROR\`，不查找系统 Firefox，也不回退 Chromium。

Linux 的 Chromium 需要系统运行库、字体与 Xvfb。\`ipsenav doctor\` 实际启动一次所选浏览器，报告主目录、状态目录、配置文件、profile 根、后端与运行时来源、显示模式、输入能力、OCR、LLM 与凭据库状态。缺少运行库、显示环境或固定运行时的问题在 \`doctor\` 中直接列出。\`ipsenav demo\` 用本地页面验证轨迹点击与填表提交。

## doctor · 环境与能力检查

\`ipsenav doctor\` 输出核心版本、运行平台、主目录与状态目录、实际浏览器后端与运行时、显示环境、输入能力、OCR、模型与凭据库状态。安装运行时、修改配置或切换后端后运行该命令，可确认新进程实际读取的值。输出始终为文本，\`--json\` 不改变格式。

命令选择当前可用的浏览器并实际启动一次，报告浏览器版本、视口与能力后关闭该会话。\`--chrome <路径>\` 让本次检查使用指定的 Chromium 可执行文件，不修改 \`config.json\`，也不改变后续命令的后端选择。无法选择浏览器时，\`browserMode\` 与 \`runtime\` 行给出原因；浏览器已经选中但启动失败时，错误写入标准错误并以状态码 1 退出。

| 输出项 | 内容与判读 |
|---|---|
| \`home\`、\`state\`、\`config\`、\`profileHome\` | 生效主目录及其来源、状态目录是否可写、配置文件路径、Profile 根及其来源 |
| \`browserMode\`、\`runtime\` | 请求的后端、实际后端、请求来源与是否发生回退；所选运行时的版本和路径 |
| \`chrome\`、\`firefox\`、\`geckodriver\`、\`cache\` | 各浏览器的可执行文件、驱动与运行时缓存位置；未使用的浏览器会标注 |
| \`display\`、\`launch\`、\`mode\`、\`desktop\` | 显示宿主支持、计划启动模式、会话实际模式与隔离桌面名称；Linux 另列 Xvfb 或缺少 Xvfb 的原因 |
| \`libraries\`、\`input\`、\`capability\` | Linux 运行库检查结果；实际输入后端与已知限制；真实光标、平台隔离与管理员权限需求 |
| \`installed\`、\`profiles\`、\`viewport\`、\`browser\` | 已安装运行时数量、命名与一次性 profile 数量、实际视口与 DPR、浏览器产品版本 |
| \`observe\`、\`events\`、\`extract\`、\`login\` | 当前后端可用的观察级别、事件主题、抽取模式与登录态入口 |
| \`ocr\`、\`llm\`、\`vault\` | OCR 引擎与语言、模型名与接口地址、凭据条目数量与读写能力；模型只报告是否配置及非敏感参数 |
| \`fingerprint\` | 实际 \`navigator.webdriver\` 值与自动化标记状态 |

\`ocr\` 不可用只影响 OCR 与含 OCR 的观察，\`llm\` 未配置只影响 \`brief\` 与 \`ask\`，两者不阻止普通页面操作。Linux 缺少 Secret Service 时，\`vault\` 仍可显示已有条目数量，写入与读取不可用。\`doctor\` 输出包含本机绝对路径与 profile 名称，对外提供日志前需要检查这些信息。

## configuration · 主目录、配置与 Profile

主目录是核心保存状态的基准，按以下顺序选择：

1. 非空 \`IPSENAV_HOME\` 指定的目录，相对路径按启动进程的当前目录解析。
2. 未设置 \`IPSENAV_HOME\` 时使用启动进程的当前工作目录。
3. 当前主目录的 \`.ipsenav\` 不可读写时，退化到核心包根目录下的 \`.ipsenav\`。
4. 包根目录的 \`.ipsenav\` 也不可读写时，退化到系统临时目录下的 \`.ipsenav\`。
5. 三处都不可用时，命令以 \`CONTAINER_ERROR\` 失败。

\`ipsenav help\` 不访问主目录或配置文件。其他命令与直接使用核心的进程在启动时确定主目录，随后读取 \`<状态目录>/config.json\`。首次使用时核心创建该文件；配置内容默认包含解析后的绝对 \`profileHome\`：

\`\`\`json
{
  "profileHome": "<主目录>/.ipsenav/profiles"
}
\`\`\`

状态目录是 \`<生效主目录>/.ipsenav/\`。其中 \`config.json\` 保存配置，\`cache/\` 保存运行时与缓存，\`downloads/\` 是下载的默认目录，\`tmp/\` 保存临时文件，\`out/\` 是部分产物的默认目录，\`profiles/\` 是默认 Profile 根，\`vault.json\` 保存凭据库条目。\`ipsenav doctor\` 输出的 \`home\`、\`state\`、\`config\` 与 \`profileHome\` 是实际生效值，\`STATE_DIR_SOURCE\` 的取值 \`env\`、\`cwd\`、\`package\`、\`temp\` 表示主目录来源。

配置文件在进程启动时读取。JSON 无法解析、\`profileHome\` 不是非空字符串、\`browser_mode\` 取值非法时，核心报 \`CONFIG_INVALID\` 并指出文件位置。修正或删除配置后，下一次启动重新读取；已有进程不热加载配置。\`ipsenav up\` 写入运行时字段时保留已有的 \`profileHome\` 与 \`browser_mode\`。

Profile 根按以下优先级确定：

1. 非空 \`IPSENAV_PROFILE_HOME\`。
2. \`config.json\` 的 \`profileHome\`。
3. 默认的 \`<生效主目录>/.ipsenav/profiles\`。

相对路径按生效主目录解析。Chromium 命名 profile 位于 \`<Profile 根>/<名字>/\`，一次性会话位于 \`<Profile 根>/temp/run-*\`，关闭即删。Firefox 命名 profile 位于 \`<Profile 根>/.firefox/<名字>/\`，一次性会话位于 \`<Profile 根>/temp/ff-run-*\`。两套目录彼此隔离，Chromium profile 不能直接交给 Firefox 后端使用。

Profile 名字先去除首尾空白并转为小写，必须以小写字母或数字开头，只包含小写字母、数字、点、下划线与短横线，最长 32 位。\`temp\` 与 \`run-\` 开头是保留名。同一个命名 profile 的浏览器与目录锁由一个 profile 主机持有；同一 Profile 根上的多个 \`serve\` 进程通过本机 IPC 链接到该主机，共享同一个浏览器，不再各自报 \`PROFILE_BUSY\`。绕过主机直接打开同一个 profile 的进程仍会得到 \`PROFILE_BUSY\`，错误包含占用进程 PID 与开始时间。锁来自同一主机且 PID 已退出或锁文件损坏时，下一次获取会自动接管并清理遗留的 \`SingletonLock\`、\`DevToolsActivePort\` 等文件。其他主机的锁不按本机 PID 判断。

profile 主机以 Profile 根的绝对路径区分。不同工作区默认的 \`<工作区>/.ipsenav/profiles\` 是不同的 Profile 根，同名 \`work\` 也对应不同 profile；需要跨工作区共享时，把 \`profileHome\` 或 \`IPSENAV_PROFILE_HOME\` 指向同一目录。链接是成员关系而非独占：\`session.close\` 只解除该调用的链接；最后一个链接显式关闭时浏览器立即关闭并释放锁，链接断开或 \`serve\` 退出后浏览器保留一段时间供其他会话继续使用，默认 5 分钟，可用 \`IPSENAV_PROFILE_IDLE_MS\` 调整，到期后关闭浏览器并释放锁。

\`ipsenav profile list\` 与 RPC \`profile.list\` 列出 Chromium 与 Firefox 两类命名 profile，条目包含名字、路径、最后使用时间、占用状态与锁信息；Firefox 条目带 \`engine:"firefox"\`。\`ipsenav profile rm <名字>\` 与 RPC \`profile.remove\` 只删除 Chromium 命名 profile，占用时拒绝。Firefox profile 需要先关闭相关会话，再删除 \`<Profile 根>/.firefox/<名字>/\`。修改 Profile 根不会搬运已有目录；迁移前需要关闭占用该配置的会话并移动目录。

## display · 显示模式

| 取值 | 行为 | 典型用途 |
|---|---|---|
| \`isolated\` | Windows 使用隐藏桌面，Linux 为每个会话使用私有 Xvfb；内核为有头浏览器，窗口不出现在当前桌面 | 默认自动化与常规会话 |
| \`visible\` | 在当前桌面打开可见浏览器窗口 | 人工接管、查看页面、内置登录窗口 |
| \`headless\` | 纯无头启动 | 受限环境与排错，页面 UA 与部分指纹会退化 |

命令行使用互斥选项 \`--isolated\`、\`--headed\`、\`--headless\`；\`--headed\` 对应 \`visible\`。环境变量 \`IPSENAV_LAUNCH_MODE\` 接受 \`isolated\`、\`visible\`、\`headless\`。RPC 的 \`session.open\` 使用 \`mode\` 字段，兼容字段 \`headless:true\` 等价于 \`headless\`，\`headless:false\` 等价于 \`visible\`。多个命令行模式选项同时出现时，核心以用法错误退出。

Linux 隔离模式默认使用私有 Xvfb。\`/tmp/.X11-unix\` 不可写时，只有显式设置 \`IPSENAV_XVFB_TCP=1\` 才接受带随机 cookie 的 TCP 监听；TCP 回退监听所有本机接口，启用时需要用防火墙限制端口。\`ipsenav login --profile <名字> --browser\` 固定使用可见窗口，不接受 \`--headless\` 或 \`--isolated\`。

## backends · 浏览器后端

后端在核心进程启动时读取，环境变量 \`IPSENAV_BROWSER_MODE\` 优先于 \`config.json\` 的 \`browser_mode\`。所有进程内的会话沿用同一后端；修改配置或环境变量后需要启动新进程。

| 取值 | 实际后端 | 不可用时的行为 |
|---|---|---|
| \`system-chrome\` | 系统 Chrome 或 Chromium 系浏览器 | 回退固定版本 Chromium；两者都没有时报错 |
| \`chromium\` | 固定版本 Chromium | 报错，不回退系统 Chrome |
| \`system-firefox\` | 系统 Firefox 与可用的 geckodriver | 系统 Firefox 缺失时回退固定版本 Firefox；存在系统 Firefox 但缺少 geckodriver 时提示安装 Firefox 运行时 |
| \`firefox\` | 固定版本 Firefox 与 geckodriver | 报错，不回退系统 Firefox |

\`system-firefox\` 与 \`firefox\` 当前只在 Linux x64 可用。Windows、macOS 与 Linux arm64 无论是否装有系统 Firefox、是否设置 \`IPSENAV_FIREFOX\` 或 \`IPSENAV_GECKODRIVER\`，选择这两个模式都会报 \`CONTAINER_ERROR\` 并说明平台限制；不会下载、解包或启动 Firefox，也不会回退 Chromium。这些平台使用 \`system-chrome\`、\`chromium\` 或默认自动选择。

两者都未设置时沿用自动顺序：已登记且存在的系统 Chrome，然后当前状态目录或核心包缓存中的固定 Chromium，然后是配置记载的旧 Chrome 路径，最后由系统 Chrome 兜底。显式设置 \`browser_mode\` 或 \`IPSENAV_BROWSER_MODE\` 后，旧的配置字段 \`mode\` 与 \`chromePath\` 不再决定后端。非法取值报 \`CONFIG_INVALID\`，不会静默回退。

\`ipsenav doctor\` 报告实际后端、引擎版本、运行时路径与回退说明。命令行的 \`--chrome <路径>\` 只为本次 Chromium 启动指定可执行文件。Firefox 后端的字段差异与能力边界集中在 \`firefox\` 章节。

## environment · 环境变量

空字符串按未设置处理。除特别说明外，变量由启动核心的宿主或 shell 提供，调用参数不改写这些变量。

| 变量 | 作用 |
|---|---|
| \`IPSENAV_HOME\` | 指定主目录 |
| \`IPSENAV_PROFILE_HOME\` | 指定 Profile 根，优先于 \`profileHome\` |
| \`IPSENAV_PROFILE\` | 未传 \`--profile\` 时使用的持久 profile 名字 |
| \`IPSENAV_LAUNCH_MODE\` | 默认显示模式，取值为 \`isolated\`、\`visible\`、\`headless\` |
| \`IPSENAV_BROWSER_MODE\` | 选择浏览器后端，优先于 \`browser_mode\` |
| \`IPSENAV_CHROME\` | 为 Chromium 查找提供额外可执行文件路径 |
| \`IPSENAV_POWERSHELL\` | Windows 隔离桌面宿主使用的 PowerShell 可执行文件，默认 \`powershell\` |
| \`IPSENAV_NO_AUTOMATION_FLAG\` | 非空且不为 \`0\` 时不在 Chromium 启动参数中加入自动化控制开关 |
| \`IPSENAV_FIREFOX\` | 仅 Linux x64：指向本地 Firefox 可执行文件，优先于固定运行时缓存 |
| \`IPSENAV_GECKODRIVER\` | 仅 Linux x64：指向本地 geckodriver 可执行文件，优先于固定运行时缓存 |
| \`IPSENAV_FIREFOX_TOUCH\` | 仅 Linux x64：设为 \`1\` 时新建 Firefox 会话启用触摸 |
| \`IPSENAV_XVFB_TCP\` | 设为 \`1\` 时允许 Linux 隔离模式使用带随机 cookie 的 TCP Xvfb 回退 |
| \`IPSENAV_OCR_ENGINE\` | OCR 引擎，取值为 \`auto\`、\`windows\`、\`command\`、\`none\` |
| \`IPSENAV_OCR_CMD\` | 外部 OCR 可执行文件 |
| \`IPSENAV_OCR_LANG\` | OCR 语言标签，默认跟随系统用户语言 |
| \`IPSENAV_LLM_API_KEY\` | \`observe\` 的 \`brief\` 级别与 \`ask\` 使用的模型凭据 |
| \`IPSENAV_LLM_BASE_URL\` | OpenAI 兼容接口的 base URL，默认 \`https://api.openai.com/v1\` |
| \`IPSENAV_LLM_MODEL\` | 模型名，默认 \`gpt-4o-mini\` |
| \`IPSENAV_LLM_TIMEOUT_MS\` | 模型请求超时，默认 30000，夹取到 2000 至 180000 |
| \`IPSENAV_LLM_MAX_TOKENS\` | 单次模型输出上限，默认 700，夹取到 0 至 8000；0 表示不发送该字段 |
| \`IPSENAV_LLM_TEMPERATURE\` | 采样温度，默认 0.2，夹取到 0 至 1.5 |
| \`IPSENAV_LLM_THINKING\` | 取值为 \`enabled\` 或 \`disabled\` |
| \`IPSENAV_LLM_REASONING_EFFORT\` | 取值为 \`none\`、\`low\`、\`high\` 或 \`max\` |
| \`IPSENAV_LLM_HEADERS\` | JSON 对象形式的额外请求头，可替代 \`Authorization\` 鉴权 |
| \`IPSENAV_VAULT_FILE\` | 覆盖凭据库文件路径 |
| \`IPSENAV_MIRROR_FIRST\` | 设为 \`1\` 时先尝试下载镜像 |
| \`IPSENAV_DEBUG\` | 非空时在错误输出中附加堆栈 |

OCR 与模型接口的行为分别见 \`observe\` 与 \`llm\` 章节。\`IPSENAV_LLM_TIMEOUT_MS\`、\`IPSENAV_LLM_MAX_TOKENS\` 与 \`IPSENAV_LLM_TEMPERATURE\` 的非法数字按默认值处理；\`IPSENAV_LLM_THINKING\` 与 \`IPSENAV_LLM_REASONING_EFFORT\` 的非法取值会导致模型配置解析失败。

## cli · 命令行入口与通用约定

命令行入口是 \`ipsenav\`，源码运行时替换为 \`node src/cli.js\`。不带参数或传 \`--help\` 输出命令摘要，\`help\` 进入用户手册查询。

\`\`\`bash
ipsenav help
ipsenav help click
ipsenav --help
\`\`\`

除 \`help\`、\`serve\`、\`up\`、\`doctor\`、\`demo\` 与管理系统资源的子命令外，每条带浏览器的命令自行打开一个会话，执行完成后关闭。命令行的一次性调用不保留上一命令的 \`ref\`、标签页与页面状态；跨命令复用登录态、扩展数据或站点存储时使用同一个 \`--profile\` 名字。需要连续使用 \`ref\`、标签页、事件增量、录屏或 \`session.list\` 时，通过 \`serve\` 保持 RPC 会话。

| 命令 | 功能 | 说明 |
|---|---|---|
| \`help [paramid]\` | 用户手册索引或单个章节 | 不启动浏览器，不创建状态目录 |
| \`up\` | 安装或登记运行时 | 见 \`install\` 章节 |
| \`doctor\` | 环境与能力检查 | 实际启动所选浏览器，运行库与运行时缺失会报告 |
| \`demo\` | 本地能力演示 | 轨迹点击与填表提交，默认产物写入输出目录 |
| \`serve\` | stdio JSON-RPC 服务 | 见 \`rpc\` 章节 |
| \`act\` | 执行步骤文件 | 需要 \`--file <steps.json>\`，支持 \`--url\` 预导航与 \`--json\` |
| \`observe\` | 打开页面并观察 | 支持级别、焦点、OCR、模型与图像输出参数 |
| \`ask\` | 模型回答页面问题 | 等价于 \`observe\` 的 \`brief\` 级别，需要 \`--task\` 或位置参数 |
| \`ocr\` | 对页面执行 OCR | 等价于 \`observe\` 的 \`ocr\` 级别 |
| \`extract\` | 按规格抽取数据 | 使用 \`--spec <JSON>\` 或 \`--spec-file <路径>\` |
| \`eval\` | 求值 JavaScript 表达式 | 使用 \`--expr\`，\`--world main|isolated\` |
| \`state\` | 输出会话与页面状态 | 不返回完整页面内容 |
| \`events\` | 读取事件记录 | 支持 \`--topics\` 与 \`--since\` |
| \`shot\` | 保存当前视口 PNG | 默认写入状态目录的 \`out/\`，可用 \`--out\` |
| \`login\` | 导入登录态或打开登录窗口 | 需要 \`--profile\`，详见 \`login\` 章节 |
| \`vault\` | 管理凭据条目 | 子命令 \`set\`、\`list\`、\`rm\` |
| \`ext\` | 管理 Chromium 扩展缓存 | 子命令 \`install\`、\`list\`、\`remove\` |
| \`profile\` | 管理命名 profile | 子命令 \`list\`、\`rm\` |
| \`host\` | 运行当前 Profile 根的共享 profile 主机 | 通常由 \`serve\` 自动唤起，不需要手工启动 |
| \`cleanup\` | 清理临时残留 | 不删除命名 profile、配置、运行时与凭据 |

通用选项如下。各命令只读取自己支持的字段，其余字段不参与该命令的行为。

| 选项 | 作用 |
|---|---|
| \`--url <网址>\` | 打开页面后再执行命令 |
| \`--profile <名字>\` | 使用或创建命名 profile；省略时使用一次性 profile |
| \`--chrome <路径>\` | 为本次 Chromium 启动指定可执行文件 |
| \`--isolated\`、\`--headed\`、\`--headless\` | 选择显示模式，三者互斥 |
| \`--extension <来源>\` | 启动时加载 Chromium 扩展，可重复 |
| \`--extension-runtime\` | 允许 Chromium 会话运行时安装与卸载扩展 |
| \`--allow-untrusted\` | 允许 \`ext install\` 从任意 HTTP 或 HTTPS 地址下载 |
| \`--json\` | 输出原始 JSON；缺少该选项的命令输出文本摘要 |
| \`--world <main|isolated>\` | \`eval\` 使用的 JavaScript 世界 |
| \`--expr <js>\` | \`eval\` 的表达式 |
| \`--spec <JSON>\`、\`--spec-file <路径>\` | \`extract\` 的规格 |
| \`--occlusion\` | 让 \`outline\`、\`semantic\` 与 \`focus\` 在结果中标记被覆盖的节点 |
| \`--level\`、\`--focus\`、\`--task\`、\`--limit\`、\`--offset\`、\`--depth\`、\`--fresh\`、\`--ocr\`、\`--lang\`、\`--region\`、\`--scale\`、\`--width\`、\`--out\`、\`--mode\`、\`--llm-base-url\`、\`--llm-model\` | \`observe\`、\`ask\` 与 \`ocr\` 的参数，语义见对应章节 |
| \`--topics\`、\`--since\` | \`events\` 的主题过滤与起始序号 |
| \`--replace\`、\`--keep-file\`、\`--browser\` | \`login\` 的替换、保留导出文件与内置登录窗口选项 |
| \`--system\`、\`--from\`、\`--firefox\`、\`--from-driver\` | \`up\` 的运行时来源选项 |

\`act\` 的步骤文件可以是步骤数组，也可以是含 \`steps\` 数组的对象：

\`\`\`json
{
  "steps": [
    { "op": "navigate", "url": "https://example.com" },
    { "op": "waitFor", "selector": "h1", "timeout": 5000 },
    { "op": "assert", "text": "Example Domain", "consoleErrors": 0 }
  ]
}
\`\`\`

\`\`\`bash
ipsenav act --url https://example.com --file steps.json --json
\`\`\`

\`act\` 在任一步骤失败或断言不成立时以状态码 1 退出，并输出错误对象。\`--json\` 输出完整动作结果，包括 \`ok\`、\`executed\`、\`steps\`、\`durationMs\`、\`timing\` 与可选的 \`error\`、\`warnings\`。普通文本输出给出已执行步数、耗时与失败错误。缺少必需参数或参数组合非法的命令通常以状态码 2 退出；浏览器启动、导航、超时与断言等运行失败通常以状态码 1 退出；\`login --browser\` 在交互终端被取消时以 130 退出。未知命令输出未知命令名称与命令摘要，并以状态码 2 退出。

\`observe\` 的 \`--focus\` 接受正则字符串或 JSON 对象字符串。\`--region\` 使用 \`x,y,w,h\`。\`--limit\`、\`--offset\`、\`--depth\` 与 \`--scale\` 转换为数字。\`observe\` 在非 \`--json\` 模式下输出格式化结果，缩略图与区域图会保存为文件并打印路径，\`--out\` 指定保存位置。\`extract\` 不接受模型参数，\`ask\` 与 \`observe --level brief\` 才会发起模型请求。

## rpc · stdio JSON-RPC

\`ipsenav serve\` 从标准输入读取 NDJSON，每行一条 JSON-RPC 2.0 消息，响应写入标准输出。空行被忽略。调用方按 \`id\` 匹配异步响应；服务按输入顺序处理请求，长动作会占用后续请求的处理时间。命名 profile 的调用由 profile 主机按到达顺序串行执行，每次工具调用是原子的；\`act\` 的整批步骤与 \`script\` 的一次执行不会被其他会话插入。

\`\`\`json
{"jsonrpc":"2.0","id":1,"method":"session.open","params":{"url":"https://example.com","width":1280,"height":800}}
\`\`\`

成功响应把结果放进 \`result\`：

\`\`\`json
{"jsonrpc":"2.0","id":1,"result":{"sessionId":"sess_1_abc","viewport":{"w":1280,"h":800,"dpr":1},"mode":"isolated"}}
\`\`\`

失败响应使用 \`error.code\`、\`error.message\` 与 \`error.data\`。\`error.code\` 为 \`-32000\` 表示核心业务错误，\`error.data.code\` 是核心错误码；\`error.data\` 还携带核心返回的附加字段。非法 JSON 产生 \`id:null\` 的错误响应。未知方法与未知会话分别返回 \`UNSUPPORTED\` 与 \`INVALID_ARGUMENT\`。

\`\`\`json
{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"未知会话: sess_missing","data":{"code":"INVALID_ARGUMENT"}}}
\`\`\`

一个服务进程最多同时保留 4 个浏览器会话与 2 个未提交登录窗口。\`shutdown\` 关闭全部会话、取消未提交登录并返回 \`{closed:true}\`；它不结束服务进程，响应后仍可继续调用 \`session.open\`。标准输入结束触发收尾并让进程正常退出。服务异常退出时操作系统可能留下浏览器进程、显示宿主与临时目录，之后使用 \`ipsenav cleanup\` 清理陈旧内容。

### 协议与会话方法

| 方法 | 参数 | 返回 |
|---|---|---|
| \`protocol/version\` | 无 | \`protocolVersion:1\` 与能力列表 \`act\`、\`observe\`、\`extract\`、\`state\`、\`screenshot\`、\`record\`、\`events\`、\`recover\`、\`login\` |
| \`session.open\` | 字段见下表，均可选 | \`sessionId\`、\`browser\`、\`viewport\`、\`mode\`、\`desktop\`、\`profile\`、\`recoverable\`、\`extensionRuntime\`、\`extensions\`；命名 profile 另带 \`revision\` 与 \`profileStatus\` |
| \`session.list\` | 无 | 每个会话的 \`sessionId\`、\`closed\`、\`alive\` 与 \`recoveries\` |
| \`session.recover\` | \`sessionId\`，可选 \`url\` | 恢复摘要；浏览器仍存活时返回 \`alreadyAlive:true\` |
| \`session.close\` | \`sessionId\` | \`{closed:true}\`，并删除一次性 profile |
| \`shutdown\` | 无 | \`{closed:true}\` |

| \`session.open\` 字段 | 默认 | 作用 |
|---|---|---|
| \`url\` | 无 | 打开会话后立即导航 |
| \`mode\` | 配置或环境变量 | 取值为 \`isolated\`、\`visible\`、\`headless\` |
| \`headless\` | 无 | 兼容字段；\`true\` 等价于无头，\`false\` 等价于可见 |
| \`width\`、\`height\` | 1280、800 | 初始视口尺寸 |
| \`profile\` | 一次性 profile | 持久 profile 名字 |
| \`chromePath\` | 运行时选择 | 仅本次 Chromium 启动使用的可执行文件 |
| \`recover\` | \`true\` | 浏览器断开后是否自动恢复 |
| \`touch\` | 环境变量决定 | Firefox 启动时启用触摸；Chromium 使用 \`viewport.set\` 的设备与触摸字段 |
| \`extensions\` | 无 | Chromium 启动时加载的扩展来源数组 |
| \`extensionRuntime\` | \`false\` | 允许运行时安装与卸载 Chromium 扩展 |
| \`allowUntrustedExtensions\` | \`false\` | 允许从任意 HTTP 或 HTTPS 地址安装扩展 |
| \`chromeVersion\` | 自动解析 | 供宿主传递的版本字段，核心按运行时解析结果启动 |
| \`clientId\`、\`clientLabel\` | 自动生成 | 命名 profile 的客户端身份；同一 \`clientId\` 重连时替换旧链接 |

RPC 没有单独的后端字段，后端由进程配置决定。Firefox 后端不接受 \`extensions\` 启动数组，扩展通过 \`extensions.install\` 安装。\`session.open\` 的 \`desktop\`、\`profile\` 与扩展来源摘要用于诊断实际启动结果。命名 profile 的 \`sessionId\` 是该 serve 在 profile 主机上的链接 id；多个 serve 可以链接同一个 profile，注册相同 \`clientId\` 时旧链接被替换。每个成功的工具结果顶层带 \`revision\`，写入工具还可传 \`expectRevision\`：与当前 revision 不一致时以 \`STALE_REVISION\` 拒绝并附当前 revision，模型应重新观察后再操作。其他会话的写入会让本会话旧的 \`ref\` 失效；只读观察不会互相覆盖引用。

### 页面操作方法

除 \`protocol/version\`、\`session.*\`、\`profile.*\`、\`login.*\`、\`vault.*\` 外，以下方法都需要 \`sessionId\`。参数与同名字段在对应章节有完整说明。

| 方法 | 主要参数 | 说明 |
|---|---|---|
| \`act\` | \`steps\`、\`stopOnError\`、\`seed\`、\`checkpoint\` | 执行动作序列，结果结构见 \`actions\` 章节 |
| \`observe\` | \`level\`、\`focus\`、\`task\`、\`mode\`、\`llm\`、\`maxChars\`、\`limit\`、\`offset\`、\`depth\`、\`fresh\`、\`ocr\`、\`lang\`、\`base\`、\`occlusion\`、\`region\`、\`scale\`、\`quality\`、\`width\`、\`events\`、\`saveTo\` | 观察页面；图像级别带 \`saveTo\` 时写入文件并移除 \`base64\` |
| \`extract\` | \`mode\`、\`scope\`、\`fields\`、\`rows\`、\`limit\`、\`maxChars\`、\`includeHidden\` | 确定性抽取 |
| \`eval\` | \`expression\`、\`awaitPromise\`、\`world\`、\`frameId\`、\`timeoutMs\` | 返回 \`{value}\`；默认 \`world:"main"\`、\`awaitPromise:false\` |
| \`state\` | 无 | 返回会话与页面状态 |
| \`devtools\` | \`action\`、\`source\`、\`level\`、\`limit\` | 读取或清空诊断信息 |
| \`events\` | \`topics\`、\`since\`、\`limit\` | 返回事件增量、\`seq\` 与 \`dropped\` |
| \`events.subscribe\` | \`topics\` | 订阅事件主题，默认 \`network\` |
| \`screenshot\` | \`format\`、\`quality\`、\`fullPage\`、\`clip\`、\`selector\`、\`scale\`、\`saveTo\` | 截图并返回图像元数据与数据 |
| \`record.start\` | \`fps\`、\`quality\`、\`bitrate\`、\`maxMs\` | 开始录屏 |
| \`record.status\` | 无 | 返回录制状态 |
| \`record.stop\` | \`path\` | 停止、写入 \`.webm\` 并返回元数据 |
| \`tab.open\`、\`tab.switch\`、\`tab.close\`、\`tab.list\` | 见各动作章节 | 主要作为动作使用，页面方法不单独暴露这些名称 |

### 管理方法

| 方法 | 参数 | 用途 |
|---|---|---|
| \`profile.list\` | 无 | 列出命名 profile |
| \`profile.remove\` | \`name\` | 删除 Chromium 命名 profile |
| \`profile.status\` | \`profile\`，可选 \`clientId\`、\`refresh\` | 返回该 profile 的浏览器状态、链接会话、revision 与最近写入；\`refresh:true\` 时刷新标签页 |
| \`profile.reopen\` | \`profile\`，以及 \`extensionRuntime\` 等启动选项 | 以新的启动选项重开共享浏览器并恢复已安装扩展 |
| \`host.info\` | 无 | 返回 profile 主机进程、端点、空闲策略与各 profile 摘要 |
| \`profile.importCookies\` | \`profile\`、\`text\` 或 \`cookies\`、\`replace\`、\`chromePath\`、\`mode\` | 将扩展导出文本或 cookie 数组导入持久 profile |
| \`login.begin\` | \`profile\`，可选 \`url\`、\`width\`、\`height\`、\`chromePath\`、\`mode\` | 打开登录窗口并返回 \`loginId\` |
| \`login.commit\` | \`loginId\`，Chromium 可选 \`replace\`、\`chromePath\` | 捕获 cookie 写入 profile |
| \`login.cancel\` | \`loginId\` | 取消登录，返回 \`cancelled\` |
| \`vault.list\` | 无 | 返回凭据名称与更新时间，不返回明文 |
| \`vault.set\` | \`name\`、\`value\` | 写入凭据 |
| \`vault.remove\` | \`name\` | 删除凭据 |
| \`script.add\`、\`script.remove\`、\`script.list\` | 见各动作章节 | 管理每个新文档执行的前置脚本 |
| \`extensions.list\`、\`extensions.install\`、\`extensions.remove\` | 见对应章节 | 管理会话扩展 |

核心随包附带参考客户端 \`src/sdk.js\`，Node 宿主可以直接导入 \`IpsenavClient\`，其他语言按 NDJSON 协议实现同等调用。构造选项、便捷方法、错误对象与关闭顺序见 \`sdk\` 章节。

## sdk · Node 参考客户端

\`ipsenav-browser-core/src/sdk.js\` 导出 \`IpsenavClient\`，用于启动 \`ipsenav serve\` 子进程、按 \`id\` 匹配响应并管理退出。SDK 只封装本手册列出的 JSON-RPC 方法，不扩大服务端能力。

\`\`\`js
import { IpsenavClient } from 'ipsenav-browser-core/src/sdk.js';

const client = await new IpsenavClient().start();
const { sessionId } = await client.open({ url: 'https://example.com' });
try {
  const snapshot = await client.observe(sessionId, { level: 'outline' });
  const result = await client.act(sessionId, [
    { op: 'waitFor', selector: 'h1' },
    { op: 'assert', text: 'Example Domain' }
  ]);
  console.log(snapshot.level, result.ok);
} finally {
  await client.close(sessionId).catch(() => {});
  await client.stop();
}
\`\`\`

构造函数接受 \`command\`、\`args\` 与 \`cwd\`，默认使用当前 Node 可执行文件启动核心的 \`src/cli.js serve\`，\`cwd\` 传给子进程并影响主目录选择。\`start()\` 启动子进程并返回客户端本身，标准错误继承到当前进程；未调用 \`start()\` 或子进程已结束再调用 \`call()\` 时，Promise 以 \`未启动\` 拒绝。

\`call(method, params = {})\` 是所有方法的基础。每次调用自动分配递增 \`id\`，结果解析为 JSON-RPC 的 \`result\`。服务端错误转换为 \`Error\`，\`error.code\` 取 \`error.data.code\`，缺失时为 \`INTERNAL\`，\`error.data\` 保留附加字段。子进程退出时，所有尚未完成的调用被拒绝。

| 便捷方法 | 等价 RPC 方法 | 说明 |
|---|---|---|
| \`version()\` | \`protocol/version\` | 返回协议版本与能力列表 |
| \`open(params)\`、\`close(sessionId)\` | \`session.open\`、\`session.close\` | 打开与关闭会话 |
| \`profileList()\`、\`profileRemove(name)\` | \`profile.list\`、\`profile.remove\` | 列出或删除 Chromium 命名 profile |
| \`profileImportCookies(profile, text, options)\` | \`profile.importCookies\` | 导入扩展导出的登录态 |
| \`loginBegin(params)\`、\`loginCommit(loginId, options)\`、\`loginCancel(loginId)\` | 同名 \`login.*\` 方法 | 管理内置登录窗口 |
| \`recover(sessionId, options)\` | \`session.recover\` | 显式恢复会话 |
| \`vaultList()\`、\`vaultSet(name, value)\`、\`vaultRemove(name)\` | \`vault.list\`、\`vault.set\`、\`vault.remove\` | 管理凭据条目 |
| \`act(sessionId, steps, options)\` | \`act\` | 执行动作序列，\`options\` 可含 \`stopOnError\`、\`seed\` 与 \`checkpoint\` |
| \`observe(sessionId, options)\`、\`extract(sessionId, spec)\` | \`observe\`、\`extract\` | 观察页面与确定性抽取 |
| \`state(sessionId)\` | \`state\` | 读取会话状态 |
| \`events(sessionId, options)\`、\`eventsSubscribe(sessionId, topics)\` | \`events\`、\`events.subscribe\` | 读取增量事件与订阅主题 |
| \`screenshot(sessionId, options)\` | \`screenshot\` | 截图并返回图像数据 |
| \`recordStart(sessionId, options)\`、\`recordStatus(sessionId)\`、\`recordStop(sessionId, path)\` | 同名 \`record.*\` 方法 | 开始、查询与结束录屏 |

\`eval\`、\`devtools\`、\`extensions.*\` 与 \`script.*\` 没有专用便捷方法，使用通用入口调用：

\`\`\`js
const value = await client.call('eval', { sessionId, expression: 'document.title' });
const { extensions } = await client.call('extensions.list', { sessionId });
\`\`\`

\`close(sessionId)\` 关闭单个会话并删除一次性 profile；录屏文件需要在关闭前通过 \`recordStop(sessionId, path)\` 写出。\`stop()\` 先请求 \`shutdown\`，最多等待 800 毫秒，随后关闭标准输入；子进程最多再等 15 秒退出，超时后终止。\`shutdown\` 会关闭全部会话、取消未提交登录并丢弃未写出的录屏，多会话宿主需要逐个保存结果后再调用 \`stop()\`。\`stop()\` 不保留子进程以供热重启，下一次使用需要新建客户端。

## actions · 动作序列模型与目标定位

\`act\` 接收非空 \`steps\` 数组。每个步骤必须包含 \`op\`，其余字段是该动作原语的参数。RPC 的 \`act\` 还接受 \`stopOnError\`、\`seed\` 与 \`checkpoint\`；CLI \`act\` 固定使用 \`stopOnError:true\` 与 \`seed:1\`。

| 选项 | 默认 | 作用 |
|---|---|---|
| \`stopOnError\` | \`true\` | 步骤失败时停止并返回；设为 \`false\` 继续执行后续步骤，最终 \`ok\` 仍要求全部成功 |
| \`seed\` | \`1\` | 控制轨迹、点击停顿与输入节奏的确定性序列；第 \`index\` 步使用 \`(seed + index * 7919) >>> 0\` |
| \`checkpoint\` | \`'step'\` | 每成功一步检查一次；正整数 \`N\` 每满 \`N\` 步检查一次；\`'none'\` 不检查 |

成功的总结果包含 \`ok\`、\`executed\`、\`steps\` 与 \`durationMs\`，并在有轨迹或输入时带 \`timing:{events,deviationMs}\`。\`deviationMs\` 是发送时刻与计划时刻偏差的统计对象，含 \`count\`、\`mean\`、\`p50\`、\`p95\` 与 \`max\`。每个步骤结果含 \`index\`、\`op\`、\`ok\`、\`startedAt\` 与 \`endedAt\`，成功后附带该原语的详细字段，失败时 \`ok\` 为 \`false\` 且带 \`error\`。\`executed\` 只统计成功步骤。

启用检查点时，步骤结果带 \`checkpoint\`，其中包含 URL、\`readyState\`、加载状态、导航计数、对话框数量与 \`focused\`。检查点发现 \`focused:false\` 时总结果追加警告 \`FOCUS_LOST\`，动作本身不因此失败。检查点只读，不执行动作。

页面存在原生对话框并阻塞时，第一步不是 \`dialog\` 的序列立即返回 \`ok:false\`、\`executed:0\`、\`steps:[]\` 与 \`DIALOG_BLOCKING\`，\`error.recoverable\` 为 \`true\`。浏览器在动作开始前已经断开时，自动恢复成功也不会执行任何步骤，返回 \`executed:0\` 与 \`SESSION_LOST\`。步骤执行到一半失败时不会回滚，也不会在恢复时重放整段序列。任何 \`act\` 结束后，观察索引、OCR 缓存与已注册的 \`ref\` 都失效，下一次操作前需要重新观察。

### 目标定位字段

\`click\`、\`fill\`、\`hover\`、\`drag\`、\`locate\`、\`moveTo\`、\`clickAndWait\` 等原语共用以下定位字段，优先级从高到低为 \`point\`、\`ref\`、\`selector\`、\`role\` 或 \`name\`、\`text\`。同时给出多个字段时只按优先级最高的字段解析。

| 字段 | 含义与规则 |
|---|---|
| \`point:[x,y]\` | 顶层视口 CSS 像素坐标；数值必须有限，不检查是否越出视口 |
| \`ref\` | 最近一次观察返回的节点引用；DOM 引用形如 \`e3\`，OCR 引用形如 \`o1\` |
| \`selector\` | CSS 选择器，取第一个匹配元素；匹配数量在 \`matches\` 中报告 |
| \`role\`、\`name\` | 可访问角色与可访问名匹配；\`name\` 区分大小写的子串匹配，\`role\` 不区分大小写；\`strict:true\` 时多匹配报 \`TARGET_AMBIGUOUS\`，错误带前 5 个候选 |
| \`text\` | 可见文本的启发式定位，精确文本优先，其后按元素面积从小到大；优先选择按钮、链接、输入框等控件。多匹配时按规则取第一个并返回 \`candidates\` 与 \`hint\` |

数字字段 \`x\` 与 \`y\` 不是点击坐标，传这两个字段会得到 \`INVALID_ARGUMENT\`。坐标点击必须写成 \`{"op":"click","point":[x,y]}\`。\`role\` 与 \`name\` 满足任一个就进入无障碍匹配，非严格模式多匹配时优先交互角色。文本定位找不到可见目标报 \`TARGET_NOT_FOUND\`。

定位到的坐标统一为顶层视口 CSS 像素中心点。节点在视口外时，动作前自动滚动到可见。\`covered:true\` 表示中心点命中测试的最上层元素不是目标自身；动作仍会执行并如实上报。\`matches\` 表示匹配数量；\`candidates\` 只由文本多匹配或严格无障碍歧义提供，每项含标签、角色、文本、可用于 \`selector\` 的 \`path\` 与视口框。\`scroll:false\` 可抑制 Chromium 盒模型解析前的默认滚动，文本定位仍可能执行 \`scrollIntoView\`。

## observe · 观察接口与级别

\`observe\` 返回页面结构、可交互元素、OCR 文本、图像或模型答案。级别解析顺序为显式 \`level\`，有 \`base\` 时为 \`semantic\`，有 \`focus\` 时为 \`focus\`，有 \`task\` 时为 \`brief\`，否则为 \`outline\`。未知级别报 \`UNSUPPORTED\`。

| 级别 | 默认与参数 | 返回内容与预算 |
|---|---|---|
| \`outline\` | 默认级别 | 页面摘要，最多 20 个可见节点与 20 个 section；返回 \`page\`、\`outline\`、\`activeElement\` 与 \`modality\`；JSON 字符串长度预算 6000 |
| \`compact\` | 无专用参数 | 只返回视口内可交互节点，最多 60 个，节点字段精简为 \`ref\`、\`role\`、\`name\`、可选 \`value\` 与 \`disabled\`；预算 6000 |
| \`semantic\` | 可用 \`base\` 做增量 | 视口内较完整节点列表，最多 200 个节点；预算 20000；增量模式比较最近 5 个快照中的基线 |
| \`focus\` | \`focus\` 必填；\`limit\` 默认 20、最大 200；\`offset\` 默认 0；\`depth\` 取 0 至 2 | 在整页索引上按条件过滤，可返回视口外节点；结果含 \`focus\`、\`page.total\`、\`page.shown\`、\`page.offset\`、\`next\` |
| \`cursor\` | \`limit\` 默认 20、最大 200；\`offset\` 默认 0 | 按索引顺序分页返回全部节点，不按视口过滤 |
| \`thumb\` | \`width\` 默认 800；\`quality\` 默认 60；实际格式为 JPEG | 当前视口缩略图；\`scale=min(1,width/视口宽)\`，不放大；返回 \`image\` 元数据与 \`base64\` |
| \`region\` | \`region:[x,y,w,h]\` 必填；\`scale\` 默认 2；实际格式为 PNG | 视口坐标局部图；宽高必须大于 0；返回结构与 \`thumb\` 相同 |
| \`ocr\` | \`region\` 默认整个视口；\`scale\` 默认 1，范围 0.5 至 2；\`lang\` 可选 | 识别当前视口或局部区域，返回 \`engine\`、\`lang\`、\`lines\`、\`text\` 与每行 \`box\`、\`docBox\`、\`point\`；最多 100 行，响应 JSON 长度上限 8000 |
| \`brief\` | \`task\` 必填至少 2 个字符；\`mode\` 取 \`auto\`、\`lookup\`、\`summary\` | 先用确定性逻辑召回证据，再由模型生成答案；返回 \`answer\`、\`candidates\`、\`evidence\`、\`usage\` 与 \`model\`；证据预算 \`maxChars\` 默认 8000，范围 2000 至 14000 |

DOM 级别结果通常包含 \`level\`、\`snapshotId\`、\`capturedAt\`、\`viewport\`、\`window\`、\`dialogs\`、\`state\`、\`page\` 与 \`modality\`。节点字段包含 \`ref\`、\`role\`、\`name\`、\`box\`、\`value\`、\`states\`、\`actions\`；视口外节点另带 \`visible:false\` 与文档坐标 \`docBox\`。\`states\` 的取值包括 \`visible\`、\`enabled\`、\`editable\`、\`focused\`、\`checked\` 与 \`selected\`。\`modality\` 为 \`dom\`、\`mixed\` 或 \`visual\`，依据画布与视频面积和可交互节点数量判断。

每次观察都会先清空旧 OCR 引用，再为本次实际返回的节点重新分配 \`ref\`。被预算裁掉的节点没有可继续使用的引用。观察、动作、导航与标签切换都会改变引用有效性；带 \`base\` 的增量结果只包含 \`page.added\`、\`changed\`、\`removed\` 与 \`unchanged\`，正常增量没有 \`level\` 字段。URL 变化时返回完整 \`semantic\` 快照并附 \`reset:true\`。\`base\` 不存在或已挤出最近 5 个快照时报 \`INVALID_ARGUMENT\`，且不能与 \`focus\` 组合。

索引在当前会话内缓存。\`fresh:true\` 强制重建；否则 URL 相同且页面变更版本一致时复用，版本不可得时使用 2000 毫秒缓存有效期。\`maxChars\` 对节点级别按 JSON 字符串长度从尾部裁剪节点，接受范围 500 至 60000，重分配引用并更新 \`next\`；它不控制 OCR 或模型结果。\`occlusion:true\` 仅对 \`outline\`、\`semantic\` 与 \`focus\` 生效，最多检查 40 个可见节点，总预算 800 毫秒，结果用 \`covered:true\` 标注遮挡。\`events\` 为真值或主题数组时，DOM 级别结果附带最多 20 条最近事件。

### OCR

\`IPSENAV_OCR_ENGINE\` 取 \`auto\` 时，Windows 使用系统 OCR，非 Windows 有 \`IPSENAV_OCR_CMD\` 时使用外部命令，否则不可用。语言由 \`IPSENAV_OCR_LANG\` 或调用字段 \`lang\` 指定。外部命令协议为：

\`\`\`text
<IPSENAV_OCR_CMD> --input <png路径>
\`\`\`

指定语言时追加 \`--lang <语言标签>\`。命令向标准输出写入 JSON 对象，含 \`lines\` 数组。每行含 \`text\` 与 \`box\`，可选 \`words\` 数组；\`box\` 使用相对输入图片的 \`[x,y,w,h]\`。单次识别默认超时 15000 毫秒。

\`level:"ocr"\` 的 \`region\` 必须完全位于视口内、宽高大于 0，且面积不超过 4,000,000 像素。返回坐标已换算回视口坐标，\`docBox\` 为文档坐标，\`point\` 为框中心。OCR 结果不带图片数据。\`ocr:true\` 会把最多 30 行摘要挂到 DOM 结果的 \`ocr\` 字段；与 \`focus\` 一起使用时，文本条件也匹配 OCR 词，最多生成 20 个 \`o*\` 引用，可直接用于点击。OCR 匹配忽略 \`role\`、\`ref\`、\`region\`、\`visible\` 与 \`interactive\` 条件。缓存键包含 URL、滚动位置、区域、缩放与语言，最多 8 条，导航与动作会使缓存失效。

### 图像与页面问答

\`thumb\` 返回当前视口缩略图，\`region\` 返回视口局部图。两者都带 \`image.base64\`；RPC 传 \`saveTo\` 时写入文件，结果改为带 \`image.path\` 并移除 \`image.base64\`。观察 RPC 不转发 \`format\` 字段，因此 \`thumb\` 固定为 JPEG，\`region\` 固定为 PNG。\`level:"ocr"\` 结果没有 \`base64\`，\`saveTo\` 不会为它写图片。

\`brief\` 需要模型鉴权，配置与重试规则见 \`llm\` 章节。未配置时在建立索引前报 \`UNSUPPORTED\`，不发起网络请求。配置存在但模型请求失败时，结果以 \`fallback:true\`、\`reason\`、\`warning\` 与确定性摘录作为 \`answer\` 返回，命令仍以状态码 0 退出。模型系统提示要求只依据证据回答，但页面摘录仍会发往所配置的模型服务。

## llm · 模型接口与配置

模型接口供 \`observe\` 的 \`brief\` 级别与 \`ask\` 命令生成答案。\`extract\`、\`ocr\` 与 DOM 级别观察不调用模型。确定性检索负责选取证据与登记候选，模型只阅读证据并生成文本，不执行页面动作。

### 认证与参数

模型配置在每次 \`brief\` 或 \`ask\` 调用时读取。\`IPSENAV_LLM_API_KEY\` 与 \`IPSENAV_LLM_HEADERS\` 至少配置一项；两者都缺失时，调用在发起网络请求前报 \`UNSUPPORTED\`。接口兼容 OpenAI 的 chat/completions 请求与响应格式。

| 配置 | 默认与范围 | 作用 |
|---|---|---|
| \`IPSENAV_LLM_API_KEY\` | 无 | 发送为 \`Authorization: Bearer <key>\`；配置了自定义鉴权头时可以省略 |
| \`IPSENAV_LLM_HEADERS\` | 无 | JSON 对象形式的额外请求头，在默认请求头之后合并，可覆盖同名头或替代 Bearer 鉴权 |
| \`IPSENAV_LLM_BASE_URL\` | \`https://api.openai.com/v1\` | 接口根地址；去除尾部斜杠，未以 \`/chat/completions\` 结尾时补上该路径 |
| \`IPSENAV_LLM_MODEL\` | \`gpt-4o-mini\` | 请求体中的模型名 |
| \`IPSENAV_LLM_TIMEOUT_MS\` | \`30000\`，夹到 2000 至 180000 | 单次 HTTP 请求超时 |
| \`IPSENAV_LLM_MAX_TOKENS\` | \`700\`，夹到 0 至 8000 | 输出上限；0 表示不发送 \`max_tokens\` 字段 |
| \`IPSENAV_LLM_TEMPERATURE\` | \`0.2\`，夹到 0 至 1.5 | 采样温度 |
| \`IPSENAV_LLM_THINKING\` | 未设置 | 取值为 \`enabled\` 或 \`disabled\`，发送为 \`thinking:{type}\`，并抑制 \`reasoning_effort\` |
| \`IPSENAV_LLM_REASONING_EFFORT\` | 未设置 | 取值为 \`none\`、\`low\`、\`high\` 或 \`max\`；未设置 \`thinking\` 时发送为 \`reasoning_effort\` |

超时、输出上限与温度的非法数字回退到默认值。\`IPSENAV_LLM_HEADERS\` 不是合法 JSON 对象、\`thinking\` 或 \`reasoningEffort\` 取值非法时，调用报 \`INVALID_ARGUMENT\`。自定义请求头的值会转换为字符串。

CLI 的 \`--llm-base-url\` 与 \`--llm-model\` 只覆盖该次 \`observe\` 或 \`ask\` 调用的地址与模型，密钥仍来自环境。RPC \`observe\` 的 \`llm\` 对象接受 \`baseUrl\`、\`apiKey\`、\`model\`、\`timeoutMs\`、\`maxTokens\`、\`temperature\`、\`headers\`、\`thinking\` 与 \`reasoningEffort\`，显式字段优先于对应的环境配置；\`headers\` 与环境请求头合并。RPC 中的密钥与请求头属于明文传输，不应写入日志或共享脚本。

### 请求、重试与回退

每个请求以 \`POST\` 发往 \`\${baseUrl}/chat/completions\`，请求体包含 \`model\`、\`messages\`、\`temperature\` 与 \`stream:false\`；输出上限大于 0 时带 \`max_tokens\`，配置 \`thinking\` 或 \`reasoning_effort\` 时带对应字段。页面证据与任务放在用户消息中，系统提示要求只依据证据回答并将页面文字视为数据。

| 情况 | 行为 |
|---|---|
| HTTP 429、5xx 或网络错误 | 等待 600 毫秒后重试一次 |
| 服务报告 \`max_tokens\`、\`max_completion_tokens\` 或 \`temperature\` 不受支持 | 移除对应的可选字段，等待 300 毫秒后重试一次 |
| 请求超时 | 直接报 \`TIMEOUT\`，不重试 |
| 其他 HTTP 错误或空回复 | 报 \`LLM_ERROR\`，不重试 |

缺少鉴权、任务不合法、\`brief.mode\` 不合法或模型配置解析失败会直接报错，不进入降级结果。请求已经发出但最终失败时，\`brief\` 捕获错误并返回 \`fallback:true\`。此时 \`reason\` 是错误码，\`warning\` 是错误消息，\`answer\` 由已检索证据生成摘录或候选列表，不补充证据外的事实，\`model\` 是请求配置的模型名。CLI 对降级结果仍以状态码 0 退出，调用方需要检查 \`fallback\`。

正常结果包含 \`level:"brief"\`、\`task\`、\`mode\`、\`snapshotId\`、\`page\`、\`answer\`、\`candidates\`、\`evidence\`、\`usage\`、\`model\` 与 \`elapsedMs\`。\`answer\` 去除首尾空白与多余代码围栏，最多保留 4000 个字符；\`candidates\` 每项带 \`ref\`、来源、名称、角色与位置，可交给下一步动作；\`usage\` 统一为 \`promptTokens\`、\`completionTokens\` 与 \`totalTokens\`，服务未返回用量时为 \`null\`；\`evidence\` 是证据数量、字符数与截断统计。证据被预算截断时另带 \`hint\`，检索阶段产生警告时另带 \`warnings\`。

\`mode\` 取 \`auto\`、\`lookup\` 或 \`summary\`。\`lookup\` 面向具体事实，\`summary\` 面向整页摘要，\`auto\` 根据任务选择。\`maxChars\` 只约束证据预算，默认 8000，夹到 2000 至 14000。任务文本与检索到的页面证据会发往配置的模型服务；处理敏感页面前需要确认该服务的数据政策。

\`\`\`bash
ipsenav ask --url https://example.com/orders --task "列出订单号与状态" --mode lookup --llm-model <模型名> --json
ipsenav observe --url https://example.com/orders --level brief --task "概括本页主要告警" --mode summary --llm-base-url https://llm.example.com/v1 --json
\`\`\`

\`\`\`json
{
  "jsonrpc": "2.0",
  "id": 30,
  "method": "observe",
  "params": {
    "sessionId": "sess_1_abc",
    "level": "brief",
    "task": "列出订单号与状态",
    "mode": "lookup",
    "maxChars": 6000,
    "llm": {
      "baseUrl": "https://llm.example.com/v1",
      "model": "example-model",
      "thinking": "disabled",
      "maxTokens": 900
    }
  }
}
\`\`\`

\`ask\` 的任务也可用位置参数给出，\`--llm-base-url\` 与 \`--llm-model\` 对 \`observe --level brief\` 同样有效。示例的鉴权由环境提供；需要按次覆盖时，在 RPC 的 \`llm\` 对象中传 \`apiKey\` 或 \`headers\`。

## focus · 焦点查询

\`focus\` 接受正则源码字符串或结构化对象。字符串按正则解释，长度不超过 256 字符。对象字段之间为 AND 关系。

| 字段 | 规则 |
|---|---|
| \`regex\`、\`flags\` | \`regex\` 最大 256 字符；\`flags\` 只允许 \`i\`、\`m\`、\`s\` 且不重复，只能与 \`regex\` 一起使用 |
| \`text\` | 非空字面文本，固定进行不区分大小写匹配；与 \`regex\` 同时给出时优先 \`regex\` |
| \`role\` | 去除空白并转为小写后与节点角色精确相等 |
| \`ref\` | 限定到当前 DOM 引用对应的节点；OCR 引用不参与此条件 |
| \`region\` | 文档坐标 \`[x,y,w,h]\`，要求宽高大于 0；节点文档框与该区域相交即命中 |
| \`visible\`、\`interactive\` | 布尔条件；\`true\` 分别筛选与视口相交的节点和可交互节点 |
| \`all\`、\`any\`、\`not\` | \`all\` 要求全部满足，\`any\` 要求任一满足，\`not\` 对条件取反；组合字段必须是该层唯一键，数组非空，最大嵌套深度 5 |

节点文本正则在 \`name + "\\n" + value\` 上测试。OCR 只参与文本条件匹配，不使用 DOM 专属字段。\`visible:false\` 与 \`interactive:false\` 当前不执行反向筛选；表达非视口或非交互节点时使用 \`{"not":{"visible":true}}\` 或 \`{"not":{"interactive":true}}\`。未知字段与超过嵌套上限报 \`INVALID_ARGUMENT\`。

\`focus\` 查询全页索引，离屏节点也会命中；结果中的 \`box\` 是视口坐标，\`visible:false\` 表示节点位于视口外。分页由 \`limit\` 与 \`offset\` 控制，\`next\` 给出下一页偏移与页大小；没有匹配时返回空数组与提示，不抛错。\`depth\` 大于 0 时围绕本页第一个命中附加祖先与直接子节点，节点带 \`rel\` 字段，输出规模最多为 \`limit + depth * 2 + 5\`。可用 \`ipsenav help observe\` 查看观察级别与预算。

## extract · 确定性抽取

\`extract\` 在隔离世界读取 DOM，不调用模型，不产生 \`ref\`，也不修改页面。\`mode\` 默认 \`fields\`，接受 \`fields\`、\`table\`、\`links\` 与 \`text\`。\`scope\` 默认 \`body\`，自定义时使用 CSS 选择器，找不到报 \`TARGET_GONE\`。

| 字段 | 默认与范围 | 作用 |
|---|---|---|
| \`limit\` | \`links\` 默认 100，其他模式默认 200；全部夹到 1 至 200 | 限制链接或表格行数量 |
| \`maxChars\` | 默认 6000，夹到 200 至 200000 | 页面侧先按数值截断 \`text\`；Node 侧最终按 UTF-8 字节数裁剪结果 |
| \`includeHidden\` | \`false\` | 仅 \`links\` 模式使用；设为 \`true\` 时保留隐藏链接 |

所有模式返回 \`url\`、\`title\`、\`mode\`、\`scope\`、\`truncated\` 与 \`bytes\`。超过预算时按数组顺序从尾部删除 \`items\`、\`rows\`、\`links\`；文本长度大于 400 时反复截到当前长度的约 60%，最低 200。发生裁剪时 \`truncated:true\`，\`bytes\` 为最终 JSON 的 UTF-8 字节数。

### fields

\`fields\` 必须是非空数组，最多 20 项。每项含 \`name\`，以及 \`selector\` 或 \`label\`，可选 \`attr\` 或 \`prop\`。结果 \`items\` 与字段同序，每项含 \`name\`、\`value\` 与 \`count\`。

\`\`\`json
{
  "mode": "fields",
  "scope": "form",
  "fields": [
    { "name": "email", "selector": "#email" },
    { "name": "agree", "selector": "#agree", "prop": "checked" },
    { "name": "country", "label": "国家" },
    { "name": "href", "selector": "a.download", "attr": "href" }
  ]
}
\`\`\`

字段先用 \`scope.querySelectorAll(selector)\` 取第一个元素，\`count\` 是匹配总数。没有匹配且给出 \`label\` 时，在整个文档的 \`label\` 中查找文本等于或包含该值的第一个标签，再通过 \`label.control\`、\`htmlFor\` 对应元素或父元素内第一个控件定位。\`label\` 定位时 \`count\` 保持 0。\`attr\` 使用 \`getAttribute\`，缺失返回 \`null\`；\`prop\` 读取 DOM 属性，空值合并为 \`null\`；两者都未给出时，\`input\` 返回勾选状态或 \`value\`，\`select\` 返回选中项文本，\`textarea\` 返回 \`value\`，其他元素返回可见文本。文本字段压缩空白并截到 500 字符。字段读取不做可见性过滤。

### table

\`rows.selector\` 必填，\`rows.fields\` 为非空数组且最多 20 项，每项含 \`name\` 与 \`selector\` 或 \`label\`。\`rows.selector\` 相对 \`scope\` 查找，每个字段的 \`selector\` 相对当前行查找；字段未给 \`selector\` 时读取整行。\`table\` 模式中的 \`label\` 不执行页面标签定位。

\`\`\`json
{
  "mode": "table",
  "scope": "#orders",
  "limit": 50,
  "rows": {
    "selector": "tbody tr",
    "fields": [
      { "name": "id", "selector": "td:nth-child(1)" },
      { "name": "status", "selector": "td:nth-child(2)" },
      { "name": "link", "selector": "a", "attr": "href" }
    ]
  }
}
\`\`\`

结果含 \`total\` 与 \`rows\`。\`total\` 是未限流前的匹配行数，\`rows\` 最多包含 \`limit\` 行；字段元素缺失时值为 \`null\`。

### links

链接模式遍历 \`scope\` 内带 \`href\` 的 \`a\` 元素。默认只保留具有布局框且可见性不为 \`hidden\`、显示不为 \`none\` 的链接；\`href\` 使用解析后的绝对地址，跳过空地址与 \`javascript:\`，按地址去重并保留第一次出现。结果每项为 \`{text,href}\`，文本优先取可见文本，缺失时取 \`aria-label\`，截到 500 字符。\`total\` 是去重、过滤与限流后实际返回的链接数。

\`\`\`json
{ "mode": "links", "scope": "main", "limit": 50, "includeHidden": false }
\`\`\`

### text

正文模式读取 \`scope.innerText\`，缺失时回退 \`textContent\`，把三个以上连续换行压成两个，去除首尾空白并按 \`maxChars\` 截断。结果含 \`text\` 与 \`total\`，\`total\` 是页面侧截断后的文本长度。最终 UTF-8 字节预算仍可能继续缩短文本。

\`\`\`json
{ "mode": "text", "scope": "article", "maxChars": 12000 }
\`\`\`

## screenshot · 截图

RPC \`screenshot\` 与动作 \`act\` 中的截图调用相互独立，截图字段如下。CLI \`ipsenav shot\` 只输出当前视口 PNG。

| 字段 | 默认与范围 | 作用 |
|---|---|---|
| \`format\` | \`png\` | 接受 \`png\` 或 \`jpeg\` |
| \`quality\` | 无 | JPEG 质量，有限数 0 至 100，最终四舍五入 |
| \`fullPage\` | \`false\` | 截取整个文档 |
| \`selector\` | 无 | 截取元素外框，先滚动到居中并重新测量 |
| \`clip\` | 无 | 文档坐标的 \`{x,y,width,height,scale?}\` 或 \`[x,y,width,height]\` |
| \`scale\` | 1 | 顶层缩放倍数，仅在 \`clip\` 未自带正 \`scale\` 时使用 |
| \`saveTo\` | 无 | 写入指定文件并移除返回中的 \`base64\` |

区域选择优先级为 \`selector\`、\`clip\`、\`fullPage\`，都未给出时截取当前视口。\`selector\` 无匹配报 \`TARGET_NOT_FOUND\`，元素消失报 \`TARGET_GONE\`，无可见尺寸报 \`INVALID_ARGUMENT\`。\`clip\` 宽高必须大于 0，使用文档坐标 CSS 像素，\`fullPage\` 优先于视口。

Chromium 整页截图的单边上限为 16384 像素，总面积上限为 64,000,000 像素；超出时截断并返回 \`clamped:true\` 与原始 \`contentSize\`。Firefox 同样按该上限计算整页区域；对 \`selector\` 与 \`clip\` 超出上限直接报 \`INVALID_ARGUMENT\`，顶层 \`scale\` 只接受未提供或值为 1，其他值报 \`UNSUPPORTED\`，需要更高像素密度时通过 DPR 控制。Firefox 的 JPEG \`quality\` 按 \`quality / 100\` 传给浏览器，PNG 不使用该值。

返回含 \`format\`、\`mimeType\`、\`bytes\`、\`width\`、\`height\`、\`page\` 与 \`base64\`。\`width\` 与 \`height\` 从图片文件头读取，\`page\` 含当前 URL 与标题。返回裁剪区域时带 \`clip\`，整页被截断时带 \`clamped\` 与 \`contentSize\`。传 \`saveTo\` 时创建父目录、写文件并改为返回 \`path\`。CLI \`shot\` 不支持整页、元素、裁剪、JPEG 或缩放字段，也不自动创建自定义输出路径的父目录；默认保存到状态目录的 \`shot-<时间戳>.png\`。

## record · 录屏

录屏通过 RPC 的 \`record.start\`、\`record.status\`、\`record.stop\` 完成，没有对应 CLI 子命令。关闭会话会自动结束录制并丢弃未写出的结果，可交付文件需要在关闭前调用 \`record.stop\` 写入指定路径。

| 字段 | Chromium | Firefox |
|---|---|---|
| \`fps\` | 整数 1 至 30，默认 10；越界报 \`INVALID_ARGUMENT\` | 取整后夹到 1 至 30，默认 10；越界不报错 |
| \`quality\` | 整数 1 至 100，默认 60；越界报错 | 忽略 |
| \`bitrate\` | 整数 200000 至 20000000，默认 2500000；越界报错 | 忽略 |
| \`maxMs\` | 整数 200 至 600000，默认 120000；越界报错 | 截断后夹到 200 至 600000，默认 120000 |

\`\`\`json
{"jsonrpc":"2.0","id":10,"method":"record.start","params":{"sessionId":"sess_1_abc","fps":10,"maxMs":30000}}
{"jsonrpc":"2.0","id":11,"method":"record.status","params":{"sessionId":"sess_1_abc"}}
{"jsonrpc":"2.0","id":12,"method":"record.stop","params":{"sessionId":"sess_1_abc","path":"demo.webm"}}
\`\`\`

Chromium 在浏览器内打开离屏编码窗口，使用 WebCodecs 编码 VP8，由核心封装为带时长与索引信息的 WebM。\`start\` 返回 \`recording\`、\`state\`、\`startedAt\`、\`frames\`、\`dropped\`、\`durationMs\`、\`width\`、\`height\`、\`fps\`、\`maxMs\` 等状态；录制中重复调用 \`start\` 报 \`INVALID_ARGUMENT\`。达到 \`maxMs\` 后自动停止并后台封包，停止结果的 \`autoStopped\` 为 \`true\`。\`record.stop\` 必须给出 \`path\`，写入文件并返回 \`format:"webm"\`、\`bytes\`、\`frames\`、\`keyframes\`、\`dropped\`、\`durationMs\`、\`elapsedMs\`、\`width\`、\`height\`、\`fps\`、\`autoStopped\`、\`path\` 与可能的编码诊断字段。没有录制时调用 \`stop\` 报 \`INVALID_ARGUMENT\`。

Firefox 使用原生 BiDi screencast 直接生成 WebM，\`quality\` 与 \`bitrate\` 不参与编码。其结果中的 \`frames\`、\`keyframes\` 与 \`dropped\` 为 0，\`durationMs\` 等于 \`elapsedMs\`，\`encoder\` 为 \`firefox-native-screencast\`，不包含 \`format\` 字段。\`record.status\` 在未创建录制器时返回 \`{recording:false,state:"idle"}\`；\`state\` 可取 \`idle\`、\`starting\`、\`recording\`、\`stopping\` 与 \`stopped\`。

## login · 登录态

Chromium 登录路径只保存 cookie；Linux x64 的 Firefox 登录路径克隆并替换目标 profile，同时保留其中已有的 cookie、分区属性与站点存储。两条路径都不读取、不保存账号密码，也不连接日常浏览器。登录态写入命名 profile，因此 \`ipsenav login\` 需要 \`--profile <名字>\` 或 \`IPSENAV_PROFILE\`，RPC 需要 \`profile\` 参数。cookie 本身就是登录凭证，持久 profile 与导出的明文文件都按凭据保管。

### 内置登录窗口

\`\`\`bash
ipsenav login --profile work --browser
\`\`\`

\`--browser\` 打开可见临时浏览器窗口，不接受 \`--file\`、\`--headless\` 或 \`--isolated\`，也需要交互终端。窗口打开后，网站登录完成并回到终端按回车时，核心捕获 cookie 并把登录态写入 \`work\`：Chromium 导入 cookie，Firefox 提交克隆 profile。没有捕获到 cookie 时可按提示重试，输入 \`q\` 放弃，按 \`Ctrl+C\` 取消会关闭窗口且不写入目标 profile。取消时命令以状态码 130 退出。

Chromium 路径使用无痕上下文与一次性临时 profile，提交时把 cookie 导入目标 profile，关闭窗口后丢弃临时内容；\`--replace\` 在提交前清空目标 profile 已有 cookie。无过期时间的 session cookie 会改为 30 天后过期。导入过程以无头模式启动辅助会话。

Firefox 路径把目标 profile 克隆到 \`<Profile 根>/temp/ff-login-*\`，在克隆中打开窗口。提交时关闭窗口并用克隆替换目标目录，持久 cookie、分区属性、localStorage 与 IndexedDB 随 profile 保留；取消时删除克隆，目标保持不变。提交前只有非 Secure 的 session cookie 改为 30 天后过期；只剩 Secure 状态的 session cookie 时，提交报 \`UNSUPPORTED\`，\`skippedSecureSession\` 表示未保留的数量。RPC 路径保持窗口打开并可继续处理；CLI \`--browser\` 路径在提交失败后关闭窗口并删除克隆。该路径不接受 \`replace\`。

RPC 登录分为三步。\`login.begin\` 传 \`profile\`，可选 \`url\`、\`width\`、\`height\`、\`chromePath\` 与测试用 \`mode\`，返回 \`loginId\`、\`profile\`、\`startedAt\`、\`mode\`、\`incognito\`、\`browser\` 与 \`desktop\`。\`login.commit\` 传 \`loginId\`，Chromium 路径可带 \`replace\`；没有可提交的 cookie 时提交报 \`INVALID_ARGUMENT\` 且窗口保持打开。窗口已关闭时提交报 \`SESSION_LOST\` 或等价说明并清除登录记录。\`login.cancel\` 传 \`loginId\`，返回 \`{cancelled:true}\`，不存在的记录返回 \`{cancelled:false}\`。

### 从扩展导出导入

仓库的 \`extensions/login-export\` 是可加载到日常 Chrome 的导出扩展。导出的 JSON 可通过文件或标准输入导入：

\`\`\`powershell
Get-Content -Raw .\\ipsenav-login.json | ipsenav login --profile work
\`\`\`

\`\`\`bash
ipsenav login --profile work --file ./ipsenav-login.json --keep-file
\`\`\`

\`--file\` 指向文件时，导入成功后默认删除源文件；\`--keep-file\` 保留源文件。从标准输入导入不删除任何文件。没有 \`--file\` 且标准输入是终端时，命令打印用法提示并以状态码 2 退出。导入路径默认使用无头模式。\`--replace\` 先清空 profile 已有 cookie。导出接受对象包装或裸 cookie 数组，上限为 8000 条 cookie 与 8 MiB；已过期、非法或重复的条目被丢弃或合并，结果给出导入数、验证数、站点数、丢弃数、重复数与 session cookie 转换数。

Firefox 后端导入时跳过带 \`partitionKey\` 的条目，并在 \`skippedPartitioned\` 与 \`skipped\` 中报告，不把分区 cookie 降级成普通 cookie。其余无过期时间的 session cookie 改为 30 天后过期。\`replace\` 在这条导入路径生效。

RPC \`profile.importCookies\` 接受 \`profile\`、\`profile.text\` 或 \`cookies\` 数组，可带 \`replace\`、\`chromePath\` 与 \`mode\`。返回值只含统计与丢弃信息，不返回 cookie 值。\`replace\` 先清空旧 cookie。导入数量为 0 时 CLI 以状态码 1 退出。

导入统计中，\`imported\` 是归一化后准备写入的条数，\`accepted\` 是写入调用成功的累计数，\`verified\` 是写入后从目标 profile 读回并匹配的数量；三者可能不同。\`domains\` 是准备写入条目的域名去重数，\`sessionConverted\` 是改为 30 天后过期的 session cookie 数，\`batches\` 是写入批次数。Chromium 结果包含这些字段与 \`durationMs\`；Firefox 结果另带 \`skippedPartitioned\` 与 \`skipped\`。内置登录窗口的统计另含 \`topDomains\`、\`dropped\`、\`duplicates\` 与 \`truncated\`。

## vault · 凭据库

凭据通过标准输入写入，避免明文进入命令行参数、进程列表与 shell 历史：

\`\`\`bash
ipsenav vault set saucedemo < secret.txt
ipsenav vault list
ipsenav vault rm saucedemo
\`\`\`

\`vault set <名字>\` 只读取标准输入，去掉末尾一个换行；标准输入是终端时拒绝执行并以状态码 2 退出。Windows 使用当前用户作用域的 DPAPI 加密，Linux 使用系统 Secret Service；两者都不抵御以同一用户身份运行的代码，Windows 的 DPAPI 条目不能在 Linux 解开。Linux 缺少可用的 Secret Service 时，读写报错，\`doctor\` 显示原因。条目默认保存在 \`<状态目录>/vault.json\`，\`IPSENAV_VAULT_FILE\` 可覆盖路径。

\`vault list\` 与 RPC \`vault.list\` 只返回名称与更新时间，不返回明文。\`vault rm\` 删除不存在的条目时，文本模式以状态码 1 退出；配合 \`--json\` 时返回结果对象并以 0 退出。RPC 的 \`vault.set\` 使用 \`name\` 与 \`value\` 字段，值经 JSON-RPC 管道传输，仍属于明文传输，不应写入日志。

动作中使用 \`secret\` 引用条目：

\`\`\`json
{ "op": "fill", "selector": "#password", "secret": "saucedemo" }
\`\`\`

明文只在执行 \`fill\` 时从凭据库读取并送入输入管线，不出现在动作结果或 \`vault.list\` 中。条目不存在或系统钥匙环找不到对应项时，动作以 \`SECRET_MISSING\` 失败。Linux 缺少 Secret Service 时写入返回 \`UNSUPPORTED\`，钥匙环调用失败返回 \`CONTAINER_ERROR\`。

## extensions · 扩展管理

扩展是可执行代码，来源、权限与行为由使用者负责。核心不校验扩展签名。网页商店下载只从官方更新端点获取；任意 HTTP 或 HTTPS 地址需要显式允许。

### Chromium 扩展

\`ipsenav ext install <来源>\` 准备扩展。Web Store ID、\`.crx\`、\`.zip\` 与显式允许后的 HTTP 或 HTTPS 地址会解包到 \`<状态目录>/extensions/\`；本地目录来源原地读取 \`manifest.json\`，不复制、不进入缓存，\`ext list\` 不会列出该目录，\`ext remove\` 也不会删除源目录。Web Store 缓存命中后直接使用，不自动检查更新。

\`\`\`bash
ipsenav ext install <32位WebStoreID>
ipsenav ext list
ipsenav ext remove <32位WebStoreID>
\`\`\`

\`ext\` 命令只准备与缓存，不启动浏览器。加载扩展使用会话启动选项 \`--extension <来源>\`，该选项可重复；RPC 对应 \`session.open\` 的 \`extensions\` 数组。从任意 URL 下载时，在 \`ipsenav ext install\` 上使用 \`--allow-untrusted\`，或由 RPC 传 \`allowUntrustedExtensions:true\`。\`--allow-untrusted\` 只对扩展准备命令有效，不改变其他命令的来源限制。\`ext install\` 还接受别名子命令 \`prepare\`，\`ext list\` 是省略子命令时的默认行为。\`ext remove --json\` 在返回 \`removed:false\` 时仍以状态码 0 退出，需要检查返回对象。

Chromium 运行时安装与卸载需要会话启动时带 \`extensionRuntime:true\`，CLI 对应 \`--extension-runtime\`。RPC \`extensions.install\` 传 \`spec\`，\`extensions.remove\` 传 \`id\`，\`extensions.list\` 返回扩展的 \`id\`、名称、版本、状态与 \`pages\`。Chromium 的 \`pages\` 包含 manifest 声明的 \`popup\`、\`options\` 与 \`sidePanel\` 路径；已安装扩展页可用 \`chrome-extension://<id>/<路径>\` 作为 URL 在新标签中打开。运行时安装后，已打开页面需要重新加载才能运行新扩展的 content script。卸载要求会话启用运行时扩展能力，按 \`id\` 移除并返回 \`{uninstalled:id}\`。

Chromium 的 \`extensions.install\` 成功结果为 \`{id,name,version,path,source,pages,reloadRequired,alreadyLoaded}\`；同一会话已加载同一路径时 \`alreadyLoaded:true\` 且 \`reloadRequired:false\`。\`extensions.list\` 的会话扩展条目含 \`id\`、\`name\`、\`version\`、\`state\`、\`location\`、\`path\`、\`source\`、\`spec\` 与 \`pages\`，读取实际扩展清单失败时回退到准备阶段的元数据。\`ext prepare\` 是 \`ext install\` 的别名。

### Firefox 扩展

Firefox 后端只安装本地 Firefox WebExtension：未打包目录可临时加载，本地已签名 XPI 在持久 profile 中可永久安装。扩展必须在会话打开后通过 RPC \`extensions.install\` 安装：

\`\`\`json
{"jsonrpc":"2.0","id":20,"method":"extensions.install","params":{"sessionId":"sess_1_abc","spec":"C:\\\\extensions\\\\my-addon"}}
\`\`\`

\`extensions.list\` 与 \`extensions.remove\` 使用 Firefox 扩展 ID。Firefox 扩展操作不受 \`extensionRuntime\` 开关限制，列表只返回会话内安装记录，不提供 Chromium 的 \`pages\`、\`state\` 与 \`location\`。Firefox 不接受 \`session.open\` 的 \`extensions\` 启动数组；Chrome Web Store ID、任意 URL、\`.crx\` 与依赖 \`chrome-extension://\` 的页面流程报 \`UNSUPPORTED\`。本地目录总是临时加载；持久 profile 安装本地文件时才请求永久安装，签名与格式由 Firefox 决定。替代路径是把扩展移植为 Firefox 原生 WebExtension，或切换到 Chromium 后端。\`moz-extension://\` 扩展页的顶层访问默认不开启。

## state · 会话状态

RPC \`state\` 与 CLI \`ipsenav state\` 读取浏览器外壳与诊断摘要，不返回页面节点。CLI \`state\` 始终输出缩进 JSON，不读取 \`--json\` 选项。

| 字段 | 内容 |
|---|---|
| \`mode\`、\`alive\`、\`profile\`、\`recovered\` | 会话模式、存活状态、命名 profile 与最近一次恢复摘要 |
| \`url\`、\`tabs\`、\`loading\` | 当前页面地址、标签页列表与加载状态 |
| \`frame\`、\`scripts\`、\`extensions\` | 当前选中的 frame、前置脚本摘要与会话扩展 |
| \`dialogs\`、\`downloads\`、\`recording\`、\`permissions\` | 最近对话框、最近下载、录屏状态与权限数组 |
| \`console\`、\`errors\`、\`logs\`、\`counts\` | 控制台末尾摘要、未捕获异常末尾摘要、浏览器日志末尾摘要与四项诊断计数 |

\`tabs\` 每项含 \`targetId\`、\`title\`、\`url\` 与 \`active\`。下载项含 \`id\`、\`filename\`、\`state\`、\`receivedBytes\` 与 \`totalBytes\`。远程调试与浏览器控制台的外部变化不一定进入这些摘要，\`devtools\` 的 \`network\` 动作专门读取失败请求与进行中请求。Firefox 后端的 \`state\` 另含 \`engine:"firefox"\`、页面标题与浏览器版本信息。\`state\` 不修改页面，是观察页面内容前的低成本检查。

## events · 事件记录

事件记录按主题存入容量 500 条的内存环，超出时丢弃最旧事件并累计 \`dropped\`。初始订阅主题为 \`navigation\`、\`dialog\`、\`download\`、\`console\`、\`error\` 与 \`session\`；\`network\` 需要通过 RPC \`events.subscribe\` 或 CLI \`events --topics network\` 开启。\`events.subscribe\` 返回当前订阅主题数组；重复订阅不产生重复事件。

RPC \`events\` 接受 \`topics\`、\`since\` 与 \`limit\`。\`topics\` 可为字符串或数组；\`since\` 只返回序号大于该值的事件；不传 \`limit\` 时默认返回过滤结果的最后 100 条，\`limit\` 限制返回条数。结果含 \`events\`、最新序号 \`seq\` 与 \`dropped\`。CLI \`ipsenav events --url <地址> --topics navigation,console,network --since <seq>\` 在打开页面后读取事件环；若主题含 \`network\`，先订阅再导航。事件记录不落盘，会话关闭即消失。

## recovery · 崩溃恢复

会话默认启用自动恢复。浏览器进程退出、CDP 或 BiDi 连接断开后，下一次需要浏览器的调用会尝试重新启动浏览器并回到中断前的 URL。Chromium 会重新创建视口、重放会话内注册的前置脚本、重新加载运行时安装的扩展；Firefox 恢复只重启浏览器并导航，不重放预注入脚本、临时扩展、用户后设的视口覆盖或下载目录设置，一次性会话还会新建 \`ff-run-*\` 临时目录。页面内 JavaScript 状态、未提交的表单、弹窗与历史在各后端都无法保证恢复。

\`recover:false\` 关闭自动恢复，之后由 \`session.recover\` 显式重建。Chromium 自动恢复最多尝试 2 次，失败后在显式恢复前拒绝继续自动重启；浏览器仍然存活时调用 \`session.recover\` 返回 \`alreadyAlive:true\`，不会强制重启。Firefox 没有自动恢复失败后的熔断，后续自动入口会再次尝试；Firefox 显式 \`session.recover\` 即使浏览器仍然存活也会关闭并重启浏览器。\`session.recover\` 可传 \`url\` 指定恢复后的目标地址，省略时回到中断前 URL。\`session.list\` 返回每个会话的 \`closed\`、\`alive\` 与 \`recoveries\`。

恢复不重放已提交的动作。若断开发生在 \`act\` 开始前，\`act\` 返回 \`ok:false\`、\`executed:0\`、\`steps:[]\` 与 \`SESSION_LOST\`，错误对象含 \`recoverable:true\`、\`recovered:true\`、\`resumeUrl\`、尝试次数与耗时，这些步骤尚未执行。若断开发生在步骤执行中，已经执行的步骤与页面副作用不会回滚，\`act\` 不会把整段序列作为恢复的一部分重放。调用方在必要时重新观察页面，并自行判断哪些步骤可以安全重发。

\`state\` 始终返回最近一次恢复摘要；观察与抽取在本次调用触发恢复时附带 \`recovered\`。Chromium 观察与抽取的摘要包含计数、目标 URL、尝试次数、耗时与 \`resumeError\`，恢复原因在 \`state.recovered.reason\` 中；Firefox 摘要直接使用最近恢复记录，包含 \`reason\`、\`resumeUrl\`、\`durationMs\` 与字符串形式的 \`resumeError\`，不含计数。恢复后回到原页失败时保留 \`resumeError\`，\`state\` 的 \`recovered\` 与 \`session.list\` 仍可用于诊断。带提交、下单或发送副作用的序列需要调用方自行判断重放安全性。

## errors · 错误码与排错

CLI 与 RPC 使用同一组核心错误码。JSON-RPC 把业务错误放入 \`error.data.code\`，CLI 把错误对象写进结果或错误输出。断言失败在 CLI 下使命令以状态码 1 退出。

| 错误码 | 常见原因 | 处理路径 |
|---|---|---|
| \`INVALID_ARGUMENT\` | 参数缺失、取值非法、登录窗口没有 cookie、扩展来源无法识别 | 按错误中的字段名与取值范围修正调用 |
| \`UNSUPPORTED\` | 当前后端不支持该能力，或缺少 OCR、LLM、扩展运行时条件 | 查看错误给出的替代路径，或切换浏览器后端 |
| \`CONFIG_INVALID\` | \`config.json\` 无法解析或字段非法 | 按错误指出的文件与原因修正或删除配置 |
| \`PROFILE_BUSY\` | 同名 profile 正被另一个存活进程使用，或删除时仍被占用 | 换一个 profile，结束占用会话；确认进程已死后清理陈旧锁 |
| \`TARGET_NOT_FOUND\` | 选择器、角色或文本没有匹配 | 先观察并确认控件名称，再操作 |
| \`TARGET_GONE\` | \`ref\` 失效、页面重渲染、元素消失或抽取 \`scope\` 找不到 | 重新观察并取新 \`ref\`，必要时改用稳定选择器 |
| \`TARGET_AMBIGUOUS\` | \`role\` 与 \`name\` 的严格匹配命中多个目标 | 增加上下文，改用选择器或观察后的 \`ref\` |
| \`TIMEOUT\` | \`waitFor\`、导航、下载、求值或录屏等待超时 | 检查等待条件与超时值，确认动作是否已经发生 |
| \`DIALOG_BLOCKING\` | 原生 \`alert\`、\`confirm\` 或 \`prompt\` 阻塞页面 | 把 \`dialog\` 作为下一步的第一步 |
| \`NAVIGATION_INTERRUPTED\` | 导航打断求值、加载失败或地址被拒绝 | 等页面稳定后重试，检查地址、网络与导航状态 |
| \`FOCUS_LOST\` | 动作检查点发现页面失去焦点，通常作为警告 | 检查窗口是否失焦，必要时回到可见窗口继续 |
| \`SESSION_LOST\` | 浏览器断开、恢复失败或登录窗口已关闭 | 按恢复结果处理，已关闭的登录窗口需要重新打开 |
| \`ASSERTION_FAILED\` | 断言条件不成立 | 查看错误中的 \`checks\` 与 \`failed\`，修正条件或等待渲染 |
| \`SECRET_MISSING\` | 凭据条目不存在或系统钥匙环不可用 | 重新写入凭据，检查 \`doctor\` 的凭据库状态 |
| \`EVAL_ERROR\` | 页面表达式抛错或上下文未就绪 | 修正表达式，确认 frame 与页面加载状态 |
| \`LLM_ERROR\` | 模型接口失败或返回不可用结果 | 检查凭据、地址、模型名、网络与模型响应 |
| \`CONTAINER_ERROR\` | 浏览器启动、下载、扩展准备、文件或显示环境错误 | 查看具体原因，运行 \`doctor\` 并检查日志与磁盘 |

调试顺序从事实采集开始：\`doctor\` 确认运行时、显示环境与配置；\`state\` 确认会话、页面加载、标签与对话框；\`devtools\` 的 \`summary\` 确认控制台、浏览器日志与失败请求；观察确认节点与遮挡；最后才调整等待条件或选择器。错误包含 \`hint\`、\`covered:true\`、\`candidates\` 或 \`checks\` 时，按返回的定位与断言信息处理。

核心不提供绕过验证码、风控或人机验证的手段。需要人工完成登录时使用内置登录窗口。\`IPSENAV_DEBUG\` 非空时，CLI 错误输出会附加堆栈，用于定位实现问题。

## firefox · Firefox 后端边界

Firefox 后端当前只在 Linux x64 开放，由 \`browser_mode\` 或 \`IPSENAV_BROWSER_MODE\` 选择，直接使用 WebDriver BiDi，不经过 CDP。Windows 与其他平台暂时禁用该后端。固定版本包含 Firefox 162.0.1 与 geckodriver 0.37.1。在 Linux x64 上，导航、历史、标签、iframe、可信鼠标键盘与触摸输入、观察与 \`ref\`、填表、抽取、上传下载、对话框、诊断、截图、原生 WebM 录屏、本地 WebExtension 与内置登录窗口都可用。以下差异决定调用方式。

| 项目 | Firefox 行为 | 替代路径 |
|---|---|---|
| 双击与三击 | 使用 \`click\` 的 \`clicks:2\` 或 \`clicks:3\`，核心在一次动作链内完成整串按下与抬起 | 无需拆分点击；连续两次独立 \`click\` 不保证浏览器连击计数 |
| 显式输入法组合 | \`key.text\` 或 \`fill\` 的 \`mode:"ime"\` 报 \`UNSUPPORTED\`；最终文本仍可用 \`commit\` 或 \`fast\` 输入 | 验证组合事件时使用可见窗口与真实系统输入法，或切换 Chromium |
| 可信 HTML5 拖放 | \`drag\` 的 \`mode:"html5"\` 报 \`UNSUPPORTED\`；默认指针式拖拽可用 | 画布、滑块与自定义指针拖拽使用默认模式；需要 \`drop\` 或 \`dataTransfer\` 时切换 Chromium |
| 触摸与移动视口 | 触摸能力只能在会话启动时确定；普通会话调用带 \`device\`、\`touch:true\` 或 \`mobile:true\` 的 \`viewport.set\` 报 \`UNSUPPORTED\` | 设置 \`IPSENAV_FIREFOX_TOUCH=1\` 并重启进程，或 \`session.open\` 传 \`touch:true\`；会话固定 5 个触点，不能改 \`maxTouchPoints\`，不能切回鼠标主设备；需要动态设备切换时使用 Chromium |
| 扩展 | 只安装本地 Firefox WebExtension；Chrome Web Store ID、\`.crx\` 与任意 URL 报 \`UNSUPPORTED\` | 移植为 Firefox 原生扩展，或切换 Chromium；扩展在会话打开后安装 |
| 登录窗口与分区 cookie | 内置登录窗口克隆目标 profile，提交保留持久 cookie、分区属性、localStorage 与 IndexedDB；\`replace\` 不适用；仅剩 Secure session cookie 时提交报 \`UNSUPPORTED\` 并保持窗口打开 | 分区 cookie 不能经 \`login --file\` 的 BiDi 写回路径保留，相关条目跳过并计入 \`skippedPartitioned\`；需要完整保留时使用可见登录窗口或 Chromium |
| 自动化标志 | \`navigator.webdriver\` 为 \`true\`，核心没有改为 \`false\` 的开关，不注入伪装脚本 | 不使用欺骗性声明；需要不同特征属于独立项目 |
| 图形与 iframe | Linux 私有 Xvfb 使用 Mesa llvmpipe 软件渲染；封闭 shadow root 不能枚举；跨源 iframe 使用 \`frame.select\` 后在子 frame 上下文操作，不保证顶层坐标落入跨源 iframe | 需要原生 GPU 时在 Linux 可见桌面运行或使用 Chromium；跨源 iframe 使用 \`frame.select\`；无法枚举的控件使用截图坐标 |
| 截图缩放 | \`scale\` 只接受 1 | 通过视口 DPR 控制像素密度 |
| 录屏统计 | 原生 BiDi 生成 WebM，\`quality\` 与 \`bitrate\` 不参与编码；结果的 \`frames\`、\`keyframes\` 与 \`dropped\` 为恒 0，不含 \`format\` 字段 | 需要帧数、关键帧或编码质量控制时使用 Chromium |

Firefox 的固定运行时目前只包含 Linux x64。\`ipsenav up --firefox\` 只下载解包运行时，实际启用还需要配置 \`browser_mode:"firefox"\` 或环境变量 \`IPSENAV_BROWSER_MODE=firefox\`。Linux x64 的系统模式 \`system-firefox\` 可使用系统 Firefox 与固定 geckodriver，完整选择规则见 \`backends\` 章节。Windows、macOS 与 Linux arm64 暂时不能使用 Firefox 后端，也不能通过系统 Firefox 或环境变量覆盖绕过。

## security · 安全与清理

Ipsenav 在本机运行 Node.js 进程和真实浏览器，按调用访问网页、执行页面脚本、读写文件并保存登录态。它不是沙箱，不用于隔离不可信网页或第三方代码。上传文件、下载内容、页面脚本与扩展来源由调用方负责。

持久 profile 保存 cookie、localStorage、IndexedDB、缓存与扩展数据。工作区同步、备份、提交或分享时，其中的登录态可能一起泄露。\`.ipsenav/\`、profile 根、扩展导出文件与凭据文件不应进入版本控制、同步盘或共享目录。Chromium 内置登录窗口只复制 cookie；Linux x64 Firefox 登录窗口克隆并替换目标 profile。两者都不读取密码；\`vault\` 使用当前用户保护，无法抵御以同一用户身份运行的代码。

调用 \`observe\` 的 \`brief\` 级别或 \`ask\` 时，页面摘录会发往配置的模型服务。核心没有遥测或使用统计上报；安装运行时、按 Web Store ID 获取扩展与扩展自身的网络行为会访问相应服务。浏览器仿真减少部分可观测差异，不保证通过人机验证、不被识别或保持匿名。

\`ipsenav cleanup\` 结束仍在运行的本项目隔离桌面宿主，删除临时 profile 根下的全部目录与压缩包，包括 \`temp/run-*\`、\`temp/ff-run-*\` 与 \`temp/ff-login-*\`，删除 Profile 根下旧式 \`run-*\` 与缓存临时目录，清理已退出进程留下的锁与 Windows 托盘、开始菜单残留。清理不删除命名 profile、配置、已安装运行时与凭据。删除 Chromium 命名 profile 使用 \`ipsenav profile rm <名字>\`；Firefox 命名 profile 位于 Profile 根下的 \`.firefox/<名字>/\`，关闭相关会话后删除该目录。删除前确认相关浏览器会话已经关闭。\`profile rm\` 与 \`profile.remove\` 会立即删除目录中的 cookie 与站点数据，不可恢复。

## examples · 完整使用示例

以下示例按任务展示多个原语的组合方式。字段默认值与限制以对应章节为准。

### 安装检查与首次动作

\`\`\`bash
npm install -g ipsenav-browser-core
ipsenav up
ipsenav doctor
ipsenav demo --out ./demo-out
\`\`\`

\`doctor\` 输出实际主目录、配置、后端、显示环境与运行时；\`demo\` 写出两张截图与 \`demo-report.json\`，用来确认轨迹点击与填表提交流程可用。

### 观察、填表与断言

步骤文件 \`signup.json\`：

\`\`\`json
{
  "steps": [
    { "op": "waitFor", "selector": "form", "timeout": 15000 },
    { "op": "fill", "selector": "input[name=email]", "text": "user@example.com" },
    { "op": "fill", "selector": "input[name=password]", "secret": "signup-password" },
    { "op": "click", "role": "button", "name": "创建账号" },
    { "op": "assert", "text": "注册成功", "timeout": 8000, "interval": 200 },
    { "op": "assert", "consoleErrors": 0, "networkFailures": 0 }
  ]
}
\`\`\`

\`\`\`bash
ipsenav vault set signup-password < password.txt
ipsenav act --url https://example.com/signup --file signup.json --json --profile signup-run
\`\`\`

\`secret\` 在执行时解密，结果不回传明文。断言失败时命令以状态码 1 退出，JSON 结果中的 \`checks\` 给出期望值与实际值。

### 分段排查页面

\`\`\`bash
ipsenav state --url https://example.com/orders --profile work
ipsenav observe --url https://example.com/orders --profile work --level compact
ipsenav observe --url https://example.com/orders --profile work --focus '{"role":"button","text":"查看"}' --depth 1
ipsenav ocr --url https://example.com/orders --profile work --region 0,0,1280,400 --json
\`\`\`

\`compact\` 适合取得操作控件的 \`ref\`。\`focus\` 查询整页索引并分页。\`ocr\` 用于画布、图片或无法从 DOM 枚举的控件。

### 长会话与增量事件

\`\`\`json
{"jsonrpc":"2.0","id":1,"method":"session.open","params":{"profile":"work"}}
{"jsonrpc":"2.0","id":2,"method":"events.subscribe","params":{"sessionId":"sess_1_abc","topics":["navigation","network","console"]}}
{"jsonrpc":"2.0","id":3,"method":"act","params":{"sessionId":"sess_1_abc","steps":[{"op":"navigate","url":"https://example.com/orders"},{"op":"click","role":"button","name":"刷新"}]}}
{"jsonrpc":"2.0","id":4,"method":"events","params":{"sessionId":"sess_1_abc","topics":["network"],"since":0}}
{"jsonrpc":"2.0","id":5,"method":"extract","params":{"sessionId":"sess_1_abc","mode":"table","scope":"#orders","rows":{"selector":"tbody tr","fields":[{"name":"id","selector":"td:nth-child(1)"},{"name":"status","selector":"td:nth-child(2)"}]}}}
{"jsonrpc":"2.0","id":6,"method":"session.close","params":{"sessionId":"sess_1_abc"}}
\`\`\`

网络事件订阅必须在导航前开启，才能记录该次导航产生的请求。抽取不需要重新加载页面，\`act\` 后重新观察即可取得新引用。

### 表格抽取与截图

\`\`\`bash
ipsenav extract --url https://example.com/orders --spec '{"mode":"table","scope":"#orders","rows":{"selector":"tbody tr","fields":[{"name":"id","selector":"td:nth-child(1)"},{"name":"status","selector":"td:nth-child(2)"}]}}' --json
ipsenav shot --url https://example.com/orders --out ./orders.png
\`\`\`

需要整页、元素、裁剪、JPEG 或更高缩放时，通过 \`serve\` 调用 RPC \`screenshot\`。需要保存成视频时调用 \`record.start\` 与 \`record.stop\`。

### 内置登录窗口与持久 profile

\`\`\`bash
ipsenav login --profile shop --browser
ipsenav observe --url https://example.com/account --profile shop --level compact
ipsenav profile list --json
\`\`\`

登录窗口完成后，后续命令使用同一个 \`--profile shop\` 复用 cookie。清理临时残留不会删除该 profile；需要移除登录态时显式执行 \`ipsenav profile rm shop\`。

### 在 Linux 使用 Firefox

以下命令只在 Linux x64 可用；Windows 与其他平台继续使用 Chromium 后端。

\`\`\`bash
ipsenav up --firefox
IPSENAV_BROWSER_MODE=firefox ipsenav doctor
IPSENAV_BROWSER_MODE=firefox ipsenav act --url https://example.com --file steps.json --json
\`\`\`

Firefox 后端的输入、扩展、触摸与录屏差异按 \`firefox\` 章节选择替代路径。

## pitfalls · 易错点

| 现象或字段 | 实际规则 | 处理 |
|---|---|---|
| \`ref\` 在新调用中失效 | 每次观察替换旧引用，\`act\` 与导航使观察索引失效 | 重新 \`observe\`，或改用稳定 \`selector\` |
| 点击传了 \`x\` 与 \`y\` | 坐标字段必须写成 \`point:[x,y]\` | 改用 \`point\`，数值使用顶层视口 CSS 像素 |
| 文本点击命中了标题 | 文本定位优先控件，但无控件命中时会退回可见文本元素 | 查看 \`candidates[].path\`，或使用 \`compact\` 的 \`ref\` |
| 点击结果带 \`covered:true\` | 动作已执行，中心点被其他元素覆盖 | 清空浮层后重新观察，或用选择器与 \`ref\` 重试 |
| \`fill\` 文本中的反斜杠消失 | 核心不再次解释 JSON 解码后的反斜杠 | 在 JSON 中按 JSON 规则转义一次；真换行表示回车 |
| \`fill\` 的 \`value\` 旧写法 | 核心接受 \`value\` 作为 \`text\` 的兼容字段；\`secret\` 优先于两者 | 优先统一写 \`text\` 或 \`secret\` |
| \`download\` 未自动点击 | 只有给出 \`ref\` 或 \`point\` 才先点击，\`selector\`、\`role\` 或 \`text\` 不会触发下载 | 显式使用 \`click\` 后再 \`download\`，或给 \`download\` 传 \`ref\` 或 \`point\` |
| \`viewport.set\` 字段冲突 | \`device\` 预设的宽高、DPR、移动与触摸值优先，显式宽高不覆盖预设；\`userAgent\` 独立覆盖 | 需要自定义尺寸时不传 \`device\`，或按预设值调用 |
| \`focus\` 写 \`visible:false\` | 当前实现只对 \`true\` 筛选，\`false\` 不反向过滤 | 使用 \`{"not":{"visible":true}}\` |
| 在 \`focus\` 与 \`base\` 同时给出 | \`base\` 只能用于 \`semantic\`，与 \`focus\` 组合报 \`INVALID_ARGUMENT\` | 分开调用增量观察与焦点查询 |
| \`observe\` 的 \`format\` 字段 | RPC 的 \`observe\` 不转发 \`format\`，\`thumb\` 固定 JPEG、\`region\` 固定 PNG | 需要选择格式时使用 \`screenshot\` RPC |
| \`extract\` 的 \`maxChars\` 超出预期 | 最终预算按 UTF-8 字节数计算；\`text\` 在页面侧另按字符截断 | 以返回的 \`bytes\` 与 \`truncated\` 判断预算 |
| \`table\` 字段写 \`label\` | \`table\` 页内抽取只使用字段 \`selector\`；\`label\` 定位属于 \`fields\` 的备用路径 | 在表格字段中写行内 \`selector\` |
| \`profile rm\` 用于 Firefox | 命令只删除 Chromium 命名空间，Firefox profile 位于 \`.firefox\` | 关闭会话后手动删除 \`.firefox/<名字>/\` |
| \`profile rm\` 被拒绝 | 同名 profile 的锁仍被存活进程持有 | 结束占用进程；锁陈旧时运行 \`cleanup\` 或下次获取自动接管 |
| \`ext remove --json\` 退出码 | JSON 模式即使 \`removed:false\` 也以 0 退出 | 检查返回对象中的 \`removed\`，不要只看退出码 |
| \`login --file\` 源文件不见了 | 导入成功后默认删除文件 | 需要保留源文件时加 \`--keep-file\` |
| \`vault set\` 从终端直接运行 | 核心拒绝从交互终端读取凭据 | 通过标准输入或文件重定向提供内容 |
| 模型请求失败但退出码为 0 | 已配置鉴权的请求失败返回 \`fallback:true\` 的确定性摘录 | 检查 \`fallback\`、\`warning\`、\`usage\` 与模型配置 |
| \`brief\` 请求超时 | 超时不重试，直接生成 \`fallback:true\` 的降级结果 | 检查 \`reason\` 是否为 \`TIMEOUT\` 并调整超时或服务 |
| \`doctor --json\` 没有输出 JSON | 环境检查始终输出文本摘要 | 需要程序化判断时读取对应能力或配置的实际调用结果 |
| Firefox 录屏没有帧数 | 原生录屏统计中 \`frames\`、\`keyframes\`、\`dropped\` 恒为 0 | 以实际文件、时长与尺寸为准，或使用 Chromium |
| 升级后旧版本缺少功能 | 0.23.0 及更早的公开发布版本缺少 Linux、Firefox 支持与分章帮助 | 安装 0.24.0 或更高版本，并以 \`ipsenav doctor\` 确认实际后端与运行时 |
| \`session.open\` 带 \`url\` 失败 | 会话先登记再导航，导航错误返回后该会话仍占用一个名额 | 用 \`session.list\` 找到未关闭会话并调用 \`session.close\` |
| CLI 选项拼写错误或缺少选项值 | 参数解析异常导致状态码 1；缺少必需业务参数通常状态码 2 | 按 \`--help\` 核对拼写与值，区分参数解析错误与用法错误 |

## navigate · 页面导航

导航到指定 URL。Chromium 接受 \`http\`、\`https\`、\`file\`、\`data\`、\`about\` 与 \`chrome-extension\`；Firefox 接受 \`http\`、\`https\`、\`file\`、\`data\`、\`about\` 与 \`moz-extension\`。其他协议报 \`INVALID_ARGUMENT\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`url\` | 必填 | 目标地址，空值或非字符串报 \`INVALID_ARGUMENT\` |
| \`waitUntil\` | \`load\` | 取 \`load\` 时等待加载事件；取 \`none\` 时不等待页面加载完成 |
| \`timeout\` | \`20000\` | 等待加载的毫秒数 |

导航开始前清空已注册的 \`ref\`、回到顶层 frame 并使观察索引失效。等待超时但页面已经存在 \`body\` 时，核心停止加载并继续，调用方可通过 \`state.loading\` 与后续观察判断页面状态。地址被浏览器拒绝或加载提前失败返回 \`NAVIGATION_INTERRUPTED\`。

\`\`\`json
{ "op": "navigate", "url": "https://example.com/login", "waitUntil": "load", "timeout": 30000 }
\`\`\`

成功结果为 \`{"url":"https://example.com/login"}\`。\`session.open\` 的 \`url\` 字段与 CLI 的 \`--url\` 在动作序列之前执行同等导航。

## reload · 重新加载

重新加载当前页面，清除 \`ref\`、回到顶层 frame，并使观察索引失效。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`waitUntil\` | \`load\` | 取 \`load\` 时等待加载事件；取 \`none\` 时不等待 |
| \`timeout\` | \`20000\` | 等待加载的毫秒数 |

\`\`\`json
{ "op": "reload", "timeout": 15000 }
\`\`\`

成功结果为 \`{"url":"<刷新后的 location.href>"}\`。动作层不透传忽略缓存的请求字段。等待超时但已有 \`body\` 时与导航相同，核心停止加载并继续；调用方需要确认重载是否真正完成。

## back · 后退

按浏览器导航历史后退一条记录。没有可回退记录时返回 \`INVALID_ARGUMENT\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`waitUntil\` | \`load\` | 取 \`load\` 时等待加载事件；取 \`none\` 时不等待 |
| \`timeout\` | \`20000\` | 等待加载的毫秒数 |

后退会清空 \`ref\`、回到顶层 frame 并使观察索引失效。Chromium 成功结果为 \`{"history":{"url":"…","index":0}}\`，Firefox 的结果保留 \`history.url\`。需要回到顶部 frame 时也可调用 \`frame.select\` 传入 \`top\`。

\`\`\`json
{ "op": "back", "timeout": 15000 }
\`\`\`

## forward · 前进

按浏览器导航历史前进一条记录。没有可前进记录时返回 \`INVALID_ARGUMENT\`。字段与 \`back\` 相同，\`waitUntil\` 默认 \`load\`，\`timeout\` 默认 \`20000\`。

\`\`\`json
{ "op": "forward", "waitUntil": "load", "timeout": 15000 }
\`\`\`

成功后清空 \`ref\`、回到顶层 frame、使观察索引失效，结果为 \`{"history":{"url":"…","index":1}}\`，Firefox 保留 \`history.url\`。

## click · 点击

把指针沿轨迹移到目标中心，停留后按下并抬起。目标定位按 \`point\`、\`ref\`、\`selector\`、\`role\` 或 \`name\`、\`text\` 的优先级解析，字段语义见 \`actions\` 章节。

| 字段 | 默认与范围 | 行为 |
|---|---|---|
| 定位字段 | 必填 | \`point\`、\`ref\`、\`selector\`、\`role\`、\`name\`、\`text\` |
| \`button\` | \`left\` | 鼠标按键 |
| \`clicks\` | \`1\`，夹到 1 至 3 | 2 产生双击，3 产生三击 |
| \`pause\` | \`45 + (seed % 90)\` 毫秒 | 移到目标后、按下前的停顿 |
| \`duration\` | 按距离估算 | 轨迹移动时长 |
| \`curve\` | \`human\` | 轨迹曲线 |
| \`scroll\` | 允许 | \`false\` 抑制解析前的默认滚动 |
| 指针附加字段 | 可选 | \`pointerType\`、\`force\`、\`tangentialPressure\`、\`tiltX\`、\`tiltY\`、\`twist\` |

结果包含 \`target\`、\`box\`、\`clicks\` 与 \`pauseMs\`。\`covered:true\` 表示中心点最上层不是目标，点击仍已执行；\`matches\` 在多匹配时出现，文本多匹配时还带 \`candidates\` 与 \`hint\`。Firefox 的多击在一次 BiDi 动作链内完成，Chromium 使用递增的 \`clickCount\`。原生对话框可能阻塞后续命令，\`click\` 本身不处理对话框。

\`\`\`json
{ "op": "click", "selector": "#submit", "button": "left", "clicks": 1, "pause": 80 }
\`\`\`

\`\`\`json
{ "op": "click", "point": [580, 330] }
\`\`\`

## fill · 填表输入

先点击目标，再清空并输入文本。目标字段与定位规则同 \`click\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`text\`、\`value\` | 空字符串 | 要输入的文本；\`value\` 是 \`text\` 的兼容写法 |
| \`secret\` | 无 | 凭据库条目名；给出时覆盖 \`text\` 与 \`value\`，明文只进入输入管线 |
| \`clear\` | \`true\` | 默认发送 \`Ctrl+A\` 与 \`Backspace\`；显式 \`false\` 跳过清空 |
| \`mode\` | \`commit\` | \`commit\` 逐字输入，\`fast\` 使用插入文本，\`ime\` 生成组合事件 |
| \`wpm\` | \`45\` | \`commit\` 模式的输入节奏，仅影响速度 |

结果继承点击的 \`target\`、\`covered\`、\`matches\` 与 \`hint\`，并包含输入结果的 \`chars\`、\`mode\`，多行文本另带 \`lines\` 与 \`enters\`。文本已经完成 JSON 解码，反斜杠按字面输入；真换行触发一次回车。\`secret\` 的明文不会出现在结果中。Firefox 不支持 \`mode:"ime"\`。

\`\`\`json
{ "op": "fill", "selector": "#email", "text": "user@example.com", "wpm": 70 }
\`\`\`

\`\`\`json
{ "op": "fill", "ref": "e4", "secret": "account-password", "mode": "fast" }
\`\`\`

## hover · 悬停

把指针沿轨迹移到目标中心并停留。目标字段与定位规则同 \`click\`，另接受 \`duration\` 与 \`curve\`，\`curve\` 默认 \`human\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`dwell\` | \`300\` | 到达目标后的停留毫秒数 |
| \`duration\` | 按距离估算 | 移动时长 |
| \`curve\` | \`human\` | 轨迹曲线 |

\`\`\`json
{ "op": "hover", "selector": ".menu-trigger", "dwell": 500 }
\`\`\`

结果包含 \`target\` 与 \`box\`。不触发点击；悬停菜单需要页面监听后出现，后续操作仍要等待目标出现。

## drag · 拖拽

起点由 \`fromRef\`、\`fromSelector\`、\`fromRole\` 或 \`fromName\`、\`fromText\`、\`from:[x,y]\` 之一定义；终点由对应的 \`toRef\`、\`toSelector\`、\`toRole\` 或 \`toName\`、\`toText\`、\`to:[x,y]\` 定义。起点与终点都缺失时返回 \`INVALID_ARGUMENT\`。

默认使用指针模式：移动到起点，按下，沿轨迹移动到终点，再抬起。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`button\` | \`left\` | 拖拽按键 |
| \`holdMs\` | \`60\` | 按下后开始拖动前的等待 |
| \`duration\` | 拖动段 \`600\`，接近段最多 \`400\` | 轨迹时长 |
| \`releaseDelayMs\` | \`50\` | 到达终点后、抬起前的等待 |
| \`curve\` | \`human\` | 拖动段曲线 |

指针模式结果为 \`{from,to,points,durationMs,target}\`，坐标是顶层视口 CSS 像素。画布、滑块与自定义指针拖拽使用此模式。

\`mode:"html5"\` 直接向终点派发 \`dragEnter\`、\`dragOver\` 与 \`drop\`，不合成 \`dragstart\` 与 \`dragend\`，Firefox 报 \`UNSUPPORTED\`。该模式接受 \`data\` 或 \`text\` 作为拖拽文本，\`mimeType\` 默认 \`text/plain\`，\`files\` 默认空数组，\`dragOperationsMask\` 默认 1；结果为 \`{mode:"html5",from,to,dispatched,data,files}\`。

\`\`\`json
{ "op": "drag", "fromSelector": "#slider-thumb", "toSelector": "#slider-end", "duration": 900 }
\`\`\`

\`\`\`json
{ "op": "drag", "fromSelector": ".card", "toSelector": ".drop-zone", "mode": "html5", "data": "item-1", "mimeType": "text/plain" }
\`\`\`

## scrollTo · 滚轮滚动

在指针位置发送纵向滚轮，并轮询顶层窗口滚动坐标直到变化或超时。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`ref\` | 无 | 先把指针移动到该引用对应元素 |
| \`dy\` | \`600\` | 纵向滚轮量，负值向上 |
| \`expectMs\` | \`600\` | 等待滚动坐标变化的毫秒数 |

结果为 \`{target,before,after,scrolled}\`，\`before\` 与 \`after\` 是 \`[scrollX,scrollY]\`，\`target\` 为提供的 \`ref\` 或字面量 \`pointer\`。没有发生滚动仍正常返回，\`scrolled\` 为 \`false\`。该原语只发送纵向滚轮，横向滚动使用 \`mouse.wheel\`。

\`\`\`json
{ "op": "scrollTo", "dy": 800, "expectMs": 1000 }
\`\`\`

## moveTo · 移动到目标

把指针沿轨迹移到目标中心。目标字段与定位规则同 \`click\`，接受 \`duration\`、\`curve\` 与可选的 \`dwell\`；\`curve\` 默认 \`human\`，不传 \`dwell\` 时到达后立即返回。

\`\`\`json
{ "op": "moveTo", "selector": "#chart-point-3", "duration": 400, "dwell": 150 }
\`\`\`

结果为 \`{target,box,points,durationMs}\`。与 \`hover\` 的差异是 \`dwell\` 没有默认值，适合只为后续指针操作定位。

## mouse.move · 指针移动

直接控制指针轨迹，不要求目标元素。二选一使用 \`points\` 或 \`to\`。

| 字段 | 行为 |
|---|---|
| \`points\` | 非空 \`[x,y]\` 数组，每个坐标必须为有限数；按顺序移动，不再规划过冲 |
| \`to\` | 终点 \`[x,y]\`，使用 \`curve\` 与 \`duration\` 规划轨迹 |
| \`duration\` | 显式 \`points\` 时默认 \`clamp(points.length * 16.7, 16, 3000)\` 毫秒；\`to\` 时按距离估算 |
| \`curve\` | \`to\` 模式使用，默认 \`human\` |
| 指针附加字段 | \`pointerType\`、\`force\`、\`tangentialPressure\`、\`tiltX\`、\`tiltY\`、\`twist\` |

缺少 \`points\` 与 \`to\` 或坐标非法报 \`INVALID_ARGUMENT\`。结果为 \`{points,durationMs}\`，指针停在最后一点，并参与后续点击轨迹的起点。

\`\`\`json
{ "op": "mouse.move", "to": [640, 420], "duration": 350, "curve": "human" }
\`\`\`

\`\`\`json
{ "op": "mouse.move", "points": [[100, 120], [240, 160], [400, 220]] }
\`\`\`

## mouse.down · 指针按下

在当前指针位置按下一次鼠标按键。\`button\` 默认 \`left\`，例如 \`left\`、\`right\` 或 \`middle\`。按下与抬起需要成对使用，中间可插入轨迹、等待或其它动作。

\`\`\`json
{ "op": "mouse.down", "button": "left" }
\`\`\`

返回空对象 \`{}\`。该原语不透传 \`force\`、\`tiltX\` 等指针附加字段；需要这些字段时使用 \`click\` 或 \`drag\`。

## mouse.up · 指针抬起

在当前指针位置抬起一次鼠标按键。\`button\` 默认 \`left\`，应与之前的 \`mouse.down\` 使用同一按键。

\`\`\`json
{ "op": "mouse.up", "button": "left" }
\`\`\`

返回空对象 \`{}\`。未按下直接抬起或按下后没有抬起由页面实际收到的事件决定；组合使用时可先用 \`mouse.move\` 移动到起点。

## mouse.wheel · 滚轮

发送横向与纵向滚轮事件。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`dx\` | \`0\` | 横向滚轮量 |
| \`dy\` | \`0\` | 纵向滚轮量 |
| \`inertia\` | 假值 | 为真时分 8 段滚动，前 7 段各取剩余量的 72%，最后一段取剩余量，段间延时为 \`12 + i * 4\` 毫秒 |

普通模式返回 \`{steps:1}\`，惯性模式返回 \`{steps:8}\`。滚轮结果是异步的，若后续断言依赖滚动位置，应在之后使用 \`waitFor\` 或 \`scrollTo\` 的等待结果。

\`\`\`json
{ "op": "mouse.wheel", "dy": 1200, "inertia": true }
\`\`\`

## key.text · 键盘文本输入

向当前焦点输入文本。文本已由 JSON 或调用层解码，核心不再次解释反斜杠；真换行在行间发送完整回车按键序列。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`text\` | 空字符串 | 要输入的文本；空文本直接返回 \`chars:0\` |
| \`mode\` | \`commit\` | \`commit\` 逐字输入，\`fast\` 使用插入文本，\`ime\` 发送组合、更新与提交事件 |
| \`wpm\` | \`45\` | \`commit\` 的节奏参数，仅影响逐字输入速度 |

结果包含 \`chars\`、\`mode\`，多行文本另带 \`lines\` 与 \`enters\`。\`mode:"ime"\` 先以最多两个字符建立预编辑，再更新为全文并插入；Firefox 对该模式报 \`UNSUPPORTED\`。需要先定位输入框时使用 \`fill\` 或先执行 \`click\`。

\`\`\`json
{ "op": "key.text", "text": "line one\\nline two", "mode": "commit", "wpm": 70 }
\`\`\`

## key.down · 按键按下

按下指定按键，不抬起。使用 \`code\` 时优先于 \`key\`，例如 \`key:"Control"\` 与 \`code:"KeyA"\`。按键名称与代码由底层自动化协议解释。

\`\`\`json
{ "op": "key.down", "key": "Shift" }
\`\`\`

返回空对象 \`{}\`。组合键通常按顺序执行 \`key.down\`、\`key.text\` 或 \`key.down\` 另一键、再按逆序 \`key.up\`。未抬起会保留在浏览器输入状态中。

## key.up · 按键抬起

抬起指定按键，字段与 \`key.down\` 相同，\`code\` 优先于 \`key\`。

\`\`\`json
{ "op": "key.up", "key": "Shift" }
\`\`\`

返回空对象 \`{}\`。按下与抬起应成对；快捷键组合在结束时释放修饰键，避免后续输入一直处于组合状态。

## waitFor · 等待条件

轮询一个可观察条件直到成立或超时。条件字段包括 \`selector\`、\`text\`、\`url\`、\`expression\`，或者设置 \`networkIdle\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`selector\` | 无 | 等待 \`document.querySelector(selector)\` 存在 |
| \`text\` | 无 | 等待 \`document.body.innerText\` 包含指定文本 |
| \`url\` | 无 | 等待 \`location.href\` 包含指定字符串 |
| \`expression\` | 无 | 等待表达式为真 |
| \`networkIdle\` | 无 | 等待进行中请求为 0 且距最后一次网络活动达到 \`idleMs\` |
| \`timeout\` | \`10000\` | 等待上限，毫秒 |
| \`interval\` | \`100\` | 普通条件的轮询间隔，毫秒 |
| \`idleMs\` | \`500\` | 网络空闲的静默窗口，毫秒 |

\`networkIdle\` 优先于其他条件；否则按 \`selector\`、\`text\`、\`url\`、\`expression\` 的顺序取第一个非空字段。没有任何条件报 \`INVALID_ARGUMENT\`，超时报 \`TIMEOUT\`。页面在轮询期间导航时求值失败会被忽略并继续等待。

成功结果为 \`{waited}\`。当前源码中 \`networkIdle\` 返回毫秒，其他条件返回微秒，\`clickAndWait\` 与 \`runUntil\` 原样透传该值；需要统一单位时由调用方换算。

\`\`\`json
{ "op": "waitFor", "selector": "#result", "timeout": 8000, "interval": 150 }
\`\`\`

\`\`\`json
{ "op": "waitFor", "networkIdle": true, "idleMs": 700, "timeout": 12000 }
\`\`\`

## delay · 固定等待

等待 \`ms\` 毫秒。\`ms\` 默认 \`0\`。

\`\`\`json
{ "op": "delay", "ms": 250 }
\`\`\`

返回空对象 \`{}\`。固定等待适合动画节拍，页面状态条件优先使用 \`waitFor\`、\`waitForStable\` 或 \`clickAndWait\`。

## waitForStable · 等待网络与 DOM 稳定

先等待网络空闲，再等待 DOM 子树连续 \`quietMs\` 没有新增节点、文本变化或属性变化。DOM 监听覆盖 \`document.documentElement\` 的 \`childList\`、\`characterData\` 与 \`attributes\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`quietMs\` | \`300\` | 网络静默窗口与 DOM 静默窗口，毫秒 |
| \`timeout\` | \`5000\` | 每个阶段的超时上限，毫秒 |

结果包含 \`stable\` 与 \`quietMs\`。\`stable:false\` 表示 DOM 到时限仍在变化；网络阶段超时会直接报 \`TIMEOUT\`。两个阶段各自最多等待一个 \`timeout\`，总耗时可能接近两倍。执行时会订阅 \`network\` 事件主题。

\`\`\`json
{ "op": "waitForStable", "quietMs": 500, "timeout": 10000 }
\`\`\`

## clickAndWait · 点击并等待

先按 \`click\` 的规则点击，再等待后续条件成立。点击字段与 \`click\` 相同，另接受 \`until\` 或兼容字段 \`waitFor\`，二者内容为 \`waitFor\` 条件对象；\`timeout\` 默认 \`10000\`。

\`\`\`json
{
  "op": "clickAndWait",
  "role": "button",
  "name": "保存",
  "until": { "url": "/saved" },
  "timeout": 15000
}
\`\`\`

成功结果是点击结果加 \`{waited}\`。等待失败时抛出原错误码，错误消息以“点击已执行，但等待条件失败：”开头，附加字段含 \`clicked:true\` 与 \`target\`。点击已经发生，后续重试前需要确认是否应再次点击。

## runUntil · 重试一组动作直到条件成立

重复执行 \`steps\`，每轮完整执行后再等待 \`until\` 条件。步骤失败或条件等待失败都进入下一轮，最多重试 \`retries\` 次。

| 字段 | 默认与范围 | 行为 |
|---|---|---|
| \`steps\` | 必填非空数组 | 每轮完整执行的动作序列，内部使用 \`stopOnError:true\` 与 \`checkpoint:"none"\` |
| \`until\` | 必填 | 每轮动作成功后等待的条件对象 |
| \`retries\` | \`0\`，夹到 0 至 5 | 首次尝试之外的重试次数 |
| \`timeout\` | \`10000\` | 每轮等待 \`until\` 的超时，不是重试总时限 |
| \`backoffMs\` | \`250 * 当前尝试序号\` | 重试前等待，毫秒 |

成功结果为 \`{attempts,waited,detail}\`，\`attempts\` 是本轮成功对应的尝试次数，\`detail\` 记录此前失败。全部尝试失败抛 \`TIMEOUT\`，错误附加字段含 \`attempts\`。整组步骤可能产生重复提交、发送或删除副作用，只应对幂等或可安全重复的动作使用。

\`\`\`json
{
  "op": "runUntil",
  "steps": [{ "op": "click", "selector": "#refresh-status" }],
  "until": { "text": "已完成" },
  "retries": 2,
  "timeout": 3000,
  "backoffMs": 500
}
\`\`\`

## eval · 页面求值

在当前页面或指定 frame 求值 JavaScript 表达式。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`expression\` | 必填 | JavaScript 表达式或语句，返回结果成为 \`value\` |
| \`awaitPromise\` | \`false\` | 为 \`true\` 时等待 Promise 解析 |
| \`world\` | \`main\` | \`main\` 使用页面世界，\`isolated\` 使用隔离世界 |
| \`frameId\` | 当前默认 frame | 指定要执行的 frame，传 \`null\` 指向顶层 |
| \`timeoutMs\` | 无 | 仅 Chromium 启动超时竞争，超时报 \`TIMEOUT\`，不取消页面内执行 |

结果为 \`{value}\`。脚本异常报 \`EVAL_ERROR\`；执行期间页面正在导航时可能改写为 \`NAVIGATION_INTERRUPTED\`。Firefox 的隔离世界在 BiDi sandbox 不受支持时会静默回退到主世界求值，需要严格隔离时使用 Chromium。CLI 的 \`ipsenav eval\` 固定使用 \`awaitPromise:true\`，默认主世界，可用 \`--world isolated\` 切换。

\`\`\`json
{ "op": "eval", "expression": "document.title", "world": "main" }
\`\`\`

\`\`\`json
{ "op": "eval", "expression": "document.querySelectorAll('.row').length", "frameId": null, "timeoutMs": 5000 }
\`\`\`

## dialog · 处理原生对话框

处理当前挂起的原生 \`alert\`、\`confirm\`、\`prompt\` 或 \`beforeunload\` 对话框。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`accept\` | \`true\` | \`true\` 接受，\`false\` 取消 |
| \`promptText\` | 无 | \`prompt\` 输入框中填写的文本 |

结果中的 \`dialog\` 为 \`{accepted,promptText}\`。页面被原生对话框阻塞时，动作序列第一步必须是 \`dialog\`，否则整段立即返回 \`DIALOG_BLOCKING\`。触发对话框的点击可能已成功，处理对话框通常放在 \`click\` 之后作为下一步。

\`\`\`json
{ "op": "click", "selector": "#delete-button" }
\`\`\`

\`\`\`json
{ "op": "dialog", "accept": false }
\`\`\`

## upload · 上传文件

直接给 \`<input type="file">\` 设置文件，不打开系统文件选择器。目标可以是 \`ref\` 或 \`selector\`，二者缺失报 \`INVALID_ARGUMENT\`。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`ref\` | 无 | 文件输入控件的观察引用 |
| \`selector\` | 无 | 文件输入控件的 CSS 选择器 |
| \`files\` | \`[file]\` | 绝对路径数组，也可以只用兼容字段 \`file\`；数组不能为空 |

每个文件路径在执行时必须存在，否则报 \`INVALID_ARGUMENT\`。引用失效报 \`TARGET_GONE\`；选择器未匹配元素也报 \`TARGET_GONE\`。结果为 \`{upload:{files:数量,ref或selector}}\`。上传完成后的服务端校验与页面反馈由后续观察、等待或断言确认。

\`\`\`json
{ "op": "upload", "selector": "input[type=file]", "files": ["C:\\\\docs\\\\report.pdf"] }
\`\`\`

## download · 触发并等待下载

可选地先触发一次点击，再等待最近一次下载完成。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`ref\` 或 \`point\` | 无 | 给出时先执行一次点击 |
| \`selector\`、\`role\`、\`name\`、\`text\` | 无 | 点击定位字段，但单独给出不会自动点击 |
| \`timeout\` | \`20000\` | 等待下载完成的超时，毫秒 |

只有 \`ref\` 或 \`point\` 会触发自动点击。使用 \`selector\`、\`role\`、\`name\` 或 \`text\` 时，需要在前一步显式执行 \`click\` 或在同一步只借用完整目标字段并额外给 \`ref\` 或 \`point\`。默认下载目录是 \`<状态目录>/downloads/\`。

成功结果为 \`{download:{filename,path,bytes,url}}\`。下载被取消报 \`CONTAINER_ERROR\`，超时报 \`TIMEOUT\`。下载完成不代表内容可信，文件由调用方保管。

\`\`\`json
{ "op": "download", "ref": "e12", "timeout": 30000 }
\`\`\`

\`\`\`json
{ "op": "click", "role": "link", "name": "导出 CSV" }
\`\`\`

\`\`\`json
{ "op": "download", "timeout": 30000 }
\`\`\`

## viewport.set · 视口与设备模拟

修改页面视口尺寸、DPR、移动端形态、触摸能力与 User-Agent。它是设备模拟，不改变真实窗口尺寸。

| 字段 | 默认与范围 | 行为 |
|---|---|---|
| \`width\`、\`height\` | 无默认；四舍五入后至少 50 | 视口尺寸，像素 |
| \`dpr\` | \`1\`；正数保留两位小数，非正数回退 1 | 设备像素比 |
| \`mobile\` | \`false\` | 移动端形态 |
| \`touch\` | 跟随 \`mobile\` | 启用触摸模拟与鼠标转触摸 |
| \`maxTouchPoints\` | \`5\`，至少 1 | 最大触点数 |
| \`userAgent\` | 无 | 覆盖 User-Agent，独立于设备预设 |
| \`device\` | 无 | 移动设备预设 |
| \`reset\` | \`false\` | 清除覆盖并恢复启动视口、UA 与触摸状态 |

可用预设如下。预设的宽高、DPR、\`mobile\`、\`touch\` 与触点数优先于同次调用中显式给出的对应字段；\`userAgent\` 仍可独立覆盖。

| 预设 | 宽高 | DPR |
|---|---|---|
| \`iphone-13\` | 390 × 844 | 3 |
| \`iphone-se\` | 375 × 667 | 2 |
| \`pixel-5\` | 393 × 851 | 2.75 |
| \`ipad-mini\` | 768 × 1024 | 2 |

正常结果为 \`{w,h,dpr,reset:false,mobile,touch,device}\`。\`reset:true\` 返回刷新后的视口并带 \`reset:true\`，不再要求宽高。布局宽度由页面自己的 viewport meta 决定；需要移动端 UA 时显式提供 \`userAgent\`。Firefox 普通会话不能动态启用触摸，触摸需在 \`session.open\` 时通过 \`touch:true\` 或环境变量启用，触点数固定为 5，不能切回鼠标主设备。

\`\`\`json
{ "op": "viewport.set", "width": 1280, "height": 800, "dpr": 1 }
\`\`\`

\`\`\`json
{ "op": "viewport.set", "device": "pixel-5", "userAgent": "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36" }
\`\`\`

\`\`\`json
{ "op": "viewport.set", "reset": true }
\`\`\`

## locate · 只解析目标

按定位字段解析目标，返回坐标与诊断信息，不移动指针、不滚动页面、不执行动作。目标字段与优先级见 \`actions\` 章节。

\`\`\`json
{ "op": "locate", "selector": "#submit" }
\`\`\`

结果为 \`{target,x,y,box,matches,covered,candidates?}\`。\`target\` 在 \`ref\` 定位时是该引用，其他定位为字面量 \`point\`；\`box\` 是顶层视口坐标框；\`matches\` 是匹配数量；\`covered\` 表示中心点被其他元素覆盖。\`candidates\` 只在文本多匹配时出现。该原语不返回 \`interactive\`，需要交互标记时使用 \`compact\` 观察。

## tab.open · 新标签页

打开新标签并切换为活动标签。\`url\` 可省略，默认 \`about:blank\`；给出地址时新标签导航到该地址。

\`\`\`json
{ "op": "tab.open", "url": "https://example.com/help" }
\`\`\`

结果为 \`{tab:{targetId,url}}\`。切换标签会清空旧 \`ref\`、frame、待处理对话框与观察缓存，后续首先要重新观察。

## tab.switch · 切换标签页

切换到指定活动标签。\`targetId\` 必填，通常来自 \`tab.list\` 或 \`tab.open\` 的结果。

\`\`\`json
{ "op": "tab.switch", "targetId": "ABC123" }
\`\`\`

结果为 \`{tab:{targetId,url}}\`。切换时新标签被提到前台，\`ref\`、选中的 frame、待处理对话框与观察缓存被清空。不要在切换后继续使用旧标签的引用。

## tab.close · 关闭标签页

关闭指定标签。\`targetId\` 可省略，省略时关闭当前活动标签。

\`\`\`json
{ "op": "tab.close", "targetId": "ABC123" }
\`\`\`

关闭非活动标签返回 \`{closed:targetId}\`。关闭活动标签时，存在其他页面则切换到其中一个并返回 \`{closed,active}\`；没有其他页面时新建 \`about:blank\` 并返回其 \`targetId\` 为 \`active\`。关闭活动标签后引用失效。

## tab.list · 列出标签页

列出会话内的页面标签，不包含录屏使用的后台窗口。无字段。

\`\`\`json
{ "op": "tab.list" }
\`\`\`

结果中的 \`tabs\` 每项包含 \`targetId\`、\`title\`、\`url\` 与 \`active\`。按 \`targetId\` 调用 \`tab.switch\` 与 \`tab.close\`。

## frame.list · 列出 iframe

列出当前页面可见的 frame 树，无字段。

\`\`\`json
{ "op": "frame.list" }
\`\`\`

结果中的 \`frames\` 每项包含 \`frameId\`、\`parentId\`、\`depth\`、\`url\`、\`name\` 与 \`main\`。Chromium 的跨进程 iframe 可能不在树中，只留下 \`about:blank\` 探针；DOM 中存在 iframe 但没有可用的非主、非 \`about:blank\` frame 时，结果附带 \`hint\`，提示可能位于跨进程 iframe 或封闭 shadow root，可截图量取坐标后使用 \`point\`。Firefox 后端可列出并进入跨源 iframe。

## frame.select · 选择 iframe

把后续默认操作上下文切换到指定 frame。\`frameId\` 来自 \`frame.list\`；传 \`top\`、\`main\`、空值或省略时回到主 frame。

\`\`\`json
{ "op": "frame.select", "frameId": "<frameId>" }
\`\`\`

\`\`\`json
{ "op": "frame.select", "frameId": "top" }
\`\`\`

选中 frame 返回 \`{frame:{frameId,url,depth}}\`，回到顶层返回 \`{frame:{frameId:null,url}}\`。未知 \`frameId\` 报 \`INVALID_ARGUMENT\`。切换后原有观察索引与引用不再适用，先重新观察，再使用 \`ref\`、选择器或坐标操作。跨进程 iframe 无法通过该原语进入时使用截图坐标。

## script.add · 注册前置脚本

注册在每个新文档创建时执行的脚本，包括后续导航与新建 frame。

| 字段 | 默认 | 行为 |
|---|---|---|
| \`source\` | 必填 | 非空 JavaScript 源码，UTF-8 字节数上限 256 KiB |
| \`worldName\` | \`main\` | 脚本执行世界名称 |
| \`runImmediately\` | \`false\` | 是否在当前文档立即执行 |

\`\`\`json
{ "op": "script.add", "source": "window.__ipsenavTest = { ready: true };", "worldName": "main" }
\`\`\`

结果为 \`{script:{identifier,worldName}}\`。源码只保存在会话内存，不出现在 \`script.list\` 的返回中，也不落盘或跨会话。Firefox 的 \`runImmediately\` 路径使用主世界求值，且恢复时不重放脚本。Chromium 恢复时会重放已注册脚本。移除脚本使用返回的 \`identifier\`。

## script.remove · 移除前置脚本

移除已注册的前置脚本。\`identifier\` 必填，通常来自 \`script.add\` 或 \`script.list\`。

\`\`\`json
{ "op": "script.remove", "identifier": "<identifier>" }
\`\`\`

结果为 \`{script:{removed:identifier}}\`。移除后新文档不再执行该脚本；已经执行过的文档不撤销效果。

## script.list · 列出前置脚本

列出当前会话注册的前置脚本，无字段。

\`\`\`json
{ "op": "script.list" }
\`\`\`

结果中的 \`scripts\` 每项包含 \`identifier\`、\`worldName\`、\`bytes\`、\`addedAt\` 与 \`preview\`。\`preview\` 是源码前 120 个字符，完整源码不回传。恢复后的脚本列表与重放行为按后端不同，Firefox 恢复不会重放脚本。

## assert · 断言

在动作序列中检查页面或诊断计数。同一步中的多个条件必须同时成立。至少给出一个条件，否则报 \`INVALID_ARGUMENT\`。

| 条件字段 | 检查内容 |
|---|---|
| \`text\` | \`document.body.innerText\` 包含指定字符串 |
| \`absent\` | 页面正文不包含字符串或字符串数组中的每一项，空项被跳过 |
| \`selector\` | 至少存在一个匹配元素 |
| \`count\` | 数量条件；数字等价于 \`{selector:顶层selector,eq:数字}\`，对象需 \`selector\` 与 \`eq\`、\`min\`、\`max\` 至少一个 |
| \`url\` | 当前 URL 包含指定字符串 |
| \`urlRegex\` | 当前 URL 匹配 \`new RegExp(pattern)\`，不附加标志 |
| \`title\` | 页面标题包含指定字符串 |
| \`expression\` | 表达式为真；\`awaitPromise:true\` 时等待 Promise；求值异常作为失败检查 |
| \`consoleErrors\`、\`pageErrors\`、\`cspViolations\`、\`networkFailures\` | 对应诊断计数不超过给定上限，负数按 0 |

\`timeout\` 默认 \`0\`，只检查一次；大于 0 时按 \`interval\` 轮询，\`interval\` 默认 150 毫秒、最小夹到 50 毫秒。\`frameId\` 只影响 DOM 与表达式检查，计数读取会话全局累计值。数字 \`count:0\` 因假值判断会被跳过，断言零个匹配时使用对象形式 \`{"selector":".row","eq":0}\`。

成功结果包含 \`ok:true\` 与 \`checks\`，每项给出 \`name\`、\`expected\`、\`actual\` 与 \`ok\`；使用超时时另带 \`waitedMs\`。失败在动作结果中产生 \`ASSERTION_FAILED\`，错误字段 \`checks\` 与 \`failed\` 列出期望值与实际值，CLI 以状态码 1 退出。计数只增不减，需要在检查一段操作是否引入新问题时先用 \`devtools\` 的 \`clear\` 清零。

\`\`\`json
{
  "op": "assert",
  "text": "保存成功",
  "count": { "selector": ".error", "eq": 0 },
  "consoleErrors": 0,
  "networkFailures": 0,
  "timeout": 8000,
  "interval": 200
}
\`\`\`

## devtools · 诊断信息

读取或清空控制台、未捕获异常、浏览器日志、失败请求与四项计数。字段与 RPC \`devtools\` 相同。

| 字段 | 默认与范围 | 行为 |
|---|---|---|
| \`action\` | \`summary\` | 取 \`summary\`、\`console\`、\`logs\`、\`network\` 或 \`clear\`；其他值按 \`summary\` 处理 |
| \`source\` | 无 | 仅 \`logs\` 使用，按来源严格相等过滤 |
| \`level\` | 无 | 仅 \`logs\` 使用，按级别严格相等过滤 |
| \`limit\` | \`20\`，夹到 1 至 200 | 返回条目数量的上限 |

\`summary\` 返回 \`{counts,console,logs,failed,pending}\`，其中 \`console\`、\`logs\` 与 \`failed\` 各取最近最多 5 条，\`pending\` 是进行中请求数量。\`console\` 返回 \`{console,errors,counts}\`；\`logs\` 返回 \`{logs,counts}\`；\`network\` 返回 \`{failed,pending,counts}\`；\`clear\` 清空缓冲与四项计数并返回 \`{cleared:true,counts}\`。四项计数为 \`consoleErrors\`、\`pageErrors\`、\`cspViolations\` 与 \`networkFailures\`。

\`\`\`json
{ "op": "devtools", "action": "summary" }
\`\`\`

\`\`\`json
{ "op": "devtools", "action": "logs", "source": "security", "level": "error", "limit": 50 }
\`\`\`

\`\`\`json
{ "op": "devtools", "action": "clear" }
\`\`\`

\`clear\` 不清空事件环、对话框、下载记录与前置脚本。浏览器级 CSP 与被拦请求只在 \`logs\` 中，不在页面 \`console\` 中。\`network\` 的进行中请求是当前网络状态，不进入四项计数。
`;
