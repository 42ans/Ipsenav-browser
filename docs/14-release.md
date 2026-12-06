# 14 · 发布：发到哪、传什么、怎么传

> 本文回答三件事：**发到哪几个平台**、**每个平台传什么**、**按什么顺序传**。
> 结论：必须有 GitHub + npm（两个包，顺序固定）；DSH 插件索引可选；Chrome 应用商店不做。
>
> 版本基线：核心 `ipsenav-browser-core@0.22.0`、插件 `dsh-plugin-ipsenav-browser@0.10.0`。
> 文档里的 `<OWNER>` 是 GitHub 账号/组织占位符，建好仓库后全局替换一次即可。

## 一、四个去处，三个必做

| 平台 | 传什么 | 有没有它会影响什么 | 必须 |
|---|---|---|---|
| **GitHub** | 整个仓库（源码 + 文档 + 两个 `.tgz` 附件） | 别人能不能读代码、报 issue；插件索引里的「源代码」链接 | ✅ |
| **npm** | `ipsenav-browser-core`、`dsh-plugin-ipsenav-browser` 两个包 | `npm i -g` / `npx` 能不能装；`dsh plugin add` 能不能一条命令装完 | ✅（两个都要） |
| **DSH 插件索引** | 一个 `index.json` + 图标，放 GitHub Pages | DSH「发现」标签页里能不能搜到、一键装；不做也照样能用 `dsh plugin add` | ⬜ 可选 |
| **Chrome 应用商店** | `extensions/login-export` | 导出日常 Chrome 登录态的那个辅助扩展，用户手动「加载已解压的扩展程序」也能用 | ❌ 不做 |

不上架商店的理由：那个扩展只服务一个可选动作（把已登录站点的 cookie 导出来），
按目录加载就够了；上架要开发者账号、审核、隐私说明，收益不抵成本。

## 二、顺序：core 先，插件后

插件的 `dependencies` 里写着 `"ipsenav-browser-core": "^0.22.0"`。npm 上没有 core 时，
`npm i dsh-plugin-ipsenav-browser` 会直接解析失败，DSH 那边表现为「装不上」而不是「装上了跑不起来」——
这是刻意的：把失败放在安装期，而不是运行期。

```
1. GitHub 建仓库、推源码            （不依赖 npm，先做）
2. npm publish ipsenav-browser-core （插件依赖它）
3. npm publish dsh-plugin-ipsenav-browser
4. GitHub 打 tag、发 Release 附 tgz  （可选，但建议：给不能用 npm 的人一条路）
5. （可选）提交插件索引、开 Pages
```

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

- 根包：有 `src/`、`runtime.json`、`README.md`、`LICENSE`；**没有** `docs/evidence/`、`.ipsenav/`、`test/`。
- 插件包：有 `index.js`、`client.js`、`cordis.patch.yml`、`locale/{zh,en}.json`、`icon.svg`、`skills/`；
  **没有** `package-lock.json`、`node_modules/`。

## 四、GitHub

### 1. 建仓库并推上去

先在网页上建一个**空**仓库（不要勾 README / .gitignore / license，否则首次推送要 rebase），
然后在本机：

```bash
git remote add origin https://github.com/<OWNER>/Ipsenav.git
git push -u origin main
```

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

## 五、npm

### 0. 先登录

```bash
npm login        # 浏览器授权或填 token
npm whoami       # 必须打印你的用户名；报 ENEEDAUTH 就是没登录
```

