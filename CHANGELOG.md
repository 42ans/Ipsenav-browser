# 核心变更记录

本文件记录 `ipsenav-browser-core` 对使用者可见的变化与升级要点。npm 最新版与上一正式版均为 `0.24.0`；`main` 与 `package.json` 当前为待发布的 `0.24.1`，包含共享 profile 主机与发布后修复，见下一节。

## 0.24.1 · 2027-01-01（待发布）

### 共享 profile 与多客户端

- `ipsenav serve` 打开的命名 profile 改由按 Profile 根区分的 profile 主机持有：一个命名 profile 对应一个浏览器进程与一份锁，同一主机上的多个 `serve` 进程、多个 DSH 会话可以同时链接同一个 profile，共享标签页、cookie、登录态与扩展。主机在本机 IPC 上监听，`serve` 需要时自动唤起；`ipsenav host` 也可手工运行，`IPSENAV_PROFILE_IDLE_MS` 控制最后一个链接断开后的浏览器保留时间，默认 5 分钟。
- 链接是成员关系而不是独占：`session.close` 只解除该链接，最后一个链接显式关闭时立即关闭浏览器并释放锁；连接断开或 `serve` 退出后浏览器保留到空闲超时。同名 profile 的浏览器仍由目录锁保证唯一，绕过主机的进程依旧得到 `PROFILE_BUSY`。接管陈旧锁时增加短暂的 takeover 锁，避免两个接管者互删对方刚建立的新锁。
- 同一 profile 的工具调用在主机内按到达顺序串行执行，一次工具调用及其 `act` 整批步骤是原子的。成功结果顶层带 `revision`，写入工具支持 `expectRevision`，与当前 revision 不一致时返回 `STALE_REVISION`。每个链接的 `ref`、快照与 OCR 引用分别保存；其他会话写入后旧 `ref` 失效，只读观察不会互相覆盖。
- 新增 RPC `profile.status`、`profile.reopen` 与 `host.info`，`session.open` 可传 `clientId`、`clientLabel`。Chromium 登录提交时若目标 profile 的共享浏览器正在运行，直接向运行中的浏览器写入 cookie，不再启动第二个浏览器；Firefox 提交前会关闭正在运行的 profile 浏览器再替换 profile。

### 修复

- Chromium 启动时不再只等 `DevToolsActivePort` 文件：也会认领本次实例写入 stderr 的回环 DevTools WebSocket 地址，并向本进程挑选的调试端口查询 `/json/version`。部分环境中的 Chromium 157 会打印监听地址但不落文件，旧逻辑会等到超时。
- 关闭会话时等待命令行指向本 profile 的浏览器进程真正退出；只有在超时后才定向收尾。浏览器关闭调试端口后还要把持久 cookie 等数据写回 profile，提前释放锁会让紧接着重开的会话读不到刚导入的登录态。

### 升级须知

- 命名 profile 的共享行为改变了 `serve` 内部的浏览器归属，但不改变命令、配置字段、状态目录、Profile 布局或一次性 profile 的行为，从 `0.24.0` 升级无需迁移 Profile。命令行一次性会话仍直接打开并关闭自己的浏览器。
- `0.24.1` 尚未发布到 npm，也没有对应的 Git 标签或 GitHub Release；npm 最新版仍为 `0.24.0`。发布后可使用 `npm install -g ipsenav-browser-core@0.24.1` 升级，并运行 `ipsenav doctor` 与 `ipsenav --help` 确认实际版本。
- DeepSeek Harness 插件 `0.13.0` 的依赖范围 `ipsenav-browser-core@^0.24.0` 已包含 `0.24.1`。待发布的插件 `0.14.0` 需要核心 `0.24.1` 才能共享 profile 并向模型注入链接状态；对 `0.24.0` 它仍按旧的每 DSH 会话独立浏览器运行。

## 0.24.0 · 2026-12-20

### 平台与浏览器后端

- 新增 Linux x64 支持。隔离模式为每个会话启动私有 Xvfb，Linux 会话宿主负责浏览器与子进程的启动和清理；系统 OCR 由 `IPSENAV_OCR_CMD` 指定外部命令，凭据库使用系统 Secret Service。
- 新增可选 Firefox 后端，通过 WebDriver BiDi 驱动固定版本 Firefox 162.0.1 与 geckodriver 0.37.1。Firefox 的两个模式与 `ipsenav up --firefox` 当前只在 Linux x64 开放；Windows、macOS 与 Linux arm64 暂时禁用，选择 Firefox 模式或在其他平台执行 `up --firefox` 会直接报错，不查找、不下载、不解包也不启动 Firefox。Linux x64 的 `up --firefox` 下载并校验官方归档，也从本地归档或已解包目录安装。
- 新增 `config.json` 的 `browser_mode` 与 `IPSENAV_BROWSER_MODE`，取值为 `system-chrome`、`chromium`、`system-firefox` 与 `firefox`，环境变量优先。两者都未设置时保持原有自动选择顺序；显式模式不跨浏览器回退，非法值报 `CONFIG_INVALID`。
- Firefox 后端支持导航、历史、标签、跨源 frame 子上下文、定位与观察、可信鼠标键盘、原子双击与三击、填表、抽取、上传下载、对话框、诊断、截图、原生 WebM 录屏、临时与持久 profile、本地原生 WebExtension 与触摸会话。触摸会话在启动时确定，触点固定为 5。
- Firefox 内置登录窗口克隆目标 profile 后登录，提交时替换目标，保留目标已有数据、持久 Cookie、Partitioned 分区属性、localStorage 与 IndexedDB；取消不修改目标。Secure 状态的 session Cookie 会跳过并报告 `skippedSecureSession`。
- Firefox 仍不支持显式输入法组合、可信 HTML5 `drop`、Chrome CRX 与 Web Store 扩展、同一会话内切换触摸以及 `navigator.webdriver=false`。Firefox 的完整辅助功能树依赖逐节点补齐，截图 `scale` 只接受 1。

