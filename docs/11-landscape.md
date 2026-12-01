# 11 · 同类项目扫描（2026-11）

> 目的：搞清楚 Ipsenav 在"LLM 操作浏览器"这个赛道里到底站在哪，谁已经做了我们做的事，哪些可以直接抄。
> 数据口径：GitHub API 实时拉取，时间 **2026-11-24**；star 数只是热度，不代表能力。未标注来源的判断是读 README / 文档后的归纳，标 `?` 的是没验证到的。

## 0. 坐标系：把"浏览器 I/O 层"拆成五维

一个 LLM 要"像人一样上网"，必须同时解决五件事。市面上的项目几乎都只强在其中一两维：

| 维度 | 问题 | 典型做法 |
|---|---|---|
| **观察** | LLM 看到什么？ | DOM 序列化 / a11y 树 + ref / 截图 + 视觉模型 |
| **输入** | 怎么点、怎么打字？ | JS `element.click()` / CDP `Input.dispatch*` / OS 级 SendInput |
| **身份** | 用什么 profile、什么指纹？ | 一次性临时 profile / 持久 profile / 用户真实 Chrome |
| **隐蔽** | 会不会被识别成机器人？ | 不处理 / 指纹补丁 / 改浏览器内核 |
| **不干扰** | 会不会抢用户的屏幕和焦点？ | 云容器 / 虚拟屏 / 隐藏桌面 / 直接占用可见窗口 |

Ipsenav 的主张是**五维全要**，且要在**本机、零依赖**的前提下做到。下面按"项目形态"分层，最后逐维对照。

## 1. LLM 浏览器框架（SDK，自己写 agent 循环）