本机当前状态（2026-12-06 实测）：`registry.npmjs.org` 可达（开了 VPN 后 `/-/ping` 200），
三个包名 `ipsenav-browser-core`、`dsh-plugin-ipsenav-browser`、`ipsenav` 都返回 404，**可用**；
但 `npm whoami` 仍是 `ENEEDAUTH`，所以发布只差登录这一步。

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
npm view ipsenav-browser-core version            # 0.22.0
npm view dsh-plugin-ipsenav-browser version      # 0.10.0
npx --yes --package ipsenav-browser-core ipsenav doctor
```

在 DSH 里装一遍，确认 `engines.dsh` 与 core 依赖都解析得开：

```bash
dsh plugin --profile test add dsh-plugin-ipsenav-browser
dsh --profile test --dump-config | findstr ipsenav      # 应出现插件那一层
```

装完第一次调用工具会下载约 210MB 的固定版本 Chromium，这一步慢是正常的。

### 4. 以后升版本

- 改 core：`package.json` 升版本 → 发 core → 把插件 `dependencies` 里的 `^x.y.z` 跟着改 → 发插件。
  测试 `test/dsh-plugin.test.js` 有一条断言要求插件依赖等于 `^<核心版本>`，不同步会红。
- 只改插件：只升插件版本、只发插件。
- 插件升 major（对齐 DSH 的 `engines.dsh` 变化）时，记得同步更新 `engines.dsh` 和索引里的 `engines.dsh`。

## 六、DSH 插件索引（可选）

DSH 不内置任何索引源，也**没有第三方提交入口**——所谓"上架"就是自己写一个 JSON 放进静态主机，
用户在「发现」里填这个 URL。

### 1. 写索引文件

放在仓库的 `market/index.json`，图标放 `market/icons/`（相对路径按索引 URL 解析）：

```json
{
  "format": 1,
  "title": { "en": "Ipsenav", "zh": "Ipsenav" },
  "plugins": [
    {
      "name": "dsh-plugin-ipsenav-browser",
      "title": { "en": "Ipsenav Browser", "zh": "Ipsenav 浏览器" },
      "description": {
        "en": "Drive a real Chrome from DSH: observe, act, screenshot, record, extensions, persistent logins.",
        "zh": "让 DSH 操作真实 Chrome：观察、操作、截图、录屏、扩展与持久登录态。"
      },
      "icon": "icons/ipsenav.svg",
      "author": "42ANS WORKSHOP",
      "homepage": "https://github.com/<OWNER>/Ipsenav#readme",
      "repository": {
        "url": "https://github.com/<OWNER>/Ipsenav",
        "directory": "plugins/dsh-plugin-ipsenav-browser"
      },
      "versions": [
        {
          "version": "0.10.0",
          "publishTimestamp": 1796600000,
          "source": { "type": "npm" },
          "engines": { "dsh": ">=0.2.2-rc.5 <0.3.0" }
        }
      ]
    }
  ]
}
```

- `publishTimestamp` 是 Unix **秒**，取 npm 上 `npm view dsh-plugin-ipsenav-browser time.0.10.0` 的值换算，
  不要照抄示例里的数字。
- `engines.dsh` 与包内 `engines.dsh` 保持一致；DSH 安装时会再查一次。
- `description` 的对象必须含 `en`，`zh` 可选。图标也可以用 base64 内联，但控制在 32 KiB 内。

### 2. 让它可访问

两种都行，任选：

- **GitHub Pages**：仓库 Settings → Pages → Source 选 `main` / root → 地址是
  `https://<OWNER>.github.io/Ipsenav/market/index.json`。
- **jsDelivr 镜像**（不用开 Pages，推上去就有）：
  `https://cdn.jsdelivr.net/gh/<OWNER>/Ipsenav@main/market/index.json`。

要求：UTF-8 JSON、2xx 直出、**不经过重定向**、`https:`（`http:` 的索引谁都能改，DSH 也会警告）。

### 3. 告诉用户怎么加

1. 打开 DSH **插件**页，在「实验性插件」里打开**自定义插件索引**。
2. 「已安装」旁边出现**发现**，点「添加索引源」，填上面那个 URL。
3. 搜 `Ipsenav`，确认框里核对来源是 npm 包 `dsh-plugin-ipsenav-browser@0.10.0`，再点安装。

## 七、不要上传的东西

| 路径 | 为什么 |
|---|---|
| `.ipsenav/` | 运行期状态：下载的 Chromium、`profiles/work` 里的**真实登录 Cookie**、锁文件、临时目录 |
| `out/` | 评审与构建脚手架（截图、demo 产物），已删；指纹证据在 `docs/evidence/fingerprint/`，只进仓库不进 npm 包 |
| `node_modules/`、`package-lock.json`（插件内的） | 由 `npm install` 生成；插件包里也不需要 lock |
| `*.log`、`vault.json`、`ipsenav-login.json` | 日志、加密凭据、导出的登录态 |
| `%TEMP%/ipsenav-*` | 截图与录屏产物 |

`docs/evidence/fingerprint/` 例外：它随**仓库**走（`docs/08-fingerprint.md` 引用它），
但 `package.json` 的 `files` 里有 `"!docs/evidence"`，不进 npm 包。

## 八、一页清单

```bash
# 0. 自检
node --test && npm pack --dry-run && git status --short

# 1. GitHub（空仓库建好后）
git remote add origin https://github.com/<OWNER>/Ipsenav.git
git push -u origin main
git tag -a v0.22.0 -m "ipsenav-browser-core 0.22.0" && git push origin v0.22.0
npm pack && cd plugins/dsh-plugin-ipsenav-browser && npm pack && cd -
#   把两个 tgz 拖进 Release

# 2. npm（先登录）
npm login && npm whoami
npm publish                                                   # core，根目录
cd plugins/dsh-plugin-ipsenav-browser && npm publish && cd -      # 插件

# 3. 索引（可选）
#   写好 market/index.json 与 market/icons/ipsenav.svg，推到 main，开 Pages
```
