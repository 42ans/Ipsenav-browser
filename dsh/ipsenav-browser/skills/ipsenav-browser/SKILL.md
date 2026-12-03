---
name: ipsenav-browser
description: 用 Ipsenav 操作真实浏览器前先加载：观察/点击/填表/读数据/截图录屏/扩展/登录态。给出省 token 的默认流程（focus 正则只回命中、compact+ref 点击）和常见坑（文本点不中、隐藏 input、跨域 iframe/Canvas 用 point、eval 不能代替动作）。
---

# Ipsenav 浏览器操作手册

**一句话：先 `focus` 找、`compact` 拿 ref、`act` 按 ref 操作、`extract` 读数据；DOM 看不到的控件用截图 + `point`；`eval` 只读数据，不用来点击/填表。**

## 0. 默认循环

1. `ipsenav_state` —— 只看会话/URL/标签，很便宜；不要用它看页面内容。
2. `ipsenav_observe` —— 知道要找什么就传 `focus`（见 §2）；要操作控件用 `level:"compact"`。如果 `compact` 返回 `interactive:0` 但画面上明显有控件，走 §2 的坐标兜底。
3. `ipsenav_act` —— `{op:"click",ref:"e3"}`、`{op:"fill",ref:"e2",text:"…"}`，把 `waitFor` 放在同一次调用里。
4. 用 `observe` / `extract` 验证结果，再走下一步。

任何 `act` 都会让上一轮 ref 失效。重新 `observe` 会复用索引缓存，通常只要几毫秒。

## 1. 选对工具（越靠前越省）

| 你要什么 | 用什么 | 说明 |
|---|---|---|
| 找特定文字/按钮 | `observe({focus:"登录"})` | 正则或结构化条件，**只回命中**；不传 level 也会自动用 focus |
| 看有哪些可操作控件 | `observe({level:"compact"})` | 只列可交互元素，短标签，≤60 个 / ≤6KB |
| 读正文/表格/链接/表单值 | `ipsenav_extract` | 确定性，不调模型，不走上下文大转储 |
| 看页面结构/标题 | `observe({level:"outline"})` | 地图 + ≤20 节点；只适合定位大区块 |
| 视觉外观/量坐标（布局、验证码、Canvas） | `ipsenav_screenshot` 或 `observe({level:"thumb"})` | 落盘文件；视口截图是 1:1，thumb 有 `image.scale`；默认不要截图 |
| DOM 里没有、画面里有的控件 | `ipsenav_screenshot` → `act {op:"click",point:[x,y]}` | 封闭 shadow DOM / 跨域 iframe / Canvas；point 是顶层视口 CSS 像素 |
| 画布/视频里的文字 | `observe({level:"ocr"})` | 系统 OCR，离线 |
| 让模型总结页面 | `observe({level:"brief",task:"…"})` | 一次模型调用，最贵；只在确实需要理解时用 |
| 全量语义树 | `observe({level:"semantic"})` | ≤200 节点 / ≤20KB，最后手段 |

预算（核心硬上限）：`compact` ≤60 节点/6KB；`outline` ≤20/6KB；`semantic` ≤200/20KB；`focus` 默认 `limit:20`。还可以传 `maxChars`（字符预算）再压一层，例如 `maxChars:1500`，结果会标 `truncated` 并保留前几个节点。

## 2. focus：把"要找什么"写成查询，而不是翻整页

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
4. **text**：启发式回退。它会优先找可交互控件，但可能命中标题/包裹层。
5. **point**：`{op:"click", point:[x,y]}`，DOM 完全够不到时的兜底：Canvas、视频、跨域 iframe（OOPIF）里的第三方组件（验证码、地图、富文本工具栏）。坐标是**顶层视口 CSS 像素**；用 `ipsenav_screenshot` 的视口截图量（1:1），`observe({level:"thumb"})` 更便宜但要除以 `image.scale`。坐标写成 `x`/`y` 会报 `INVALID_ARGUMENT`。

`click`/`fill` 的结果里如果出现 `hint`、`covered:true`、`matches>1`，说明定位可能不精确：重新 `observe({level:"compact"})` 拿 ref，再点一次。

### DOM 看不到的控件（跨域 iframe / 封闭 shadow DOM / Canvas）

`observe({level:"compact"})` 返回 `interactive:0`，但画面上明明有按钮或验证码时：

1. 先 `frame.list`：同进程 iframe 会列出来，`frame.select` 后再 `observe`；跨域 iframe 可能**根本不在列表里**，只剩一个 `about:blank` 的 1×1 探针。
2. 仍只有探针、还是 0：组件在 OOPIF、封闭 shadow root 里的 iframe，或 Canvas 里；顶层 DOM 查不到，AX 树也不保证有。不要用 `eval` 硬抓（跨域/closed shadow root 都取不到），也不要反复 `semantic`。
3. `ipsenav_screenshot` 截**视口**（不要 `fullPage`），量出控件中心的视口坐标；`act {op:"click", point:[x,y]}`。它仍按拟人轨迹移动并发送真实按下/抬起。
4. 点完用 `waitFor` / `extract` / 再截图确认。坐标会随布局变化失效，只当一次性兜底，不要写进固定脚本。