| 项目 | star | 语言/许可 | 强在哪 | 和我们的差别 |
|---|---|---|---|---|
| [browser-use](https://github.com/browser-use/browser-use) | 121.9k | Py / MIT | 生态最大；DOM 序列化成"可交互元素压缩包"喂模型，效果稳；有 Cloud（隐身浏览器 + 托管 agent） | 输入是 Playwright 级点击（可信但瞬间到位）；Profile 默认一次性；要装一堆 Python 依赖 |
| [Stagehand](https://github.com/browserbase/stagehand) | 26.1k | TS / MIT | 动词设计最干净：`act` / `observe` / `extract`；底层仍是 Playwright/Puppeteer | 定位是"SDK 包 Playwright"，隐蔽性交给 Browserbase 云端 |
| [Skyvern](https://github.com/skyvern-ai/skyvern) | 23.5k | Py / AGPL | 视觉 + DOM 双通道，专治老式/反爬页面；工作流化（RPA 味） | 重（浏览器 + 视觉模型 + 队列），本地跑起来成本高 |
| [Midscene](https://github.com/web-infra-dev/midscene) | 15.7k | TS / MIT | "See interfaces like a human"：纯视觉定位坐标，中文文档好 | 面向 E2E 测试；视觉模型的 token 成本高；无 stealth 主张 |
| [Notte](https://github.com/nottelabs/notte) | 2.1k | Py / 自定义 | 云浏览器 + "vault"凭据注入，把登录态当基础设施 | 云端服务商形态，不是本机 I/O 层 |
| Index (lmnr) | ? | Py | 2025 年 WebVoyager 榜单靠前的开源 agent | 同上，是 agent 不是 I/O 层 |

**共同点**：观察层都做了重活（DOM/a11y/视觉），**输入层几乎都是 Playwright 的 `click()`**——`isTrusted` 也是 true（CDP Input 事件本身可信），但轨迹是"瞬移 + 0 延迟"，没有人类轨迹那一层。

## 2. MCP 服务器（LLM 直接拿工具，不写代码）

| 项目 | star | 强在哪 | 和我们的差别 |
|---|---|---|---|
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 59.1k | Chrome 官方；基于 Puppeteer；带性能 trace / 网络分析 | 定位是"给 coding agent 调试页面"；可见浏览器；快照是 a11y + 控制台，不是给人看的 outline |
| [playwright-mcp](https://github.com/microsoft/playwright-mcp) | 40.1k | 微软官方；a11y 快照 + `ref` 指针，工具面成熟 | 同上，可见窗口；输入是 Playwright 默认行为 |
| [oss-invisible/playwright_mcp](https://github.com/oss-invisible/playwright_mcp) | 858 | **最像我们的邻居**：隐身 Firefox 内核 + "隐藏桌面（EnumWindows 看不见）" + 与微软版同款工具面 | 依赖 Playwright 的分叉内核（不透明补丁集，供应链风险）；Firefox 血统；仍是"库"而非原生 CDP |
| [monkbrowse](https://github.com/monkfromearth/monkbrowse) | ? | **身份维度的另一端**：Chrome 扩展 + 本地 WebSocket，直接驱动**你已登录的真实 Chrome**，一个端口一个 profile | 浏览器必须可见、会抢焦点；输入是最朴素的 JS 驱动；无沙箱隔离。这条"直接驱动"在 Chrome 136+ 已不可行：默认 profile 禁调试端口；127+ 的 v20 App-Bound 又让复制 profile 解不开（v0.16 实测 503 → 0，见 D27） |

> `oss-invisible` 那条值得单拎出来：它在 release note 里明确写了 "headless=True puts the window on a hidden desktop that EnumWindows does not see"——和我们 `isolated` 模式用的是同一个 Win32 技巧（非输入桌面）。这算一个**外部佐证**：这条路不是我们瞎想出来的，业界也在用。差别是它靠分叉 Firefox + 巨量 JS 补丁，我们靠原生 CDP + 不改内核。

## 3. 云浏览器 / 浏览器基础设施

[Steel](https://github.com/steel-dev/steel-browser)（8.0k, Apache-2.0）、Browserbase、Hyperbrowser、Anchor、Kernel、Notte Cloud。

- 思路：把浏览器塞进别人的容器，反爬、并发、会话录制都帮你搞定。
- **和 Ipsenav 是路线之争**：它们解决"机器不该被识别"，我们解决"用这台真机、用这个人自己的身份去看"。用云的代价是 IP 段、机房指纹、登录态全在新环境里，很多站反而更难过；好处是扩展性和并发。
- 我们的约束"不干扰用户"在云上自动成立，但"真实互联网身份"没了——这两者不可兼得，我们选了后者。

## 4. Agentic 浏览器（产品形态）

[BrowserOS](https://github.com/browseros-ai/BrowserOS)（14.5k, AGPL, Chromium 分支，Rust 外壳）、Perplexity Comet、ChatGPT Atlas、Dia、Opera Neon、Fellou、Claude for Chrome（扩展）。

- 共同点：**用户看得见**的浏览器，agent 在旁边一个侧栏里干活；身份天然真实（就是用户在用的浏览器和登录态）。
- 代价：抢焦点、抢屏幕、用户被迫看着；扩展权限模型下输入能力有限（多数只能 `element.click()` / `dispatchEvent`）。
- 结论：这条路和"后台静默干活"是互斥的；Ipsenav 的 `--headed` 模式才对应它们的形态。

## 5. 隐身 / 反检测层（不是 I/O 层，但是绕不开的地基）

| 项目 | star | 做法 | 代价 |
|---|---|---|---|
| [Camoufox](https://github.com/daijro/camoufox) | 13.6k | 改 Firefox 内核（C 层）+ 指纹注入，Playwright 可驱动 | 分叉内核；不是 Chrome 血统；更新跟着 Firefox |
| [nodriver](https://github.com/ultrafunkamsterdam/nodriver) | 5.0k | 剥离 webdriver 痕迹，直连 CDP | 只解决"启动痕迹"，不解决输入/观察 |
| patchright / rebrowser-patches / undetected-chromedriver | — | 给 Playwright/Puppeteer/Selenium **打补丁**去掉自动化痕迹 | 补丁随上游版本漂移，维护成本高；本质是"补丁对抗" |

我们的路线：**不打补丁，直接不发那些会暴露的信号**（`src/cdp.js` 裸协议 + 不注入 `Runtime.enable` 之外的东西）。代价是功能面窄，好处是不用追着上游版本打补丁。

## 6. 人类化输入库（我们 `src/human.js` 的同类）

| 项目 | star | 做法 |
|---|---|---|
| [ghost-cursor](https://github.com/xetera/ghost-cursor) | 1.6k | 贝塞尔/过冲 + 修正算法生成鼠标点，Puppeteer 用 |
| WindMouse（pyclick 等） | — | 物理引力模型，老牌"像人"算法 |
| humanize / human-curve 之类 | — | 打字节奏、停顿、抖动 |

- 它们只解决"鼠标像人"，**没有观察层、没有会话层**，是零件不是整机。
- 我们 `human.js` 的差别：轨迹 + 事件节奏 + 落点抖动一起做，并且和 `act()` 的 `timing.events` / `deviationMs` 打通，可测量、可断言（自我检查里跑的是真实数字）。

## 7. 桌面 / computer-use 智能体（"给它一台机器"）

| 项目 | star | 做法 |
|---|---|---|
| [Bytebot](https://github.com/bytebot-ai/bytebot) | 11.1k（已归档） | Docker 里一整套 Ubuntu 桌面，agent 用截图 + 鼠标坐标操作 |
| AutoGLM（智谱） | — | 云端"智能体电脑/手机"，GUI 操作 |
| UI-TARS / OmniParser | — | 视觉 grounding 模型（找可点区域） |
| Anthropic Computer Use / OpenAI Operator | — | 通用桌面控制协议 |

- Bytebot 是**理念上离我们最近的**：不在用户的桌面上干活，而是给它一台"影子机器"。
- 但它必须 Docker + Linux 桌面 + 视觉模型（每步截图，慢、贵）；我们在本机用隐藏桌面 + DOM 观察，省掉整个虚拟机。

## 8. 逐维对照（Ipsenav vs 邻居）

| 维度 | Ipsenav | chrome-devtools-mcp / playwright-mcp | browser-use / Stagehand | oss-invisible | monkbrowse | Bytebot |
|---|---|---|---|---|---|---|
| 观察 | outline（人读的层级大纲）+ focus/cursor/semantic/ocr/thumb | a11y 树 + ref | DOM 序列化 | a11y 树 + ref | DOM | 纯截图 |
| 输入 | 原生 CDP `Input.*` + 人类轨迹/节奏 | Playwright 点击（可信但瞬移） | 同左 | Playwright 点击 | JS 驱动 | OS 级 SendInput（坐标） |
| 身份 | 临时 profile 默认；`--profile` 持久；v0.16 可从真实 Chrome 导入登录态（扩展导出 cookie），v0.17 起也可在内置临时窗口里登录后复制（D28） | 一次性/临时 | 一次性 | 一次性 | **用户真实 Chrome** | 容器内全新 |
| 隐蔽 | 不发多余信号，不改内核 | 有 Playwright 痕迹 | 有 | 分叉 Firefox 补丁 | 无（真浏览器） | 容器指纹 |
| 不干扰 | **隐藏桌面（isolated 默认）** | 可见 | 可见/headless | **隐藏桌面** | 可见、抢焦点 | 容器（不占本机） |
| 依赖 | **零 npm 依赖，Node ≥22** | 一堆 | 一堆 | Playwright 分叉 | Chrome 扩展 | Docker + 虚拟机 |
| 会话自愈 | ✅ 同 profile 重开、回 lastUrl、不重放动作 | ❌ | 部分 | ? | ? | ? |

## 9. 结论

1. **没有任何一个开源项目同时满足"本机 + 零依赖 + 非侵入 + 人类等价输入"。** 单点都有比我们强的：观察不如 browser-use/Skyvern 成熟，隐蔽不如 Camoufox，身份真实性不如 monkbrowse，扩展性不如云。
2. **"隐藏桌面"这招有人验证过**（oss-invisible），但对方是用分叉浏览器换来的；我们用原生 CDP + 不改内核，代价是只能动一个我们自己启动的 Chrome。身份维度用"从真实 Chrome 导入登录态"补（v0.16 扩展导出 cookie；v0.17 内置临时窗口登录后复制），而不是接管用户的浏览器——后者在 Chrome 136+ 已不可行，见 D27/D28。
3. **我们真正的差异化在"工程契约"而不是单点技术**：可信输入的可测量性（`deviationMs`、`timing.events`）、会话自愈不重放、`cleanup` 不删用户 profile、零依赖可审计。这些在别的项目里基本没人当一等公民。
4. **命名**：已经有两个同名物——一家商业产品叫 "Browsim（利用 AI Web 自动化，第三方推广文提到，未见官网存活）"，另有一个捷克硕士论文项目也叫 Browsim（webdriver 模拟器，`is.muni.cz` 论文 PDF）。**2026-11-24 决定改名为 `ipsenav`**（`ipse`「本人」+ `navis`「航行」）：旧名在 npm 上虽然空着，但检索前缀已被上面两个同名物占住，改名等于把检索面清零。撞名与取舍见 [12-naming.md](12-naming.md) 与 [04-decisions.md](04-decisions.md) D23。

## 10. 可以直接抄的点（按性价比排序）

| # | 点 | 来源 | 状态 |
|---|---|---|---|
| 1 | `ref=e12` 短 id | playwright-mcp / chrome-devtools-mcp | **已有**：`e1..eN`，每次观察失效并清空 |
| 2 | `extract` 三动词 | Stagehand | **v0.15 已抄**（确定性版：fields/table/links/text，不接模型；D25） |
| 3 | DOM 压缩 | browser-use | **部分**：`outline` 本身就是压缩档；v0.15 补 `compact`（≤60 个可交互节点） |
| 4 | vault 凭据独立存放 | Notte | **v0.15 已抄**（DPAPI `CurrentUser` + `<state>/vault.json`，与 profile 分离；D26） |
| 5 | 过冲/修正 | ghost-cursor | **v0.15 已抄**（含非均匀步进；`dt` 离散度 0.17 → 0.55；D24） |
| 6 | 双通道降级（视觉 → DOM） | Skyvern | **未做**：目前只有 OCR → 可点击 `o*` ref，属"文字通道"；真正的视觉定位要等 L3 帧流 |
| 7 | 登录态从真实浏览器搬进来 | monkbrowse / Notte | **v0.16/v0.17 部分抄**：扩展 `chrome.cookies` 导出 → `Storage.setCookies` 写进持久 profile（`login --file`）；或自启一个可见临时浏览器（关闭即删），用户登录后直接读 cookie（`login --browser`，D28）；**不 attach**——Chrome 136+ 默认 profile 禁调试、127+ v20 App-Bound 让复制品解不开（D27） |

缝合原则：只抄不破坏"零依赖 / 可审计 / 不干扰用户"的部分。内核补丁（Camoufox、patchright）、云浏览器、Playwright 热路径仍未碰，理由见 [04-decisions.md](04-decisions.md) 的已否决清单。

## 11. 未验证 / 待补

- Fellou、Comet、Atlas 的实际输入能力（是否只走扩展 API）——未实测。
- `oss-invisible` 的隐藏桌面实现细节（是否和我们一样用非输入桌面、是否影响 EnumWindows/截图）——只有 release note 一句话。
- 各家在 Cloudflare Turnstile 下的实际通过率——没有任何公开基准，我们自己那次 trow.cc 3/3 是唯一一手数据。
