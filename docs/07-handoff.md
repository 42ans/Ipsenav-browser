# 07 · 交接说明

> 本文档回答：下个接手的 LLM 该读什么、先做什么、别做什么。

> **2026-12-17：仓库已彻底拆成两个。** 本仓库只维护 `ipsenav-browser-core`；DSH 插件、插件测试 / CI 与 `market/` 索引在
> [42ans/dsh-plugin-ipsenav-browser](https://github.com/42ans/dsh-plugin-ipsenav-browser)。下文 2026-12-17 之前出现的
> `plugins/dsh-plugin-ipsenav-browser/`、插件相对路径与“两个包同仓”的描述都是拆分前的历史；当前目录树与发布流程
> 以根 `AGENTS.md`、[14-release.md](14-release.md) 与 D44 为准。
> 本地提交号、测试结果、本机 profile 链接和**周末统一发布待办**都单独记在
> [15-repository-split.md](15-repository-split.md)；上下文压缩后先读它。

## 你接手的是什么

**Ipsenav：给 LLM 的人类等价浏览器 I/O 层。**

当前状态：**MVP 可运行（v0.23.0，零依赖）**。`src/` 是可执行实现，`docs/` 仍在描述长期方向；两者不一致时，先看 [mvp.md](mvp.md) 的实测，再谈设计。

> 2026-12-17（插件 0.13.0，仍未发布）：**搜索/抓取在自动恢复后重试一次**——`ipsenav_search` 把 core 自动恢复返回的 `executed:0`、`steps:[]`、顶层 `SESSION_LOST` 误当成普通导航失败（兜底成“打不开：导航失败”），既丢掉真实原因也不重试。新增 `act-result.js` 区分步骤内错误与步骤前恢复；搜索（导航或求值中断都重新导航）与 webfetch 各安全重试一次并标 `recovered:true`；连续中断保留 core 原因并停止。一般 `ipsenav_act` 仍不重放。已实测：杀死 work profile 浏览器主进程后搜索返回 5 条结果、webfetch 返回 example.com 标题，均带 `recovered:true`。详见 D43。`package.json` 的 `dsh.bundle` 在插件目录里声明，根目录的 core 包按设计不声明。

> 2026-12-16（插件 0.13.0，未发布）：**DSH 0.3 适配 + 搜索修复**——旧 `engines.dsh` 范围 `>=0.2.2-rc.5 <0.3.0` 会拒绝正式版 0.3.0；改为 `^0.3.0-rc.3`，并在 DSH 0.3.0-rc.3 实测 13 个工具、随包 skill、设置槽与 volatile 重建均正常（D42）。`ipsenav_search` 拆到 `search.js`，只保留 bing / chinaso / brave / duckduckgo / ecosia / google；URL 用 URLSearchParams，Bing 只带 q、不带 count；结果用 textContent 读并轮询最多 3 秒；失败冷却 10 分钟、记住上次成功引擎；显式 engine 只试一个。工作脚本新增 `{{param:plus}}`，Bing 直接链接用 `+` 编码空格。新增 9 项搜索单测；全量 225 项（首轮 212 通过 / 8 项浏览器启动超时、录屏帧数、OCR 可用性失败 / 5 跳过），失败文件串行重跑后原失败用例都通过，`test/recovery.test.js` 单跑 9/9 通过。详见 D42；还未发布。

> v0.23.0 / 插件 0.12.0（2026-12-13）：**断言层 + 开发者工具 + 移动端视口 + 文本定位重写 + 换行即回车**——`act` 新增 `assert`（失败 `ASSERTION_FAILED`，CLI 非零退出就是 CI 入口，D41）与 `devtools`（`console` / `logs` / `network` / `clear`）；`session` 补 `setViewport`（`device` 预设 `iphone-13` / `iphone-se` / `pixel-5` / `ipad-mini`，给视口 + DPR + touch，UA 仍由调用方决定）；`resolveText` 重写，修正 `matches` 的计数语义，多命中时返回 `candidates`（含可直接用的 `selector`），不再猜一个。打字层：`text` 里的真换行发一次完整的 `rawKeyDown → char → keyUp`，`fill "搜索词\n"` 一步完成“填 + 提交”，结果多给 `lines` / `enters`；**本层不做二次转义**（`text` 已是 JSON 解码后的明文，`C:\temp` 就是字面反斜杠），skill §4 与 `ipsenav_act` 描述都点名提醒。插件工具 **9 → 13**（`ipsenav_webfetch` / `ipsenav_search` / `ipsenav_script` / `ipsenav_devtools`），脚本层同步支持 `assert` / `devtools`。`bin` 改为规范化后的 `src/cli.js`，发布时不再触发 npm 的规范化警告。测试 **216 项**（208 过 / 3 项并发争用失败 / 5 跳过；三个失败项单跑 21/21 全过）。已发 npm（core 0.23.0 / 插件 0.12.0）、tag + Release 带两个 tgz 附件、`market/index.json` 刷到 0.12.0；npm 2FA 是安全密钥，发布走浏览器授权换一次性 token，见 [14-release.md](14-release.md) 第五节第 0 小节。

> 对外化（2026-12-06）：**README 改成对外口径 + 新增 `AGENTS.md`**——README 去掉内部版本演进日志、决策编号、文档地图与「推荐阅读顺序」，只留「是什么 / 能力 / 安装 / 快速开始 / 源码结构 / 要求 / 边界 / 术语 / 许可」；`docs/` 与仓库一并公开，但两者都不许出现本机路径、用户名、真实邮箱（已复查）。给 AI 与协作者的一页说明放进仓库根的 `AGENTS.md`（结构、约定、版本与发布、铁律、文档地图），交接细节仍以本文为准。版本升到 core **0.22.1** / 插件 **0.10.1**（README 变了，重发一次让 npm 页面同步）。

> 插件索引（2026-12-06）：`market/index.json` + `market/icons/ipsenav.svg` 已按 DSH 的 format 1 写好并验过
> （`@deepseek-ai/dsh-plugin-market-index` 的 `parseMarketIndex`），用 jsDelivr 的 `@main` 地址就能被「发现」读到；
> 发完插件跑 `node market/build.mjs` 刷新版本列表。`market/` 不进 npm 包。见 [14-release.md](14-release.md) 第七节。

> 发布定稿（2026-12-06）：**docs 不进包 + 本机信息清零 + 描述强调仿真与拟人**——两个 `package.json` 的 `files` 去掉 `docs/`（根包 95→**79 文件 / 341→196 KB**，插件 56 KB 不变）；补 `repository`（插件带 `"directory": "plugins/dsh-plugin-ipsenav-browser"`）、`homepage`（`https://www.42ans.com/ipsenav`）与 `bugs`；description 改为强调「Chrome 指纹仿真 + 拟人输入与时序」，插件关键词补 `fingerprint` / `human-like`。仓库里把本机绝对路径、Windows 用户名、npx 缓存哈希这类信息抹成 `<repo>` / `%USERPROFILE%` / `<npx-hash>`，源码注释里对 `docs/` 的引用改成说明原因；用 `git filter-branch` 把历史里同样出现过的路径一并改写后强推。v0.22.0 的 Release 曾包含 `docs/` 的包，已删除并改为重发不含 `docs/` 的 `v0.22.1`（core 79 文件 / 190 KB，插件 26 文件 / 56 KB）。

> 发布前整理（2026-12-06）：**插件目录改名 + 作者改写 + 仓库定名**——插件从 `dsh/` 改名为 `plugins/dsh-plugin-ipsenav-browser/`，因为插件市场（awesome-dsh-plugin）的 CI 只从仓库根或 `packages/`、`plugins/`、`apps/` 子包读 `package.json`；profile `web` 的 `link:` 已同步指向新路径。仓库 18 个 commit 的作者由占位 `Ipsenav Dev <dev@ipsenav.local>` 改写为 `42ans <347219639+42ans@users.noreply.github.com>`（当时无远程，改写零风险；用 GitHub noreply 形式，贡献图认领且不暴露真实邮箱）。仓库定名 `42ans/Ipsenav-browser`，保持 monorepo 不拆（理由见 [14-release.md](14-release.md) 第九节）。gh CLI 2.106.1 装在 `%LOCALAPPDATA%\Programs\gh`。

> v0.22.0 发布准备（2026-12-06）：**插件可发布 + 脚手架清理**——插件去掉 `private`、补 `engines.dsh`（`>=0.2.2-rc.5 <0.3.0`）与 `ipsenav-browser-core@^0.22.0` 依赖；核心按「设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 core → 同仓库的 core」解析，不再硬编码 `<repo>`，全找不到时报 `CORE_NOT_FOUND`。`out/`（1.1MB / 109 项）删除，其中指纹证据迁到 `docs/evidence/fingerprint/`（只进仓库、不进 npm 包）；两个 README 补安装章节；新增 [14-release.md](14-release.md) 与 D40。测试 **192 项**（首轮 189 过 + 2 跳过 + 1 项轨迹时序抖动——当时并发在跑打包，单跑 `test/session.test.js` 18/18 过）。`npm pack --dry-run`：根包 79 文件 / 196KB（不含 `docs/`），插件 26 文件 / 56KB，都不含 `docs/`、`package-lock.json`、`node_modules`。

> v0.22.0 / 插件 0.10.0：**包拆分 + DSH 显示名**——根包改为 `ipsenav-browser-core`（浏览器引擎 + CLI），DSH 适配层改为 `dsh-plugin-ipsenav-browser`。插件在 DSH 里显示 **Ipsenav 浏览器 / Ipsenav Browser**，由 `locale/<lang>.json` 的 `meta.title` 提供；`package.json` 必须保留 `"./locale/*.json": "./locale/*.json"` 导出，否则 DSH 会静默回退到包名。插件目录、profile 安装与 `plugins.row.config` 键同步更新；`test/dsh-plugin.test.js` 增加包名、显示名与 locale 导出断言，全量 **191 项**。

> v0.21.2 / 插件 0.9.1：**`clip` 数组语法糖 + 插件页横向 Logo 居中**——插件工具 schema 一直把 `clip` 写成 `[x,y,width,height]`，模型也按数组调用，但 CLI 的 `normalizeClip` 之前只认 `{x,y,width,height}`，于是报 `INVALID_ARGUMENT`。现在两种写法都归一化，报错文案同时列出两种形式；`test/media.test.js` 新增 1 项，全量 **190 项**（188 过 + 2 跳过）。插件 README 顶部保留同一版横向 Logo，但改为居中、不特意放大：DSH 的详情文档会 `omitHtml`，裸 HTML 被省略，所以用一块透明的 1600×90 宽画布把横向 Logo 画在正中，图片按内容宽缩放时自然居中（内容栏 950px 时约 240px 宽、29px 高）。见 D38。

> v0.9.0（插件）：**设置页 + GPL-3.0-or-later + 42ANS 品牌**——Plugins 页的 `plugins.row.config` 里可改仓库地址 / 默认 Profile / 截图录屏目录 / act 超时 / 预打开；五个字段都是 volatile，保存后插件不重挂、立即生效，运行时按新配置重建浏览器会话（预打开时立即重开，否则下次调用）。项目改为 GPLv3 或更高版本，根目录与插件各放 `LICENSE`；设置页页脚用 42ANS WORKSHOP 单行 Logo，README 顶部用 180px 小尺寸。新增 `test/dsh-plugin.test.js` 2 项，当时全量 **189 项**（187 过 + 2 跳过）。见 D37。

> v0.21.1：**DOM 看不到的控件，`point` 是第五级（核心 / 插件 0.8.1）**——测试 LLM 在 Turnstile 上发现：`observe` 整页 0 可交互，`frame.list` 只有 `about:blank` 探针，`{op:"click", x, y}` 报错；改用 `{op:"click", point:[478,341]}` 后 25 个真实事件点中。根因是跨域 iframe（OOPIF）不在顶层 `frame.list` / AX 树里。现在手册把 `point:[x,y]` 写成 ref → selector → role+name → text 之后的第五级（顶层视口 CSS 像素；截图 1:1，thumb 除以 `image.scale`），`compact` 0 可交互、`focus` 零命中且无可交互节点、`frame.list` 只剩探针时都直接提示"截图 + point"；`x`/`y` 报错直接指向 `point:[x,y]`。跨域 iframe 实测：compact **0**、frame.list **1 个 frame**、point 点击 **29 个事件**、子 frame `postMessage` 回 `clicked`。测试 **187 项**（185 过 + 2 跳过，59.7s）。见 D3 补充与 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 16 节。

> v0.21.0：**LLM 使用手册 + 检索优先的观察（核心 / 插件 0.8.0）**——插件随包注册 skill **`ipsenav-browser`**（`ctx.skills.register`，按需加载，不占每次请求上下文），把默认流程写成"先 `focus` 找、`compact` 拿 ref、`act` 按 ref 操作、`extract` 读数据；`eval` 只读数据"。`observe` 补 `maxChars` 字符预算；文本定位优先可交互控件（修复"点同名标题/包裹层没反应"），并在 `click`/`fill` 结果的 `hint` 里直接给出下一步（改用 ref）。实测：form 页 compact **651B** vs outline **2273B**，long 页 **756B** vs **5558B**；`focus:"登录|提交"` 只回 4 条；`maxChars:1500` 把 dense 页 focus 压到 6 节点 / 1372 字符；同文标题+按钮的页面从点 `<span>` 改为点按钮。测试 **186 项**（184 过 + 2 跳过，55.0s）。见 D36 与 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 15 节。

> v0.20.0：**扩展 UI 可操作（核心）/ 插件 0.7.0**——`navigate` 与 `tab.open` 允许 `chrome-extension://`，`extensions.install/list` 返回 `pages`（popup/options/sidePanel）；活动标签被外部关掉（如扩展工具栏弹窗失焦）时自动切到另一个标签并报 `TARGET_GONE`，不再把会话卡在失效 CDP target 上。插件新增 `ipsenav_extension {action:"popup"}`：从扩展页调 `chrome.action.openPopup()` 再切到真正的工具栏弹窗（实测 viewport 244×114、click 生效、截图为 244×132 PNG）。能操作：content script DOM（含 open shadow root）、扩展页、工具栏弹窗；够不到：`chrome.commands` 快捷键、原生右键菜单、产品外壳。见 D35 与 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md) 第 14 节。测试 **184 项**（182 过 + 2 跳过；新增断言，无新增用例；插件行为用真实调用验证）。

