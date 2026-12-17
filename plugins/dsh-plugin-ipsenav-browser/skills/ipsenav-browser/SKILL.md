---
name: ipsenav-browser
description: 网页可能有人机检测、内容要 JS 渲染、需要登录或点击，或者内置 web_fetch / web_search 给了 403、空壳、验证码时，先加载它再用 Ipsenav 的浏览器：ipsenav_webfetch 按 focus 取页面、ipsenav_search 多引擎搜索、ipsenav_script 跑 / 存工作区脚本、ipsenav_devtools 看控制台 / CSP / 网络失败；另有 focus 只回命中、compact+ref 点击、assert 断言、移动端视口、错误恢复与脚本格式。
---

# Ipsenav 浏览器操作手册

**一句话：先 `focus` 找、`compact` 拿 ref、`act` 按 ref 操作、`extract` 读数据；DOM 看不到的控件用截图 + `point`；`eval` 只读数据，不用来点击/填表。**

## 0. 什么时候用 Ipsenav，而不是先试 `web_fetch`

**可能有人机检测、需要操作的网页，直接上 Ipsenav，不要先试 `web_fetch`。**

- 目标站点属于这些情况：有验证码 / Cloudflare / 风控 / 登录墙；内容要 JS 渲染（首屏是空壳、骨架屏、"请启用 JavaScript"）；要点击、滚动、填表才能看到；要复用已登录的会话。
- 用户要的不是"一段文字"，而是**页面上真实发生的事**：登录、下单、提交表单、看渲染结果、截图、录屏。
- `web_fetch` / `web_search` 已经返回了这些，也别再拿它当结论：`403` / `429`、空白或只有导航栏、明显被截断的正文、验证码页、跳转到登录/同意页。
- 已经决定用浏览器之后，**读页面也用 Ipsenav**：`ipsenav_webfetch` / `ipsenav_observe` / `ipsenav_extract`，不要另起 `curl`、`playwright`、`puppeteer`、`selenium`、无头浏览器脚本或第三方云浏览器。本机这套工具的指纹、可见窗口和拟人输入是为真站点调的，外面那套要么被拦，要么和这里的状态对不上。

顺序建议：`ipsenav_webfetch`（一次调用，只回命中）→ 不够再 `ipsenav_observe` / `ipsenav_extract` → 要动手就 `ipsenav_act`。

## 1. 工具速查

| 工具 | 干什么 |
|---|---|
| `ipsenav_webfetch` | `{url, focus}`：打开网页，只回 `focus` 命中的节点。`focus` 必填；要整页正文用 `ipsenav_extract {mode:"text"}` |
| `ipsenav_search` | `{query, engine?, limit?}`：真实浏览器搜索，回 title / url / snippet；六引擎：bing / chinaso / brave / duckduckgo / ecosia / google；`engine:"auto"` 按顺序回退 |
| `ipsenav_script` | `{action:"list"\|"run"\|"save"\|"show"\|"remove"}`：跑 / 存工作区 `.ipsenav/` 里的可复用脚本（见 §10） |
| `ipsenav_observe` | 语义快照：`outline`（默认）/ `compact` / `focus` / `cursor` / `semantic` / `brief` / `ocr` / `thumb` / `region` |
| `ipsenav_extract` | 确定性抽取：`fields` / `table` / `links` / `text`，不调模型 |
| `ipsenav_act` | 一串动作原语（navigate / click / fill / key.text / waitFor / eval / viewport.set / assert / devtools / tab.* …），支持坐标点击 |
| `ipsenav_devtools` | 开发者工具面：console、未捕获异常、浏览器日志（CSP 违规 / 被拦请求）、失败与进行中的请求；`clear` 清零计数 |
| `ipsenav_state` | 会话 / URL / 标签 / 加载 / 对话框 / 下载；不看页面内容 |
| `ipsenav_screenshot` | 截图落盘（视口 / 整页 / 元素 / 裁剪），回路径与像素尺寸 |
| `ipsenav_record` | 录屏 `.webm`：`start` → 操作 → `stop` |
| `ipsenav_session` | 查看 / 打开 / 关闭会话，切换 profile（登录态与扩展跟着 profile 走） |
| `ipsenav_extension` | 装 / 列 / 卸扩展，打开扩展页或工具栏弹窗 |
| `ipsenav_login` | 三步登录：`begin` 开可见无痕窗口 → 用户登录 → `commit` 只复制 cookie |

