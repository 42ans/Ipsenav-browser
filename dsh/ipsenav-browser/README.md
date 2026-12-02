# Ipsenav 浏览器

给 DSH 的智能体一个**真实 Chrome**：分回合观察、操作、抽取页面，并把"已经登录"的状态保存进持久 profile。

浏览器由 Ipsenav 启动（默认固定版本 Chrome for Testing），工具通过本机 Ipsenav 仓库的
`node src/cli.js serve`（stdio JSON-RPC）驱动它。

## 工具

| 工具 | 作用 |
|---|---|
| `ipsenav_state` | 当前 URL、标签、加载状态、对话框、下载 |
| `ipsenav_observe` | 语义快照：`outline`（默认）/ `compact` / `focus` / `cursor` / `semantic` / `brief` / `ocr` / `thumb` / `region`；`thumb` / `region` 可加 `saveTo`（绝对路径）把截图落盘 |
| `ipsenav_act` | 一次调用执行一串动作原语（navigate / click / fill / key.text / waitFor …） |
| `ipsenav_extract` | 确定性抽取：表单字段、表格、链接、正文（不调用模型） |
| `ipsenav_session` | 查看 / 打开 / 关闭浏览器会话（可换 profile） |
| `ipsenav_login` | 三步登录：`begin` 把无痕登录窗口嵌进 DSH 面板（起不来时退回可见窗口）→ 用户在面板里登录 → `commit` 只复制 cookie 并关窗 |

## 登录（不碰密码）

1. 你明确要求登录后，智能体调用 `ipsenav_login {action:"begin"}`。默认会把登录窗口**嵌进 DSH 页面**：页面跑在不可见隔离桌面上的无痕 Chrome 里，帧经本机 viewer 送进面板，你的鼠标键盘再转发回去。
2. 你在面板里自己登录需要的网站，登录完成后回复智能体（也可以直接点面板里的「完成登录」）。
3. 智能体调用 `commit`：只读取该窗口的 cookie，写进持久 profile，然后关窗、销毁无痕上下文并删除临时目录。

- 不读取、不保存用户名和密码；不复制 localStorage / IndexedDB；不碰你日常使用的 Chrome。
- 没有捕获到 cookie 时 `commit` 会报错并**保留登录**，可以登录完再提交。
- `cancel` 直接关窗，不写 profile。
- session cookie 导入时会改成 30 天后过期（否则关掉浏览器就丢）。
- 内嵌面板要把密码按键经本机进程转发（不落盘、不打印）；不想这样就用 CLI 的 `login --browser` 走真实窗口。

## 默认值与配置

| 项 | 默认 | 环境变量 |
|---|---|---|
| Ipsenav 仓库 | `<repo>` | `IPSENAV_DSH_REPO` |
| profile | `work` | `IPSENAV_DSH_PROFILE` |
| 内嵌视图端口 | `18321` | `IPSENAV_VIEWER_PORT` |
| 允许调用视图的 DSH origin | `http://127.0.0.1:2026` | `IPSENAV_VIEWER_ORIGIN` |

普通会话和登录窗口都使用 Ipsenav 的隔离桌面（不可见、不打扰你）；只有内嵌视图起不来时才退回真实窗口。

## 已知限制

- 内嵌面板是 ~5–8fps 的 JPEG 帧轮询，不是视频流；动画会疏，中文 IME 组字不支持（请粘贴）。
- 改完 `client.js` 或 `viewer.js` 后要刷新 DSH 页面才会加载新的 Client 代码。
- 同一时刻只维护**一个**浏览器会话；`ipsenav_session {action:"open", profile}` 可换 profile。
- 同一 profile 同时只能被一个进程占用；被占用时工具返回 `PROFILE_BUSY`，需要先关掉另一个会话。
- Ipsenav 的 RPC 逐条串行处理：`ipsenav_act` 执行期间，其它 Ipsenav 工具会排队。
- `SESSION_LOST`（浏览器崩溃/被杀）不会自动重放动作；先 `ipsenav_session {action:"status"}` 确认，再决定是否重发。
- 依赖本机 Ipsenav 仓库与其固定版本 Chrome；仓库不在默认路径时用 `IPSENAV_DSH_REPO` 指定。