> v0.19.0：**截图与录屏**——`screenshot` 补 `selector` / `clip` / `scale` / `jpeg`，`fullPage` 改按布局尺寸裁（超 16384px 单边或 64M 像素截断并标 `clamped`），尺寸由图片头回填；新增 `record.start/stop/status`：CDP screencast 取帧 → 同一个浏览器的**离屏窗口**里 WebCodecs(VP8) 编码 → 自写 WebM 封装（`Duration`/`Cues`，时长正确、能拖进度条）。插件到 **0.5.0 / 8 个工具**（+`ipsenav_screenshot` / `ipsenav_record`）；录屏不新增可见标签、不抢焦点、不需要 ffmpeg。为什么不用 MediaRecorder、后台标签为什么不出块、首个编码器 4.6s → 软件编码 16ms，见 D33。测试 **183 项**（181 过 + 2 跳过）。

> v0.17.0：**内置登录窗口 + 旧名清理**——`ipsenav login --profile <name> --browser` 打开一个我们自己的可见临时浏览器（`profiles/temp/run-*`，关闭即删），用户在里面登录后回车，CDP 读 cookie 写进持久 profile；RPC `login.begin/commit/cancel` 供宿主做"登录按钮 + 完成按钮"。只复制 cookie，不保存用户名/密码、不复制历史；session cookie 导入时改成 30 天过期（否则关浏览器就丢）。扩展导出入口（D27）不变。同时 D23 旧名兼容层按计划移除：旧 env 前缀 / 旧 bin / 旧类名 / 旧状态目录 / 旧锁都不再识别，运行时旧名 0 处。测试 **173 项**（新增 4 项 login-browser，identity 8→4）。见 D28。