## 2. 默认循环

1. `ipsenav_state` —— 只看会话/URL/标签，很便宜；不要用它看页面内容。
2. `ipsenav_observe` —— 知道要找什么就传 `focus`（见 §3）；要操作控件用 `level:"compact"`。如果 `compact` 返回 `interactive:0` 但画面上明显有控件，走 §3 的坐标兜底。
3. `ipsenav_act` —— `{op:"click",ref:"e3"}`、`{op:"fill",ref:"e2",text:"…"}`，把 `waitFor` 放在同一次调用里。
4. 用 `observe` / `extract` 验证结果，再走下一步。点完没反应、或页面看着坏了，用 `ipsenav_devtools {action:"summary"}` 看 console / logs / failed（见 §13）。

任何 `act` 都会让上一轮 ref 失效。重新 `observe` 会复用索引缓存，通常只要几毫秒。

## 3. focus：把"要找什么"写成查询，而不是翻整页

`focus` 有两种写法：

```js
// 1) 字符串 = 正则源码（匹配 name / value；不是 glob）
observe({ focus: "登录|提交" })
observe({ focus: "订单\\s*\\d{5}" })

// 2) 对象 = 结构化条件，字段之间 AND
observe({ focus: { role: "button", regex: "删除|编辑", flags: "i" } })
observe({ focus: { text: "订单 123" } })          // 字面量，大小写不敏感
observe({ focus: { role: "textbox" } })            // 所有输入框
observe({ focus: { interactive: true, visible: true } })
observe({ focus: { region: [0, 0, 1280, 800] } })  // 文档坐标
observe({ focus: { all: [{ role: "button" }, { not: { text: "取消" } }] } })
```

- 字符串是**正则源码**，`(`、`|`、`.`、`*` 等要按正则写；源码 ≤256 字符，flags 只允许 `i/m/s`。
- 匹配的是可访问名（name）和 value；适合中文/按钮文案/表单项。
- `focus` 在全页索引上查，**离屏节点也能命中**；结果 `box` 是视口坐标，`visible:false` 表示在视口外。
- 分页看 `total / shown / next`，继续查用 `offset`；`depth:1` 给第一个命中带祖先/子节点。
- `focus` 是只读，不滚动页面；点 ref 时才会滚动到目标。
- 没有"CSS 选择器"字段；把 `focus` 对象当成一段**声明式查询脚本**（字段 AND、`all/any/not` 组合）就够了，不要往 `focus` 里塞 JS。要按 DOM 选择器批量读，用 `ipsenav_extract` 的 `scope`，或 `eval` 返回少量数据。
- 要跑自定义脚本只能走 `ipsenav_act {op:"eval", expression:"…", world:"isolated"}`，**只用来读数据**；不要用脚本 `.click()`、改 `value`、灌 HTML。

### 找控件的顺序

1. **ref**：最新一次 `observe` 给的 `e3`。最稳，也最快。
2. **selector**：页面有稳定 id/name 时用 `#submit`。
3. **role + name**：`{role:"button",name:"提交"}`；多匹配时取第一个可交互元素（`strict:true` 会报 `TARGET_AMBIGUOUS`）。
4. **text**：启发式回退。它会优先找可交互控件，但可能命中标题/包裹层。`matches` 是**不同目标数**（不是"含这段字的元素数"）；>1 时结果带 `candidates`，每条有 `path`（可直接当 `selector` 用）——同名控件用 `path` 点，或 `observe compact` 拿 ref。
5. **point**：`{op:"click", point:[x,y]}`，DOM 完全够不到时的兜底：Canvas、视频、跨域 iframe（OOPIF）里的第三方组件（验证码、地图、富文本工具栏）。坐标是**顶层视口 CSS 像素**；用 `ipsenav_screenshot` 的视口截图量（1:1），`observe({level:"thumb"})` 更便宜但要除以 `image.scale`。坐标写成 `x`/`y` 会报 `INVALID_ARGUMENT`。

