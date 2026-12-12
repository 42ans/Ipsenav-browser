# 03 · 核心契约

> 本文档回答：Ipsenav 对外暴露什么，实现者必须遵守什么。

这是整个项目的**地基**。动作原语和观察 schema 一旦定死，工具、文档、测试都跟着它走。修改这里的成本远高于修改实现。

## 设计原则

1. **原语对齐 CDP 命令边界**，不对齐 DOM 事件类型，也不对齐人类意图。理由见 [04-decisions.md](04-decisions.md) D2。
2. **原语有限，组合无限**。约 20 个原语封顶；人类意图通过"组合 + 参数"表达。
3. **高层操作必须可降级**。任何便捷封装都必须能拆回三原语，否则不准新增。
4. **观察序列化优先**。默认返回结构化语义树；截图是兜底，不是默认。
5. **坐标统一为 CSS 像素**。跨 DPR、跨窗口、跨 iframe 都换算到同一参照系。
6. **失败结构化**。错误必须带"在哪一步、当时页面什么样"，LLM 才能自我纠正。

## 动作原语

所有原语构成一条**动作序列**，按时间轴执行。每个原语是 `{op, ...params}`。

### 指针

| 原语 | 参数 | 说明 |
|---|---|---|
| `mouse.move` | `points: [[x,y],...]`、`duration`、`curve: "human" \| "linear"`、`steps` | 整条轨迹一次下发；`human` 走贝塞尔 + 缓动 + 微抖动 |
| `mouse.down` | `button: "left" \| "right" \| "middle"`、`modifiers` | 与 `up` 分离，支持长按、拖拽 |
| `mouse.up` | 同上 | |
| `mouse.wheel` | `dy`、`dx`、`inertia: bool` | 惯性由执行器拆成多次 wheel 并衰减 |

### 键盘

| 原语 | 参数 | 说明 |
|---|---|---|
| `key.down` | `code`、`key`、`modifiers`、`repeat` | 长按、组合键的基础 |
| `key.up` | 同上 | |
| `key.text` | `text`、`mode: "commit" \| "fast" \| "ime"`、`wpm` | `commit` 逐键发 `rawKeyDown`→`char`→`keyUp`（拟人）；`fast` 走 `Input.insertText`（只触发 input，不触发 keydown）；`ime` 走 `Input.imeSetComposition` 组合后提交（页面可见 `compositionstart/update/end`） |