> v0.16.0：**登录态导入**——用户日常 Chrome 装一次 MV3 扩展 `extensions/login-export`，点一下导出 `chrome.cookies`；`ipsenav login --profile <name>` 把 cookie 写进我们自己的持久 profile，AI 不需要密码，也不 attach 用户窗口。测试 **173 项**（新增 6 项：Chrome 加载扩展导出再导入（pinned CfT）、页面收到 cookie、跨重启保留、`--replace`、CLI 删源文件、解析/上限）。为什么不能复制 profile / 不能 attach：Chrome 127+ v20 App-Bound Encryption（实测 503 条 → 0 条可读）+ Chrome 136+ 默认 profile 禁调试端口，见 D27。旧名兼容层已在 0.17.0 移除（D23）。

> v0.15.0：**三批缝合**（[11-landscape.md](11-landscape.md) 第 10 节）——(1) 拟人：`human.js` 长距离过冲 + 小修正、步进非均匀，`actions.js` 按计划时间轴发送；`trace-report` 的 `dt` 离散度 **0.17 → 0.55**。(2) 契约：`extract`（fields/table/links/text，隔离世界、确定性、不接模型）+ `observe({level:"compact"})`（≤60 交互节点）。(3) 身份：`vault` 凭据库（DPAPI `CurrentUser`，`<state>/vault.json`，与 profile 分离）+ `fill({secret})`。测试 **167 项**。详见 [mvp.md](mvp.md)、[03-contract.md](03-contract.md) 与 D24/D25/D26。