`click`/`fill` 的结果里如果出现 `hint`、`covered:true`、`matches>1`，说明定位可能不精确：先看 `candidates[].path` 直接 `selector` 点，或重新 `observe({level:"compact"})` 拿 ref，再点一次；不要转去 `eval` 里点 DOM。

### DOM 看不到的控件（跨域 iframe / 封闭 shadow DOM / Canvas）

`observe({level:"compact"})` 返回 `interactive:0`，但画面上明明有按钮或验证码时：

1. 先 `frame.list`：同进程 iframe 会列出来，`frame.select` 后再 `observe`；跨域 iframe 可能**根本不在列表里**，只剩一个 `about:blank` 的 1×1 探针。
2. 仍只有探针、还是 0：组件在 OOPIF、封闭 shadow root 里的 iframe，或 Canvas 里；顶层 DOM 查不到，AX 树也不保证有。不要用 `eval` 硬抓（跨域/closed shadow root 都取不到），也不要反复 `semantic`。
3. `ipsenav_screenshot` 截**视口**（不要 `fullPage`），量出控件中心的视口坐标；`act {op:"click", point:[x,y]}`。它仍按拟人轨迹移动并发送真实按下/抬起。
4. 点完用 `waitFor` / `extract` / 再截图确认。坐标会随布局变化失效，只当一次性兜底，不要写进固定脚本。

## 4. 填表、上传、键盘

- `fill`：`{op:"fill",ref:"e2",text:"hello"}` 或 `selector`；会先点击、清空、再逐字输入（触发真实 `input`/`keydown` 事件）。
- 换行就是按回车：`text` 里的**真换行**会被按一次回车。`{op:"fill",ref:"e1",text:"搜索词\n"}` 一次完成"填 + 回车"，不用再拆 `key.down`/`key.up`。单行输入框会提交表单，`textarea` / 富文本会换行或换段。
- **不要在这里再写转义。** `text` 是已经解码好的字符串：JSON 里的 `\n` 到你手上就是换行、`\\` 就是一个反斜杠，照原样传进 `text` 就行。再套一层会打出多余的反斜杠，或者把 `C:\temp` 里的 `\t` 变成制表符。
  - 想在页面上打出**字面**的 `C:\temp`：JSON 写 `"C:\\temp"`，`text` 收到 `C:\temp`，页面就得到 `C:\temp`。
  - 想在页面上打出**字面**的反斜杠 + n 两个字符：JSON 写 `"\\n"`，`text` 收到 `\n`，页面得到 `\n`，**不会**按回车。
- `"Enter"`、`"Tab"` 是**字面字母**，`key.text` 不会把它们当键名（写 `text:"Enter"` 就会在输入框里打出 E-n-t-e-r）。要按键名用 `key.down` + `key.up`（如 `{op:"key.down",key:"Tab"}`）。
- 富文本编辑器（`contenteditable`、带工具栏的编辑器）里 Markdown 是**普通字符**：`**加粗**` 不会变粗，编辑器自己的源码视图还可能把星号存成反斜杠转义。要排版先点它自己的「源码 / Markdown」切换再填；不要期待 `fill` 替你渲染。
- `upload`：`{op:"upload",ref:"e3",files:["C:\\path\\a.pdf"]}`；文件选择器走 CDP，不弹系统对话框。
- 自定义下拉/级联：先点可见的触发器，再 `observe({level:"compact"})` 看弹出的选项，按 ref 点；不要直接改隐藏 input 的值。
- `observe` 看不到的隐藏 `<input>` 通常是自定义控件的底层字段；操作**可见控件**，文件上传用 `upload`。
- 提交后在同一次 `act` 里加 `waitFor`：`{op:"waitFor",selector:".toast"}` / `{text:"已保存"}` / `{expression:"window.__done"}` / `{networkIdle:true}`。

## 5. 读数据

- `ipsenav_webfetch {url, focus}`：一次调用完成"打开 + 取命中"，适合"读一页里的一部分"。
- `extract`：`mode:"fields" | "table" | "links" | "text"`，可加 `scope`（CSS 选择器）、`limit`、`maxChars`。返回紧凑 JSON，不产生 ref。
- `eval` 只用于工具拿不到的数据：`localStorage`、页面全局变量、少量计算。表达式要返回**小结果**，不要 `document.body.innerHTML`。
- 大段正文、表格、链接列表一律先试 `extract`；不要用 `observe semantic` 或截图让模型"读"。