## 3. 填表、上传、键盘

- `fill`：`{op:"fill",ref:"e2",text:"hello"}` 或 `selector`；会先点击、清空、再逐字输入（触发真实 `input`/`keydown` 事件）。
- `upload`：`{op:"upload",ref:"e3",files:["C:\\path\\a.pdf"]}`；文件选择器走 CDP，不弹系统对话框。
- 自定义下拉/级联：先点可见的触发器，再 `observe({level:"compact"})` 看弹出的选项，按 ref 点；不要直接改隐藏 input 的值。
- `observe` 看不到的隐藏 `<input>` 通常是自定义控件的底层字段；操作**可见控件**，文件上传用 `upload`。
- 提交后在同一次 `act` 里加 `waitFor`：`{op:"waitFor",selector:".toast"}` / `{text:"已保存"}` / `{expression:"window.__done"}` / `{networkIdle:true}`。

## 4. 读数据

- `extract`：`mode:"fields" | "table" | "links" | "text"`，可加 `scope`（CSS 选择器）、`limit`、`maxChars`。返回紧凑 JSON，不产生 ref。
- `eval` 只用于工具拿不到的数据：`localStorage`、页面全局变量、少量计算。表达式要返回**小结果**，不要 `document.body.innerHTML`。
- 大段正文、表格、链接列表一律先试 `extract`；不要用 `observe semantic` 或截图让模型"读"。

## 5. 错误 → 下一步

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

`act` 不会自动重试：失败结果里有失败步骤的 `index` 和已执行步数；已经执行的步骤不会回滚，带副作用的操作不要盲目重放。

## 6. 标签页、iframe、扩展

- 标签：`tab.list` / `tab.open {url}` / `tab.switch {targetId}` / `tab.close {targetId}`；以 `targetId` 为准，不按 URL 猜。
- iframe：`frame.list` 找 frameId → `frame.select {frameId}` → 再 `observe`/`act`；回顶层用 `frame.select {frameId:"top"}`。跨域 iframe（OOPIF）可能不在 `frame.list` 里，只剩 `about:blank` 探针；这时用截图 + `point`。
- 扩展：`ipsenav_extension {action:"list"}` 看 `id` 和 `pages`；扩展页当标签打开：`tab.open chrome-extension://<id>/popup.html`；工具栏弹窗用 `{action:"popup",id}`，**失焦即关**，要再开一次。
- 扩展是任意代码：只装用户信任的来源；`chrome.commands` 快捷键、原生右键菜单、地址栏够不到。

## 7. 登录态

- 只有用户**明确要求**登录时才用 `ipsenav_login`。
- `begin` 打开可见的无痕窗口；请用户在里面登录，完成后回复；`commit` 只复制 cookie 并关窗；`cancel` 丢弃。
- 不要向用户要密码；不要读取、输出或回显 cookie 值。

## 8. 省 token / 省时间的习惯

- 一次 `act` 批量做多步，`waitFor` 放在同一次调用；不要每步一次往返。
- 先 `focus` 再 `compact`，最后才 `outline`/`semantic`；不要反复整页观察。
- 用 `limit` / `maxChars` 压输出；大段内容用 `extract`。
- 页面变化用 `observe({base:上一次 snapshotId})` 只看 diff。
- 不要为了确认点击效果去截图；优先 `waitFor` 或 `extract` 读状态。
- 点 DOM 看不到的控件：先截图/thumb，再 `point`；不要反复 `semantic` 或用 `eval` 硬抓。
- 失败先读 `hint` / `error.code`，不要原样重试整段（可能重复提交）。

## 9. 最小示例

```js
// 1) 找登录表单
ipsenav_observe({ focus: { role: "textbox" } })
// 2) 填邮箱、密码，提交，等提示
ipsenav_act({ steps: [
  { op: "fill", ref: "e1", text: "me@example.com" },
  { op: "fill", ref: "e2", text: "…" },
  { op: "click", ref: "e3" },
  { op: "waitFor", selector: "[role=status]" }
]})
// 3) 只读状态
ipsenav_extract({ mode: "text", scope: "[role=status]" })
```

DOM 里看不到、截图里看得到的控件（跨域 iframe / Canvas）：

```js
// 先 ipsenav_screenshot 截视口，量出控件中心；坐标是顶层视口 CSS 像素
ipsenav_act({ steps: [{ op: "click", point: [478, 341] }] })
```