> v0.14.0：**改名 Ipsenav**——包名、命令、环境变量前缀、状态目录、锁文件、隔离世界名、桌面名前缀统一为 `ipsenav`；旧名兼容一版（环境变量旧前缀、旧 bin、错误/客户端类别名、旧状态目录与锁），**已于 0.17.0 移除**（D23，原定 0.15.0，两次顺延）。工作区目录物理改名到 `<repo>` 后复验：`doctor` 显示新 workspace、state `.ipsenav`、pinned 157.0.8103.38 且 chrome 在 `.ipsenav\cache` 下；测试 **151/151**（约 114s；首轮 1 次 CDP 瞬断，复跑全绿）；`self-check` **29/29**；`observe example.com` 8 节点 / 2,478B。旧名残留 43 处 / 10 个文件（0.17.0 已清零）。详见 [mvp.md](mvp.md) 与 D23。

> v0.13.0：**会话自愈**——浏览器进程被杀/崩溃后，下一次 `act`/`observe`/`state` 自动在同一 profile 上重启并回到中断前 URL；`act` 返回 `SESSION_LOST` + `executed:0`，**绝不重放步骤**。`recover:false` 可关，RPC `session.recover` 可显式恢复；失败后禁用自动恢复，避免反复起浏览器。只恢复活跃标签；会话级 cookie、表单、滚动/历史、下载与对话框不恢复。新增 9 个恢复用例（143 个测试），`self-check` 增加杀进程恢复演练（29 项）。见 [03-contract.md](03-contract.md) 与 D22。

> v0.12.0：**持久 profile**——`--profile <name>` / `Session.open({profile})` 把会话落到 `<state>/profiles/<name>/` 并跨会话保留登录态与扩展数据（扩展本身仍需每次加载）；不给名字仍是 `<state>/profiles/temp/run-*`，关闭即删。同名并发报 `PROFILE_BUSY`，死进程的锁自动接管；`profile list/rm`、`doctor`、`cleanup`（只清临时、不碰登录态）配套。顺带修掉"清理按 10 分钟一刀切会删持久目录"和"持久目录残留 `DevToolsActivePort` 会连旧端口"两个坑。详见 [03-contract.md](03-contract.md) 与 D21。默认行为**没有**改变；测试 134 个（新增 10 个 profile 用例）。

> v0.11.1：真实站点验证与两处导航/输入修复。本机公网可达（`example.com` 0.9s、`github.com` 5.4s、saucedemo 5.0s、chinanews 0.4s），`wikipedia.org`/`news.ycombinator.com`/`clients2.google.com` 属被阻断站点。saucedemo 登录 4 步 14.2s；chinanews 首页 `outline` 933 节点 3.3KB 4.4s。修掉：导航早失败时加载定时器不取消（进程白等 20s + 未处理拒绝堆栈）、`fill` 不认 `value` 别名（静默输入 0 字符）。测试 124 个。**不要再写"公网不可达"**，准确说法是"部分境外站点被阻断"。实测用的 API key 已由所有者删除（作废），文档只留占位符。

> v0.10.0：观察 v2（默认 `outline` 地图 + `focus` 全页检索 + `cursor` 分页 + `semantic` 兼容档）与 OCR（Windows 本地 WinRT / 外部命令兜底 / `ocrMatches` 可点击 ref）；默认路径不接模型。详见 [03-contract.md](03-contract.md) 与 D18/D19。
>
> v0.11.0：新增 **LLM observe（`level:"brief"`）**——确定性召回（关键词/IDF + OCR + 正文摘录）把证据压到 ≤8KB，模型只写自由文本摘要/分析；可点击的 `e*`/`o*` 由代码登记，不解析模型输出。默认不启用，需 `IPSENAV_LLM_*`；未配置 key 报 `UNSUPPORTED`。详见 [10-observer.md](10-observer.md) 与 D20。

> v0.9.0：开发者脚本（隔离世界/预注入/`script.*`）与扩展（目录/zip/crx/Web Store ID；启动时加载为主，`extensionRuntime` 可运行时安装/卸载）；详见 [09-extensions.md](09-extensions.md) 与 D16/D17。扩展默认不装、不做签名校验、只进一次性 profile。

> v0.8.0：输入只走 CDP，补齐键盘三段式、IME、指针参数、双击/三击、HTML5 投放、iframe、焦点；新增目标解析（selector/文本/角色）与 `locate`/`moveTo`/`clickAndWait`/`runUntil`/`waitForStable`。T1/T2/T3 正式否决（D14）。>
> v0.7.0：默认启动路径从 headless 换成**隔离桌面**——Chrome 有头跑在 Windows 非输入桌面上，窗口真实但不在操作者屏幕里。`--headless` 是无头兜底，`--headed` 才会弹窗。不要恢复"默认 headless"，也不要去改 Chromium 二进制，见 [04-decisions.md](04-decisions.md) D13。