## 6. 搜索与可达性

- `ipsenav_search` 默认 `engine:"auto"`，按 **bing → chinaso（中国搜索）→ brave → duckduckgo → ecosia → google** 的顺序尝试。
- 验证时所在网络（大陆，2026-12）：`bing`（会跳到 `cn.bing.com`）和 `chinaso` 能返回结果；`brave`、`duckduckgo` 连接超时，`ecosia` 被重定向到 Bing 首页，`google` 连接被重置。其他网络的可用性不同，别把这次实测当成普适结论；用户点名要某个引擎时才传 `engine`，此时只尝试该引擎。
- `auto` 会跳过 10 分钟内失败过的引擎（全部都在冷却时仍按原顺序重试），并把上次成功的引擎排到下一次的第一位。Bing 查询串用 `+` 分隔空格、不带 `count`；`limit` 是上限，Bing 默认一页约 10 条。Brave / Ecosia 的解析器按公开页面结构编写，本次网络没有取得真实结果页，尚未端到端验证。
- 解析不到结果或打不开时，`auto` 会换下一个引擎；被拦就给用户说明，不要反复重试同一个被拦的引擎。
- 浏览器在导航前断开又已自动恢复时（`executed:0` 的 `SESSION_LOST`），`ipsenav_search` / `ipsenav_webfetch` 会自动重试一次，成功结果带 `recovered:true`；这不是引擎失败，不用因此立刻换引擎。若错误写明「自动恢复后再次中断」，保留原文并告诉用户，别盲目循环重试。
- 拿到结果要读全文，再用 `ipsenav_webfetch` 打开对应 URL。

## 7. 错误 → 下一步

| 现象/错误 | 含义 | 下一步 |
|---|---|---|
| `TARGET_GONE` / "ref 已失效" | 页面重渲染或 ref 过期 | 重新 `observe({level:"compact"})`，用新 ref |
| `TARGET_NOT_FOUND` | selector/role/text 没匹配到 | 先 `observe({focus:…})` 确认名称；别猜 selector |
| `TARGET_AMBIGUOUS` | 角色+名字多匹配 | 加 `selector`，或 `observe compact` 后按 ref |
| `需要 ref / selector / role+name / text / point` | 目标没写对，或把坐标写成了 `x`/`y` | 坐标用 `{op:"click", point:[x,y]}`；其他情况补 ref/selector/role+name/text |
| `UNSUPPORTED`（跨进程 iframe） | 父页面进不去 OOPIF | 不要猜；截图量坐标用 `point`，或让用户直接在该 frame 内操作 |
| `covered:true` / 点击后没变化 | 点到遮挡层/包裹层 | 先处理弹层或滚动；按 ref 重点；看结果里的 `hint` |
| `TIMEOUT` | `waitFor` 条件没出现 | 检查条件；用 `networkIdle` 或更长的 `timeout` |
| `DIALOG_BLOCKING` | 原生 alert/confirm 阻塞 | 第一步用 `{op:"dialog",accept:true}` 处理 |
| `NO_SESSION` / `POPUP_MISSING` | 会话/扩展弹窗不在 | 先 `ipsenav_session {action:"open"}` 或重开 `popup` |
| 验证码 / 风控页 | 站点在挡自动化 | 不要硬刷；告诉用户，或用 `ipsenav_login` 让用户亲自过 |
| `SEARCH_UNAVAILABLE` | 本次尝试都没拿到结果；括号内是每个引擎的原因 | 看原因：换 `engine`，或直接用 `ipsenav_webfetch` 打开结果页 |
| `SCRIPT_NOT_FOUND` / `SCRIPT_PARAM_MISSING` | 脚本名或参数不对 | `ipsenav_script {action:"list"}` 看可用脚本；缺的参数补上 |
| `ASSERTION_FAILED` | `assert` 条件不成立，`checks` 里有每条 expected/actual | 看 `actual`：还没渲染完就给 `timeout`；真坏了就修流程/页面 |

