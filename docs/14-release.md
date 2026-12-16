# 14 · 发布：发到哪、传什么、怎么传

> 本文回答三件事：**发到哪几个平台**、**每个平台传什么**、**按什么顺序传**。
> 结论：必须有 GitHub + npm（两个包，顺序固定）；插件市场（awesome-dsh-plugin 列表）建议投；
> DSH 插件索引已就位（仓库 `market/`）；Chrome 应用商店不做。
>
> 已发布基线（截至 2026-12-13）：核心 `ipsenav-browser-core@0.23.0`、插件 `dsh-plugin-ipsenav-browser@0.12.0`。
> 账号 `42ans`（GitHub 与 npm 同名，显示名 `42ANS WORKSHOP`），仓库 `42ans/Ipsenav-browser`。
> 仓库是 **monorepo**：根目录是核心包，`plugins/dsh-plugin-ipsenav-browser/` 是 DSH 插件。分成两个仓库的
> 代价与「为什么不分」见 [本文第九节](#九为什么不拆成两个仓库)。

> **2026-12-16：**插件源码已升到 `0.13.0`、`engines.dsh` 为 `^0.3.0-rc.3`，**尚未发布**。下文的 0.12.0 版本号、npm 查询结果、索引条目和旧范围是发布当时的事实记录，不是待发布 0.13.0 的状态；发布后按第七节运行 `market/build.mjs` 刷新索引。

## 一、五个去处，两个必做

| 平台 | 传什么 | 有没有它会影响什么 | 必须 |
|---|---|---|---|
| **GitHub** | 整个仓库（源码 + 文档 + 两个 `.tgz` 附件） | 别人能不能读代码、报 issue；插件索引与市场条目里的「源代码」链接 | ✅ |
| **npm** | `ipsenav-browser-core`、`dsh-plugin-ipsenav-browser` 两个包 | `npm i -g` / `npx` 能不能装；`dsh plugin add` 能不能一条命令装完 | ✅（两个都要） |
| **插件市场**（awesome-dsh-plugin 列表） | 一个 YAML 条目，提 PR | 在 `dsh-market` 与 awesome 页面里能不能被搜到、一键装 | ⬜ 建议投 |
| **DSH 插件索引** | 一个 `index.json` + 图标（仓库 `market/`） | DSH「发现」标签页里能不能搜到；不做也照样能用 `dsh plugin add` | ✅ 已写（第七节） |
| **Chrome 应用商店** | `extensions/login-export` | 导出日常 Chrome 登录态的那个辅助扩展，用户手动「加载已解压的扩展程序」也能用 | ❌ 不做 |

不上架商店的理由：那个扩展只服务一个可选动作（把已登录站点的 cookie 导出来），
按目录加载就够了；上架要开发者账号、审核、隐私说明，收益不抵成本。

## 二、顺序：core 先，插件后

插件的 `dependencies` 里写着 `"ipsenav-browser-core": "^0.23.0"`。npm 上没有 core 时，
`npm i dsh-plugin-ipsenav-browser` 会直接解析失败，DSH 那边表现为「装不上」而不是「装上了跑不起来」——
这是刻意的：把失败放在安装期，而不是运行期。

```
1. GitHub 建仓库、推源码            （不依赖 npm，先做）
2. npm publish ipsenav-browser-core （插件依赖它）
3. npm publish dsh-plugin-ipsenav-browser
4. GitHub 打 tag、发 Release 附 tgz  （可选，但建议：给不能用 npm 的人一条路）
5. 插件索引随仓库走（`market/`），推上 main 就能用；开 Pages 可选
6. （建议）仓库满 1 天后，向 awesome-dsh-plugin 提 PR
```

第 6 步放最后是因为插件市场要求**仓库创建满 1 天**，且评审会拿 npm 上的包核对条目——两者都得先就位。

**core 没发布之前**，只有一种安装方式能用：`dsh plugin --profile <p> add ./plugins/dsh-plugin-ipsenav-browser`
（目录 → pnpm 的 `link:`，不装依赖，插件靠仓库内的 core 跑）。`add x.tgz`、`add dsh-plugin-ipsenav-browser`
都会认真解析 `dependencies`，core 不在 npm 上就装不上——这是有意的：宁可在安装期失败，也不要在调用工具时才报"找不到核心"。

## 三、发布前自检

在仓库根目录跑，四条都过再动手：

```bash
node --test                          # 全量测试
node src/cli.js doctor               # 运行时与状态目录
npm pack --dry-run                   # 根包：文件清单与体积
cd plugins/dsh-plugin-ipsenav-browser && npm pack --dry-run && cd -   # 插件包
git status --short                   # 确认没有把 .ipsenav/ 、out/ 、node_modules/ 加进来
```

`npm pack --dry-run` 要看到的关键项：

- 根包：**82 文件 / 约 202 KB**；有 `src/`、`fixtures/`、`extensions/`、`scripts/`、`runtime.json`、`README.md`、`LICENSE`；
  **没有** `docs/`（整个目录不发布）、`.ipsenav/`、`test/`。README 里的文档链接已改成 GitHub 绝对 URL，npm 页面上点得开。
- 插件包：**27 文件 / 约 76 KB**；有 `index.js`、`client.js`、`cordis.patch.yml`、`locale/{zh,en}.json`、`icon.svg`、`skills/`；
  **没有** `package-lock.json`、`node_modules/`。

## 四、GitHub

### 1. 建仓库并推上去

先去网页建一个**空**仓库 `42ans/Ipsenav-browser`（不要勾 README / .gitignore / license，否则首次推送要 rebase），
然后在本机：

```bash
git remote add origin https://github.com/42ans/Ipsenav-browser.git
git push -u origin main
```

推上去之后补两样：

- 仓库 **About** 里填一句简介、把 `homepage` 指向 `docs/14-release.md` 所在的那段说明即可（可选）。
- Settings → **Topics** 加 `dsh-plugin`（插件市场要求；不加会被 CI 挡）。

`.gitignore` 已经挡住 `.ipsenav/`（里面是**真实登录 Cookie**）、`out/`、`node_modules/`、`*.log`。
推之前用 `git status --short` 自查一遍，尤其是别把导出的 `ipsenav-login.json`、`vault.json` 带上。

### 2. 打 tag

两个包一个仓库，用两种 tag，互不冲突：

```bash
git tag -a v0.22.0 -m "ipsenav-browser-core 0.22.0"                     # 核心
git tag -a dsh-plugin-ipsenav-browser@0.10.0 -m "插件 0.10.0"            # 插件
git push origin --tags
```

`vX.Y.Z` 和 `<包名>@X.Y.Z` 这两种形式正是 DSH 插件索引生成器认的，将来改用 git 源也不用重打。

### 3. 发 Release（放两个 tgz）

```bash
npm pack                                                   # 根目录 → ipsenav-browser-core-0.22.0.tgz
cd plugins/dsh-plugin-ipsenav-browser && npm pack && cd -      # 插件 → dsh-plugin-ipsenav-browser-0.10.0.tgz
```

把这两个文件拖进 GitHub Release（`v0.22.0`）的附件。装了 `gh` 的话一条命令：

```bash
gh release create v0.22.0 *.tgz plugins/dsh-plugin-ipsenav-browser/*.tgz --title "Ipsenav 0.22.0" --notes-file docs/07-handoff.md
```

拿到 tgz 的人可以不联网 npm，直接装：

```bash
dsh plugin --profile <profile> add ./dsh-plugin-ipsenav-browser-0.10.0.tgz
npm i -g ./ipsenav-browser-core-0.22.0.tgz
```

> 若要在插件市场条目里用 `tarball:` 指向 Release 附件，**附件名不要带版本号**：
> `.../releases/latest/download/dsh-plugin-ipsenav-browser.tgz` 的 `latest` 按请求解析，但文件名照字面取，
> 带版本号的链接下次发版就 404。我们发到 npm，因此条目里**不必**写 `tarball:`。

## 五、npm

### 0. 先登录

```bash
npm login --auth-type=web   # 浏览器里授权；2FA 在这一步用掉
npm whoami                  # 必须打印你的用户名；报 ENEEDAUTH 就是没登录
```

开了 2FA 之后 `npm publish` 属于 write，要“证明你在场”。**安全密钥 / Windows Hello PIN 没法在终端里敲
6 位码**，所以走 npm 的浏览器授权流程：

1. `npm publish` 首次返回 `EOTP`，响应体里带 `authUrl` 与 `doneUrl`。用 `npm publish --json` 才能原样看到
   这两个 URL——普通错误输出会把 `authId` 打成 `***`；
2. 打开 `authUrl`，用安全密钥确认；
3. 轮询 `doneUrl`（`GET`，带 `Authorization: Bearer <npm token>`）：`202` 表示还没确认，按 `retry-after`
   等下一次；`200` 时返回 `{ token }`，把这个 token 当 `--otp` 用——`npm publish --otp=<token>`。

这个 token **一次性**：发完 core，发插件要再走一轮。`--otp` 传 6 位码那条路只对 TOTP 应用有效，安全密钥用不了。

`npm publish` 返回 `202 Your package is being processed` 不是失败，是异步处理：版本要过几分钟才在 registry
可见，这期间重复发布会得到 `409 Conflict - Cannot publish over previously staged version`。等
`npm view <pkg> dist-tags.latest` 变成新版本再判断，别急着重发。

实测（2026-12-13，账号 `42ans`，安全密钥 2FA）：上面三步走完，core 与插件都发成功，线上 tarball 的
`dist.integrity` 与本地 `npm pack` 完全一致。

### 1. 先发 core（根目录）

```bash
npm publish
```

无 scope 的包默认 public，不需要 `--access public`。想先看一眼会传什么：

```bash
npm publish --dry-run
```

### 2. 再发插件（插件目录）

**必须在插件目录里跑**，在根目录用 `--prefix` 会把根包打出去：

```bash
cd plugins/dsh-plugin-ipsenav-browser
npm publish
cd -
```

### 3. 验一下

```bash
npm view ipsenav-browser-core version            # 0.23.0
npm view dsh-plugin-ipsenav-browser version      # 0.12.0
npx --yes --package ipsenav-browser-core ipsenav doctor
```

**新包名第一次发布会有一小段「装不上」的窗口**：`npm publish` 打印 `+ 包名@版本` 之后，registry 可能
只登记了版本而 tarball 还在 404，或者先挂一个 `0.0.0-stage` 占位。判断标准看产物不看提示：

```bash
npm view dsh-plugin-ipsenav-browser dist-tags.latest   # 必须等于 0.12.0
npm view dsh-plugin-ipsenav-browser dist.tarball       # 拿这个 URL 下载一次，能下就行
```

国内用户默认走 `registry.npmmirror.com`，镜像可能仍把 `0.0.0-stage` 当作 `latest`。真要在干净 profile 里验证：

```bash
curl -X PUT https://registry.npmmirror.com/ipsenav-browser-core/sync    # 让镜像重抓
dsh plugin --profile test add dsh-plugin-ipsenav-browser
dsh --profile test --dump-config | findstr ipsenav      # 应出现插件那一层
```

装完第一次调用工具会下载约 210MB 的固定版本 Chromium，这一步慢是正常的。

### 4. 以后升版本

- 改 core：`package.json` 升版本 → 发 core → 把插件 `dependencies` 里的 `^x.y.z` 跟着改 → 发插件。
  测试 `test/dsh-plugin.test.js` 有一条断言要求插件依赖等于 `^<核心版本>`，不同步会红。
- 只改插件：只升插件版本、只发插件。
- 插件升 major（对齐 DSH 的 `engines.dsh` 变化）时，记得同步更新 `engines.dsh` 和索引里的 `engines.dsh`。
- 发完 npm 之后不用再补字段了：两个 `package.json` 已经写好 `repository`（插件带 `"directory": "plugins/dsh-plugin-ipsenav-browser"`）、
  `homepage`（`https://www.42ans.com/ipsenav`）与 `bugs`。插件市场的 npm 关联就是从 `repository` 采集的，缺了就不关联。

## 六、插件市场（awesome-dsh-plugin 列表）

这是社区维护的插件目录，`dsh-market` 与 awesome 页面都从它取数据。投一次 PR 就进列表。

### 1. 硬条件（CI 自动卡，缺一条直接红叉）

| 条件 | 我们 |
|---|---|
| 仓库的 `package.json` 声明 `dsh.bundle`（只声明 `dsh.client` 会被拒） | ✅ `plugins/dsh-plugin-ipsenav-browser/package.json` |
| CI 只从**仓库根**或 `packages/` · `plugins/` · `apps/` 子包读 manifest | ✅ 2026-12-06 已把插件从 `dsh/` 改名 `plugins/` |
| 仓库创建满 1 天 | ⏳ 建仓库的**次日**才够 |
| 真实可用的代码，不是占位/空壳/纯 README | ✅ |
| 仓库加 topic `dsh-plugin` | 建仓库后手动加 |
| 一个 PR 最多 3 条 | 我们只投 1 条 |

### 2. 投什么

fork 后新增**一个文件**：`data/plugins/42ans__Ipsenav-browser--plugins-dsh-plugin-ipsenav-browser.yml`
（文件名 = `url` 推出的 slug，子目录形式就是 `owner__repo--子目录路径连字符化.yml`）：

```yaml
url: https://github.com/42ans/Ipsenav-browser/tree/main/plugins/dsh-plugin-ipsenav-browser
name: 42ans/Ipsenav-browser#dsh-plugin-ipsenav-browser
category: browser
description:
  en: 'Drives a real Chrome from DSH with faithful fingerprint emulation and human-like input: observe, click, fill, screenshot, record, extensions and persistent logins.'
  zh: '让 DSH 操作真实 Chrome：指纹仿真与拟人输入，观察、点击、填表、截图、录屏、扩展与持久登录态。'
```

要点：

- `name` 是链接文字，monorepo 子包写成 `owner/repo#子目录最后一段`。
- `description` 必须**属实**且**以句号结尾**；含 `: `（冒号加空格）时必须加引号，否则 YAML 解析失败。
- `category` 取列表里的现值；我们这个用 `browser`。选得不准不会被打回，维护者会改。
- 图标（`icon:`）可选，但**只收 GitHub 托管的位图**（png/jpg/jpeg/webp），不信 SVG、不信第三方图床。
  我们仓库目前只有 SVG，所以第一版先不写，卡片回退到作者头像；以后补一张 `assets/brand/icon-180.png` 即可。
- 截图可选：在插件目录放 `screenshots.json`，列 1–8 个相对路径，例如 `["../../docs/evidence/..."]` 不行——
  相对路径不能跳出插件目录。不写也没关系，市场会从 README 里抽图。

### 3. 怎么提

```bash
gh repo fork awesome-dsh-plugin/awesome-dsh-plugin --clone
# 写 data/plugins/42ans__Ipsenav-browser--plugins-dsh-plugin-ipsenav-browser.yml
cd awesome-dsh-plugin && node scripts/generate-readme.mjs   # 本地自查（跑的就是 CI 那套校验）
gh pr create --title "Add 42ans/Ipsenav-browser" --body "新增浏览器插件：让 DSH 操作真实 Chrome。"
```

注意：

- **不要手工改 README**，两个 README 由 `data/plugins/*.yml` 生成；PR 只带那一个 YAML。
- 评审会读代码核对描述里的数字与 API 名，别夸大。
- 被打上 `held: author` 不是拒绝：改完推到同一分支、留一条评论说明改了什么，然后等重评审。
- 官方 `@deepseek-ai/*` 包建议声明为 `peerDependencies` 而不是 `dependencies`；我们目前把
  `@deepseek-ai/schemastery` 放在 `dependencies`，投 PR 前要先确认运行时能否从 DSH 解析到——**这一条待验证**。

## 七、DSH 插件索引

DSH 不内置任何索引源，也**没有第三方提交入口**——所谓"上架"就是自己写一个 JSON 放进静态主机，
用户在「发现」里填这个 URL。

格式依据是本机安装的 DSH 自带的 `docs/user/guide/plugin-market.zh.md`，以及它自己的校验器
`@deepseek-ai/dsh-plugin-market-index`（0.2.2-rc.5）：违反任何一条规则时 DSH 会**拒绝整份索引**，
并在「管理索引源…」里指出违规值的 JSON 路径。

### 1. 文件

```
market/
  index.json          索引本体（UTF-8 JSON，format 1）
  icons/ipsenav.svg   图标，与插件包 icon.svg 同一份
  build.mjs           刷新版本用；不进 npm 包
```

`market/` 不在根 `package.json` 的 `files` 里，所以不进 npm 包（`npm pack --dry-run` 仍是 82 文件）。

### 2. 这份索引写了什么

| 字段 | 写的值 | 规则 |
|---|---|---|
| `format` | `1` | 只能是 1 |
| `title`、`description` | `{en, zh}` | 本地化文本；**对象必须含 `en`** |
| `metadata.categories` | `browser` | 插件用 `metadata.category: "browser"` 引用，**必须先在此声明**，否则是 undeclared id |
| `icon` | `icons/ipsenav.svg` | 相对路径按索引 URL 解析；跨源的绝对 URL 必须 `https:` |
| `repository.directory` | `plugins/dsh-plugin-ipsenav-browser` | 带子目录，才指向 monorepo 里那个包 |
| `versions[].publishTimestamp` | Unix **秒** | 整数秒，不是毫秒 |
| `versions[].engines.dsh` | 0.12.0 的已发布条目仍为 `>=0.2.2-rc.5 <0.3.0` | 发布 0.13.0 后按第 3 小节刷新；脚本从 npm 的包元数据写入 `^0.3.0-rc.3`，安装时 DSH 会再查一次 |

在发布 0.13.0 之前，索引列了 `0.12.0`、`0.10.1` 与 `0.10.0` 三个版本，旧版也能一键装；npm 上的 `0.0.0-stage` 是占位版本，不列。

排序键（`github_stars`、`npm_weekly_downloads`）故意没声明：只有一个插件时默认的「发布时间」排序够用，
而这两个数字会过期，写上去等于挂一个越来越不准的数。插件多了再声明不迟。

验过：拿上面两个 URL 分别喂给 `parseMarketIndex`，都通过；`icon` 解析成同目录的绝对地址，
安装参数是 `dsh-plugin-ipsenav-browser@0.12.0`。

### 3. 发版之后刷一次

```bash
node market/build.mjs          # 按 npm 上的发布时间重写 versions
node market/build.mjs --check  # 只比较；不一致时退出码 1
```

脚本只动 `versions`：标题、描述、图标、分类、关键词仍在 `index.json` 里手改。`publishTimestamp` 由脚本
从 registry 的 `time` 字段换算，不要手写——缩写元数据接口（`application/vnd.npm.install-v1+json`）不带 `time`，
脚本要的是完整文档。

### 4. 访问地址

推上 `main` 就有，两条都指向同一份文件：

- **jsDelivr 镜像**（当前采用，不用开 Pages）：
  `https://cdn.jsdelivr.net/gh/42ans/Ipsenav-browser@main/market/index.json`
- **GitHub Pages**（可选）：仓库 Settings → Pages → Source 选 `main` / root，地址是
  `https://42ans.github.io/Ipsenav-browser/market/index.json`

要求：UTF-8 JSON、2xx 直出、**不经过重定向**、`https:`（`http:` 的索引谁都能改，DSH 也会警告）。
jsDelivr 有缓存，刚推上去可能还是旧的，别急着怀疑写错。

### 5. 告诉用户怎么加

1. 打开 DSH **插件**页，在「实验性插件」里打开**自定义插件索引**。
2. 「已安装」旁边出现**发现**，点「添加索引源」，填上面那个 URL。
3. 搜 `Ipsenav`，确认框里核对来源是 npm 包 `dsh-plugin-ipsenav-browser@0.12.0`，再点安装。

## 八、不要上传的东西

| 路径 | 为什么 |
|---|---|
| `.ipsenav/` | 运行期状态：下载的 Chromium、`profiles/work` 里的**真实登录 Cookie**、锁文件、临时目录 |
| `out/` | 评审与构建脚手架（截图、demo 产物），已删。 |
| **`docs/`** | 设计文档只在**仓库**里，**不进 npm 包**（`files` 已去掉 `docs`）。里面有过本机路径记录，公开前已把绝对路径抹成 `<repo>` / `%USERPROFILE%`；README 的文档链接改成 GitHub 绝对 URL，npm 页面上照样点得开 |
| `node_modules/`、`package-lock.json`（插件内的） | 由 `npm install` 生成；插件包里也不需要 lock |
| `*.log`、`vault.json`、`ipsenav-login.json` | 日志、加密凭据、导出的登录态 |
| `%TEMP%/ipsenav-*` | 截图与录屏产物 |

`docs/evidence/fingerprint/` 随**仓库**走（`docs/08-fingerprint.md` 引用它），但整个 `docs/` 都不进 npm 包。

## 九、为什么不拆成两个仓库

拆成 `ipsenav-browser-core` 与 `dsh-plugin-ipsenav-browser` 两个仓库，好处只有一个：插件市场的条目链接更短
（`42ans/dsh-plugin-ipsenav-browser`，而不是 `42ans/Ipsenav-browser#dsh-plugin-ipsenav-browser`），
npm 的 `repository` 字段也更直白。

代价是三件具体的事：

1. **测试会断。** `test/dsh-plugin.test.js` 直接 `import` 插件目录、读它的 `package.json`，并断言
   「插件依赖 = `^<核心版本>`」。拆开后要么拆测试、要么在 CI 里同时 checkout 两个仓库。
2. **版本要跨仓库对齐。** 现在 `npm publish` 两条命令在一个工作副本里连着跑；拆开后每次都要先改 core、
   记住版本号、再去另一个仓库改 `^x.y.z`。
3. **历史要切。** 现有 18 个 commit 同时动 core 与插件，拆分得用 `git subtree split` 重建两个历史。

因此现在保持 monorepo；插件市场明确支持 monorepo 子目录条目，这条成本可以接受。
如果将来插件长到要独立发布节奏，再拆不迟——`git subtree split -P plugins/dsh-plugin-ipsenav-browser`
能把历史完整搬到新仓库。

## 十、一页清单

```bash
# 0. 自检
node --test && npm pack --dry-run && git status --short

# 1. GitHub（空仓库建好后）
git remote add origin https://github.com/42ans/Ipsenav-browser.git
git push -u origin main
#   Settings → Topics 加 dsh-plugin
git tag -a v0.22.0 -m "ipsenav-browser-core 0.22.0" && git push origin v0.22.0
npm pack && cd plugins/dsh-plugin-ipsenav-browser && npm pack && cd -
#   把两个 tgz 拖进 Release

# 2. npm（先登录；安全密钥 2FA 的授权流程见第五节第 0 小节）
npm login --auth-type=web
npm whoami
npm publish                                                   # core，根目录
cd plugins/dsh-plugin-ipsenav-browser && npm publish && cd -      # 插件
npm view dsh-plugin-ipsenav-browser dist-tags.latest              # 0.12.0 且 tarball 能下

# 3. 插件市场（仓库满 1 天后）
#   fork awesome-dsh-plugin/awesome-dsh-plugin，加 data/plugins/42ans__Ipsenav-browser--plugins-dsh-plugin-ipsenav-browser.yml

# 4. 插件索引：改了插件版本就刷一次
node market/build.mjs && node market/build.mjs --check
#   URL: https://cdn.jsdelivr.net/gh/42ans/Ipsenav-browser@main/market/index.json
```
