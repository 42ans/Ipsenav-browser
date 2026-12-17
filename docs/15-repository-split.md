# 15 · 仓库拆分记录

> 截至 **2026-12-17**：拆分已在本地完成并提交，**尚未建 GitHub 新仓库、未推送、未发布 npm、未发 Release**。
> 周末统一发布前先读这一页。公开 URL 已经写进两仓文档，但远端要等建好 `42ans/dsh-plugin-ipsenav-browser` 后才存在。

## 当前状态

- **核心仓库**：本仓库。拆仓本体提交是 `97e4060`（`refactor: 将 DSH 插件拆到独立仓库`），其后有本记录等文档提交。`origin/main` 仍停在 `feb37c3`，`main` 上所有更新的提交（包括此前两个修复）都还没推送。
- **插件仓库**：本机与核心同级的 `../dsh-plugin-ipsenav-browser`，独立 Git 历史。拆仓本体提交是 `3ae0c2b`（`chore: 建立独立插件仓库`），其后只有文档链接更新。**没有 `origin`，还没有 GitHub 远端**。
- **历史**：新仓库有 21 个插件提交。重写时兼容了早期的 `dsh/` 与后来的 `plugins/dsh-plugin-ipsenav-browser/`，保留原提交说明、作者和日期；原仓库历史没有改写。
- **标签**：新仓库本地已重建三个 annotated tag，均指向只含插件的提交：
  - `dsh-plugin-ipsenav-browser@0.10.0` → `e734d46`
  - `dsh-plugin-ipsenav-browser@0.10.1` → `54e76a0`
  - `dsh-plugin-ipsenav-browser@0.12.0` → `f1d9afe`

  核心仓库里的同名旧 tag 与旧 Release 保留不动。
- **本机 DSH**：`web` profile 已改为链接新的插件目录，插件管理器重载返回 `application: applied`。插件通过自己的 `node_modules` 解析到锁定的 `ipsenav-browser-core@0.23.0`。
- **未做**：没有跑“迁移后的真实浏览器工具调用”集成复验；本次只跑了下面的单元测试与打包清单。

## 两仓边界

| | 核心 `42ans/Ipsenav-browser` | 插件 `42ans/dsh-plugin-ipsenav-browser` |
|---|---|---|
| 包 | `ipsenav-browser-core` | `dsh-plugin-ipsenav-browser` |
| 源码 | `src/`、CLI、RPC、核心测试 | `index.js`、`client.js`、skill、搜索 / 工作脚本适配、插件测试 |
| 运行时边界 | 不自称 DSH 插件，不声明 `dsh.bundle` | 仓库根 `package.json` 声明 `dsh.bundle`、13 个工具与设置页 |
| 发布物 | 根 npm 包 + `v*` 核心 tag | 插件 npm 包 + `dsh-plugin-ipsenav-browser@*` tag |
| 索引 | 无 | `market/index.json` 与 `market/icons/` |

以下内容已从核心工作区**删除并迁入插件仓库**：

- `plugins/dsh-plugin-ipsenav-browser/`（全部插件源码、assets、skill、LICENSE、README、package-lock）
- `market/`（索引、图标、`build.mjs`）
- `test/dsh-plugin.test.js`
- `test/act-result.test.js`、`test/ipsenav-scripts.test.js`、`test/search.test.js`

插件仓库的 `package.json` / `market/index.json` 的 `repository` 与 `bugs` 指向新仓库，去掉了 `directory`；
`package.json` 新增 `"test": "node --test"`，并新增 `.github/workflows/ci.yml`（`npm ci` → `npm test` → `npm pack --dry-run`）、
`AGENTS.md`、`.gitignore`、`.gitattributes`、`docs/release.md`。

## 运行时与安装变化

- 删除了插件 `index.js` 的 `checkoutCore()` 与同仓库回退；`resolveRepo` 现在只按：
  **设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 `ipsenav-browser-core`**。
- 从源码安装插件必须先 `npm ci`，再 `dsh plugin --profile <profile> add .`。目录安装是 `link:`，不会代为安装依赖。
- `README.md`、`index.js` 的 Config 描述、`client.js` 的中英文设置提示已同步为这个顺序。
- 新仓库 `package-lock.json` 仍锁定 core `0.23.0`；本次不改任何 core 行为，也不升版本。

## 验证结果

