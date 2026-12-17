# 16 · 索引站勘误与核查

> 核查日期：2026-12-17。下列索引页面均为当天直接抓取的公开页面，站点自报的数据日期另记。索引站的结论会更新；本文件保留的是核查当时的字段和原文，供逐条复核。
>
> 两个 README 的「对索引站失实条目的申辩」只列表现与判断，本文件保存页面原文、字段、版本依据与源码位置。

## 基准事实

本仓库是核心包 `ipsenav-browser-core`。根 `package.json` 的 `name` 为 `ipsenav-browser-core`，`version` 为 `0.23.0`，`bin` 为 `ipsenav`，没有 `dsh` 字段。它提供浏览器引擎、CLI 与 stdio JSON-RPC，本身不是 DSH 插件包。

DSH 插件在独立仓库 `42ans/dsh-plugin-ipsenav-browser`。根 `package.json` 的 `name` 为 `dsh-plugin-ipsenav-browser`，`version` 为 `0.13.0`，`dsh.bundle.patch` 为 `./cordis.patch.yml`，`engines.dsh` 为 `^0.3.0-rc.3`。`index.js` 的 `toolList` 注册 13 个 `ipsenav_*` 工具；插件另带一个 `ipsenav-browser` skill 和一个设置页。

核查时 npm 的 `ipsenav-browser-core` 最新版为 `0.23.0`；`dsh-plugin-ipsenav-browser` 最新版为 `0.12.0`，该版本同样声明 `dsh.bundle.patch: "./cordis.patch.yml"`。插件仓库主分支的 `0.13.0` 当时尚未发布。

## dsh.so

页面：<https://www.dsh.so/zh/artifact/ipsenav-browser-42ans/>，页面自报数据截至 2026-12-15 UTC。

页面把条目标为「@42ans/Ipsenav-browser — DSH 插件」，同一页上同时出现：

- 安装命令 `dsh plugin --profile web add github:42ans/Ipsenav-browser#v0.22.1`，以及「测试工件 v0.22.1」「插件 v0.22.1 → 当前 0.23.0」。
- 「版本绑定」写「插件版本 `v0.23.0`」「扫描版本 `0.23.0` npm」「当前版本 `0.23.0`」；版本卡中的包名是 `ipsenav-browser-core`。
- 安装验证结论是「未声明 dsh.bundle、不挂载任何插件能力」「装上也用不了插件功能」；常见问题给出的安装命令是 `dsh plugin --profile web add ipsenav-browser-core`。
- 安全报告写「静态扫描 低」「动态审计无结论」「总评级 低」；概览写「风险 低风险」「信任 未评级」。

核对：

- `npm view ipsenav-browser-core@0.23.0 version repository.url` 指向核心包与核心仓库。`npm view ipsenav-browser-core@0.23.0 dsh` 没有输出，根清单没有 `dsh` 字段。「未声明 `dsh.bundle`」对核心包成立，对插件不成立。
- `npm view dsh-plugin-ipsenav-browser@0.12.0 version dsh.bundle.patch` 返回 `0.12.0` 与 `./cordis.patch.yml`；插件仓库主分支的 `package.json` 为 `0.13.0`，同样声明 `dsh.bundle.patch`。
- 因此，该页的安装结论指向一个不承担插件职责的核心包，低风险结论也只绑定了核心包 `0.23.0`。页面没有展示对插件包 `dsh-plugin-ipsenav-browser` 的安装验证或安全扫描结论。

## dshfind

页面：<https://dshfind.com/zh/plugins/42ans/Ipsenav-browser>，页面显示更新于 2026-12-13。

页面标题为「Ipsenav-browser」，仓库链接指向核心仓库根目录，并写：

> 这不是可安装的插件包
>
> package.json 里没有声明 dsh.bundle，即使装进 profile 也不会被装配加载。

核对：这份判断与核心仓库根 `package.json` 一致，该文件确实没有 `dsh` 字段；但页面没有列出 `dsh-plugin-ipsenav-browser`，也没有指向插件仓库。可安装的插件包在独立仓库根目录，其清单声明 `dsh.bundle.patch: "./cordis.patch.yml"`。该页从核心包的清单得出了整个 Ipsenav 没有可安装插件包的结论。

## dshplugin.online

页面：<https://dshplugin.online/plugins/42ans--ipsenav-browser>。

页面位于 Tools 插件目录，标题为「Ipsenav-browser — Tools plugin for DeepSeek Harness」，页首写 `Tools 10`；Package 区列的是：

- name：`ipsenav-browser-core`
- version：`0.23.0`
- bin：`ipsenav`
- node：`>=22`

