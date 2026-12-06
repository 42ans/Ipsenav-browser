# 08 · 残余指纹审计：从 headless 到「隔离桌面」

> 问题：关掉 `navigator.webdriver` 之后，还剩多少页面能看见的痕迹？这些痕迹里，有多少是
> **换到 OS 级输入（T1 XTest）就能消失**的？
>
> v0.6 的结论：**不需要真·OS 级输入**，瓶颈是"headless 环境"。
> v0.7 的结论：**把 headless 本身去掉**——让内核以有头模式跑在 Windows 的非输入桌面上。
> 结果是环境类告警 **3 → 0**、creepjs 的 headless 判定 **67% → 0%**，且仍然不需要 OS 级输入。

复现（默认隔离桌面）：

```
node scripts/fingerprint-audit.js --sites          # 隔离桌面（v0.7 默认）
node scripts/fingerprint-audit.js --mode headless --sites   # 同版本无头对照
```

证据（随仓库保存，不随 npm 包发布）：[evidence/fingerprint/](evidence/fingerprint/) 下的
`fingerprint-audit-{isolated,headless}.json` 与
`fingerprint-{sannysoft,creepjs}-{isolated,headless}.png`。

## 1. 结论

| 判断 | 依据 |
|---|---|
| **headless 是唯一的大头，现在没了** | 隔离桌面下环境类告警 0（UA / 窗口装饰 / 屏幕全部通过），同版本无头仍有 3 项 |
| 输入层（B 类）本来就不是瓶颈 | `isTrusted` 64/64、`pointerrawupdate` 31、带 coalesced 的移动 31/31、`screenX` 增量 = `clientX` 增量 620/620 |
| CDP 存在性（C 类）没有实证信号 | 两个经典探测 0 次 / 0ms：只开了 `Runtime.enable`，没开 `Debugger` |
| OS 输入的收益仍然 ≈ 0 | 见第 4 节：页面看到的输入属性来自同一条 Blink 输入管线 |
| 隔离桌面不是"伪装有头"，是**真的有头** | 真窗口、真 GPU、真 `screen`/焦点/滚动条；只是窗口所在桌面不参与合成 |

## 2. 三类信号（v0.7 实测）

### A 环境：隔离桌面 vs 无头（同一台机器、同一份 pinned 构建）

| 检查 | 隔离桌面（默认） | 无头（对照） |
|---|---|---|
| `navigator.userAgent` | `… Chrome/157.0.0.0 …`（无 `HeadlessChrome`） | ✗ 带 `HeadlessChrome` |
| Worker 内 UA | 同上（真浏览器，不需要覆盖） | ✗ 仍是 `HeadlessChrome` |
| `outerWidth/Height` vs `inner` | `1296×951` / `1280×800`（有窗口装饰） | ✗ `1280×800` / `1280×800` |
| `screen` | `2560×1600`，`avail 2560×1528`（有任务栏） | ✗ `800×600`，比视口还小 |
| `devicePixelRatio` | `1`（`--force-device-scale-factor=1`） | `1` |
| `document.hasFocus()` / `visibilityState` | `true` / `visible` | `true` / `visible` |
| WebGL renderer | `ANGLE (Intel, Intel(R) Arc(TM) Graphics …)`，真 GPU | 同左（真 GPU） |
| 字体 / plugins / `Notification.permission` | 6 项全在 / 5 个 PDF 插件 / `default` | 同左 / 同左 |
| `navigator.webdriver` | `false` | `false` |

### B 输入层：OS 输入理论上能改（但实测没有告警）

| 检查 | 实测 |
|---|---|
| `isTrusted` 比例 | 64/64 |
| `pointerrawupdate` | 31 次 |
| 带 coalesced 的移动 | 31/31（max 1） |
| `screenX` 增量 vs `clientX` 增量 | 620 / 620 |
| `pointerType` / `pressure` | mouse / 0 |
| `sourceCapabilities` 字段 | 存在（Chrome 对指针事件本来就有，不是破绽） |

### C CDP 存在性：输入层完全改不了

| 探测 | 实测 | 说明 |
|---|---|---|
| 打印 `Error` 是否触发 `stack` getter | 0 次 | 只开 `Runtime.enable` 不会强制序列化 stack |
| `debugger;` 是否真的暂停 | 0ms | 没开 `Debugger` 域 |

## 3. v0.6 的"三项纯 CDP 修补"为什么不再需要

v0.6 在无头下用三项 CDP 修补把 A 类告警压到 0：`Emulation.setDeviceMetricsOverride` 补屏幕与窗口位置、`Network.setUserAgentOverride` 去 `Headless` 并补品牌。它证明"环境痕迹不必靠有头"，但也暴露了上限：

- UA 覆盖只作用于页面 target，**Worker 里的 UA 仍漏**；
- 屏幕尺寸能覆盖，`screen.avail*` 不能覆盖；
- 品牌只能"说"成 Chrome，浏览器自己的 Client Hints 仍是 Chromium。

v0.7 换成真·有头之后，这些修补全部不需要：页面读到的就是浏览器自己的真实值，不存在"两个 target 说的不一样"的问题。无头路径与 `--fix` 保留，作为对照实验，不再进默认。

## 4. 为什么 OS 输入仍然不是答案

