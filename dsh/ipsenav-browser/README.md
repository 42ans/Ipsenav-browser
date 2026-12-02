# Ipsenav 浏览器

给 DSH 的智能体一个**真实 Chrome**：分回合观察、操作、抽取页面，并把"已经登录"的状态保存进持久 profile。

浏览器由 Ipsenav 启动（默认固定版本 Chrome for Testing），工具通过本机 Ipsenav 仓库的
`node src/cli.js serve`（stdio JSON-RPC）驱动它。

## 工具

| 工具 | 作用 |
|---|---|
| `ipsenav_state` | 当前 URL、标签、加载状态、对话框、下载、录屏状态 |
| `ipsenav_observe` | 语义快照：`outline`（默认）/ `compact` / `focus` / `cursor` / `semantic` / `brief` / `ocr` / `thumb` / `region`；`thumb` / `region` 可加 `saveTo`（绝对路径）把截图落盘 |
| `ipsenav_screenshot` | 截图落盘：视口 / 整页（`fullPage`）/ 单个元素（`selector`）/ 精确裁剪（`clip`）；回路径、格式、像素尺寸 |
| `ipsenav_record` | 录屏成 `.webm`：`start` → 做页面动作 → `stop` 落盘；回路径、时长、尺寸、帧数 |
| `ipsenav_act` | 一次调用执行一串动作原语（navigate / click / fill / key.text / waitFor …） |
| `ipsenav_extract` | 确定性抽取：表单字段、表格、链接、正文（不调用模型） |
| `ipsenav_session` | 查看 / 打开 / 关闭浏览器会话（可换 profile） |
| `ipsenav_extension` | 给会话浏览器装 / 列 / 卸扩展：解压目录、`.zip`、`.crx`、32 位 Web Store ID；第一次装会重开一次会话 |
| `ipsenav_login` | 三步登录：`begin` 打开一个**可见**的无痕登录窗口 → 用户在里面登录 → `commit` 只复制 cookie 并关窗 |

## 截图与录屏

- 截图和录屏都**写文件**，不把 base64 塞进上下文；返回的是绝对路径 + 尺寸，可以直接在回答里引用或再读取。
- 默认落在 `<临时目录>/ipsenav-dsh/`（文件名带时间戳），可用 `IPSENAV_DSH_MEDIA_DIR` 换目录，也可以在调用时传 `path`。
- 截图：默认当前视口；`fullPage` 抓整个文档（超长页面会被截断并在 `clamped` 里说明）；`selector` 抓单个元素；`clip` 用文档坐标 `[x, y, w, h]` 精确裁。
- 录屏：`start` 后立刻开始采集（默认 10fps，`maxMs` 到点自动停），`stop` 写文件。画面来自浏览器自己的渲染，编码器跑在同一个浏览器的**离屏窗口**里——不会多出标签页、不抢被录页面的焦点，`.webm` 带正确时长、可拖动进度条。

## 扩展

- `ipsenav_extension {action:"install", spec:"..."}`：来源可以是解压目录、`.zip`、`.crx`，或 32 位 Chrome Web Store ID；从任意 `http(s)` URL 装需要显式 `allowUntrusted:true`。
- 默认会话**不加载任何扩展**。第一次安装时，插件会把当前会话关掉再重开（带 `--enable-unsafe-extension-debugging`）：cookie 与 profile 保留，但之前打开的页面需要重新导航；之后再装 / 卸不会重开。
- 装过的扩展会在会话重开（`ipsenav_session {action:"close"}` 后再次调用、或换 profile）时自动重装；插件进程重启后这份清单不保留，需要重新安装——运行时装的扩展不跨浏览器进程。
- 已打开的页面需要重新加载才会执行 content script：用 `ipsenav_act` 的 `navigate` 或 `reload` 刷新。
- 扩展是任意代码，来源是否可信由调用方负责（与核心一致，不做签名校验）；扩展只装在当前会话的浏览器里，**不碰你日常使用的 Chrome**。
- 系统 Chrome 137+ 已移除 `--load-extension`，所以这里走运行时 `Extensions.loadUnpacked`；本机没装固定版本 CfT 时用的就是系统 Chrome（158 实测可用）。Web Store ID 需要能连 `clients2.google.com`，连不上时优先用本地目录 / `.zip` / `.crx`。

## 登录（不碰密码）

1. 你明确要求登录后，智能体调用 `ipsenav_login {action:"begin"}`：Ipsenav 启动一个**可见的 Chrome 窗口**（无痕、临时 profile，关闭即删）。
2. 你在那个窗口里正常登录（页面是你自己的浏览器渲染、真实输入法，不需要任何转发）。
3. 登录完成后回复智能体，它调用 `commit`：只读取该窗口的 cookie，写进持久 profile，然后关窗、销毁无痕上下文并删除临时目录。

- 不读取、不保存用户名和密码；不复制 localStorage / IndexedDB；不碰你日常使用的 Chrome。
- 没有捕获到 cookie 时 `commit` 会报错并**保留登录**，可以登录完再提交。
- `cancel` 直接关窗，不写 profile。
- session cookie 导入时会改成 30 天后过期（否则关掉浏览器就丢）。
- 登录窗口只在**用户明确要求**时出现；其余所有会话（`state` / `observe` / `act` / `extract`）都跑在隔离桌面，不会在你桌面上弹任何东西。

## 默认值与配置

| 项 | 默认 | 环境变量 |
|---|---|---|
| Ipsenav 仓库 | `<repo>` | `IPSENAV_DSH_REPO` |
| profile | `work` | `IPSENAV_DSH_PROFILE` |
| 截图 / 录屏目录 | `<临时目录>\ipsenav-dsh` | `IPSENAV_DSH_MEDIA_DIR` |

普通会话走 Ipsenav 的隔离桌面（不可见、不打扰你）；登录窗口是唯一会占用你桌面的形态，且由用户的登录请求触发。录屏窗口在隔离桌面上、位于屏幕外，你看不到它。

## 已知限制

- 同一时刻只维护**一个**浏览器会话；`ipsenav_session {action:"open", profile}` 可换 profile。
- 同一 profile 同时只能被一个进程占用；被占用时工具返回 `PROFILE_BUSY`，需要先关掉另一个会话。
- Ipsenav 的 RPC 逐条串行处理：`ipsenav_act` 执行期间，其它 Ipsenav 工具会排队。
- `SESSION_LOST`（浏览器崩溃/被杀）不会自动重放动作；先 `ipsenav_session {action:"status"}` 确认，再决定是否重发。
- 依赖本机 Ipsenav 仓库与其固定版本 Chrome；仓库不在默认路径时用 `IPSENAV_DSH_REPO` 指定。
- 登录窗口借用你的桌面：它出现时别把它当成日常浏览器——它是无痕的，关掉就什么都不留。