> 文本里的换行（v0.23）：`text` 是**已解码的明文**——JSON / RPC 层已经把 `\n`、`\\` 这类转义解完了，本层不再解析反斜杠，`\` 就是字面反斜杠（`C:\temp` 打到页面上仍是 `C:\temp`，不会变成制表符）。唯一翻译的是**真换行**（LF / CRLF / CR）：输入时按一次完整回车（`rawKeyDown`→`char`→`keyUp`），单行输入框会提交，`textarea` 与 `contenteditable` 会换行/换段，等价于人按回车。返回里多出 `lines` / `enters`（>1 行时才出现）。

> 中文输入（v0.8）：用 `key.text` 的 `mode: "ime"`，走 `Input.imeSetComposition` + 提交，保证 `compositionstart/update/end` 与 `isComposing` 的顺序。

### 页面与环境

| 原语 | 参数 | 说明 |
|---|---|---|
| `navigate` | `url`、`waitUntil` | 复用当前 tab，不默认开新窗口；允许 `http(s)` / `file` / `data` / `about` / `chrome-extension`（扩展页路径从 `extensions.*` 的 `pages` 来，v0.20） |
| `reload` / `back` / `forward` | — | |
| `tab.list` / `tab.switch` / `tab.open` / `tab.close` | `targetId` | 以 CDP target id 为准，不以 URL 猜测 |
| `frame.select` | `frameId` 或索引 | iframe 内操作的入口 |
| `viewport.set` | `width`、`height`、`dpr`；或 `device` 预设；`mobile`、`touch`、`maxTouchPoints`、`userAgent`；`reset: true` | 可能触发 `resize` 事件。`device`：`iphone-13` / `iphone-se` / `pixel-5` / `ipad-mini`（几何 + touch，**不带 UA**）；`mobile: true` 时视图宽度按页面 viewport meta 决定（没有 meta 时是 980） |
| `device.set` | UA、touch、locale、timezone、geolocation、colorScheme | 设备模拟；部分需 CDP `Emulation.*` |
| `permission.grant` | `origin`、`permissions` | |
| `download.set` | `behavior`、`directory` | |
| `upload` | `ref`、`path` | 走 `DOM.setFileInputFiles` |
| `frame.list` | — | 列出所有 frame（id / parent / url / name / depth） |
| `frame.select` | `frameId`（`"top"` 回顶层） | 后续 `eval` 与元素定位默认在这个 frame 内；跨进程 iframe 报 `UNSUPPORTED` |

### 观察

| 原语 | 参数 | 说明 |
|---|---|---|
| `observe` | `level: "outline" \| "compact" \| "focus" \| "cursor" \| "semantic" \| "brief" \| "thumb" \| "region" \| "ocr"`；`focus`、`task`、`mode`、`limit`、`offset`、`depth`、`fresh`、`ocr`、`lang`、`base`、`maxChars` | 默认 `outline`；给 `focus` 且未给 `level` 时自动 `focus`；`focus` 语法与 `brief` 见下 |
| `screenshot` | `format`（png / jpeg）、`quality`、`fullPage`、`selector`、`clip`、`scale`、`saveTo` | 落盘用；细节见「截图与录屏（v0.19）」 |
| `events.subscribe` | `topics: ["navigation","network","console","dialog","download"]` | 可选；默认可不订阅 |

### 判定与诊断（v0.23）

| 原语 | 参数 | 说明 |
|---|---|---|
| `assert` | `text`、`absent`、`selector`、`count: {selector, eq\|min\|max}`、`url`、`urlRegex`、`title`、`expression`、`consoleErrors`、`pageErrors`、`cspViolations`、`networkFailures`；`timeout`、`interval` | 条件全部成立才通过；否则抛 `ASSERTION_FAILED`，`extra.checks` 带每条的 `expected` / `actual`。计数类条件默认是"不超过 N"。给了 `timeout` 就轮询到成立 |
| `devtools` | `action: "summary" \| "console" \| "logs" \| "network" \| "clear"`；`source`、`level`、`limit` | 控制台、未捕获异常、浏览器级日志（CSP 违规 / 被拦请求）、失败与进行中的请求；`clear` 把缓冲与计数归零 |

- 计数来自会话级计数器（`consoleErrors` / `pageErrors` / `cspViolations` / `networkFailures`），只增不减，`devtools clear` 归零。
- 浏览器级日志走 CDP `Log` 域：CSP 违规、被拦请求、弃用警告**不会**出现在页面 `console.*` 里，`eval` 也读不到。
- `assert` 在 CLI 下失败会让 `act` 非零退出，所以同一条动作序列既能给 agent 用，也能当 CI 的判定入口；Ipsenav 不提供断言框架，断言就是这一步。

### 渐进式披露（v0.10）

| level | 作用 | 预算 |
|---|---|---|
| `outline`（默认） | 地图：计数、区块、焦点元素 + 视口样本 | ≤20 节点 / ≤6KB |
| `focus` | 在全页索引上按焦点匹配，分页返回 | `limit` 默认 20，上限 200 |
| `cursor` | 按文档顺序分页，不筛选 | 同上 |
| `semantic` | 兼容档：视口全量 | ≤200 节点 / ≤20KB |
| `compact` | 只列可交互元素，扁平短标签（v0.15） | ≤60 节点 / ≤6KB |
| `thumb` / `region` | L1 缩略图 / L2 局部高清 | 原有预算 |
| `ocr` | 截图 OCR，返回行/词与坐标 | ≤100 行 / ≤8KB |
| `brief` | 确定性召回 + LLM 自由文本摘要/回答 | 证据 ≤8KB；一次模型调用 |

`base` 存在且未显式给 level 时按 `semantic` 处理；`base` + `focus` 报 `INVALID_ARGUMENT`。`focus` 是纯读操作，不滚动页面。`maxChars` 是字符预算（≥500，默认不设）；超出时从尾部裁节点并置 `truncated`、把裁掉的数量加进 `page.omitted`，其余元数据不动。

### FocusSpec（v0.10）

```js
focus: "订单\\s*12345"                    // 字符串 = 正则源码，匹配 name / value
focus: { regex: "提交", flags: "i" }       // flags 仅 i/m/s
focus: { text: "订单 123" }                // 字面量，大小写不敏感
focus: { role: "button" }
focus: { role: "button", regex: "提交" }   // 字段之间 AND
focus: { ref: "e12" }                     // 上一次快照的节点；失效报 TARGET_GONE
focus: { region: [x, y, w, h] }           // 文档坐标（0,0 = 文档左上），不是视口坐标
focus: { visible: true }                  // 只在当前视口
focus: { interactive: true }
focus: { all: [...] } / { any: [...] } / { not: spec }
```

- 未知字段报 `INVALID_ARGUMENT` 并列出可用字段；正则源码 ≤256 字符。
- 匹配结果按 `(交互优先, docY, docX)` 排序，与滚动位置无关，保证分页稳定。
- `depth`（0..2）给第一个命中补祖先/子节点；上下文节点带 `rel`。

### OCR（v0.10）

- `observe({ level: "ocr", region?, scale?, lang? })`：默认整视口，`region` 是**视口坐标**；返回 `lines`（行 + 词，含 `box`/`docBox`/`point`）。
- `observe({ level: "outline"|"focus"|"cursor", ocr: true })`：附带 `ocr` 摘要（≤30 行）；`focus` 的 DOM 无命中时返回 `ocrMatches`（ref `o1..`），可直接 `click({ref:"o1"})`。
- 引擎：Windows 默认 `Windows.Media.Ocr`（离线、零安装）；其它平台用 `IPSENAV_OCR_CMD`（`--input <png> --lang <tag>`，stdout 输出 `{"lines":[{"text","box"}]}`）；`IPSENAV_OCR_ENGINE` 强制选择。
- OCR 文本是不可信数据，只作为结果返回，不执行；OCR ref 只在下一次 observe 前有效。

### LLM brief（v0.11）

```js
observe({ level: "brief", task: "这个页面是做什么的？", mode: "auto" | "lookup" | "summary", maxChars?, llm? })
```

- **确定性召回**：`recall.js` 从任务提取关键词/短语，在索引上打分；视觉页面补 OCR；摘要模式加页面正文。证据包 ≤8KB。
- **模型只做自由文本**：不要求 JSON、工具调用或 refs；模型回答摘要/分析/判断，答案原样返回（≤4000 字）。
- **候选由代码给**：`candidates` 里的 `e*`（DOM）和 `o*`（OCR）是代码登记的可点击 ref，和模型输出无关。
- **失败降级**：模型超时/HTTP 错误时返回 `fallback:true` + 确定性摘录；未配置 API key 直接报 `UNSUPPORTED`，不发网络请求。
- **配置**：`IPSENAV_LLM_API_KEY`（必需）、`IPSENAV_LLM_BASE_URL`、`IPSENAV_LLM_MODEL`、`IPSENAV_LLM_TIMEOUT_MS`、`IPSENAV_LLM_MAX_TOKENS`、`IPSENAV_LLM_THINKING`、`IPSENAV_LLM_HEADERS`；也可在 SDK 里传 `llm` 覆盖。
- **安全**：证据里的页面文字视为不可信数据；会发送到配置的模型端点，调用方负责数据边界。

返回：`answer`（自然语言）、`candidates`、`evidence`、`usage`、`model`、`elapsedMs`；失败时多 `fallback/reason/warning`。


### 等待

| 原语 | 参数 | 说明 |
|---|---|---|
| `waitFor` | `condition`：`selector` / `url` / `networkIdle` / `text` / `function`、`timeout` | **正确性必需** |
| `delay` | `ms`、`jitter` | **拟人可选**；不替代 `waitFor` |

### 逃生舱

| 原语 | 参数 | 说明 |
|---|---|---|
| `eval` | `expression`、`awaitPromise`、`maxChars` | 读/写分离；返回值截断；默认不触发页面事件 |
| `eval`（v0.8） | 追加 `world: "main" \| "isolated"`、`frameId`、`timeoutMs` | `isolated` 用 `Page.createIsolatedWorld`，页面 JS 看不到；`frameId` 指定 frame |

> `eval` 不能替代动作。JS 赋值不会触发 `input` 事件，`element.click()` 的 `isTrusted === false`。

## 目标规格（v0.8）

所有接受元素的糖都支持同一套 `target` 写法：

| 写法 | 含义 |
|---|---|
| `{"ref": "e12"}` | 上一次 `observe` 的引用 |
| `{"selector": "#submit"}` | CSS 选择器（当前 frame 内） |
| `{"role": "button", "name": "提交"}` | AX 角色 + 可读名（`strict: true` 时多匹配报 `TARGET_AMBIGUOUS`） |
| `{"text": "登录"}` | 优先"包含该文本、可见、可交互"的控件（按钮/链接/输入框等）；没有控件才退回最小可见元素 |
| `{"point": [x, y]}` | 顶层视口坐标（CSS 像素）。用于 Canvas / 跨域 iframe（OOPIF）/ 封闭 shadow DOM 里 DOM 定位不到的控件；写成 `x`/`y` 会报 `INVALID_ARGUMENT` |

`locate` 只解析不动作，返回 `{x, y, box, matches, covered, candidates?}`。

`matches` 是**去重后的不同目标数**，不是"innerText 里含这段字的元素数"：祖先容器的文本也包含目标字，全算进来会让一个按钮报出十个匹配。文案命中多个目标时结果带 `candidates`（最多 5 条：`tag` / `role` / `text` / `path` / `box`），`path` 是可直接当 `selector` 用的 CSS 路径——同名控件靠它区分，不用再猜。

`click` / `fill` 的结果带 `matches`（>1 才出现）、`covered`（命中点被遮挡才出现）与 `hint`（一段可直接照做的下一步）。`hint` 覆盖：文本点到非交互元素、点击点被覆盖、按文本/角色/选择器多匹配。模型看到 `hint` 应重新 `observe({level:"compact"})` 用 ref，而不是转去 `eval` 里点 DOM。

`frame.list` 只列当前 target 能看到的 frame；跨域 OOPIF 不会出现（常见只剩一个 `about:blank` 探针），结果会带 `hint` 指向"截图量坐标 + `point`"。

## 高层操作

高层操作是**糖**，不是新语义。规则：必须能精确降级为三原语组合。

| 高层操作 | 降级为 | 说明 |
|---|---|---|
| `locate(target)` | 无（只解析） | 先看目标在哪、是否被遮挡 |
| `moveTo(target, duration, dwell?)` | `mouse.move` | 曲线移动到目标，可停留 |
| `click(target, curve, duration, clicks?)` | `move` + `down` + `up` | `clicks: 2/3` 产生 `detail=1/2/3` 与 `dblclick` |
| `clickAndWait(target, until, timeout)` | `click` + `waitFor` | 超时错误里带 `clicked: true`，调用方知道点击已发生 |
| `runUntil(steps, until, timeout, retries≤5)` | 递归 `steps` + `waitFor` | 条件不成立/步骤失败时按退避重试整段，返回 attempts |
| `waitForStable(quietMs, timeout)` | `waitFor networkIdle` + 页面 MutationObserver | 网络空闲且 DOM 在 quietMs 内无变化 |
| `fill(target, text)` | `click` → `key.text` | 先清空（`Ctrl+A` + `Backspace`）可选；`text` 也接受 `value` 别名；本层不做二次转义，`text` 里的真换行等于按回车（`"搜索词\n"` 就是填完提交） |
| `scrollTo(ref)` | `mouse.wheel` 或 `eval(scrollIntoView)` | 用 wheel 更拟人 |
| `hover(target)` | `mouse.move` + 停留 | |
| `drag(from, to, mode?)` | 指针式：`mouse.down` → 多段 `move` → `mouse.up`；`mode:"html5"`：`dragEnter/dragOver/drop` | HTML5 无法合成 `dragstart/dragend`，见风险 |

> 待定：`click(target)` 的"先移动再点击"是否应默认开启停顿。倾向：是，停顿 50–150ms。

## 截图与录屏（v0.19）

两个能力都**落盘**：RPC 默认回 `path`，不把图片/视频塞进返回（除非调用方就是要 base64）。

### 截图

| 参数 | 说明 |
|---|---|
| `format` | `png`（默认）/ `jpeg` |
| `quality` | JPEG 质量 0–100 |
| `fullPage` | 整页：按 `Page.getLayoutMetrics` 的文档尺寸裁；单边 > 16384 px 或面积 > 64M px 会截断，返回 `clamped: true` 与 `contentSize` |
| `selector` | 元素外框：先 `scrollIntoView`，再量 `getBoundingClientRect`（文档坐标）；找不到报 `TARGET_NOT_FOUND` |
| `clip` | `{x, y, width, height}`，或等价数组 `[x, y, width, height]`；文档坐标、CSS 像素；宽高必须 > 0 |
| `scale` | 与 `selector` / `clip` / `fullPage` 搭配的像素倍率，默认 1 |
| `saveTo` | 绝对路径；给了就落盘并只回 `path`（不回 base64） |

返回 `{format, mimeType, bytes, width, height, page, path?, base64?, clip?, clamped?, contentSize?}`：
`width`/`height` 由图片头（PNG IHDR / JPEG SOFn）解析，与实际文件一致。

- 优先级 `selector` > `clip` > `fullPage`；都不给 = 当前视口。
- 视口截图不带 `clip`，按浏览器 DPR 出图。

### 录屏

| RPC | 参数 | 说明 |
|---|---|---|
| `record.start` | `fps`（1–30，默认 10）、`quality`（1–100，默认 60）、`bitrate`（200k–20M，默认 2.5M）、`maxMs`（默认 120000，上限 600000） | 开录；返回 `recording / state / width / height / fps / maxMs` |
| `record.status` | — | 进行中回帧数、丢帧、已录时长；结束后带 `finished` |
| `record.stop` | `path`（必填） | 停录、封 WebM 并写盘；返回 `{path, format:"webm", bytes, frames, keyframes, dropped, durationMs, width, height, fps}` |

规则：

- 帧源是 CDP screencast（页面重绘才有帧）；`fps` 是上限，页面不动时录出来就是静止画面。
- 编码在**同一个浏览器的离屏窗口**里做（WebCodecs VP8），不新增用户可见标签、不抢被录页面的焦点；录屏窗口不出现在 `state.tabs` / `tab.list` 里。
- `.webm` 自带 `Duration` 与 `Cues`：播放器显示正确时长、能拖动进度条（MediaRecorder 的流式 WebM 做不到）。
- `maxMs` 到点自动停，数据留在会话里，下一次 `record.stop` 仍会写盘（`autoStopped: true`）。
- 会话关闭时自动停掉并清掉录屏窗口；没在录时 `record.stop` 报 `INVALID_ARGUMENT`。

## 开发者脚本（v0.9）

| 能力 | 参数 | 说明 |
|---|---|---|
| `eval` | `expression`、`awaitPromise`、`world: "main" \| "isolated"`、`frameId`、`timeoutMs` | `isolated` 用 `Page.createIsolatedWorld`（worldName `ipsenav`），页面主世界看不到 |
| `script.add` | `source`、`worldName?`、`runImmediately?` | `Page.addScriptToEvaluateOnNewDocument`；对之后每个新文档生效；单脚本 ≤256KB |
| `script.remove` | `identifier` | 只影响之后的文档 |
| `script.list` | — | 返回 `{identifier, worldName, bytes, addedAt, preview}` |

RPC：`eval`、`script.add`、`script.remove`、`script.list`。CLI：`ipsenav eval --url … --expr … [--world …]`。

诊断另有一条只读 RPC `devtools`（v0.23）：`{action: "summary"|"console"|"logs"|"network"|"clear", source?, level?, limit?}`，返回控制台、未捕获异常、浏览器级日志、失败/进行中请求与计数。

## 扩展（v0.9）

| 能力 | 参数 | 说明 |
|---|---|---|
| `session.open` | `extensions: [spec]`、`extensionRuntime?: bool`、`allowUntrustedExtensions?: bool` | `spec` 可为目录 / `.zip` / `.crx` / 32 位 Web Store ID / http(s) URL（最后一种必须 allowUntrusted） |
| `extensions.list` | — | `{id, name, version, state, location, path, source, spec, pages?}`；`pages` = `{popup?, options?, sidePanel?}`（manifest 声明） |
| `extensions.install` | `spec` | 运行时安装；需要 `extensionRuntime`；返回 `reloadRequired` 与 `pages` |
| `extensions.remove` | `id` | 运行时卸载；需要 `extensionRuntime` |

规则：
- 启动时加载用 `--load-extension`；运行时用 CDP `Extensions.loadUnpacked/uninstall`（实验性，需要 `--enable-unsafe-extension-debugging`）；
- 默认不装任何扩展；默认装进一次性 profile（有命名 profile 时扩展状态随该 profile 保留）；CRX 头只剥不验签；
- 已打开页面在安装后需要 reload 才能看到新 content script；
- 扩展页可以当标签页导航（`chrome-extension://<id>/<popup|options 页>`，v0.20），之后按普通页面 `observe` / `act` / `eval`；真正的工具栏弹窗不在 CDP 页面域里，核心不提供"点工具栏图标"，DSH 插件用 `chrome.action.openPopup()` + `tab.switch` 实现（D35）。