页面的安装示例是 `npm install -g ipsenav-browser-core`，README 取自核心仓库；抓取时的 README 仍写「`plugins/dsh-plugin-ipsenav-browser/` 是同仓库的 DSH Host 插件」，并把安装入口指向核心包的全局安装命令。

核对：当前插件仓库根目录的 `package.json` 是 `dsh-plugin-ipsenav-browser@0.13.0`，`index.js` 注册 13 个 `ipsenav_*` 工具。该页把核心包的命令、版本、README 与插件目录的标题拼在一起，工具数也不是当前插件的数据。

## dshku

页面：<https://dshku.com/zdh/23114.html>，页面底部标注数据生成时间为 2026-12-09。

抓取时页面写「版本 0.10.1」「4/4 装得上 · 启动通过」「风险分 15」；「结论与信号」中包括：

- 「提示时序规避　延迟或择时执行，规避加载期检查　证据：index.js:233」
- 「提示子进程调用　代码中调用子进程接口　证据：index.js:176」
- 「提示运行时异常　加载期间抛出未捕获异常　证据：L3 运行记录」
- 「提示非零退出　加载后进程以非零状态结束　证据：L3 检测结果」

核对：

- 从 npm 取出的 `dsh-plugin-ipsenav-browser@0.10.1` 发布物中，`package/index.js` 第 176 行以 `process.execPath` 执行 `src/cli.js serve`，它启动的是核心包自己的 RPC 后端。
- 同一文件的第 227 行先 `await call('shutdown')`，随后 `proc.stdin.end()`；第 233 行的 `setTimeout(resolve, 3000)` 只在等待子进程退出，收到 `exit` 就 `clearTimeout`。这是关闭流程的等待计时器。
- 风险分与上述标签对应的是 0.10.1；核查时 npm 上已是 0.12.0，页面没有 0.12.0 的版本条目。页面也没有解释「启动通过」与「运行时异常」「非零退出」两项提示的关系，以及它们在 `linux-runsc` 检测环境中的含义。

这两处代码分别承担启动自身后端与等待退出，不包含规避加载检查或隐藏行为的动作。把进程管理写法直接命名成「时序规避」「子进程调用」，再与风险分并列，不能作为当前插件的安全缺陷证据。

## 其他旧条目

| 索引站 | 页面 | 抓取时仍然显示 | 与当前状态的差别 |
|---|---|---|---|
| dshhub | <https://dshhub.org/en/plugins/42ans/Ipsenav-browser--plugins-dsh-plugin-ipsenav-browser/> | 版本 0.10.1，Harness peer range `>=0.2.2-rc.5 <0.3.0`，安装命令固定旧提交并带 `plugins/dsh-plugin-ipsenav-browser` 路径，README 写留空时回落到同仓库 core | 当前插件 0.13.0，`engines.dsh` 为 `^0.3.0-rc.3`，代码在插件仓库根目录，核心解析顺序是设置页、`IPSENAV_DSH_REPO`、随插件安装的 core |
| findharness | <https://findharness.com/plugins/42ans-ipsenav-browser-plugins-dsh-plugin-ipsenav-browser> | 描述写「nine tools」，仓库路径为 `42ans/ipsenav-browser/plugins/dsh-plugin-ipsenav-browser`，安装命令为 `github:42ans/ipsenav-browser`，README 来自旧 monorepo 布局 | 当前插件注册 13 个工具，位于独立仓库根目录，安装入口是 `dsh-plugin-ipsenav-browser` |
| awesome-dsh-plugin | <https://awesome-dsh-plugin.com/zh/p/42ans/Ipsenav-browser--plugins-dsh-plugin-ipsenav-browser/> | 描述写「九个工具」，README 写 DSH `>=0.2.2-rc.5 <0.3.0`、旧插件路径与同仓库 core 回退 | 当前插件注册 13 个工具，要求 DSH `^0.3.0-rc.3`，并已移除同仓库 core 回退 |

## 核对方式

- 页面原文于 2026-12-17 直接请求站点取得；同一站点的不同语言页未作为引文来源。
- 版本与清单字段来自 npm registry 的 `npm view`，以及插件仓库主分支的 `package.json`、`package-lock.json` 与 `index.js`。
- dshku 指向的源码行来自 `dsh-plugin-ipsenav-browser@0.10.1` 的 npm 发布包，不是当前分支。
- 当前插件注册 13 个 `ipsenav_*` 工具，可由 `index.js` 的 `toolList` 逐项核对；测试也断言活动工具数为 13。