1. **入口不同**：痕迹分两类来源——"我以什么环境出现"（UA、屏幕、窗口、GPU、字体、权限）和"我怎么产生事件"（时序、坐标、合并）。T1 改的是后者，而后者实测已经 0 告警。
2. **同一条管线**：CDP `Input.dispatchMouseEvent` 进的是浏览器进程的输入管线，和 OS 事件最终汇到同一个 `RenderWidgetHost` 输入路由；`isTrusted === true` 就是这条管线的证据。页面没有 API 能区分事件来自合成器还是来自 OS。
3. **统计差异是生成器的事**：移动间隔分布、路径弯曲度、停顿，是 `src/human.js` 的参数；换成 OS 输入只是把同样的曲线用另一条通路播一遍。
4. **隔离桌面不欠输入**：真实键鼠只投给输入桌面，看不到也打不到我们的窗口；T1 若要接管，反而要专门把输入导进去。

## 5. 公开检测页对照（同一网络、同一构建）

| 场景 | sannysoft | creepjs |
|---|---|---|
| 无头（v0.7，未打补丁） | WebDriver `missing (passed)`、Chrome `present`、plugins 5、真 GPU | **67% headless**、0% stealth、31% like headless |
| **隔离桌面（v0.7 默认）** | 同上，全 pass | **0% headless**、0% stealth、25% like headless |

creepjs 的 `Headless` 块里 `chromium: true` 仍然为真，这是 Chrome for Testing 的品牌特征（不是 headless 特征），也是剩下 25% `like headless` 的来源。Worker 块在隔离桌面下是干净的 `Chrome/157` + 真语言/时区/GPU。

## 6. 还没关掉的（如实记录）

| 残余 | 影响 | 能否/是否要解决 |
|---|---|---|
| Chrome for Testing 的 UA-CH 品牌是 `Chromium / Not_A.Brand` | creepjs 的 `like headless` 25%、`chromium: true` | 只能换非 CfT 构建，或页面级覆盖（会与 Worker 品牌不自洽）；先不动 |
| `--force-device-scale-factor=1` | dpr=1 + `screen 2560×1600` 相当于"100% 缩放的 2560×1600 屏幕"；操作者真实桌面是 150% 缩放 | 这是自洽的真实环境；若要跟随操作者缩放，会改截图尺寸契约，需要单独决定 |
| 窗口位置固定 `0,0` | 真实用户窗口位置通常不固定 | 低风险；可做成随机化，未做 |
| `screen.avail == screen` 在无头下 | 隔离桌面下 `avail < height`（任务栏），已正常 | — |
| 隔离桌面对象名 `ipsenav-*` 可被系统级枚举 | 页面看不到；本机进程/反作弊可看到 | 已知边界，随机后缀；会话结束后由系统异步回收（实测数秒到数分钟消失） |
| 有头 Chrome 使用真实剪贴板 | 页面写剪贴板会影响操作者 | 已知边界；后续可用权限策略收紧 |
| `--deny-permission-prompts` 静默拒绝权限请求 | 页面请求通知/定位不会弹窗，`Notification.requestPermission()` 直接 `denied` | 为"不干扰用户"做的取舍，记录在案 |

## 7. 建议的下一步

| 优先级 | 动作 | 理由 |
|---|---|---|
| 1 | 保持隔离桌面为默认，无头只作兜底 | 环境类 0 告警，输入层不动 |
| 2 | 核心稳健性（并发、代理）；崩溃自愈 v0.13 已落地（D22），持久 profile v0.12 已落地（`--profile`） | 现在的瓶颈回到工程可靠性 |
| 3 | 品牌问题单独量化（换构建 vs 页面覆盖） | 只剩 `like headless` 25%，别为它破坏 Worker 一致性 |
| 4 | **T1（XTest）维持"人头接管/平台层研究时再谈"** | 见第 4 节 |

> 一句话：**v0.6 说"瓶颈是 headless"；v0.7 直接把 headless 从默认路径里删掉了，环境类告警归零，而输入通路一行没改。**

## 8. v0.8 补充：输入细节补齐，但指纹结论不变

v0.8 补的是页面能看见的输入细节：键盘 `rawKeyDown → char → keyUp` 与 `location`、IME 组合（`compositionstart/update/end`、`isComposing`）、指针参数、双击/三击的 `detail`、HTML5 投放侧事件、iframe 坐标、焦点兜底。

这些属于"把已有的 CDP 通路用对"，不是换输入通路：`Input.dispatchKeyEvent` / `dispatchMouseEvent` / `dispatchDragEvent` 仍然进同一条 Blink 输入管线，`isTrusted` 仍为真。补完后 `scripts/fingerprint-audit.js` 的 A/B/C 仍然 0 告警；`navigator.webdriver`、环境类读数不变。

同时，T1/T2/T3 正式否决（[04-decisions.md](04-decisions.md) D14）：没有 OS 输入通路，也没有容器/内核改造。原因见本文第 4 节与 D14。

## 9. v0.9 补充：脚本与扩展不改变输入/环境结论

v0.9 加的是开发者脚本（隔离世界/预注入）与扩展加载。它们属于**会话能力**，不改变输入通路与环境读数：

- 脚本走 `Runtime.evaluate` / `Page.addScriptToEvaluateOnNewDocument`，仍在本进程内；`fingerprint-audit` 的 A/B/C 不受影响；
- 加载扩展会改变页面可观察行为（content script 注入、扩展资源可被探测），这是**刻意选择的会话差异**，不是隐蔽性提升；默认会话不装扩展；
- 运行时扩展模式会打开扩展系统（组件扩展 SW 出现），已在 [mvp](mvp.md) 记录。