`ipsenav_act` 不会自动重试：失败结果里有失败步骤的 `index` 和已执行步数；已经执行的步骤不会回滚，带副作用的操作不要盲目重放。仅 `ipsenav_search` / `ipsenav_webfetch` 的只读导航会在 `executed:0` 的自动恢复后显式重试一次。

## 8. 标签页、iframe、扩展

- 标签：`tab.list` / `tab.open {url}` / `tab.switch {targetId}` / `tab.close {targetId}`；以 `targetId` 为准，不按 URL 猜。
- iframe：`frame.list` 找 frameId → `frame.select {frameId}` → 再 `observe`/`act`；回顶层用 `frame.select {frameId:"top"}`。跨域 iframe（OOPIF）可能不在 `frame.list` 里，只剩 `about:blank` 探针；这时用截图 + `point`。
- 扩展：`ipsenav_extension {action:"list"}` 看 `id` 和 `pages`；扩展页当标签打开：`tab.open chrome-extension://<id>/popup.html`；工具栏弹窗用 `{action:"popup",id}`，**失焦即关**，要再开一次。
- 扩展是任意代码：只装用户信任的来源；`chrome.commands` 快捷键、原生右键菜单、地址栏够不到。

## 9. 登录态

- 只有用户**明确要求**登录时才用 `ipsenav_login`。
- `begin` 打开可见的无痕窗口；请用户在里面登录，完成后回复；`commit` 只复制 cookie 并关窗；`cancel` 丢弃。
- 不要向用户要密码；不要读取、输出或回显 cookie 值。

## 10. 工作区脚本（`.ipsenav/`）

工作区根目录下的 `.ipsenav/`（`.Ipsenav` 也认；往下最多两层，核心运行态目录 `profiles/`、`extensions/`、`tmp/`、`downloads/` 与点开头的目录不扫）里，`*.ipsenav` 和 `*.json` 会被读成脚本。把重复的多步流程存进去，下次一条 `run` 跑完，不用每次重放。

- `ipsenav_script {action:"list"}` 列出所有脚本（名字、说明、参数）。
- `{action:"run", name:"…", params:{q:"…"}}` 执行；`params` 按脚本声明校验。
- `{action:"save", name:"…", definition:{…}}` 保存（已存在要 `overwrite:true`）；`{action:"show"}` 看全文，`{action:"remove"}` 删。

格式（一个文件一个脚本，或 `{"scripts": {"名字": {…}}}`，或顶层直接写"名字→脚本"的映射）：

```json
{
  "description": "在 Bing 上搜索，把标题和链接读回来",
  "params": { "q": { "description": "关键词", "required": true } },
  "steps": [
    { "op": "navigate", "url": "https://www.bing.com/search?q={{q:plus}}" },
    { "op": "waitFor", "selector": "#b_results > li.b_algo", "timeout": 8000 }
  ],
  "extract": { "mode": "links", "scope": "#b_results", "limit": 10, "maxChars": 4000 }
}
```

- `steps` 就是 `ipsenav_act` 的动作原语；字符串里 `{{q}}` 原样换参数，`{{q:enc}}` 做 URL 编码（空格为 `%20`），`{{q:plus}}` 把空格编码成 `+`。直接拼 Bing 查询串时用 `plus`（`%20` 可能让 Bing 误读查询）；只需要搜索结果时优先用 `ipsenav_search`。
- 步骤里可以写 `{ "op": "assert", "text": "…" }` 与 `{ "op": "devtools", "action": "clear" }`：脚本自带成功判据，失败时 `run` 直接报 `ASSERTION_FAILED`（见 §11）。
- `params` 声明过才能用；模板引用了没声明的参数，保存时就报错。
- `extract` 在步骤全部成功后自动执行，等于顺带调一次 `ipsenav_extract`。
- 保存前后都会校验：op 名、参数引用、名字、体积；坏脚本不会写进工作区，也不会影响别的脚本。
- 脚本权限与 `ipsenav_act` 相同（能 eval 读数据、上传、开标签）。只运行自己或用户写的内容；从仓库里捡到的 `.ipsenav` 先 `show` 看一眼。

## 11. 断言、诊断与移动端

"页面看起来对"要变成可检查的一步，用 `assert`；"页面底下坏了"用 `devtools` 看。