> v0.6.1：默认关掉 `OmniboxEverywhere`（否则通知区/开始菜单会留痕），并给 `cleanup`/`self-check` 加了对应处理。不要把它重新打开，见 D12。

## 阅读顺序

```
README.md
  → 07-handoff.md（本文，先看进度与禁令）
  → 01-goal.md（要达成什么）
  → 02-architecture.md（怎么搭）
  → 03-contract.md（对外契约，最重要）
  → 04-decisions.md（别重开已否决的路）
  → 05-risks.md（先验证什么）
  → 06-roadmap.md（分几步）
  → 08-fingerprint.md（残余指纹与"要不要 T1"的结论）
```

## 当前进度

| 阶段 | 状态 |
|---|---|
| P0 验证 | 部分：V2（观察预算）有实测；V3 已完整审计（输入层 0 告警，v0.7 隔离桌面把环境类也清零，结论：不需要 T1，见 [08-fingerprint.md](08-fingerprint.md)）；V1/V4/V5 未跑（需要 Linux 环境） |
| P1 最小闭环 | 完成（Windows 路线）：固定版本 Chromium 可自下载安装，默认在隔离桌面上有头启动，CDP 链路已通；Xvfb + XTest 未做 |
| P2 契约实现 | 基本完成：`act`/`observe`/`extract`/`state` + 增量、遮挡、多标签、对话框、上传下载、历史、视口、拖拽（指针式 + HTML5 投放）、iframe、视觉层 L1/L2、事件订阅、目标解析与高阶工具、开发者脚本、扩展加载、**观察 v2（outline/focus/cursor）与 OCR**、**LLM brief（自由文本）**、**持久 profile（v0.12）**、**崩溃自愈（v0.13）**、**extract 与 compact（v0.15）**、**登录态导入（v0.16）**、**内置登录窗口（v0.17）**、**截图与录屏（v0.19）**；L3 实时帧流未做 |
| P3 拟人层 | 部分：轨迹与时序已可量化，滚动惯性已做；v0.8 补齐键盘/IME/指针细节；v0.15 补了过冲/修正与非均匀步进（`dt` 离散度 0.55）；**真人对照基线仍未采集**（`trace-report.js --human 20`） |
| P4 宿主集成 | **Host 插件 + 设置页在独立仓库**：[dsh-plugin-ipsenav-browser](https://github.com/42ans/dsh-plugin-ipsenav-browser)（`0.13.0` 本地未发布，**13 个** `ipsenav_*` 工具 + 1 个随包 skill `ipsenav-browser` + 一个 `plugins.row.config` 设置页），已装进 profile；`state`/`observe`/`act`/`extract`/`session` 与真实站点（42ans.com）登录态转移均实测通过；截图/录屏已实测（D33）；扩展安装（D34）与扩展 UI（`popup` / `pages` / `tab.*`，D35）已实测；使用手册与检索优先观察（D36）已实测；`point` 第五级与跨域 iframe 边界（v0.21.1）已实测；设置页与 GPL 许可（D37）已落地；`clip` 数组语法糖与插件页横向 Logo 居中（D38）已落地；会话面板 / 登录按钮未做 |
| P5 人头通道 | 未开始（隔离桌面已具备"切到 visible 就能接管"的基础） |

实现与实测见 [mvp.md](mvp.md)；痕迹体检见 [mvp.md](mvp.md) 第 6 节。

## 第一件事

> **2026-12-01 所有者调整了顺序：先搭 DSH 插件第一版**（见 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md)）；真人基线与游戏验收顺延到插件之后，仍然一次都没跑。
>
> **2026-12-01：插件第一版已落地并装上**（`plugins/dsh-plugin-ipsenav-browser/`，Host-only，6 个工具）。实测：`state` / `observe` / `act` / `extract` / `session` / `login begin→commit→cancel`；真实站点登录态转移已跑通（www.42ans.com：导入 2 条 cookie，新会话即为登录态）；CfT 测试版横幅已用 `--disable-infobars` 关掉（D29）；登录页跑在无痕 OTR 上下文（D30；`--incognito` 开关对新建 target 无效）。**弹可见窗口必须先得到用户明确同意**——验证时未经提醒弹过一次，用户明确要求不要再打扰。
>
> **2026-12-02：内嵌登录视图已撤回**（D32，插件 0.4.0）。D31 的帧 + 输入转发链路（`src/login-viewer.js`、插件 `viewer.js`/`client.js`、`login.view`/`login.input`/`login.navigate`、`IPSENAV_VIEWER_*`、`test/login-viewer.test.js`）全部删除；`login.begin` 只回 `surface:"window"`，登录就是 v0.17 的**可见**无痕窗口。撤回理由见 D32：**登录态归属**（WebUI 里 iframe 原生渲染 = 登录态在用户浏览器，插件两侧都读不到；磁盘 cookie 库被 App-Bound 挡住）、**站点拒绝被嵌入**（实测 `x-frame-options: DENY`；通用工具不能按站点写改写代理）、以及帧链路的维护面（`login.view` 单帧 42.1ms、5–8fps、IME 与坐标全要自己背）。插件回到纯 Host 半边。
>
> **2026-12-02：截图 + 录屏已落地**（D33，插件 **0.5.0**，工具 **8 个**）。`ipsenav_screenshot` 落盘整页/元素/裁剪截图并回路径与像素尺寸；`ipsenav_record` 录 `.webm`（screencast 取帧 → 同浏览器离屏窗口里 WebCodecs VP8 编码 → `src/webm.js` 自封容器，带 `Duration`/`Cues`，能拖进度条）。不要退回 MediaRecorder（无 Duration）、也不要把编码器塞进后台标签（只排队不出块）或被录页面（污染主世界、导航即失效）。默认落盘目录 `<临时目录>/ipsenav-dsh`，可用 `IPSENAV_DSH_MEDIA_DIR` 覆盖。
>
> **2026-12-02：扩展安装已开放给模型**（D34，插件 **0.6.0**，工具 **9 个**）。新增 `ipsenav_extension`（`list` / `install` / `remove`），来源支持解压目录 / `.zip` / `.crx` / 32 位 Web Store ID。默认会话不装扩展；第一次安装时关掉会话、用 `extensionRuntime:true` 重开（`--enable-unsafe-extension-debugging`）并记住来源，之后安装/卸载不再重开；会话重开时自动重装。系统 Chrome 137+ 已移除 `--load-extension`，所以只能走运行时 `Extensions.loadUnpacked`（Chrome 158 实测 7ms、content script 生效）。**不要**把"装进用户日常 Chrome"当成能程序化做的事——那仍然只能手动加载一次。
>
> **2026-12-02：扩展 UI 可操作**（D35，核心 **0.20.0** / 插件 **0.7.0**）。核心放开 `chrome-extension://` 导航、`extensions.*` 返回 `pages`、活动标签被外部关掉时自动切目标；插件给 `ipsenav_extension` 加 `popup`（`chrome.action.openPopup()` → 找新 target → 切过去），并在 `ipsenav_act` 描述里补 `tab.list/open/switch/close` / `eval`。实测：content script UI 与 open shadow root 可点；扩展页当标签可驱动；真工具栏弹窗 viewport 244×114、click 生效、截图 244×132 PNG；弹窗失焦即关（target 失效，再调 `popup` 可重开）。够不到：`chrome.commands` 快捷键、原生右键菜单、地址栏/书签栏。弹窗关闭瞬间恢复出的标签 AX 树可能为空，已用 80ms + 二次 `Page.bringToFront` 修掉——别再直接去掉这段等待。