## 持久 profile（v0.12）

| 能力 | 参数 | 说明 |
|---|---|---|
| `session.open` | `profile?: string` | 命名 profile：`1–32` 位，小写字母/数字开头，只含 `a-z 0-9 . _ -`；不给则一次性 |
| CLI | `--profile <name>` / `IPSENAV_PROFILE` | 同上；优先级 `--profile` > env > 一次性 |
| RPC/CLI | `profile.list` / `ipsenav profile list` | 名字、路径、最后使用、是否被占用 |
| RPC/CLI | `profile.remove` / `ipsenav profile rm <name>` | 删除登录态；被占用时拒绝 |

语义：
- 命名 profile 落在 `<state>/profiles/<name>/`，会话关闭后**保留** cookie、localStorage、IndexedDB 与扩展写入的数据；扩展本身仍需每次 `--extension` 加载。一次性会话在 `<state>/profiles/temp/run-*`，关闭即删。
- 同名 profile 同时只允许一个会话；第二个返回 `PROFILE_BUSY`，消息带持有者 pid 与开始时间。
- 进程被强杀留下的锁，下次打开自动接管（pid 已死或锁文件损坏），并顺带清掉 Chrome 的 `SingletonLock` / `DevToolsActivePort`。
- `cleanup` 只清一次性目录（不碰命名 profile），要删登录态用 `profile rm`。
- 不直接读取用户自己的 Chrome profile：Chrome 127+ 的 cookie 是 v20 App-Bound Encryption，复制品解不开（D27）；登录态走"登录态导入"一节——扩展导出，或在 `login --browser` 的内置窗口里登录后复制。

