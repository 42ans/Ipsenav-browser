# 14 · 核心包发布

> 从 2026-12-17 起，本仓库只维护并发布 **`ipsenav-browser-core`**。DSH 插件
> **`dsh-plugin-ipsenav-browser`**、它的测试 / CI、npm 发布流程和 `market/` 插件索引在独立仓库
> [42ans/dsh-plugin-ipsenav-browser](https://github.com/42ans/dsh-plugin-ipsenav-browser)；插件发版见该仓库的
> [docs/release.md](https://github.com/42ans/dsh-plugin-ipsenav-browser/blob/main/docs/release.md)。
>
> 已发布基线（截至 2026-12-13）：核心 `ipsenav-browser-core@0.23.0`、插件 `dsh-plugin-ipsenav-browser@0.12.0`。
> 本地插件源码已到 `0.13.0`，但尚未发布。账号 `42ans`，核心仓库 `42ans/Ipsenav-browser`。

本仓库只发布核心包。插件必须先有可安装的 core，然后才在插件仓库发布自己的版本；两仓的分工见 [D44](04-decisions.md#d44--拆成两个独立仓库)。

## 一、发布前自检

在仓库根目录跑，四项都过再动手：

```sh
node --test                          # 全量测试
node src/cli.js doctor               # 运行时与状态目录
npm pack --dry-run                   # 文件清单与体积
git status --short                   # 确认只有要发布的改动
```

`npm pack --dry-run` 里应有 `src/`、`fixtures/`、`extensions/`、`scripts/`、`assets/`、`runtime.json`、`README.md`、`LICENSE`；
**不应有** `docs/`、`test/`、`plugins/`、`market/`、`.ipsenav/`、`out/`、`node_modules/`、`*.tgz`。`files` 白名单就是这条边界。
插件与插件索引都不再随根包发布。

## 二、发布顺序

1. 需要新 core 时，在本仓库升版本、发布 `ipsenav-browser-core`。
2. 到独立插件仓库更新 `ipsenav-browser-core` 的依赖范围、锁文件与测试，再发布插件。
3. 插件索引也只在插件仓库刷新。

只改核心时只发核心；插件的独立行为变化可以只发插件，但那属于另一个仓库的流程。
旧 monorepo 里“一个工作副本连着发两个包”的做法已经结束。

## 三、GitHub

### 1. 远端

```sh
git remote -v
git push origin main
```

核心仓库是 `42ans/Ipsenav-browser`。插件源码、插件市场贡献与插件索引问题的入口都在另一个仓库；本仓库的代码、issue 与 tag 只对 core。

### 2. 核心 tag

核心 tag 只使用 `v<版本>`，例如：

```sh
git tag -a v0.23.0 -m "ipsenav-browser-core 0.23.0"
git push origin v0.23.0
```

本仓库历史上还有 `dsh-plugin-ipsenav-browser@0.10.0` / `@0.10.1` / `@0.12.0` 三个拆分前的 tag。
它们不要移动、不要删除：GitHub 的旧 Release 与附件也仍在这里作为历史记录。今后不再给本仓库新增插件 tag。

### 3. 发 Release

```sh
npm pack
gh release create v0.23.0 ipsenav-browser-core-0.23.0.tgz --title "ipsenav-browser-core 0.23.0"
```

`.tgz` 是构建产物，不入库。用 `gh release create` 时把标题、说明与附件写清楚；它只发核心包，不再把插件 tgz 拖进这个 Release。

## 四、npm

### 1. 先登录

```sh
npm login --auth-type=web
npm whoami                  # 必须打印 42ans；报 ENEEDAUTH 就是没登录
```

账号开了 2FA，`npm publish` 属于 write，要“证明你在场”。**安全密钥 / Windows Hello PIN 没法在终端里敲 6 位码**，所以走 npm 的浏览器授权流程：

1. `npm publish --json` 首次返回 `EOTP`，响应体里带 `authUrl` 与 `doneUrl`。普通错误输出会把 `authId` 打成 `***`；
2. 打开 `authUrl`，用安全密钥确认；
3. 轮询 `doneUrl`（`GET`，带 `Authorization: Bearer <npm token>`）：`202` 表示还没确认，按 `retry-after` 等下一次；`200` 时返回 `{ token }`，把这个 token 当 `--otp` 用——`npm publish --otp=<token>`。

这个 token **一次性**：一次发布要一轮。`--otp` 传 6 位码那条路只对 TOTP 应用有效，安全密钥用不了。

`npm publish` 返回 `202 Your package is being processed` 不是失败，是异步处理：版本要过几分钟才在 registry 可见，这期间重复发布会得到 `409 Conflict - Cannot publish over previously staged version`。等 `npm view <包名> dist-tags.latest` 变成新版本再判断，别急着重发。

### 2. 发核心

```sh
npm publish
```

无 scope 的包默认 public，不需要 `--access public`。先看会传什么：`npm publish --dry-run`。

### 3. 验产物

```sh
npm view ipsenav-browser-core dist-tags.latest
npm view ipsenav-browser-core dist.tarball
npx --yes --package ipsenav-browser-core ipsenav doctor
```

不要只看发布提示。`dist-tags.latest` 必须变成刚发的版本，`dist.tarball` 的 URL 要能下载，`doctor` 要能跑。
国内镜像也可能仍挂 `0.0.0-stage` 或旧版本，必要时先同步镜像再验：

```sh
curl -X PUT https://registry.npmmirror.com/ipsenav-browser-core/sync
npm view ipsenav-browser-core dist-tags.latest --registry=https://registry.npmjs.org
```

装完第一次用会下载约 210MB 的固定版本 Chromium，这一步慢是正常的。

### 4. 以后升级 core，并通知插件仓库

- 改根 `package.json` 的版本（如 `npm version <新版本> --no-git-tag-version`），运行 `npm test`、`npm pack --dry-run`。
- 发布 core 后，去 `42ans/dsh-plugin-ipsenav-browser` 运行 `npm install ipsenav-browser-core@<新版本>`，确认 `dependencies` 是 `^<新版本>`、`package-lock.json` 同步，并在那边跑 `npm test` 后再发插件。
- 跨仓同步没有测试会从本仓库替你检查。插件仓库自己的测试会核对 manifest 的依赖范围与锁文件；根仓库的 `test/dsh-plugin.test.js` 和 `plugins/` 已经迁走。
- 如果 DSH 兼容范围变化，还要改插件仓库的 `engines.dsh`，并按插件仓库的发布文档刷新其索引。

## 五、不要上传的东西

| 路径 | 为什么 |
|---|---|
| `.ipsenav/` | 运行期状态：下载的 Chromium、profile 里的真实登录 Cookie、锁文件、临时目录 |
| `out/` | 评审与构建脚手架产物 |
| `docs/` | 设计文档只在仓库里，不进 npm 包；公开内容里不得出现本机绝对路径、用户名或临时目录实路径 |
| `node_modules/`、`*.tgz`、`*.log` | 依赖与构建 / 运行产物 |
| `vault.json`、`ipsenav-login.json` | 加密凭据与导出的登录态 |

`docs/evidence/fingerprint/` 随仓库走（[08-fingerprint.md](08-fingerprint.md) 引用它），但不进 npm 包。插件专用的 `market/`、插件测试和插件 CI 已迁到独立插件仓库。

## 六、拆分后的边界

- **本仓库**：`ipsenav-browser-core`、引擎源码、CLI / RPC、核心测试、文档与 `extensions/login-export`。
- **插件仓库**：`dsh-plugin-ipsenav-browser`、Host 插件、Client 设置页、随包 skill、插件测试与 CI、`market/index.json` 及其图标。
- **核心解析**：插件运行时只按「设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 `ipsenav-browser-core`」找 core；不再有“同仓库的 core”回退，也不要在本仓库增加 `dsh.bundle` 来迎合按根 manifest 扫描的索引。
- **插件索引**：新地址是 `https://cdn.jsdelivr.net/gh/42ans/dsh-plugin-ipsenav-browser@main/market/index.json`；旧 `42ans/Ipsenav-browser` 的索引地址不再维护。
- **历史**：插件历史用原提交的插件树单独重写，保留原 commit 说明、作者与日期；旧的合并提交、旧 tag 与旧 Release 留在本仓库。新插件 tag 在独立仓库打，旧插件 tag 不在这里移动。
- **为什么拆**：根包的 `package.json` 会声明 `dsh.bundle`，而 core 按设计没有 `dsh.bundle`；两者共用仓库时，多个索引把根包当成插件，出现“不是可安装插件 / 无能力”的误导性条目。拆开后，可安装插件的仓库根目录和 npm `repository` 都只指向插件本身。

## 七、一页清单

```sh
# 0. 自检
node --test
node src/cli.js doctor
npm pack --dry-run
git status --short

# 1. GitHub（只在本仓库做 core）
git push origin main
git tag -a v0.23.0 -m "ipsenav-browser-core 0.23.0"
git push origin v0.23.0
npm pack
gh release create v0.23.0 ipsenav-browser-core-0.23.0.tgz --title "ipsenav-browser-core 0.23.0"

# 2. npm：先登录，安全密钥 2FA 见第四节
npm login --auth-type=web
npm whoami
npm publish
npm view ipsenav-browser-core dist-tags.latest
npm view ipsenav-browser-core dist.tarball

# 3. 插件仓库随后更新依赖并发布（不在本仓库执行）
#    https://github.com/42ans/dsh-plugin-ipsenav-browser/blob/main/docs/release.md
```
