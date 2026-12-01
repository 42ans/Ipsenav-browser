# 09 · 开发者脚本与扩展

> 本文档回答：AI 怎么在页面里跑脚本、怎么下载/加载扩展、边界与安全是什么。
> 入口：`session.eval` / `session.addInitScript` / `session.installExtension`；CLI `ipsenav eval` 与 `ipsenav ext`。

## 1. 开发者脚本

| 能力 | API | 说明 |
|---|---|---|
| 主世界求值 | `eval(expression, { world: "main" })` | 默认；等价于页面自己的 JS 世界 |
| 隔离世界求值 | `eval(expression, { world: "isolated" })` | 用 `Page.createIsolatedWorld`（worldName `ipsenav`）；页面 JS 看不到这些全局变量，适合放 AI 的辅助函数 |
| 指定 frame | `eval(expression, { frameId })` | `frame.list` 拿 frameId；不传则用 `frame.select` 选的默认 frame |
| 预注入脚本 | `script.add({ source, worldName?, runImmediately? })` | `Page.addScriptToEvaluateOnNewDocument`：之后每个新文档（含导航/新 frame）先执行 |
| 移除 / 列表 | `script.remove({ identifier })` / `script.list()` | 只影响后续文档 |
| 协议/CLI | RPC `eval`、`script.add`、`script.remove`、`script.list`；CLI `ipsenav eval --url … --expr … --world isolated` | |

限制与责任：

- 这是**任意代码执行**，与页面同权；只在一次性的隔离 profile 里跑。
- 单脚本上限 256KB；求值可带 `timeoutMs`（超时报 `TIMEOUT`）。
- `script.add` 对当前文档不生效（除非 `runImmediately: true`），要等下一次导航。
- 预注入脚本无法指定 frame（Chrome 的 `Page.addScriptToEvaluateOnNewDocument` 不接受 frameId），但会作用到所有 frame。

## 2. 扩展来源与准备

`src/extensions.js` 支持四种来源，统一变成"含 manifest.json 的目录"：

| 来源 | 写法 | 行为 |
|---|---|---|
| 目录 | `./my-extension` | 直接加载，不复制 |
| `.zip` | `./ext.zip` | 解包到缓存 |
| `.crx` | `./ext.crx` | 剥 CRX 头（v2/v3）→ 解包到缓存 |
| Web Store ID | 32 位 `[a-p]{32}` | 从官方更新端点下载 CRX → 解包到缓存 |

缓存位置：`<state>/extensions/`（`<state>` 默认是包根 `.ipsenav`）。

```bash
node src/cli.js ext install gbmdgpbipfallnflgajpaliibnhdgobh   # 下载/解包/缓存
node src/cli.js ext list
node src/cli.js ext remove <id>
node src/cli.js eval --url https://example.com --expr 'document.title' --extension ./my-extension
```

JSON-RPC：

```json
{"method":"session.open","params":{"extensions":["./my-extension"],"extensionRuntime":true}}
{"method":"extensions.list","params":{"sessionId":"sess_1_x"}}
{"method":"extensions.install","params":{"sessionId":"sess_1_x","spec":"<id|path|url>"}}
{"method":"extensions.remove","params":{"sessionId":"sess_1_x","id":"<id>"}}
```

## 3. 加载模式：启动时 vs 运行时

| 模式 | 启动参数 | 能力 | 代价 |
|---|---|---|---|
| 启动时（默认） | `--load-extension=<dir1>,<dir2>` | 扩展在页面加载前就位；content script 立即生效 | 必须在新会话启动时指定；与"默认禁用扩展"不同，本会话会打开扩展系统 |
| 运行时 | `--enable-unsafe-extension-debugging` + `Extensions.loadUnpacked` | 会话中途安装/卸载；已打开页面需要 reload | 需要 `extensionRuntime: true`；同样打开扩展系统；依赖 CDP `Extensions` 域（实验性） |

实测（pinned Chrome for Testing 157.0.8103.38，headless 与隔离桌面都验证过）：

- `--load-extension` **仍然可用**（Chrome 142 的移除不影响 CfT，与我们此前的判断一致）；
- `Extensions.loadUnpacked` 在 **WebSocket 传输**上也能用（协议注释说需要管道，但 157 实测不需要），返回扩展 id；
- `chrome://extensions` 页里的 `chrome.developerPrivate.getExtensionsInfo` 能列出 `id/name/version/path/state/location`，我们用它来补全启动时加载的扩展列表；
- 运行时卸载 `Extensions.uninstall` 生效；卸载后清单为空。

## 4. 扩展清单与状态

`session.listExtensions()` 返回：

```json
[{"id":"…","name":"Ipsenav Hello","version":"1.0.0","state":"ENABLED",
  "location":"UNPACKED","path":"C:\\…\\fixtures\\extension-hello","source":"dir","spec":"…"}]
```

`source` 取 `dir / zip / crx / webstore / url / runtime`；`state` 来自 Chrome（`ENABLED` 等）。

## 5. 安全与边界

- **默认装进一次性的隔离 profile**，不碰用户自己的 Chrome；会话结束即丢。
- **默认不装任何扩展**：必须显式给出 ID/路径；扩展是任意代码，能读页面、发网络请求、改 DOM。
- **官方源优先**：只有 32 位 Web Store ID 走 Google 官方更新端点；任意 URL 必须 `allowUntrustedExtensions: true`（CLI `--allow-untrusted`）。
- **不做签名校验**：CRX 头只剥不验；来源可信由调用方负责。把 `.crx` 当 ZIP 加载，Chrome 以 unpacked 方式运行。
- **扩展存储默认不跨会话**：一次性 profile 关闭即删，`chrome.storage` 会重置；v0.12 起用 `--profile <name>` 时扩展写入的数据随该 profile 保留。**扩展本身仍需每次 `--extension` 加载**（实测：同一 profile 不带 flag 重启，content script 标记不出现；带 flag 才出现），别把"profile 持久"理解成"扩展自启"。
- **Web Store 下载依赖网络**：本机到 `clients2.google.com` 连接超时（实测 curl/fetch 都失败），因此该路径在本机未做联网验证；本地 `.crx/.zip/目录` 已完整验证。在能访问该端点的环境可直接使用；若要穿代理，系统 curl 会读取 `HTTPS_PROXY/NO_PROXY`。
- **运行时模式会打开扩展系统**：组件扩展的 service worker 也会出现（与默认 `--disable-extensions` 的会话不同）。页面侧通常看不到差异，但这是环境变化，已在 mvp 记录。
- 已打开页面在 install 后需要 reload 才能看到新的 content script（返回值带 `reloadRequired: true`）。

## 6. 与契约的关系

- 扩展/脚本都是**会话级**能力，不改变 `act`/`observe` 的原语语义；
- `state()` 增加 `scripts`（脚本元数据）与 `extensions`（准备好的扩展）；
- 错误沿用 `UNSUPPORTED`（例如未开 `extensionRuntime` 时安装）、`INVALID_ARGUMENT`（非法来源/CRX）、`CONTAINER_ERROR`（下载/浏览器不可用）。