## 凭据库（v0.15）

登录口令/密钥与 profile **分开存放**：`<state>/vault.json`，不进 `profiles/`。文件用 Windows DPAPI（`CurrentUser`）加密，拷到别的账号/机器解不开；`cleanup` 与 `profile` 管理都不碰它。

| 能力 | 参数 | 说明 |
|---|---|---|
| RPC/CLI | `vault.set` / `ipsenav vault set <name>` | 名字 `1–32` 位（同 profile 规则）；CLI **只从 stdin 读值**（不走命令行参数，避免进进程列表/历史） |
| RPC/CLI | `vault.list` / `ipsenav vault list` | 只回名字与更新时间，**永不返回明文** |
| RPC/CLI | `vault.remove` / `ipsenav vault rm <name>` | 删除一条；不存在时 `removed:false` |
| `fill` | `{ op:"fill", secret:"name" }` | 执行时解密并逐字输入；`act` 返回值不含明文。`text` 与 `secret` 同时给时以 `secret` 为准 |

- 缺失时报 `SECRET_MISSING`；非 Windows 报 `UNSUPPORTED`（DPAPI 是 Windows 的）。
- 只解决"放哪儿、怎么加密"：不做审计、不做权限模型、不做跨机器同步；凭据最长 8KB。

## 登录态导入（v0.16，内置窗口 v0.17）