```js
ipsenav_act({ steps: [
  { op: "devtools", action: "clear" },                 // 从这一步起重新计数
  { op: "navigate", url: "https://example.com/post/1" },
  { op: "assert", url: "/post/1", title: "帖子", timeout: 5000 },
  { op: "assert", text: "发布成功", consoleErrors: 0, cspViolations: 0 },
  { op: "assert", count: { selector: ".comment", min: 1, max: 50 } }
]})
```

- 条件：`text` / `absent` / `selector` / `count:{selector, eq|min|max}` / `url` / `urlRegex` / `title` / `expression`；计数上限 `consoleErrors` / `pageErrors` / `cspViolations` / `networkFailures`（默认"不超过 N"）。
- 计数只增不减，`{op:"devtools", action:"clear"}` 归零——想知道"这一段操作有没有新错误"，先 clear 再断言。
- `assert` 失败会抛 `ASSERTION_FAILED`（CLI 下非零退出），所以它同时是给 agent 的判定和给 CI 的入口；Ipsenav 不提供测试框架，断言就是这一步。
- `ipsenav_devtools` 的 `action`：`summary`（默认，计数 + 各几条）/ `console`（含未捕获异常）/ `logs`（浏览器级日志：CSP 违规、被拦请求、弃用警告——页面 console 里没有）/ `network`（失败与进行中请求）/ `clear`。
- 检查"0 控制台错误 / 0 CSP 违规"：`ipsenav_devtools {action:"logs"}` 看明细，`assert {consoleErrors:0, cspViolations:0}` 做判定；`ipsenav_state` 里也有 `counts`。

**移动端**：`{op:"viewport.set", device:"iphone-13"}`（另有 `iphone-se` / `pixel-5` / `ipad-mini`）给视口 + DPR + touch；需要连 UA 一起换时加 `userAgent:"…"`。布局宽度看页面自己的 viewport meta：没有 meta 时是 980，不是设备宽度。`{op:"viewport.set", reset:true}` 回到默认视口。

`assert` / `devtools` 不替代 `observe` / `extract`：它们判断"有没有坏"，不负责读内容。

## 12. 省 token / 省时间的习惯

- 一次 `act` 批量做多步，`waitFor` 放在同一次调用；不要每步一次往返。
- 先 `focus` 再 `compact`，最后才 `outline`/`semantic`；不要反复整页观察。
- 用 `limit` / `maxChars` 压输出；大段内容用 `extract`。
- 页面变化用 `observe({base:上一次 snapshotId})` 只看 diff。
- 不要为了确认点击效果去截图；优先 `waitFor` 或 `extract` 读状态。
- 点 DOM 看不到的控件：先截图/thumb，再 `point`；不要反复 `semantic` 或用 `eval` 硬抓。
- 失败先读 `hint` / `error.code`，不要原样重试整段（可能重复提交）。
- 往 `text` 里塞字符串时别手工转义：JSON 已经解码过，`\n` 就是换行、`\\` 就是一个反斜杠（§4）。
- 同一套步骤要做第二遍，就存成脚本（§10），别再手打一遍。

## 13. 最小示例

```js
// 1) 读一个可能挡爬虫的页面，只要正文里的价格
ipsenav_webfetch({ url: "https://example.com/item/123", focus: "价格|¥|库存" })
// 2) 搜一下，再打开第一条
ipsenav_search({ query: "ipsenav 浏览器", limit: 5 })
ipsenav_webfetch({ url: "<第一条的 url>", focus: "标题|作者|发布时间" })
// 3) 找登录表单
ipsenav_observe({ focus: { role: "textbox" } })
// 4) 填邮箱、密码，提交，等提示
ipsenav_act({ steps: [
  { op: "fill", ref: "e1", text: "me@example.com" },
  { op: "fill", ref: "e2", text: "…" },
  { op: "click", ref: "e3" },
  { op: "waitFor", selector: "[role=status]" }
]})
// 5) 只读状态
ipsenav_extract({ mode: "text", scope: "[role=status]" })
```

DOM 里看不到、截图里看得到的控件（跨域 iframe / Canvas）：

```js
// 先 ipsenav_screenshot 截视口，量出控件中心；坐标是顶层视口 CSS 像素
ipsenav_act({ steps: [{ op: "click", point: [478, 341] }] })
```
