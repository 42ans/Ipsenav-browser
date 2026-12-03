# Ipsenav 浏览器

给 DSH 的智能体一个**真实 Chrome**：分回合观察、操作、抽取页面，并把"已经登录"的状态保存进持久 profile。

浏览器由 Ipsenav 启动（默认固定版本 Chrome for Testing），工具通过本机 Ipsenav 仓库的
`node src/cli.js serve`（stdio JSON-RPC）驱动它。

## 工具

| 工具 | 作用 |
|---|---|
| `ipsenav_state` | 当前 URL、标签、加载状态、对话框、下载、录屏状态 |
| `ipsenav_observe` | 语义快照：`outline`（默认）/ `compact` / `focus` / `cursor` / `semantic` / `brief` / `ocr` / `thumb` / `region`；找具体内容优先 `focus`（正则/角色/组合，只回命中），操作控件优先 `compact`；`maxChars` 可再压字符预算 |
| `ipsenav_screenshot` | 截图落盘：视口 / 整页（`fullPage`）/ 单个元素（`selector`）/ 精确裁剪（`clip`）；回路径、格式、像素尺寸 |
| `ipsenav_record` | 录屏成 `.webm`：`start` → 做页面动作 → `stop` 落盘；回路径、时长、尺寸、帧数 |
| `ipsenav_act` | 一次调用执行一串动作原语（navigate / click / fill / key.text / waitFor / eval …），含 `tab.list/open/switch/close` 多标签步骤；DOM 看不到的控件（跨域 iframe / Canvas）用 `{op:"click",point:[x,y]}` |
| `ipsenav_extract` | 确定性抽取：表单字段、表格、链接、正文（不调用模型） |
| `ipsenav_session` | 查看 / 打开 / 关闭浏览器会话（可换 profile） |
| `ipsenav_extension` | 给会话浏览器装 / 列 / 卸 / 打开扩展：解压目录、`.zip`、`.crx`、32 位 Web Store ID；`pages` 报 popup/options；`popup` 打开真正的工具栏弹窗；第一次装会重开一次会话 |
| `ipsenav_login` | 三步登录：`begin` 打开一个**可见**的无痕登录窗口 → 用户在里面登录 → `commit` 只复制 cookie 并关窗 |

## 使用手册（skill）

插件随包带一个 skill：**`ipsenav-browser`**。它不在每次请求里占上下文，只有模型判断"要操作浏览器"时才加载（DSH 的 skill 目录会列出它），内容是一份操作手册：默认循环、`focus` 正则/结构化查询、`compact + ref`、`extract` 读数据、`eval` 的边界、错误恢复、扩展与登录态。

- 目录项由插件在启动时用 `ctx.skills.register(...)` 注册，文件在 [`skills/ipsenav-browser/SKILL.md`](skills/ipsenav-browser/SKILL.md)；改完手册要重载插件（或重启 DSH）才会读到新正文。
- 工具描述只保留路由级信息并指向这个 skill；细节按需加载，避免把整本手册塞进每次请求。
- 典型用法：模型先 `ipsenav_observe {focus:"登录|提交"}` 只取命中，再 `ipsenav_observe {level:"compact"}` 拿 ref，最后 `ipsenav_act` 按 ref 点；不再靠"按文本点"或 `eval` 里的 DOM 点击。
- 找控件的第五级是 `point:[x,y]`（顶层视口 CSS 像素），只给 DOM 完全够不到的控件：跨域 iframe（OOPIF）、Canvas、封闭 shadow root 里的第三方组件。`compact` 回 `interactive:0`、或 `frame.list` 只有 `about:blank` 探针时，手册会指向截图 + point。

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
- **操作扩展 UI**：`install` / `list` 会返回 `pages`（popup / options / sidePanel）。扩展页可以当标签页打开：`ipsenav_act {op:"tab.open", url:"chrome-extension://<id>/popup.html"}`；工具里的按钮、输入框和普通网页一样用 `observe` / `act` 操作。
- **工具栏弹窗**：`ipsenav_extension {action:"popup", id:"<id>"}` 会先打开扩展页标签，在扩展上下文里调 `chrome.action.openPopup()`，再把真正的工具栏弹窗切成当前目标（viewport 约 244×114）。之后 `observe` / `act` / `screenshot` 都作用在弹窗上。弹窗**失去焦点就关**（切回别的标签、或扩展自己关闭），关闭后 target 失效，需要时再调一次 `popup`。
- **content script 的 UI**（含 open shadow root）就是页面 DOM，`observe` 能看到、`act` 能点。
- **够不到的面**：浏览器级快捷键（`chrome.commands`）、原生右键菜单、地址栏/书签栏等产品外壳。`sidepanel.html` 能当标签页开，但 `chrome.sidePanel.open()` 需要用户手势。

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
- 活动标签被外部关掉（比如扩展弹窗失焦自动消失）时，下一次调用会收到 `TARGET_GONE` 并自动切到另一个标签；`act` 里出错的那一步可能没有执行，重试前先看一眼 `state`。
- 扩展工具栏弹窗一次只有一个；每次 `popup` 都是新的 target id，弹窗关闭后旧 id 失效。`chrome.commands` 快捷键、原生右键菜单、side panel 真面板不在可操作范围（扩展页可以当标签页开）。
- 跨域 iframe（OOPIF）不会出现在 `frame.list` 里，顶层 `observe` 也看不到它的控件（常见于验证码、嵌入式地图）；这时只能截图量视口坐标，用 `act {op:"click",point:[x,y]}`，坐标随布局变化会失效。
- `ipsenav-browser` skill 的正文在插件启动时读取；改 `SKILL.md` 后要重载插件（或重启 DSH）才生效。skill 注册失败不会影响工具本身，只是模型少了一份手册。
- 依赖本机 Ipsenav 仓库与其固定版本 Chrome；仓库不在默认路径时用 `IPSENAV_DSH_REPO` 指定。
- 登录窗口借用你的桌面：它出现时别把它当成日常浏览器——它是无痕的，关掉就什么都不留。