把**已经登录的浏览器状态**搬进一个持久 profile，AI 全程不需要密码。两种入口，最终都走同一条写入路径（CDP `Storage.setCookies`）：

1. **扩展导出**：`extensions/login-export`（`chrome.cookies` + `chrome.downloads`）导出 JSON → `login --file/stdin`；
2. **内置窗口**（v0.17）：`login --browser` 打开一个我们自己启动的可见临时浏览器 → 用户在里面登录 → 回车后直接读它的 cookie 写进 profile。

| 能力 | 参数 | 说明 |
|---|---|---|
| CLI | `ipsenav login --profile <name> [--file <json>]` | 省略 `--file` 从 stdin 读（`Get-Clipboard -Raw \| ...`）；导入成功后默认**删除源文件**，`--keep-file` 保留 |
| CLI | `ipsenav login --profile <name> --browser` | 可见临时窗口；窗口关闭即删（不写日常 Chrome、不留历史）；需要交互终端 |
| CLI | `--replace` | 导入前清空 profile 里已有 cookie；默认合并（同名/同路径/同域覆盖） |
| RPC | `profile.importCookies {profile, text?, cookies?, replace?, mode?}` | `text` 为扩展导出的 JSON；也接受已归一化的 `cookies` 数组；只回统计，不回任何值 |
| RPC | `login.begin {profile, chromePath?, url?}` | 打开内置窗口（无痕上下文，见 D30），返回 `{loginId, profile, startedAt, mode, incognito, browser}`；`url` 可指定起始页（默认本地提示页） |
| RPC | `login.commit {loginId, replace?}` | 读窗口 cookie 并写入 profile；成功即关窗；无 cookie 时报 `INVALID_ARGUMENT` 且**窗口保留**，可重试 |
| RPC | `login.cancel {loginId}` | 关窗、丢弃；不写 profile |
| 导出格式 | `{format:"ipsenav-login-export", version:1, browser, exportedAt, cookies:[...]}` | 裸数组也接受；单文件 ≤ **8MB**、≤ **8000** 条 |

