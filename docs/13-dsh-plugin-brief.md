# 13 · DSH 插件（第一版）交接简报

> **历史存档（2026-12-17 拆分后）。** 这份简报写于插件仍在本仓库 `plugins/dsh-plugin-ipsenav-browser/` 的时期；
> 其中的 `plugins/...` 路径、同仓库 core 回退与两个包同仓发布都只描述当时。插件现在的独立仓库是
> [42ans/dsh-plugin-ipsenav-browser](https://github.com/42ans/dsh-plugin-ipsenav-browser)，当前边界见
> [14-release.md](14-release.md) 与 D44。

> **写于 2026-12-01 19:55（上下文压缩前存档）。** 压缩后直接从本文开始做，不要再重开"用哪种登录方式 / 工具几个 / 插件还是 MCP"这些讨论。
>
> 一句话：把 Ipsenav 包成 **DSH Host 插件**，用 6 个 `ipsenav_*` 工具通过 `ipsenav serve` 的 stdio JSON-RPC 驱动；第一版**不做** Client UI，登录用工具分三步完成（begin → 用户登录 → commit）。
>
> **2026-12-03 更新（插件 0.8.1）**：把 `point:[x,y]` 写进手册第五级，并补跨域 iframe（OOPIF）的观察边界：`compact` 0 可交互、`focus` 零命中、`frame.list` 只剩 `about:blank` 探针时，结果直接提示"截图 + point"；`x`/`y` 坐标报错直接指向 `point:[x,y]`。实测与边界见第 16 节。
>
> **2026-12-02 更新（插件 0.8.0）**：给模型补"使用手册"与"检索优先"的引导——随包 skill `ipsenav-browser`（按需加载）、`observe` 的 `maxChars`、文本定位优先控件、`click`/`fill` 结果带下一步 `hint`。实测与边界见第 15 节。
>
> **2026-12-02 更新（插件 0.7.0）**：扩展 UI 可操作——核心 0.20.0 允许 `chrome-extension://` 作为 `navigate` / `tab.open` 目标、返回扩展 `pages`（popup/options/sidePanel），并在活动标签被外部关掉时自动切目标（不再卡会话）；插件新增 `ipsenav_extension {action:"popup"}`（打开真正的工具栏弹窗并切过去）；`ipsenav_act` 描述补上 `tab.list/open/switch/close` 与 `eval` 步骤。实测与边界见第 14 节。
>
> **2026-12-02 更新（插件 0.6.0）**：工具已到 **9 个**——新增 `ipsenav_extension`（`list`/`install`/`remove`，目录 / `.zip` / `.crx` / 32 位 Web Store ID），让模型能给**会话浏览器**装扩展；第一次装会重开一次会话以启用运行时扩展，之后不再重开，装过的扩展在会话重开时自动重装。实测见第 13 节。此前：**2026-12-02 更新（插件 0.5.0）**——新增 `ipsenav_screenshot`（视口/整页/元素/裁剪，落盘回路径）与 `ipsenav_record`（`start`/`stop`/`status`，录成带正确时长的 `.webm`）；录屏在同一个浏览器的**离屏窗口**里用 WebCodecs 编码，不新增可见标签、不抢焦点；实现与实测见 D33 和 [03-contract.md](03-contract.md) 的「截图与录屏（v0.19）」。登录链路（D32 的可见无痕窗口）未改动。

> **2026-12-16 更新（插件 0.13.0，未发布）**：适配 DSH 0.3.0-rc.3，并修复 `ipsenav_search` 的编码、结果读取、轮询与回退顺序；引擎白名单固定为 bing / chinaso / brave / duckduckgo / ecosia / google。详见第 20 节与 D42。

> **2026-12-17 更新（插件 0.13.0，未发布）**：修复搜索的一个误导性失败：浏览器在导航前自动恢复时，`ipsenav_search` 曾把它报成“打不开：导航失败”且不重试。现只对 `executed:0` 的只读导航安全重试一次（search / webfetch），并保留真实恢复原因。详见第 21 节与 D43。

## 1. 第一版状态（2026-12-01，历史快照；最新见顶部更新与第 13–21 节）

| 项 | 值 |
|---|---|
| 版本 | `0.17.0`（内置登录窗口 + D23 旧名移除） |
| 测试 | **175/175 通过**（2026-12-01 复验：`node --test --test-concurrency=4`，130s；默认并发在这台机器上同时起十几个 Chrome 会偶发 launch/崩溃观察超时，单文件都绿） |
| 自检 | **29/29**（隔离桌面无可见窗口、崩溃恢复 1825ms） |
| 运行时 | pinned Chrome for Testing **157.0.8103.38**，`.ipsenav/cache/.../chrome.exe` |
| 状态 | 0 个我们自己的 chrome 进程、0 个持久 profile、`profiles/temp` 空、`out/` 11 个文件 |
| 工作区 | `<repo>`（无 Git） |

### 两种登录入口（已完成，不要改扩展路径）

1. **扩展导出**（不变）：`extensions/login-export` → `node src/cli.js login --profile work --file/stdin`。
2. **内置窗口**：`node src/cli.js login --profile work --browser` → 可见**无痕** Chrome（页面在 CDP 的 OTR 上下文，`profiles/temp/run-*` 一次性目录，关闭即销毁上下文并删目录）→ 用户登录 → 回车 → 只复制 cookie。
   - RPC：`login.begin {profile, url?}` → `{loginId, incognito}`；`login.commit {loginId, replace?}`；`login.cancel {loginId}`。
   - 无 cookie 时 `commit` 报错且**窗口保留**；成功才关窗。
   - session cookie 导入时改成 **30 天后过期**（`sessionConverted` 计数），否则关浏览器就丢。
   - 只导 cookie，不导 localStorage/IndexedDB，不读键盘输入，不存密码。

### 关键文件

| 文件 | 作用 |
|---|---|
| `src/login-browser.js` | 开可见临时窗口、`Storage.getCookies`、归一化/统计 |
| `src/login-state.js` | 解析/归一化、session cookie 持久化、批量 `Storage.setCookies` + 回读验证 |
| `src/cli.js` | `login` 两种入口（`--file/stdin` 与 `--browser`）、`doctor` |
| `src/server.js` | JSON-RPC：`session.*`、`act`、`observe`、`extract`、`state`、`events`、`login.begin/commit/cancel` |
| `src/sdk.js` | `IpsenavClient`（`loginBegin/loginCommit/loginCancel` 等） |
| `test/login-browser.test.js` | 5 项：捕获→写入→关窗删目录、无痕上下文（OTR）、RPC 全链路、无 cookie 保留/取消、非交互拒绝 |
| `docs/03-contract.md` | 登录态与 RPC 契约（"登录态导入（v0.16，内置窗口 v0.17）"） |
| `docs/04-decisions.md` | D27（扩展导出）、D28（内置窗口）、D23（旧名已移除） |

## 2. 用户已明确的需求

- 登录态要两种方式：**浏览器插件**（保持不变）和**内置浏览器**（默认无痕）。
- 内置浏览器由 **DSH 插件**提供：用户在这个浏览器里登录，然后**复制登录态**；**不是保存用户名/密码**。
- 现在："先大致搭好 DSH 插件。"
- 工具要按**回合制**设计；不要假设 LLM 能进实时回路（用户明确说过 LLM API 延迟/速度撑不了恐龙级实时操作）。
- 工具面已在压缩前对齐过，见第 3 节；用户没有逐条拍板，但说了"先大致搭好"，所以按默认做，遇到必须二选一时选"最小可用 + 可回退"。

## 3. 第一版范围与默认（照此做，不再问）

| 决定 | 默认 | 理由 |
|---|---|---|
| 插件形态 | **Host 插件 + 0.9.0 的 `plugins.row.config` 设置页**（无会话面板 / 登录按钮） | 最小可用；会话 UI 放第二版 |
| 工具 | 13 个：`ipsenav_webfetch` / `ipsenav_search` / `ipsenav_script`（0.11.0 起补，网页获取与工作区脚本）/ `ipsenav_devtools`（0.12.0 起补，控制台 / CSP / 网络失败）+ 原有的 `ipsenav_observe` / `ipsenav_act` / `ipsenav_extract` / `ipsenav_state` / `ipsenav_session` / `ipsenav_login` / `ipsenav_screenshot` / `ipsenav_record` / `ipsenav_extension`（0.6.0 起补扩展，0.7.0 起补扩展 UI） | 覆盖"取页面 / 搜索 / 复用脚本 / 诊断 / 看 / 动 / 抽 / 状态 / 会话 / 登录 / 截图 / 录屏 / 扩展 / 扩展 UI"；`webfetch` / `search` 是给内置 `web_fetch` / `web_search` 被拦时准备的路由入口；`act` 里的 `assert` 让页面状态可判定 |
| 工具前缀 | `ipsenav_` | 避免和其他插件的 `browser_*` 撞名 |
| 会话 | 插件进程内**一个** session，首次调用惰性 `session.open`；`ipsenav_session` 可 open/close/status | 简单；多 agent 并发留到下一版 |
| profile | 默认 `work`；环境变量 `IPSENAV_DSH_PROFILE` 可覆盖；`ipsenav_session({action:"open", profile})` 可换；0.9.0 起设置页可改 | 登录态要跨会话，一次性 profile 没意义 |
| 仓库路径 | 0.10.0 起自动解析：设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 core → 同仓库的 core（此前硬编码 `<repo>`） | 别人也能装上；已做 Config，见 D40 |
| 浏览器模式 | 普通会话不传 mode → 默认隔离桌面（不可见）；登录窗口 `login.begin` 默认 visible | 不打扰用户；登录必须可见 |
| 登录入口 | 只给工具（`begin/commit/cancel`），工具描述写明"仅当用户明确要求登录时调用" | 第一版没有 UI；UI 按钮放第二版 |
| 观察默认 | `outline`（20 节点 / ≤6KB） | 省 token |
| 结果返回 | JSON（截断过长文本）；不返回 cookie 值 | 与核心契约一致 |

**不做（第一版）**：会话 UI（登录按钮 / 会话面板）、图标面板（bundle 仍要有 locale + icon）、多 profile 并发、事件订阅工具、L3 帧流、localStorage 登录态。0.9.0 只补设置页与 GPL 许可，不补会话 UI。

## 4. DSH 插件机制（已核实的事实）

### 4.1 环境

- 工作区 `<repo>`；DSH GUI `http://127.0.0.1:2026`；DSH 安装 checkout：`%USERPROFILE%\AppData\Local\npm-cache\_npx\<npx-hash>`。
- `DSH_PROFILE` / `DSH_PROFILE_DIR` 在 profile 启动的 shell 中可见（PowerShell 用 `$env:DSH_PROFILE`）。
- 本会话是 **danger-full-access**，审批弹窗关闭；`plugin_manager` 的 install 操作在本会话可直接执行（仍按工具要求带必要字段）。
- DSH 文档 skill 路径：`%USERPROFILE%\AppData\Local\npm-cache\_npx\<npx-hash>\node_modules\@deepseek-ai\dsh-agent-preset\skills\dsh-doc`。
  压缩后先 `skill` 加载 `dsh-doc`，再读 `references/host-plugin.md`、`references/plugin-development.md`、`references/user-actions.md`（第二版 UI 时）、`references/verification.md`。

### 4.2 Bundle 结构（Host 插件 + 设置页）

```
plugins/dsh-plugin-ipsenav-browser/
  package.json          # name dsh-plugin-ipsenav-browser, type module, dsh.bundle.patch
  cordis.patch.yml      # - insert: [{ id: ipsenav-browser, name: 'dsh-plugin-ipsenav-browser', config: {} }]
  index.js              # export const inject = ['tools']; export function apply(ctx) {...}
  locale/en.json        # meta.title / meta.description
  locale/zh.json
  icon.svg              # 原创；≤256KiB；包内路径
  README.md             # 详情页 fallback
  client.js             # 0.9.0：plugins.row.config 设置页（Client 半）
  assets/brand/         # 42ANS WORKSHOP 的 SVG 品牌资源
  LICENSE               # GPLv3 全文（项目 GPL-3.0-or-later）
  skills/               # 随包 skill ipsenav-browser
```

> 0.9.0 增：`client.js`、`assets/brand/`、`LICENSE`，`package.json` 加 `dsh.client`、`./client` 与 `./assets/*` 导出、`@deepseek-ai/schemastery` 依赖；详见 D37。

`package.json` 要点：

```json
{
  "name": "dsh-plugin-ipsenav-browser",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "icon.svg", "README.md"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

### 4.3 Tool API（已从 live Service 读取）

`ctx.tools.register(definition, options?)` 返回 disposer；`definition`：

```js
{
  name, description,
  parameters: <JSON Schema>,   // defineTool 接受简化的 property map
  output: { schema: <JSON Schema>, render(args, value) => [{ type: 'text', text }] },
  execute(args, exec) { ... },
  timeoutMs?,
}
```

用 `import { defineTool } from '@deepseek-ai/dsh-tools'`（该包已随 DSH 安装，bundle 不声明依赖）。
`defineTool` 的简化 schema 规则（源码 `node_modules/@deepseek-ai/dsh-tools/lib/index.js` 第 100–283 行）：

- 参数用一个 property map，每项 `{ type, description, required: true }`；
- 数组项可用 `items: { type: 'json' }`（"json" 是作者侧任意 JSON 的写法）；
- object 必须显式 `additionalProperties: true|false`；
- 输出 schema 可用 `{ type: 'json' }`；`render` 返回 `[{ type: 'text', text }]`。

**最可靠参考**：`node_modules/@deepseek-ai/dsh-tool-todo/src/index.ts`（`defineTool` + 参数 map + output.render 的完整例子）。

### 4.4 安装与验证

- 用 `plugin_manager action=install_bundle target=<绝对目录>` 安装；不要手写 profile 的 `package.json` / `cordis.patch.yml`，不要跑 pnpm。
- 安装结果是 `application`（applied / restart-required …）与 `warnings`；只有 `applied` 才算 live。
- 新工具在**新会话**里出现；用 `cordis_inspect_query` 的 Host `Tool.listTools` 检查（不需要审批），而不是猜。
- 首次安装通常 HMR 生效；替换已安装包需要重启才加载新 JS。
- 显示元数据（title/description/detail/icon）必须检查；Host-only 也有一条 inventory 记录。

## 5. 实现步骤

1. **建目录**：`<repo>\plugins\dsh-plugin-ipsenav-browser\`，按 4.2 写 package.json / patch / locale / icon / README。
2. **写 index.js**：
   - `const REPO = process.env.IPSENAV_DSH_REPO ?? '<repo>'`；
   - `const PROFILE = process.env.IPSENAV_DSH_PROFILE ?? 'work'`；
   - 一个零依赖 NDJSON RPC 客户端：`spawn(process.execPath, [path.join(REPO,'src','cli.js'),'serve'], { stdio: ['pipe','pipe','pipe'], windowsHide: true })`；
     - `call(method, params)`：自增 id，写入一行 JSON，pending Map 等响应；
     - stdout 按行 `JSON.parse`；`error.data.code` 抛成 `Error` 并带 `code`；
     - 启动失败/退出时 reject 所有 pending；`stop()` 先 `shutdown` 再 kill；
   - `ensureSession()`：无 sessionId 时 `session.open({ profile: PROFILE })`，存 id；`closeSession()` 调 `session.close` 并清空；
   - 6 个工具（见第 6 节），全部在 `ctx.effect` 里注册并在 dispose 时 `rpc.stop()`。
3. **语法检查**：`node --check index.js`；检查 locale JSON 与 package.json。
4. **安装**：`plugin_manager install_bundle`；读 `application` / `warnings`。
5. **验证**（第 7 节）；缺陷在同一插件里修。
6. **可选第二版**：加 Client UI 登录按钮（读 `references/ui-plugin.md` + `user-actions.md`），把 `login.begin/commit` 做成面板按钮，而不是模型工具。

## 6. 工具定义（第一版）

所有工具描述都要短；只写用户可见行为与约束。

| 工具 | 参数（简化） | 映射到 RPC | 说明 |
|---|---|---|---|
| `ipsenav_observe` | `level?`（outline/compact/focus/cursor/semantic）、`focus?`、`task?`、`limit?`、`offset?`、`depth?`、`maxChars?` | `observe {sessionId, ...}` | 默认 outline；`focus` 只回命中（正则/结构化）；`maxChars` 压字符预算（0.8.0） |
| `ipsenav_screenshot` | `path?`、`format?`（png/jpeg）、`quality?`、`fullPage?`、`selector?`、`clip?`、`scale?` | `screenshot {sessionId, saveTo, ...}` | 落盘后回路径 + 像素尺寸；默认路径 `<临时目录>/ipsenav-dsh/shot-*.png` |
| `ipsenav_record` | `action`（start/stop/status）、`path?`、`fps?`、`quality?`、`bitrate?`、`maxMs?` | `record.start/stop/status` | `stop` 必须写文件；默认 `<临时目录>/ipsenav-dsh/recording-*.webm` |
| `ipsenav_act` | `steps`（array, required, `items:{type:'json'}`）、`stopOnError?`、`seed?` | `act {sessionId, steps, stopOnError, seed}` | `timeoutMs: 180000`；不要自动重试；步骤支持 `tab.list/open/switch/close`、`eval`、`frame.*`（0.7.0 起写进描述） |
| `ipsenav_extract` | `mode`（fields/table/links/text）、`spec`（object/json）或平铺参数 | `extract {sessionId, ...}` | 确定性抽取 |
| `ipsenav_state` | — | `state {sessionId}` | URL/标签/加载/错误 |
| `ipsenav_session` | `action`（open/close/status）、`profile?` | `session.open/close/list` | open 可换 profile；status 返回当前 id/URL |
| `ipsenav_extension` | `action`（list/install/remove/popup）、`spec?`、`id?`、`allowUntrusted?` | `extensions.list/install/remove` + `act`（popup） | install 首次会重开会话（扩展支持）；`pages` 报 popup/options/sidePanel；`popup` 先开扩展页标签、调 `chrome.action.openPopup()`、再切到新弹窗 target；扩展是任意代码，来源由调用方负责 |
| `ipsenav_login` | `action`（begin/commit/cancel）、`loginId?`、`replace?` | `login.begin/commit/cancel` | 描述必须写：**只在用户明确要求登录时调用**；会弹出一个可见浏览器窗口；提交后只复制 cookie |

错误处理：RPC 错误 → `throw new Error('[CODE] message')`；工具结果里不要出现 cookie 值。

`ipsenav_login` 的交互说明（写进 description）：
- `begin` 打开窗口并返回 `loginId`，提示用户"在窗口里登录，完成后告诉我"；
- `commit` 才复制并关窗；没有 cookie 会报错且窗口保留；
- `cancel` 放弃。

## 7. 验证清单

- [ ] `plugin_manager install_bundle` 返回 `application: applied`，无 blocking warning。
- [ ] `cordis_inspect_query` Host `Tool.listTools` 能看到 6 个 `ipsenav_*`；新会话里同样可见。
- [ ] `ipsenav_state` 打开会话（隔离桌面，无可见窗口），返回 URL；`ipsenav_act` navigate `https://example.com` 成功；`ipsenav_observe` 有节点；`ipsenav_extract` 有文本。
- [ ] `ipsenav_session close` 后再次 state 会重新打开；插件 dispose/kill 后不留 chrome 进程。
- [ ] 登录：用户在场时 `begin` 弹出可见窗口；用户在真实站点登录后 `commit` 返回 `verified > 0`；随后 `observe` 该站点是已登录状态；`cancel` 路径关窗不写 profile。
- [ ] 显示：Plugin Manager 里 title/description/icon 正确（无浏览器控制时至少检查安装资源，并说明渲染未验证）。
- [ ] 清理：关掉会话与窗口；`doctor` 仍 0 profile / 0 我们自己的 chrome。

## 8. 风险与坑

| 风险 | 处理 |
|---|---|
| `defineTool` schema 编译严格 | 用官方简化写法；数组项 `{type:'json'}`；object 明确 `additionalProperties` |
| 工具名冲突 | 统一 `ipsenav_` 前缀；注册失败会直接报错 |
| 单 session + 用户/CLI 同时用同一 profile | `PROFILE_BUSY` 会返回给工具；提示用户关掉另一个会话；不要静默换 profile |
| 插件进程里 spawn 子进程的环境 | 用 `process.execPath`；`cwd` 设为 REPO；继承 env（`IPSENAV_HOME` 默认包根 `.ipsenav`） |
| 登录窗口误弹 | `ipsenav_login` description 明确"仅用户要求"；第一版没有 UI 自动触发 |
| 安装后不生效 | 看 `application`；替换已安装包需重启；首装 HMR 一般生效 |
| 权限 | 本会话 danger-full-access；若 install 被拒，改用 Plugins > Add plugin 让用户装 |
| 浏览器崩溃 | 插件 RPC 的 `act` 会返回 `SESSION_LOST`；不要自动重发 |

## 9. 参考位置

- DSH 文档：`...\dsh-agent-preset\skills\dsh-doc\references\host-plugin.md`、`plugin-development.md`、`tool-design.md`、`user-actions.md`、`verification.md`
- 工具范例：`...\node_modules\@deepseek-ai\dsh-tool-todo\src\index.ts`
- 工具服务契约：`cordis_inspect_query` Host/Service/listService `{"service":"tools"}`
- Ipsenav 契约：`docs/03-contract.md`；登录决策：`docs/04-decisions.md` D27/D28
- 版本与实测：`docs/mvp.md`；状态与禁令：`docs/07-handoff.md`

## 10. 压缩后第一步

1. 读本文 + `docs/03-contract.md` 的登录/会话两节（不要重读全部历史）。
2. 加载 `dsh-doc` skill；按 4.2 建 bundle。
3. 先让 `ipsenav_state` 一个工具跑通（证明 spawn + RPC + 注册 + 安装链路），再补齐其余 5 个。
4. 安装后在新会话验证；把结果写回 `docs/07-handoff.md` 与 `docs/mvp.md`（DSH 适配器从"未开始"改为"第一版 Host-only"）。

> 注：第一版**没有** Client UI；"登录按钮"是第二版的事。第一版登录靠 `ipsenav_login` 三步；用户明确要求登录时才调用。

## 11. 实施记录（2026-12-01，第一版已落地）

### 产物

`plugins/dsh-plugin-ipsenav-browser/`：`package.json`（`dsh-plugin-ipsenav-browser` 0.1.0，`dsh.bundle.patch`）、`cordis.patch.yml`（insert `ipsenav-browser` 行）、`index.js`（零依赖，约 620 行）、`locale/en.json` + `locale/zh.json`、`icon.svg`（原创：窗口 + 指针）、`README.md`（Plugin Manager 详情页 fallback）。

安装：`plugin_manager install_bundle target=<repo>\plugins\dsh-plugin-ipsenav-browser` → `application: applied`，`warnings: []`。profile `web` 里登记为 `link:<repo>/plugins/dsh-plugin-ipsenav-browser`。

### 与方案的两处偏离

1. **不能用 `defineTool`**：插件以"链接的工作区目录"安装，裸导入 `@deepseek-ai/dsh-tools` 在 Node ESM 下解析不到（实测 `ERR_MODULE_NOT_FOUND`，install 报 `failed to import`）。改为直接写原始 `ToolDefinition`（`{name, description, parameters, output:{schema, render}, execute, timeoutMs}`），`parameters` 用受支持的 JSON Schema 子集。代价：没有 `defineTool` 的自动参数校验，所以在 `ipsenav_act` 里手工校验 `steps` 非空数组。
2. **`ipsenav_observe` 多了一个 `saveTo`**：把 `thumb`/`region` 截图写盘并只回路径，避免 base64 进上下文；本轮就是用它把图标渲染截图读出来看的。

### 已实测（真实调用，非推断）

| 项 | 结果 |
|---|---|
| 注册 | `cordis_inspect_query` Host/`Tool.listTools` 里 6 个 `ipsenav_*` 全部可见，描述为最新版 |
| `ipsenav_state` | 首次调用惰性开会话：`mode: isolated`（不可见）、profile `work` 持久；再次调用复用同一会话 |
| `ipsenav_act` | 导航 `fixtures/form.html`；`fill`（selector 写法）填入邮箱/密码；`click` 提交；返回逐步 checkpoint 与 timing（3 步 7.99s，拟人输入） |
| `ipsenav_observe` | `outline` 11 节点、`compact` 5 个可交互元素、`thumb` + `saveTo` 落盘 JPEG 800×500 |
| `ipsenav_extract` | `text` 拿到 `已提交：dsh@example.com`（提交确实生效） |
| `ipsenav_login` | `begin` → visible 窗口（pinned 157.0.8103.38）；无 cookie 时 `commit` 报 `[INVALID_ARGUMENT]` 且窗口保留；`cancel` → `{cancelled:true}`，窗口与临时 profile 都清掉 |
| 登录窗口无痕（2026-12-01） | 页面跑在 CDP 的 OTR 上下文（D30）：`begin` 返回 `incognito:true`；`Storage.getCookies({browserContextId})` 读到 cookie 后仍能导入；关闭销毁上下文并删临时目录。实测 `--incognito` 开关对 `Target.createTarget` 新建的 target 无效（关闭后 cookie 库里仍有 1 行），故改用 CDP 上下文（0 行） |
| 内嵌视图撤回（2026-12-02） | D31 的帧 + 输入转发（隔离桌面 + viewer 18321 + `shell.overlay` 面板）已整条删除（D32）：`login.begin` 只回 `surface:"window"`，插件回到纯 Host 半边 0.4.0。理由：登录态归属、站点拒绝被嵌入（实测 `x-frame-options: DENY`）、帧链路维护面（`login.view` 单帧 42.1ms、5–8fps、IME/坐标自背）；CLI 可见窗口与扩展导出仍是两条等价入口 |
| 真实站点登录态（2026-12-01） | www.42ans.com：用户在窗口里登录 → `commit` 导入 2 条 cookie（`verified 2`、`sessionConverted 1`）→ 新会话打开该站即为登录态（右上角用户菜单显示账号） |
| 卸载清理 | `remove_bundle` 后插件 dispose 触发 `shutdown`：我们自己的 chrome 进程 0、`serve` 子进程 0 |
| 图标 | 临时页里 36/64/128px、浅色与深色背景截图确认能解码、无裁切；**Plugin Manager 行内渲染未验证**（GUI 需要 `dsh web` 打印的带 token 的 URL，普通 `http://127.0.0.1:2026` 只回 "authentication required"） |

### 未验证 / 已知限制

- Client UI：目前**没有**（0.4.0 起回到纯 Host 半边；内嵌登录面板已撤回，D32）。插件详情页/会话面板、登录按钮都还没做。
- **测试版横幅**：登录窗口原来带 CfT 的"仅适用于自动测试"横幅；已在 `HEADED_FLAGS` 加 `--disable-infobars` 修掉（D29，157 实测有效）。改完核心后必须让 `serve` 子进程重启（卸载重装插件），旧进程会用旧模块。
- `ipsenav_act` 的步骤是**扁平**的（`{op:"click", selector:"#submit"}`），不是 `{target:{...}}`；描述里已写明。第一次按 `target` 写会误把 `text` 当定位文本（实测报 `TARGET_NOT_FOUND`）。
- Ipsenav RPC 逐条串行：`act` 跑着时其它 Ipsenav 工具排队。
- 同一 profile 单进程占用；`PROFILE_BUSY` 原样返回。
- **可见窗口**：`ipsenav_login begin` 会在操作者桌面弹窗。验证时未经提醒弹过一次，用户当场要求不要打扰；`docs/07-handoff.md` 已把"用户没要求时不弹窗"写进禁令。窗口本身是无痕（OTR 上下文），但"无痕"不等于"不打扰"——弹窗仍然需要用户明确要求。
- 站点登录态不一定全在 cookie：只复制 cookie、不复制 localStorage/IndexedDB；纯 JWT（存在 localStorage）的站点可能仍需重新登录（42ans.com 实测 cookie 足够）。

### 下一步（第二版）

1. Client UI：Plugins 详情/会话面板里放"登录"按钮（读 `references/ui-plugin.md` + `user-actions.md`），把 `begin/commit` 做成用户动作而不是模型工具；
2. 多会话 / 多 profile 并发；
3. 更多站点验收：42ans.com 已通过（cookie 足够）；补几个纯 JWT / localStorage 登录的站点，确认"只复制 cookie"的边界并如实告诉用户；
4. 可选：把 `defineTool` 依赖换成在 profile 里声明 `peerDependencies` 后做 schema 编译期校验（当前手写 schema 已够用）。

## 12. 实施记录（2026-12-02：截图 + 录屏，插件 0.5.0）

| 项 | 结果 |
|---|---|
| 工具面 | 8 个 `ipsenav_*`；新增 `ipsenav_screenshot`、`ipsenav_record`，描述与参数见上文第 6 节 |
| 截图 | RPC `screenshot` 新增 `selector` / `clip` / `scale` / `jpeg`；`fullPage` 改按 `Page.getLayoutMetrics` 的文档尺寸裁；`width/height` 由 PNG IHDR / JPEG SOFn 解析（`src/image.js`） |
| 录屏 | RPC `record.start/stop/status`；`src/record.js`（screencast + WebCodecs VP8 + `Runtime.addBinding` 回传编码块）+ `src/webm.js`（自写 EBML/WebM，带 `Duration`/`Cues`） |
| 文件 | `fixtures/recorder.html`（file:// 安全上下文里的编码页）；测试 `test/media.test.js` 7 项 |
| 实测（headless 1100×780，10fps） | 录 2.5s → 22–23 帧、37–39KB；预热 63–74ms；Chrome 回读 `duration 2.525s`、`1280×800`、`seekable 1`，拖到 1.2s 画面不同 |
| 为什么不走 MediaRecorder | 流式 WebM 没有 Duration（`∞`、拖不动）；后台标签里一个字节都不出（实测 2.2s 0 次 `ondataavailable`）；细节见 D33 |
| 编码器位置 | 同一个浏览器里 `Target.createTarget({newWindow:true, background:true})` 的**离屏后台窗口**（挪到 −2400,−2400）：`visibilityState` 是 `visible`、队列恒为 0；后台**标签**里编码器只排队不出块（30 帧推完 `chunks=0`） |
| 预热 | 默认配置首个 `VideoEncoder` 要 ~4.6s 才出第一块；`hardwareAcceleration:"prefer-software"` + `latencyMode:"realtime"` 后 16ms，实测预热 63–74ms |
| 焦点 | 录屏窗口用 `background:true` 创建，不抢焦点；随后 `Page.bringToFront` 把被录页面拿回前台，编码不受影响；录屏窗口不出现在 `state.tabs` / `tab.list` |
| 环境变量 | `IPSENAV_DSH_MEDIA_DIR` 可改截图/录屏默认目录（默认 `<临时目录>/ipsenav-dsh`） |
| 版本 | 插件 `0.5.0`、核心 `0.19.0`；全量测试 **183 项**（181 过 + 2 跳过） |

## 13. 实施记录（2026-12-02：扩展安装，插件 0.6.0）

| 项 | 结果 |
|---|---|
| 工具 | `ipsenav_extension`：`list` / `install` / `remove`；来源 解压目录 / `.zip` / `.crx` / 32 位 Web Store ID，`http(s)` URL 需 `allowUntrusted:true` |
| 底层 | 复用 v0.9 的 RPC `extensions.list/install/remove`；核心代码不动，改动只在 `plugins/dsh-plugin-ipsenav-browser/index.js` |
| 会话策略 | 默认不装扩展；第一次 `install` 时关掉会话、带 `extensionRuntime:true` 重开（`--enable-unsafe-extension-debugging`），记住装过的 spec；之后安装/卸载不重开；会话重开时自动重装（运行时扩展不跨浏览器进程） |
| 为什么走运行时 | 系统 Chrome 137+ 已移除 `--load-extension`；本机没装 pinned CfT，用的是系统 Chrome 158，`Extensions.loadUnpacked` 是唯一路径（实测可用） |
| 实测（Chrome 158.0.8127.37，isolated desktop） | install **7ms**，id `ohemppiafjhhfglnjfnfdelpcggifdha`；本地页 content script 生效（`waitFor` 表达式 968ms 通过）；`list` 读到 `state:ENABLED` / `location:UNPACKED`；uninstall 后 0 条；`.zip` 来源装/卸正常；首次 `sessionReopened:true`、第二次不重开；`session close` 后 `list` 自动重装（同一 id） |
| 错误面 | 缺 spec / 坏路径 → `INVALID_ARGUMENT`；未知 id → Chrome 原文 `Uninstall failed. Reason: could not find extension.`（包成 `INTERNAL`）；没有会话时 remove → `NO_SESSION` |
| 安全 | 只装进当前会话的浏览器，不碰用户日常 Chrome；不做签名校验（与 D17 一致）；默认只允许本地来源，URL 需显式 `allowUntrusted` |
| 限制 | 第一次安装会重开会话（页面丢失，profile/cookie 保留）；已打开页面需 reload 才有 content script；插件进程重启后清单不保留；Web Store ID 依赖网络（本机到 `clients2.google.com` 可能超时） |
| 版本 | 插件 `0.6.0`、核心 `0.19.0`；全量测试仍 **183 项**（本次是插件侧能力，核心测试未变；插件行为用真实调用验证） |

## 14. 实施记录（2026-12-02：扩展 UI，核心 0.20.0 / 插件 0.7.0）

| 项 | 结果 |
|---|---|
| 问题 | 插件能装扩展，但扩展的价值在 UI；核心的 `navigate` 只允许 `http(s)`/`file`/`data`/`about`，`chrome-extension://` 直接报 `INVALID_ARGUMENT`——模型连扩展页都打不开 |
| 核心改动 | `navigate` / `tab.open` 允许 `chrome-extension:`；`extensions.install` / `list` 返回 `pages`（manifest 的 `action.default_popup` / `options_ui.page` / `side_panel.default_path`）；活动标签被外部关掉时 `send` 识别 CDP 的 "Session with given id not found"，切到另一个存活标签并报 `TARGET_GONE`，不再把会话卡死 |
| 插件改动 | `ipsenav_extension {action:"popup"}`：先用 `tab.open` 打开扩展页（已有同 URL 标签则复用），`eval chrome.action.openPopup()`，轮询 `tab.list` 找新弹窗 target，`tab.switch` 过去；只读工具（state/observe/extract/screenshot/record status）遇 `TARGET_GONE` 自动重试一次；`ipsenav_act` 描述补 `tab.*` / `eval` |
| 实测矩阵（Chrome 158.0.8127.37，isolated desktop） | content script 按钮：observe 可见、click 生效（waitFor 564ms）；open shadow root 按钮：可见、可点（waitFor 989ms）；`popup.html` 当标签页：`chrome.runtime.id` 可读、observe/click 全通；真工具栏弹窗：`openPopup` 42ms 返回 `opened`、viewport **244×114**、click 生效（waitFor 584–1066ms）、screenshot 244×132 PNG / 2198B；弹窗失焦/`window.close()` 后 target 消失，自动切标签后 observe 正常（4 节点） |
| 够不到的面 | `chrome.commands` 快捷键（act 的 key 步骤不带 modifiers；CDP 事件也到不了浏览器级快捷键）、原生右键菜单（`contextMenus`）、地址栏/书签栏等产品外壳；`sidepanel.html` 能当标签页开，但 `chrome.sidePanel.open()` 需要用户手势（未验证） |
| 踩坑 | 弹窗关闭瞬间恢复出的标签 AX 树为空（observe 0 节点、outline 只剩兜底文本）：`Page.bringToFront` 在弹窗仍持有焦点时被无视；恢复流程加 80ms + 二次 `bringToFront` 后修复 |
| 测试 | `test/extensions.test.js` 运行时安装用例新增 `pages.popup`、`chrome-extension://` 导航、`chrome.runtime.id`、弹窗页点击；fixture 加 `popup.html` / `popup.js`（扩展页 CSP 禁 inline script） |
| 版本 | 核心 `0.20.0`、插件 `0.7.0`；全量测试见 [mvp.md](mvp.md) |

## 15. 实施记录（2026-12-02：LLM 使用手册，核心 0.21.0 / 插件 0.8.0）

| 项 | 结果 |
|---|---|
| 问题 | 测试 LLM 反馈：它绕开 `ipsenav_act` 的点击，直接 `eval` DOM——"按文本点会匹配上百个节点、点了没反应（同名标题/包裹层）""有些控件是隐藏的 `<input>`，工具捕捉不到"。但正确做法是 `observe` 拿 ref 按 ref 点，`eval` 只读工具拿不到的数据。缺的不是能力，是把"哪条路最省/失败下一步"讲清楚 |
| 手册 | 新增 `plugins/dsh-plugin-ipsenav-browser/skills/ipsenav-browser/SKILL.md`；插件启动时 `ctx.inject(['skills'])` + `ctx.skills.register({name, description, content, path, source:'runtime', invocation})`。DSH 目录出现 `ipsenav-browser`，模型按需 `skill` 加载；工具描述末尾指向它。改手册后要重载插件或 DSH 才读到新正文 |
| 工具描述 | `ipsenav_observe` 明确"找具体内容传 `focus`（正则/对象，只回命中），操作控件用 `compact` 拿 ref"；`ipsenav_act` 明确"ref 第一、selector 第二、text/role 是启发式回退；eval 只读数据"；`ipsenav_extract` 明确"读正文优先用它"；`ipsenav_state` 明确"不描述页面内容" |
| 核心改动 | `observe.maxChars`（≥500，按字符裁节点、标 `truncated`、omitted 累加）；文本定位优先可交互控件（按钮/链接/输入框或内部文本，没有才退回最小元素）；`click`/`fill` 结果带 `matches`/`covered`/`hint`（非交互文本、被遮挡、多匹配都直接给"改用 ref"） |
| 实测（Chrome 158.0.8127.37） | 观察体积：form compact **651B** vs outline **2273B**；long **756B** vs **5558B**；dense compact 3077B / semantic 17587B。`focus:"登录\|提交"` 只回 **4 条**；`focus:{role:"button",regex:"提交"}` 回 **1 条**；`maxChars:1500` → dense focus **6 节点 / 1372 字符**、omitted 794。文本定位：同文标题+按钮页面，修复前点 `<span>`（`matches:3`、按钮无反应），修复后点按钮（`clicked=1`）；只有非交互 `<p>` 时 hint 明确说"命中的不是可交互控件" |
| 边界 | `focus` 没有 CSS selector 字段（要按选择器批量读用 `extract scope`/只读 `eval`）；自定义脚本只能 `act {op:"eval",world:"isolated"}` 且只读；文本定位仍是启发式，`hint` 是提示不是保证；`maxChars` 只裁 `page.nodes`，不裁 sections/OCR/brief；skill 注册失败会被捕获并记 stderr，工具仍可用 |
| 测试 | `test/fidelity.test.js` 新增 2 项（文本优先控件、非交互提示）；`test/observe-focus.test.js` 新增 1 项（`maxChars` 截断）；`test/fidelity.test.js` 的 `text-target.html` fixture |
| 版本 | 核心 `0.21.0`、插件 `0.8.0`；全量测试 **186 项**（184 过 + 2 跳过），55.0s |

## 16. 实施记录（2026-12-03：point 第五级与跨域 iframe，核心 0.21.1 / 插件 0.8.1）

| 项 | 结果 |
|---|---|
| 问题 | 测试 LLM 在 Turnstile 上遇到：`observe` 整页可交互节点为 0，`frame.list` 只有一个 `about:blank` 的 1×1 探针，按 ref/selector 走不通；改用 `{op:"click", point:[478,341]}` 后 25 个真实鼠标事件点中，token 也写进了隐藏字段。根因是 Turnstile 的组件在跨域 iframe（OOPIF）/封闭 shadow root 里，顶层 `observe` 和 `frame.list` 都看不到；手册漏了 `point` 这第五级 |
| 手册 | 找控件顺序改为 ref → selector → role+name → text → `point:[x,y]`；新增"DOM 看不到的控件"小节：先 `frame.list`，只剩探针就截图量**顶层视口 CSS 像素**，再 `act point`；`thumb` 要除以 `image.scale`；坐标写成 `x`/`y` 会报 `INVALID_ARGUMENT` |
| 工具描述 | `ipsenav_act` 补"最后手段 point，用于 closed shadow DOM / canvas / 跨域 iframe，不是 x/y"；`ipsenav_observe` 补"compact 0 可交互但画面有控件时截图 + point"；`ipsenav_screenshot` 补"量 point 坐标用，视口 1:1" |
| 核心改动 | `observe({level:"compact"})` 在 0 可交互时带 point hint；`focus` 零命中且页面无可交互节点时也带；`frame.list` 在 DOM 有 iframe 但没有可用 frame（只剩 `about:blank` 探针）时带 hint；`targets.resolveTarget` / `session.resolvePoint` 对 `x`/`y` 报错直接指向 `point:[x,y]` |
| 实测（Chrome 158.0.8127.37） | 跨域 iframe fixture（`127.0.0.1` 顶层 + `localhost` 子 frame）：compact `interactive:0`、`total:0`，hint 含 point；`frame.list` 只回顶层 1 个 frame，hint 含 iframe/point；`point:[250,150]` 点击 **29 个鼠标事件**，子 frame `postMessage` 回 `clicked`。错误用例 `{op:"click",x:10,y:20}` 报 `INVALID_ARGUMENT: 坐标点击请写成 point:[x,y]` |
| 边界 | `point` 是坐标，布局变化就失效，不能写进固定脚本；`frame.list` 不列跨域 OOPIF；封闭 shadow root 的 AX 可见性因浏览器/组件而异，手册写"不保证"；截图量坐标默认视口 1:1，`thumb` 有缩放；`point` 仍走拟人轨迹和真实按下/抬起 |
| 测试 | `test/fidelity.test.js` 新增 1 项跨域 iframe（compact/frame.list/point/postMessage），错误用例补 `x`/`y` 断言；任务级未新增 fixture |
| 版本 | 核心 `0.21.1`、插件 `0.8.1`；全量测试 **187 项**（185 过 + 2 跳过），59.7s |

## 17. 实施记录（2026-12-05：clip 数组语法糖 + 插件页横向 Logo 居中，核心 0.21.2 / 插件 0.9.1）

| 项 | 结果 |
|---|---|
| 问题 | 测试 LLM 按 `ipsenav_screenshot` 的 schema 传 `clip: [0, 820, 420, 130]`，CLI 报 `INVALID_ARGUMENT: clip 需要 {x, y, width, height}`——工具 schema 一直写的是数组，后端只认对象，schema 与实现相反 |
| 核心改动 | `normalizeClip` 同时接受 `{x,y,width,height}` 与 `[x,y,width,height]`；数组归一化成对象，`scale` 仍从对象字段读；报错文案同时列出两种写法 |
| 品牌 | 插件 README 顶部保留横向 Logo，改为居中、不特意放大：DSH 的 `DetailDocument` 用 `omitHtml:!0`，裸 HTML 会被省略，Markdown 图片又不能单独设居中；新增 `assets/brand/logo-horizontal-banner.svg`（1600×90 透明画布，横向 Logo 画在正中），按内容宽缩放时自然居中，内容栏 950px 时约 240px 宽 |
| 测试 | `test/media.test.js` 新增 1 项数组 clip（与对象写法同尺寸、同 `clip` 回报）；全量 **190 项**（188 过 + 2 跳过） |
| 版本 | 核心 `0.21.2`、插件 `0.9.1`；见 D38 |

## 18. 实施记录（2026-12-06：包拆分 + DSH 显示名，核心 0.22.0 / 插件 0.10.0）

| 项 | 结果 |
|---|---|
| 包拆分 | 根目录包名 `ipsenav-browser-core`（引擎 + CLI）；`plugins/dsh-plugin-ipsenav-browser/` 包名 `dsh-plugin-ipsenav-browser`（DSH 适配层）。插件通过设置页 `repo` / `IPSENAV_DSH_REPO` 指向核心 checkout，默认 `<repo>`（同日 D40 改为自动解析，不再硬编码） |
| 显示名 | `locale/zh.json` 的 `meta.title = "Ipsenav 浏览器"`，`locale/en.json` 的 `meta.title = "Ipsenav Browser"`；包名、目录名与内部 `name = "ipsenav-browser"` 不再兼作显示名 |
| 关键约束 | `package.json` 必须保留 `"./locale/*.json": "./locale/*.json"`，否则 DSH 不报错、静默回退为包名；`files` 也要包含 `locale/*.json` |
| 同步点 | `client.js` 模块 id 与 `plugins.row.config` 键改为 `dsh-plugin-ipsenav-browser#ipsenav-browser`；`cordis.patch.yml` 的 row `name` 改为新包名；profile 由旧 `@local/ipsenav-browser` 链接改为新包链接 |
| 测试 | `test/dsh-plugin.test.js` 新增包名、双语标题、locale 导出断言；全量 **191 项**（189 过 + 2 跳过）

## 19. 实施记录（2026-12-12：断言 / 诊断 / 移动端 / 文案候选，核心 0.23.0 / 插件 0.12.0）

| 项 | 结果 |
|---|---|
| 断言 | `act {op:"assert"}`：DOM 条件一次求值（text / absent / selector / count / url / urlRegex / title）+ `expression` + 计数上限；`timeout` 轮询；失败 `ASSERTION_FAILED`，`checks` 逐条带 expected / actual；CLI 下非零退出 |
| 诊断 | 核心在 `#init` 开 `Log` 域与 `Network` 域，收浏览器级日志、失败/进行中请求；计数 `consoleErrors` / `pageErrors` / `cspViolations` / `networkFailures` 只增不减，`devtools clear` 归零；`ipsenav_devtools` 提供 summary / console / logs / network / clear |
| 移动端 | `viewport.set` 收 `device`（4 个预设：视口 + DPR + touch）/ `mobile` / `touch` / `maxTouchPoints` / `userAgent`；`reset` 在无头下回基础视口而不是窗口原始尺寸 |
| 文案定位 | `matches` 改为去重后的不同目标数；多目标回 `candidates`（`tag` / `role` / `text` / `path` / `box`，`path` 可直接当 `selector`）；`click` / `locate` 都带 |
| 脚本 | `SCRIPT_OPS` 增加 `assert` / `devtools`；空 assert 保存时被拦下；`.ipsenav` 脚本因此能自带成功判据 |
| 打字 | `key.text` / `fill` 的 `text` 是已经解码的明文，本层**不再解析反斜杠**（`C:\temp` 就是反斜杠加 `temp`，二次转义会把路径/正则/代码改坏）；真换行按一次完整回车（单行输入框提交、textarea 换行、contenteditable 换段），一次 `fill` 就能"填完按回车"。Skill 里明确写了"不要在这里再写转义"与字面对照 |
| 测试 | 新增 `test/diagnostics.test.js`（6 项）、`test/typing.test.js`（5 项）与脚本校验 1 项；`test/dsh-plugin.test.js` 工具数 12 → 13；全量 **216 项**（见 [mvp.md](mvp.md)） |

## 20. 实施记录（2026-12-16：DSH 0.3 兼容 + 搜索修复，插件 0.13.0 未发布）

| 项 | 结果 |
|---|---|
| DSH 兼容 | `engines.dsh` 从 `>=0.2.2-rc.5 <0.3.0` 改为 `^0.3.0-rc.3`。旧范围按含预发布语义会接受 0.3.0-rc.3，但会拒绝 0.3.0 正式版；新范围接受 0.3.0 预发布与 0.3.x、不包含 0.4。只在 0.3.0-rc.3 上做了实际加载验证，正式版尚未发布 |
| DSH 实测 | 0.3.0-rc.3 下 Host Tool.listTools 有全部 13 个 `ipsenav_*`，随包 skill 能加载，Client `plugins.row.config` 槽位 active，五个设置字段仍是 volatile；`plugin_manager` 触发真实重建后工具可调用 |
| 引擎 | `search.js` 只保留 bing / chinaso / brave / duckduckgo / ecosia / google；`auto` 按这个顺序回退，显式 `engine` 只试指定的一个 |
| URL 与读取 | URL 用 `URLSearchParams` 构造；Bing 只带 `q`、不带 `count`，空格为 `+`。页面表达式用 `textContent`，导航后每 200ms 轮询一次、最多 3 秒；不再用可能命中旧 DOM 的 `waitFor` |
| 回退 | 失败引擎冷却 10 分钟，上次成功的引擎下次排第一；全部失败时抛 `SEARCH_UNAVAILABLE`，`attempts` 中逐项给出引擎、结果数或错误与耗时 |
| 脚本 | 模板新增 `{{param:plus}}`，把空格编码成 `+`；直接拼 Bing URL 用 `plus`。`enc` 仍做标准 URL 编码（空格 `%20`） |
| 真实调用 | 原截图里的中文壁纸查询经 `auto → bing` 返回 9 条相关结果，后续查询约 0.8 秒；显式 `chinaso` 返回 3 条结果。本次网络里 brave / duckduckgo 超时、google 连接被重置、ecosia 重定向到 Bing 首页；brave / ecosia 的解析器未取得真实结果页，未做端到端验证 |
| 测试 | 新增 `test/search.test.js` 9 项与脚本 `plus` 断言；全量 **225 项**（首轮 212 通过 / 8 项浏览器启动超时、录屏帧数与 OCR 可用性失败 / 5 跳过），无搜索相关失败。失败文件串行重跑后原失败用例都通过，`test/recovery.test.js` 单跑 9/9 通过 |

## 21. 实施记录（2026-12-17：自动恢复后的搜索重试）

| 项 | 结果 |
|---|---|
| 现象 | `ipsenav_search` 显式 `engine:"bing"` 返回 `SEARCH_UNAVAILABLE`，括号内只有“打不开：导航失败”。同一秒 `session.recovered.lastAt` 已更新，恢复原因 `cdp-closed` |
| 根因 | 浏览器在步骤执行前断开并已恢复，`Session.act` 返回 `executed:0`、`steps:[]`、顶层 `SESSION_LOST + recovered:true`；search.js 只读 steps[]，把顶层错误丢成“导航失败”，也没有按“步骤未执行”重试 |
| 修复 | `act-result.js` 识别“步骤前恢复”；search 在导航或求值中断后整段重发一次（重新导航），webfetch 导航重发一次；成功结果与 attempts 带 `recovered:true`；连续中断则停止并出示 core 原因；不再把恢复计为引擎失败 |
| 边界 | 浏览器为何断开仍未知（core 只记 `cdp-closed`，无新的应用错误事件/转储）。修复的是误报与只读搜索的可恢复性，不是阻止浏览器崩溃；一般 `ipsenav_act` 仍不重放 |
| 实测 | 重载插件后只杀 work profile Chrome 主进程：search 自动恢复并返回 5 条结果（`recovered:true`、attempts[0].recovered:true）；webfetch 返回 example.com 的标题（`recovered:true`）；`ipsenav_state` 显示恢复计数增加。聚焦单测 15/15；全量首轮 231 项中 222 过 / 4 失败 / 5 跳过，失败文件串行重跑 39/39 通过 |
| 测评口径 | “没有 dsh.bundle”说的是根目录的 `ipsenav-browser-core`（核心 CLI，本来不是 DSH 插件）。可安装的插件在 `plugins/dsh-plugin-ipsenav-browser/package.json`，声明 `dsh.bundle.patch: ./cordis.patch.yml`，当前 profile 也以 bundle 行启用 |
