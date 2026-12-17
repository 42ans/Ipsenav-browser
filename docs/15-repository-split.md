# 15 · 仓库拆分记录

> 截至 **2026-12-17**：拆分已在本地完成并提交，**尚未建 GitHub 新仓库、未推送、未发布 npm、未发 Release**。
> 周末统一发布前先读这一页。公开 URL 已经写进两仓文档，但远端要等建好 `42ans/dsh-plugin-ipsenav-browser` 后才存在。

## 当前状态

- **核心仓库**：本仓库。拆仓本体提交是 `97e4060`（`refactor: 将 DSH 插件拆到独立仓库`），其后有本记录等文档提交。`origin/main` 仍停在 `feb37c3`，`main` 上所有更新的提交（包括此前两个修复）都还没推送。
- **工作区布局**：两仓都放在工作区根下的同级目录：本仓库在 `Ipsenav-browser/`，插件在 `dsh-plugin-ipsenav-browser/`。
- **插件仓库**：核心同级的 `../dsh-plugin-ipsenav-browser`，独立 Git 历史。拆仓本体提交是 `3ae0c2b`（`chore: 建立独立插件仓库`），其后只有文档链接更新。**没有 `origin`，还没有 GitHub 远端**。
- **历史**：新仓库有 21 个插件提交。重写时兼容了早期的 `dsh/` 与后来的 `plugins/dsh-plugin-ipsenav-browser/`，保留原提交说明、作者和日期；原仓库历史没有改写。
- **标签**：新仓库本地已重建三个 annotated tag，均指向只含插件的提交：
  - `dsh-plugin-ipsenav-browser@0.10.0` → `e734d46`
  - `dsh-plugin-ipsenav-browser@0.10.1` → `54e76a0`
  - `dsh-plugin-ipsenav-browser@0.12.0` → `f1d9afe`

  核心仓库里的同名旧 tag 与旧 Release 保留不动。
- **本机 DSH**：`web` profile 的链接与锁文件已指向工作区里的新插件目录；插件管理器返回 `restart-required`，原因是 `package-moved`，重启 DSH 后才会从新位置加载。插件通过自己的 `node_modules` 解析到锁定的 `ipsenav-browser-core@0.23.0`。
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

## README 的两节（2026-12-17，已实施）

核心与插件两个 README 都在前四章之后新增了「安全声明」和「对索引站失实条目的申辩」。批评只写表现和判断，页面原文、字段、核查方式与源码位置集中在核心仓库的 [16-index-site-corrections.md](16-index-site-corrections.md)，两份 README 都链接该文件。

- 核心 README 的「快速开始」改为真实存在的 `ipsenav shot --url … --out …`，并说明 CLI 的 `shot` 只拍当前视口；安装一节补上 `ipsenav up --from <zip>` 与 `ipsenav up --system`。开头删去“与真人没有可观测差别”的绝对说法，部分第二人称改为第三人称。
- 插件 README 的核心目录解析改为“取第一个有值的来源”，因为实现不检查路径是否存在；删去“第一次打开浏览器时自动下载 Chromium”的旧说法，改为只有 `ipsenav up` 才安装、没有钉版本时回退系统 Chrome；扩展一节删去“本机没装固定版 CfT 就用系统 Chrome 158”的旧环境描述；部分第二人称改为第三人称。
- 索引站按 2026-12-17 的公开页面重核。`dsh.so`、`dshfind`、`dshplugin.online`、`dshku` 仍是核心与插件混淆、读错版本或误读行为标签的案例；`dshhub`、`findharness`、`awesome-dsh-plugin` 仍有旧版本、旧路径、旧 DSH 范围或旧工具数。`dsh-market` 当天已不再展示旧的“能运行命令 / 读本机文件 / 读环境变量”风险摘要，未写入 README 的点名清单。