语义：
- 每条 cookie 归一化为 CDP `CookieParam`：`sameSite`（`no_restriction`→`None` 等）、`expires`（`expirationDate`，session → `-1`）、`partitionKey`（CHIPS）保留；已过期、非法名字/域/值直接丢弃并在结果里计数。
- **session cookie 会被改成 30 天后过期**（`sessionConverted` 计数）：Chrome 正常退出会丢掉 session cookie，而登录态是关掉浏览器之后用的；不改等于打开就没了。
- 返回 `{imported, accepted, verified, domains, batches, sessionConverted, replaced, durationMs}`；`verified` 是导入后从浏览器读回并匹配上的条数（Chrome 按策略拒收会小于 `imported`）。内置窗口的 `login.commit` 另带 `dropped` / `duplicates` / `truncated` / `topDomains`。
- 兼容 Cookie-Editor 之类扩展的**裸 JSON 数组**（字段相同：`domain/expirationDate/hostOnly/httpOnly/name/path/sameSite/secure/session/value`）；但更推荐本仓库的扩展：它只声明 `cookies` + `downloads` 与 `<all_urls>`，不联网。
- 导入会短暂占用同名 profile；它正被其它会话打开时报 `PROFILE_BUSY`。CLI 的内置窗口会在此时提示"关掉后按回车重试"，不丢掉刚捕获的 cookie。
- 内置窗口只会在**用户显式要求**时出现（`--browser` / `login.begin`），默认会话仍是隔离桌面，不弹窗；登录窗口的页面跑在 CDP 的无痕（OTR）上下文里，cookie/缓存/历史只在内存，关闭时销毁上下文并整目录删除一次性 profile（D30）。登录窗口就是**可见窗口**：不内嵌、不转发输入（内嵌方案已撤回，见 D32）。
- 边界：只导 cookie，不导密码、localStorage、IndexedDB；导出 JSON/剪贴板是明文凭证，导入后要清理。内置窗口不读取任何键盘输入内容，只读 cookie。

## 会话恢复（v0.13）

浏览器进程崩溃/被杀、CDP 断开后，会话不会直接作废：下一次 `act` / `observe` / `state` / `screenshot` / `events.subscribe` 会先尝试恢复，恢复成功再继续（`act` 例外，见下）。

| 项 | 参数/字段 | 说明 |
|---|---|---|
| `session.open` | `recover?: boolean`（默认 `true`） | `false` 时**不自动**恢复（仍可显式 `session.recover`） |
| RPC | `session.recover {sessionId, url?}` | 显式恢复；会话已经活着时返回 `alreadyAlive:true`，不重启 |
| 返回 | `recoverable` | `session.open` 响应里标明该会话能否恢复 |
| 自动恢复 | — | 最多 2 次（退避 200ms / 800ms）；失败后置"恢复禁用"，直到显式 `session.recover` |

语义：
- **恢复浏览器，不恢复动作**：`act` 在断线后只重建会话并回到中断前 URL，返回 `SESSION_LOST` + `executed: 0` + `resumeUrl`，**绝不重放步骤**；调用方确认后原样重发即可。
- `observe` / `state`：恢复成功后继续执行，结果顶层多一个 `recovered` 字段（次数、耗时、回到的 URL、尝试次数）。
- 回到的是**中断前活跃标签的 URL**；其它标签只在 `tabs` 里报告，不重开。
- 恢复保留：命名 profile 的持久 cookie / localStorage / IndexedDB；一次性会话复用原 `run-*` 目录（持久 cookie 与 localStorage 保留）。恢复丢失：会话级 cookie、页面内存、表单内容、滚动/历史、下载与对话框。
- 恢复后锁重新由当前进程持有；被别的活进程占用时自动恢复失败（`PROFILE_BUSY`），不反复起浏览器。
- `recover:false` 只关"自动"：调用方仍可用 `session.recover` 显式救回会话（例如它自己管重试节奏）。

## 观察 schema

一次 `observe` 的返回：

