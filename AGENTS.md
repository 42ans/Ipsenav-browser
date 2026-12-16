# AGENTS

> 给在这个仓库里干活的 AI 与协作者：读这一页就够了，细节在 [`docs/`](docs/)。
> 这份仓库是**对外的源码仓库**，不是内部工作区——写进 README、注释、提交信息的每个字，外面的人都看得到。

## 这是什么

Ipsenav：给 LLM 的人类等价浏览器 I/O 层。两个包：

| 包 | 目录 | 内容 |
|---|---|---|
| `ipsenav-browser-core` | 仓库根 | 浏览器引擎、CDP、CLI、stdio JSON-RPC、测试 |
| `dsh-plugin-ipsenav-browser` | `plugins/dsh-plugin-ipsenav-browser/` | DeepSeek Harness Host 插件（13 个工具 + 1 个 skill + 设置页） |

插件把 core 声明成依赖，运行时按「设置页核心目录 → `IPSENAV_DSH_REPO` → 随插件安装的 core → 同仓库的 core」解析。

`market/index.json` 是给 DSH「发现」用的插件索引（配 `market/icons/`，不进 npm 包），发完插件跑
`node market/build.mjs` 刷新版本；细节见 [`docs/14-release.md`](docs/14-release.md) 第七节。

## 先跑起来

```bash
node --test                       # 全量测试（约 80s，会起真浏览器）
node src/cli.js doctor            # 环境、运行时、指纹状态
node scripts/self-check.js        # 29 项能力自检（无网络、无可见窗口）
node src/cli.js demo              # 轨迹点击 + 填表（隔离桌面）
```

要求 Node ≥ 22、Windows（隔离桌面与 WinRT OCR 是 Windows 特性）；Chromium 钉版本，首次运行自动下载约 210MB。

## 改代码时的约定

- **零运行时依赖**（core）；插件只允许 `@deepseek-ai/schemastery` 与 `ipsenav-browser-core` 两个依赖。
- ESM、`node --test`、不加构建步骤；Windows 专属能力用 `src/win/` 下的脚本并做好平台判断。
- 改动行为要同时改 `test/`；提交前 `node --test` 全绿（连续跑有偶发的浏览器启动抖动，单跑失败的那一个文件确认）。
- 注释里**不要**写本机绝对路径、用户名、临时目录的实际路径。需要指路就写 `README` 或直接说明原因。
- README 是对外口径：只写「是什么、怎么用、边界在哪」，**不写**内部版本演进日志、决策编号、交接说明。
- `docs/` 是设计文档（架构、决策、契约、指纹审计、路线图、交接），可以公开，但**同样不许出现本机信息**。

## 版本与发布

当前：core `0.23.0`、插件 `0.13.0`（本地版本，未发布）。两者版本独立演进；插件的 `dependencies` 必须等于 `^<core 版本>`，测试会拦。

```bash
# 1. 自检
node --test && npm pack --dry-run

# 2. 升版本：core 改根 package.json；插件改 plugins/…/package.json（含 ^core 依赖）；测试会自动对齐

# 3. GitHub：tag + Release（附件用 npm pack 产物）
git tag -a v0.23.0 -m "ipsenav-browser-core 0.23.0" && git push origin v0.23.0
git tag -a "dsh-plugin-ipsenav-browser@0.13.0" -m "插件 0.13.0" && git push origin "dsh-plugin-ipsenav-browser@0.13.0"
npm pack --pack-destination "$env:TEMP\rel"
gh release create v0.23.0 "$env:TEMP\rel\*.tgz" --title "Ipsenav 0.23.0" --notes-file notes.md

# 4. npm：先 core 后插件，必须在各自包目录里跑
npm publish                       # EOTP 时见下面的 2FA 说明
cd plugins/dsh-plugin-ipsenav-browser && npm publish && cd -

# 5. 验产物（不要只看发布提示）
npm view <pkg> dist-tags.latest
npm view <pkg> dist.tarball     # 这个 URL 要能下载

# 6. 刷插件索引（只改插件版本时也要跑）
node market/build.mjs && node market/build.mjs --check
```

发布账号与凭据在本机（不写进仓库）：GitHub `42ans`（`gh` 已登录）、npm `42ans`（登录态在 `%USERPROFILE%\.npmrc`）。
账号 2FA 是**安全密钥**，终端里没有 6 位码可敲：`npm publish` 会返回 `EOTP`，按
[14-release 第五节第 0 小节](docs/14-release.md) 用 `--json` 取出 `authUrl` / `doneUrl`，浏览器确认后拿一次性
token 再 `npm publish --otp=<token>`。token 一次性，两个包要两轮；`202` 是异步处理不是失败，等 `dist-tags` 变化再判断。

## 铁律

1. **公开物里零本机信息**：不出现 `C:\…` 绝对路径、Windows 用户名、真实邮箱、临时目录实路径、机器指纹。
2. **凭据不入库**：token、cookie、`vault.json`、`ipsenav-login.json` 一律不进 git、不进包、不进日志。
3. **运行态不入库**：`.ipsenav/`（含真实登录 Cookie）、`node_modules/`、`*.log`、`*.tgz`、`out/`。
4. **发布不可逆**：版本号不能复用；发之前 `npm pack --dry-run` 看清单，`npm publish --dry-run` 看元数据。
5. **顺序固定**：core 先、插件后；插件依赖范围必须与 core 版本匹配。
6. **描述属实**：README / package.json 里写的工具数、能力、命令名都要能在代码里对得上。
7. **文档不进 npm 包**：`files` 只列 `src`、`fixtures`、`extensions`、`scripts`、`assets`、`runtime.json`、`README.md`、`LICENSE`。
8. **不要 force push `main`、不要动已发布的 tag**；历史已经被重写过一次，别再来第二次。
9. **提交身份**：`42ans <347219639+42ans@users.noreply.github.com>`（noreply，不暴露真实邮箱）。
10. **不确定就问**：尤其在改写历史、删 Release、改账号设置之前。

## 文档地图（`docs/`）

| 文件 | 回答什么 |
|---|---|
| [00-context](docs/00-context.md) / [01-goal](docs/01-goal.md) | 从哪来、要达成什么、什么不算成功 |
| [02-architecture](docs/02-architecture.md) / [03-contract](docs/03-contract.md) | 组成与对外契约（核心） |
| [04-decisions](docs/04-decisions.md) | 已定与已排除的决策、为什么 |
| [05-risks](docs/05-risks.md) / [06-roadmap](docs/06-roadmap.md) | 未验证的假设、分阶段计划 |
| [07-handoff](docs/07-handoff.md) | **接手先读**：当前进度、下一步、别做什么 |
| [08-fingerprint](docs/08-fingerprint.md) | 残余指纹审计与实测数字 |
| [09-extensions](docs/09-extensions.md) / [10-observer](docs/10-observer.md) | 扩展与观察层细节 |
| [11-landscape](docs/11-landscape.md) / [12-naming](docs/12-naming.md) | 同类项目对照、命名 |
| [13-dsh-plugin-brief](docs/13-dsh-plugin-brief.md) | 插件侧设计与实测 |
| [14-release](docs/14-release.md) | 发布：平台、顺序、自检、坑 |
| [mvp](docs/mvp.md) | 现在能跑什么、实测数字、边界 |

## 许可

GPL-3.0-or-later。改代码即表示同意按同一许可分发。