**v0.17 之后，优先级仍是"验收"而不是"再加原语"：** 拟人、抽取、凭据、登录态（两种入口）已落地，但 01-goal 的验收基准（恐龙 30 秒 + 与人类不可区分）一次都没跑过。登录态只是让"真实站点验收"这条路更容易走（不用每次手登），不改变验收次序。下一步：

1. **真人基线**——`scripts/trace-report.js --human 20` 采一段真人操作，把 `dt` 分布 / 移动密度 / 停顿时长与 T0 做统计对照；这是 P3 退出条件唯一缺的一手数据；
2. **游戏验收 harness**——恐龙或自建 canvas fixture：30 秒存活 + 回放事件序列对比，顺带量"感知-决策-动作"闭环频率（至今未测）；需要先决定用 L3 帧流还是带时间轴的动作序列盲打；
3. **核心稳健性**——并发多会话实测、代理配置（会话崩溃自愈已在 v0.13 落地：同 profile 重启、回原 URL、不重放动作）；
4. **扩展常驻**——插件 0.6.0 已能让模型给会话装扩展（运行时 `Extensions.loadUnpacked`，会话重开自动重装），0.7.0 起扩展 UI 也能操作（D35），但插件进程重启后清单不保留；持久 profile 下 Chrome 仍不会自动加载 unpacked 扩展（v0.12 实测）；要让"装一次可复用"真正成立，需要扩展缓存 + 启动策略，并补 Web Store 可达环境的验证；
5. **跨平台**——Linux 用 Xvfb、macOS 用无窗口合成，先 spike 再决定；
6. **DSH 适配器**——已在独立仓库 [42ans/dsh-plugin-ipsenav-browser](https://github.com/42ans/dsh-plugin-ipsenav-browser) 维护（当前 13 个工具；历史见 [13-dsh-plugin-brief.md](13-dsh-plugin-brief.md)）：Host 插件 + 设置页、单会话；下一步是会话面板 / 登录按钮、多会话并发，以及在真实站点上验证 `login commit`；
7. **观察者接口（可选，宿主侧）**——用 outline/compact/focus/cursor/ocr 驱动外部摘要/选焦模型；核心保持零模型、零依赖；
8. **LLM observe 真实 API 验证**——v0.11 已用 `deepseek-flash` 跑过 8 个任务（概括/大页检索/OCR/整页总结/新闻检索/长文摘要/深层条款/负面问题，合计 10,079 tokens，约 2–3 分钱）；负面问题未编造。样本仍小，下一步扩大页面类型与问题类型，重点看证据截断时的召回质量。

## 禁令清单

不要做这些，它们已经被论证过：

| 禁令 | 原因 |
|---|---|
| 不要引入 AT-SPI / D-Bus 读浏览器 UI | 见 [04-decisions.md](04-decisions.md) R1 |
| 不要做 Chrome 产品外壳 | 见 R2 |
| 不要用纯 headless 作主路径 | 见 R3；主路径是 D13 隔离桌面 |
| 不要恢复 T1/T2/T3（OS 输入 / 容器 / 内核改造） | 见 D14：Windows 上不可兼得、本机无验证条件、页面侧收益为 0 |
| 不要默认安装扩展或信任未校验的 CRX | 扩展是任意代码；默认不装、只进一次性 profile、官方端点优先、任意 URL 需显式 allowUntrusted；见 D17 |
| 不要给 `script.*` 加上跨会话持久化 | 脚本是会话级能力；持久化要先做 profile 设计 |
| 不要把持久 profile 做成默认 | 默认必须是"用完即删"：0 残留、"不打扰用户"、测试可重复都依赖它；持久只在 `--profile` 时发生，见 D21 |
| 不要让两个会话共用同一个 profile | 同名并发会抢标签页和焦点；第二个必须 `PROFILE_BUSY`，不要改成静默复用或排队 |
| 不要在恢复后自动重放 `act` 步骤 | 重复提交/重复点击比崩溃更严重；恢复只重建浏览器，返回 `executed:0`，要不要重发由调用方决定，见 D22 |
| 不要"恢复"多标签、表单、滚动或会话级 cookie | 进程死了这些本来就在内存里；只回活跃标签 URL，其余如实报告，不要伪造完整现场 |
| 不要把恢复做成静默换 profile | 恢复必须落在同一个 profile 上，否则用户会莫名丢登录态；换身份只能显式开新会话 |
| 不要把 `profiles/<name>` 放进任何"顺手清理"逻辑 | 里面是登录态；只有 `profile rm` 能删；`cleanup` 与自动 sweep 只碰 `profiles/temp/run-*` 和旧版 `run-*` |
| 不要改 Chromium 源码/二进制来"去掉 headless" | 预编译 + sha256 钉死；重建不可行，改字符串治不了环境差异，见 D13 |
| 不要把 Playwright 放进热路径 | 见 R4 |
| 不要用 browser-use 类自主 agent 当核心 | 见 R5 |
| 不要用 Windows `SendInput` 当主方案 | 见 R6 |
| 不要把原始 HTML 当观察输出 | 见 R7 |
| 不要把默认观察改回"一次倒 200 节点" | 默认 `outline` 是 v0.10 的渐进式披露；全量用 `level:"semantic"`，见 D18 |
| 不要把 LLM 做成默认路径或硬依赖 / 内置 key | v0.11 的 `brief` 是可选模块：不配置 key 不联网、默认 outline/focus 不受影响；见 D20 |
| 不要要求 LLM 输出 JSON/工具调用/refs | 结构化由代码负责；模型只做自由文本摘要/分析，见 D20 |
| 不要把 LLM key 放命令行参数 | 会进进程列表/历史；只用环境变量或 SDK 内存配置 |
| 不要把任何历史 API key 写进文档/代码/测试 | 2026-11-12 实测用的 key 已被所有者删除（作废）；仓库与 `.ipsenav` 均无 key，文档只留 `sk-...` 占位符 |
| 不要默认开启 OCR / 把 OCR 当理解 | OCR 约 0.4–0.8s 且只给文字与框；默认关闭，图标/布局语义不在能力内 |
| 不要做成 35 个工具 | 原语约 20 个封顶，见 [03-contract.md](03-contract.md) |
| 不要为游戏做特化 | 游戏是验收基准，不是产品 |
| 不要把凭据写进 profile、act 返回值或日志 | 凭据走 `vault`（DPAPI，独立文件）；`vault.list` 永不回明文，`act` 结果不带密文，见 D26 |
| 不要把 `extract` 改成"模型 + schema"的默认路径 | 确定性抽取负责结构，理解页面走 `brief`/`ask`；默认路径必须零依赖、可复现，见 D25 |
| 不要拿"过冲/抖动"当反检测卖点 | 它只改时序统计特征；不承诺无痕，见 D24 与 [05-risks.md](05-risks.md) |
| 不要自动复制/接管用户日常 Chrome 的 profile | Chrome 127+ v20 App-Bound 解不开、Chrome 136+ 默认 profile 禁调试端口（已实测证伪）；登录态只能由扩展显式导出，或由用户在 `--browser` 内置窗口里亲自登录，见 D27/D28 |
| 不要把 `login` 导出的 JSON 写进日志、仓库或聊天 | 它是明文会话凭证；`login` 导入成功后默认删源文件，`--keep-file` 才保留 |
| 不要让登录态导入变成静默行为 | 必须显式 `--profile` 且由用户点击导出 / 在窗口里登录 / 调 `login.commit`；不后台扫 cookie、不悄悄改用户浏览器 |
| 不要在登录窗口里读键盘、存密码、复制 localStorage | 内置窗口只读 cookie；密码只输入给网站；窗口用一次性 profile，关闭即删，见 D28 |
| 不要默认弹登录窗口 | 默认会话仍是隔离桌面、不弹窗；窗口只在显式 `--browser` / `login.begin` 时出现 |
| 不要在用户没要求时调用 `ipsenav_login begin`（或 `--browser`） | 窗口会直接出现在操作者桌面上，打断正在做的事；插件工具描述已写明"仅用户明确要求时调用"；2026-12-01 验证时未经提醒弹过一次，用户明确要求不要再打扰 |

## 容易误解的三个点

1. **"不需要 Chrome"** 指不需要 Chrome 的产品外壳与 AT-SPI，**不是**不需要 Chromium 二进制。仍然以 headed Chromium 跑在隔离桌面（Windows）/ Xvfb（Linux）上。详见 [02-architecture.md](02-architecture.md) 的"关键裁决"。
2. **"有头"** 指真有窗口、真有 GPU、真有屏幕/焦点信息——不是为了显示给人看；隔离桌面的窗口不在你的屏幕与任务栏里。
3. **"像人"** 的根基是**真实环境 + 真实事件管线**：v0.6 的审计证明输入层（CDP）已经 0 告警，v0.7 证明环境层（隔离桌面）也能 0 告警；剩下的差异是品牌与统计特征，不是"有没有 OS 输入"。

## 未决问题（需要拍板）

| 编号 | 问题 | 当前倾向 |
|---|---|---|
| Q1 | 首版是否只做 Linux | 否，Windows 隔离桌面是当前实现；Linux 后续 |
| Q2 | `click(target)` 是否默认带移动停顿 | 是，50–150ms |
| Q3 | `act` 单条序列还是可累积 | 单条 |
| Q4 | 第一版是否做人头通道 | 否，P5 再说 |
| Q5 | 扩展存储是否跨会话 | v0.12 起：命名 profile（`--profile`）下扩展写入的数据跨会话保留，扩展本身仍需每次加载；一次性会话仍重置 |

遇到这些，先按"当前倾向"做，并记录；不要停下来等确认，除非倾向明显不成立。

## 协作约定

- **中文输出与思考**；
- **节省 token**：不随意浏览无关文件，不重复读已读内容；
- **不开子代理**做本可以自己完成的事；
- 改动前先读相关文档，保持 `docs/` 与实现同步；
- 如果发现文档与实现冲突，**以文档为准先讨论**，不要静默改契约。

## 版本管理

仓库根即本目录（`<repo>`），分支 `main`，2026-12-01 建立首个提交（120 个文件，`chore: 初始化仓库（Ipsenav 0.17.0）`）。**尚无远程**：仓库建好后按 [14-release.md](14-release.md) 加 `origin`、打 tag、发 npm。

- **发布**：本仓库只发 core；发布步骤见 [14-release.md](14-release.md)。插件发布、测试与索引在[独立插件仓库](https://github.com/42ans/dsh-plugin-ipsenav-browser)：core 先发布，随后在那边更新并核对 `dependencies` 与锁文件。
- **绝不入库**：`.ipsenav/`（下载的 Chrome、`profiles/` 里是**真实登录 Cookie**）、`out/`、`node_modules/`、`*.log`；规则在 `.gitignore`，提交前用 `git status --short` 自查。`docs/evidence/fingerprint/` 是例外：只进仓库、不进 npm 包（`files` 里有 `"!docs/evidence"`）。
- **行尾统一 LF**：`core.autocrlf=false` + `.gitattributes`（`* text=auto eol=lf`）。Windows 上被 PowerShell 写过的文件会带 CRLF，提交前 `git diff --stat` 若出现整文件重写，先 `git add --renormalize .`。
- **提交粒度**：一个提交一件事，实现与文档尽量分开；提交信息中文，一行摘要 + 需要时列表正文。
- **提交身份**：仓库级占位 `Ipsenav Dev <dev@ipsenav.local>`；接远程仓库前换成真实身份（`git config user.name/user.email`）。
- git 可执行文件在 `C:\Program Files\Git\cmd`，已加入用户 PATH，新开终端直接 `git` 可用。

## 交接自检

接手后，你应该能回答：

- [ ] Ipsenav 和 dsh-ego-browser 的本质区别是什么？（工具集 vs I/O 层）
- [ ] v0.6 说"瓶颈是 headless"，v0.7 是怎么处理的？为什么不需要改 Chromium？（隔离桌面；见 D13）
- [ ] 为什么 v0.8 把 T1/T2/T3 全部否决？（Windows 上真 OS 输入与不可见不可兼得；页面侧 0 收益；本机无验证条件；见 D14）
- [ ] 隔离世界的脚本为什么页面看不到？预注入脚本什么时候执行？（`Page.createIsolatedWorld` / `addScriptToEvaluateOnNewDocument`）
- [ ] 扩展的启动时加载与运行时安装分别依赖什么？为什么默认不装、不验签？（D17 / [09](09-extensions.md)）
- [ ] 隔离桌面的窗口"真实存在但看不见"，这两个性质分别由什么保证？
- [ ] HTML5 拖拽为什么只能合成投放侧？（合成鼠标不启动原生 drag 循环）
- [ ] 目标解析支持哪五种写法？多匹配时怎么办？
- [ ] 默认 observe 为什么只给 20 个节点？`focus` 如何在全页找到离屏元素？坐标用的是视口还是文档？（D18）
- [ ] OCR 的 box / docBox 分别是什么坐标？`ocrMatches` 的 ref 为什么能直接点击？（D19）
- [ ] 为什么核心不嵌 LLM？宿主想接模型时用什么接口？（outline/focus/cursor/ocr + 可选宿主侧 observer）
- [ ] brief 为什么不要求模型输出 JSON/refs？答案里的候选 ref 是谁给的？（D20 / [10](10-observer.md)）
- [ ] `--profile work` 与默认会话在磁盘上有什么区别？第二个同名会话会怎样？死进程的锁呢？（`profiles/work` 保留 / `profiles/temp` 删除；`PROFILE_BUSY`；自动接管，见 D21）
- [ ] 浏览器崩了，下一次 `act` 会发生什么？为什么返回 `executed: 0` 而不是自动重试？（同 profile 重启、回原 URL、不重放；D22）
- [ ] 为什么不用 AT-SPI？
- [ ] 为什么不能复制日常 Chrome 的 profile，也不能给它开调试端口？（v20 App-Bound + Chrome 136+ 默认目录限制；D27）
- [ ] `ipsenav login` 的 cookie 从哪来、写到哪、为什么不需要密码？（扩展 `chrome.cookies` 导出 → `Storage.setCookies` 写进我们自己的持久 profile；D27）
- [ ] 内置登录窗口（`login --browser`）为什么能读到 cookie，而日常 Chrome 不行？它"无痕"体现在哪？（窗口是我们启动的临时 profile，CDP 直接可读；关闭整目录删除；D28）
- [ ] 为什么导入时要把 session cookie 改成 30 天过期？（Chrome 正常退出会丢 session cookie，导入的登录态要跨浏览器重启；D28）
- [ ] 动作原语为什么对齐 CDP 命令边界？
- [ ] "像人"的根基是什么？
- [ ] 第一个该跑的验证是什么？

答不上来，回到对应文档重读。答得上来，就从"真人基线 + 游戏验收 harness"开始。