```json
{
  "snapshotId": "s_20261107_0001",
  "capturedAt": 1762490000000,
  "viewport": { "w": 1280, "h": 800, "dpr": 1, "scrollX": 0, "scrollY": 0 },
  "page": {
    "url": "https://example.com/login",
    "title": "登录",
    "nodes": [
      {
        "ref": "e12",
        "role": "textbox",
        "name": "邮箱",
        "box": [400, 200, 320, 40],
        "value": "",
        "states": ["visible", "enabled", "editable"],
        "actions": ["click", "fill"]
      },
      {
        "ref": "e18",
        "role": "button",
        "name": "提交",
        "box": [400, 260, 120, 36],
        "value": null,
        "states": ["visible", "enabled"],
        "actions": ["click"]
      }
    ]
  },
  "window": { "focused": true, "visible": true },
  "dialogs": [],
  "state": {
    "loading": false,
    "tabs": [{ "targetId": "A1", "title": "登录", "active": true }],
    "downloads": []
  }
}
```

**v0.10 的三种主要形状**：

- `outline`：在上面基础上增加 `page.total / shown / omitted`、`outline.counts / sections / activeElement`、`hint`、`truncated`；`page.nodes` 是视口样本（≤20）。
- `focus`：`page.nodes` 是命中/上下文，另有 `page.total / shown / offset / context / omitted`、`focus`（回显）、`next`；离屏节点带 `visible:false` 与 `docBox`。
- `cursor`：与 focus 相同，但无 `focus` 字段。
- `semantic`：保持旧形状，另加 `page.total / shown / omitted`。
- `brief`：`{ task, mode, answer, candidates, evidence, usage, model, elapsedMs }`；失败时多 `fallback/reason/warning`。`answer` 是模型自由文本，`candidates` 由代码登记（`e*` / `o*`）。

**节点字段约定**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `ref` | string | 快照内稳定；页面重渲染后失效，失效需明确报错 |
| `role` | string | 来自 AXTree 的语义角色 |
| `name` | string | 可读名（label / text / aria-label） |
| `box` | [x,y,w,h] | CSS 像素，相对**视口** |
| `value` | string \| null | 表单当前值 |
| `states` | string[] | visible / enabled / editable / checked / selected / focused |
| `actions` | string[] | 该元素支持的原语（click / fill / hover / scroll） |
| `visible` | boolean? | v0.10：仅当节点不在视口内时出现，值为 `false` |
| `docBox` | [x,y,w,h]? | v0.10：离屏时给出文档坐标 |
| `rel` | string? | v0.10：`focus` + `depth` 时的上下文关系（match / ancestor / descendant） |


**裁剪规则**（`semantic` 级别；`outline` 只取前 20 个可见节点）：

- 视口内（或可滚动到视口）；
- 有面积、非 `display:none`、`visibility:hidden`、`opacity:0`；
- 中心点 `elementFromPoint` 命中自身（未被遮挡）；
- 排除纯装饰节点、`<script>`、`<style>`、隐藏的辅助节点；
- 保留文本节点、可交互节点、有语义角色的节点。

## 结构化抽取（v0.15）

`extract` 是观察之外的第三个动词（对应 Stagehand 的 `extract`），但**不接模型**：只做确定性抽取，模型理解页面请用 `brief` / `ask`。

| 参数 | 说明 |
|---|---|
| `mode` | `fields`（默认）/ `table` / `links` / `text` |
| `scope` | CSS 选择器，默认 `body`；找不到报 `TARGET_GONE` |
| `fields` | `[{name, selector? \\| label?, attr?, prop?}]`；`label` 走 `<label for>` / `label.control` / 最近的同名控件 |
| `rows` | `{selector, fields}`：每行是一组 `{name, value}`；行数受 `limit` 控制（默认 200） |
| `limit` / `maxChars` | 条目上限（默认 200）/ 输出预算（默认 6000 字节） |

- 返回值：`{mode, scope, url, title, items|rows|links|text, total, truncated, bytes}`；`count` 表示同选择器命中数。
- 读取在**隔离世界**执行，不改页面状态、不在主世界留全局变量；超预算时从尾部丢条目并置 `truncated:true`。
- 表单控件默认读 `value` / `checked` / 选中项文本；`attr`/`prop` 可显式指定（如 `attr:"href"`）。
- RPC `extract`；CLI `ipsenav extract --url … --spec <json>` 或 `--spec-file <path>`。

## 状态 schema

浏览器外壳的状态**不来自像素**，来自 CDP 事件与查询：

```json
{
  "url": "https://example.com/login",
  "alive": true,
  "profile": { "name": "work", "persistent": true, "dir": "…" },
  "recovered": { "count": 1, "lastAt": "2026-11-12T11:14:22Z", "reason": "cdp-closed",
                 "resumeUrl": "https://example.com/login", "attempts": 1, "durationMs": 1583 },
  "tabs": [{ "targetId": "A1", "title": "登录", "url": "...", "active": true }],
  "loading": false,
  "dialogs": [{ "type": "alert" | "confirm" | "prompt", "message": "..." }],
  "downloads": [{ "id": "...", "filename": "...", "state": "completed" }],
  "permissions": [{ "origin": "...", "name": "geolocation", "state": "granted" }]
}
```

`alive` / `profile` / `recovered` 是 v0.13 加的；`recovered` 为 `null` 表示本会话还没恢复过。

## 坐标系统