### 状态、配置与 Profile

- `IPSENAV_HOME` 改为表示主目录，状态统一位于 `<主目录>/.ipsenav/`。未设置时主目录为启动进程的当前目录；不可读写时依次退化到核心包根目录与系统临时目录。
- `<状态目录>/config.json` 在首次使用时创建，默认包含解析后的 `profileHome`。旧配置缺少该字段时补上默认值，保留 `mode`、`chromePath` 等既有字段；配置损坏或字段不合法时报 `CONFIG_INVALID`。
- Profile 根按 `IPSENAV_PROFILE_HOME`、`profileHome`、`<主目录>/.ipsenav/profiles` 的顺序确定。Chromium 与 Firefox 的命名 profile 分开存放；配置变化不会自动搬运已有 profile。
- 固定版本 Chromium 默认安装到当前主目录的缓存；当前状态目录没有安装时，可复用核心包根目录中的同一版本缓存。

### 诊断、帮助与客户端

- 新增 `ipsenav help` 与 `ipsenav help <paramid>`，离线读取按任务与动作原语分章的 68 章用户手册；帮助入口不读取配置、不创建状态目录、不启动浏览器。仓库同时新增 `MANUAL.md`，随包帮助数据由它生成。
- `ipsenav doctor` 报告实际主目录、状态目录、配置、Profile 根、后端、运行时、显示、输入、OCR、模型与凭据库状态；`--json` 不改变文本输出格式。`--chrome` 只覆盖本次检查使用的 Chromium。
- `ipsenav up --firefox` 在 Linux x64 支持下载固定版本 Firefox 归档与 geckodriver，也支持本地归档与目录；`IPSENAV_FIREFOX` 与 `IPSENAV_GECKODRIVER` 只在该平台可指向已有可执行文件。其他平台直接拒绝。
- 修正 CLI 对 `--extension-runtime` 与 `--allow-untrusted` 的解析。用户手册补齐 `doctor`、模型接口、Node 参考 SDK 以及模型请求超时不重试的说明。
- 内置登录窗口的 CLI 帮助、运行提示与手册区分 Chromium 与 Linux x64 Firefox：Chromium 只复制 cookie，Firefox 克隆并替换目标 profile，不再把所有登录路径都描述成只复制 cookie。

### 修复

- 修复录屏页在提交前注入编码器导致的启动竞态。
- Firefox 后端与 `up --firefox` 暂时只在 Linux x64 开放。Windows 与其他平台不再提供 Firefox 固定运行时或运行安装器；选择 Firefox 模式、通过环境变量指向本地 Firefox 或执行 `up --firefox` 都会在下载、解包、创建 profile 和启动驱动之前被拒绝，继续使用 Chromium 后端。Windows 上此前测试启动 Firefox 留下的系统集成与 Mozilla 数据已清理。
- Linux 缺少 `/tmp/.X11-unix` 时创建私有显示套接字目录；WSLg 等目录不可写环境仍提供显式且带随机 cookie 的 TCP 回退开关 `IPSENAV_XVFB_TCP=1`。
- Firefox 的重复点击使用单条 BiDi 动作链，产生正确的 `dblclick` 与三击 `detail`。Firefox 的扩展、登录窗口与触摸路径按上述限制分派，不再套用 Chromium 专有流程。

### 升级须知

- 核心包版本从 `0.23.0` 升至 `0.24.0`。升级时使用 `npm install -g ipsenav-browser-core@latest`，随后运行 `ipsenav doctor` 确认实际版本、后端与运行时。
- 0.23.0 及更早版本把 `IPSENAV_HOME` 当作状态目录本身。升级到 0.24.0 后，该变量指向主目录。需要保留命名 Profile 与登录态时，在升级前把旧 `<Profile 根>/<名字>/` 复制到新位置，通常为 `<主目录>/.ipsenav/profiles/<名字>/`，或通过 `profileHome`、`IPSENAV_PROFILE_HOME` 指向旧目录。升级不会自动迁移 profile。
- 新后端与浏览器模式不改变未配置时的默认选择。需要 Firefox 时在 Linux x64 运行 `ipsenav up --firefox` 并设置 `browser_mode` 或 `IPSENAV_BROWSER_MODE`；Windows 与其他平台暂时只使用 Chromium 后端。
- DeepSeek Harness 插件 0.13.0 依赖核心 `^0.24.0`，与核心同批发布。更新插件会一并取得匹配的核心；插件的状态与 Profile 迁移步骤见插件仓库的 `CHANGELOG.md` 与 README。