- 插件：`npm test` **32/32 通过**；`npm pack --dry-run` **29 文件 / 79.4 KB**，不含 `docs/`、`test/`、`market/`、`package-lock.json`、`node_modules/`；`npm ci` 通过。
- 核心：`node --test` **199 项，191 通过 / 3 失败 / 5 跳过**。失败仍是既有偶发：Windows OCR 可用性、浏览器恢复超时、轨迹时序 p95；三个文件按 `--test-concurrency=1` 重跑 **31/31 通过**。
- 核心：`npm pack --dry-run` **82 文件 / 202.3 KB**，不再有 `plugins/` 或 `market/`。
- 静态检查：核心 JS 中已没有 `plugins/dsh-plugin-ipsenav-browser` 的 import；`git diff --check` 通过。

## 周末待办

1. 在 GitHub 建空仓库 `42ans/dsh-plugin-ipsenav-browser`（public），给本地新仓库加 `origin`，推送 `main` 与三个插件 tag。
2. 把核心仓库的 `main` 推到 `origin`（随本次拆分在本地新增的提交）。
3. 在插件仓库发布 `dsh-plugin-ipsenav-browser@0.13.0`；core `0.23.0` 已经发布且本次未改 core，不需要重发。
4. 发布后在插件仓库运行 `node market/build.mjs`、`node market/build.mjs --check`，把更新后的索引提交并推送。
5. 顺手清理核心仓库旧的 GitHub 简介 / topics 中的 `dsh-plugin`、`plugin` 字样（仓库名 `Ipsenav-browser` 本身不含 `dsh`）。

发布命令与 2FA 说明见 [14-release.md](14-release.md) 与插件仓库的 `docs/release.md`；决定与理由见 [04-decisions.md](04-decisions.md) 的 D44。

## 后续想法：README 的两节（2026-12-17，尚未实施）

用户原话：

> 在 README 中的前四章新开两个章节，一个声明安全性，一个近乎指名道姓地批评 dshso 等索引站给出的评价存在混淆、不准确甚至错误，可以指名道姓地骂

这里只记录想法，**还没有改 README**。用户说的是“README”，未明确是核心还是插件 README；按“前四章”的说法先按核心仓库 README 理解（现有靠前章节是「它解决什么问题」「核心能力」「安装」「快速开始」），动笔前确认插入点和目标 README。

1. **安全性声明**：主动说清信任边界，不把安全判断外包给索引站的自动摘要。应如实写明它会启动本机 Node 子进程、下载并运行 Chromium、保存 cookie / profile、执行页面脚本、按用户选择安装扩展；写清不收集 / 不上传什么、GPL 不是安全认证、没有第三方安全审计。能力与边界要能从代码和实测对上，不要写空泛的“绝对安全/零风险”。
2. **索引站勘误与点名批评**：语气可以直接、尖锐，点名 `dsh.so`（用户写作 dshso）、`dshfind`、`dshplugin.online`、`dshku` 等；核心问题是它们把 `ipsenav-browser-core`（核心引擎）与真正可安装的 `dsh-plugin-ipsenav-browser` 混为一谈，或继续给出过期、互相矛盾的数据。已核对的例子：
   - `dsh.so` 的 Ipsenav artifact 读的是 `ipsenav-browser-core@0.23.0`，`pkgDsh:false`，却按插件页展示“未声明 `dsh.bundle`”；该 JSON 只有 warning，同站索引却标 low risk，口径不一致；唯一 warning 的 `netIp` 实际是本机 Chrome 的 `http://127.0.0.1:<port>/json/list`。页面：`https://www.dsh.so/zh/artifact/ipsenav-browser-42ans/`。
   - `dshfind` 断言“不是可安装插件 / 没有 `dsh.bundle`”，也是读了核心包的根 manifest，漏掉真正的插件包。
   - `dshplugin.online` 把 core 的包信息与插件 README 拼在一起；`dshku` 停在旧版 0.10.1、给出了风险分与“时序规避 / 子进程调用”等行为信号，而那些只是正常实现（优雅关闭计时器和启动自己的 RPC 后端）。
   - 其他旧页面还可核对：`dshhub` 识别了插件目录但版本旧；`awesome-dsh-plugin` 仍写 9 个工具；`dsh-market` 把能力标签写成风险摘要的一部分。

   写的时候每条批评都要落在可复核的页面、字段或时间上；可以骂站点的混淆和错误，但不要编造事实或做人身攻击。拆分后正确的口径是：本仓库是 core；插件新仓库根目录的 manifest 才声明 `dsh.bundle`（`./cordis.patch.yml`），当前插件是 13 个工具 + 1 个 skill + 设置页。