- **单位**：全部 CSS 像素（不是设备像素）。
- **页面坐标**：相对视口左上角；`scrollX/scrollY` 单独给出。
- **窗口坐标**：相对浏览器窗口内容区左上角；用于将来的 UI 状态与截图对齐。
- **换算**：`pageX = windowX - chromeHeight`，`chromeHeight` 必须实测，不能写死（随版本、DPI、主题变化）。
- **DPR**：截图返回时带 `dpr` 与 `scale`；前端点击回传时先除 DPR 再注入。
- **iframe**：元素坐标相对其所在 frame 的视口；跨 frame 点击需换算到顶层坐标。

## 序列语义

一条动作序列：

```json
{
  "steps": [
    { "op": "mouse.move", "points": [[100,100],[300,220]], "duration": 420, "curve": "human" },
    { "op": "delay", "ms": 80 },
    { "op": "mouse.down", "button": "left" },
    { "op": "mouse.up", "button": "left" },
    { "op": "key.text", "text": "hello", "mode": "commit" }
  ],
  "stopOnError": true
}
```

- `delay` 是**相对上一步结束**的延迟；顶层 `delay` 同理。
- `stopOnError: true`（默认）：任一步失败立即停，返回该步的 `step` 索引、错误与当时的观察。
- 每步后执行**轻量检查点**：是否发生导航、DOM 是否显著变化、焦点是否丢失、是否有阻塞对话框。检查点失败不一定是错误，但会写入结果。
- **不保证原子性**：已执行的步骤不回滚。LLM 需要自己根据错误决定重试或补偿。
- **恢复不重放**：断线恢复只重建浏览器，`act` 返回 `SESSION_LOST` 且 `executed: 0`；是否重发由调用方决定（D22）。

## 错误模型

```json
{
  "ok": false,
  "code": "TARGET_GONE",
  "step": 3,
  "message": "ref e18 已失效，页面可能重渲染",
  "snapshot": { "...": "当时的观察快照" },
  "recoverable": true
}
```

| code | 含义 | 建议动作 |
|---|---|---|
| `TARGET_GONE` | ref/元素已失效；或活动标签被外部关掉（例如扩展工具栏弹窗失焦），已自动切到另一个标签 | 重新 `observe` 后重试；act 里出错的那一步可能没执行 |
| `TIMEOUT` | `waitFor` 超时 | 检查条件、重试或降级 |
| `FOCUS_LOST` | 窗口/输入框失焦 | 重新聚焦后重试 |
| `NAVIGATION_INTERRUPTED` | 导航打断动作，或导航直接失败（`net::ERR_*`，消息里带人话解释） | 等待加载完成后重试；网络类错误先确认目标站点可达 |
| `DIALOG_BLOCKING` | 原生对话框阻塞 | 处理对话框 |
| `EVAL_ERROR` | 脚本异常 | 修复表达式 |
| `UNSUPPORTED` | 原语/能力不支持 | 降级到其他原语 |
| `CONTAINER_ERROR` | 容器/浏览器不可用 | 重建会话 |
| `SESSION_LOST` | 浏览器已断开（崩溃/被杀），或恢复失败 | `recovered:true` 时直接重发上次调用；否则看 `recoveryError`，必要时显式 `session.recover` |
| `TARGET_NOT_FOUND` | 选择器/角色+名字/文本没有匹配到可见元素 | 重新 `observe` 或换定位方式 |
| `TARGET_AMBIGUOUS` | 多匹配且 `strict: true` | 加 `selector` 收窄，或 `strict: false` 取第一个 |
| `ASSERTION_FAILED` | `assert` 的条件不成立（`checks` 里有逐条 expected/actual） | 看失败的 `name` 与 `actual`：页面还没渲染完就给 `timeout`，确实坏了就修页面/流程 |
| `LLM_ERROR` | LLM 请求失败/返回空内容 | 检查端点/模型；brief 会降级为摘录 |
| `PROFILE_BUSY` | 同名持久 profile 已被另一个会话占用 | 换一个 `--profile`；确认对方进程已死后重试（锁会自动接管） |
| `SECRET_MISSING` | `fill({secret})` 引用的凭据不存在 | 先用 `vault set <name>` 写入，或改用 `text` |

## 视觉分层

| 级别 | 内容 | 默认 | 获取方式 |
|---|---|---|---|
| L0 | 语义树 | 每步 | `observe({level:"outline"})` / `focus` / `semantic` |
| L1 | 整页缩略图（JPEG，宽 800–1280） | 按需 | `observe({level:"thumb"})` |
| L2 | 局部高清（region 或 ref，1x/2x） | 按需 | `observe({level:"region", region:[x,y,w,h]})` |
| L3 | 帧流（canvas/游戏/动画） | 订阅 | `observe({level:"stream"})` |

**引用式**：每次观察返回 `snapshotId`；后续 `observe({base: id})` 只返回变化，降低 token。

## 版本与兼容

- 原语与 schema 一旦发布，**只增不改**；破坏性变更走大版本。
- 观察 schema 的未知字段应被忽略，而不是报错。
- 原语表是契约；实现可以分批交付（先做子集），但不得改变已定义原语的语义。

> 待定：`act` 是单条序列还是也允许"多次调用累积成一条序列"？倾向：单条序列，简单明确。
