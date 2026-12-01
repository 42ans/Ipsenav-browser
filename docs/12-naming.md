# 12 · 命名

> 本文档回答：这个项目该叫什么。约束不是"好听"，而是**名字要说中项目目的里的两个特征**。
> 可用性数据全部实测于 2026-11-24（npm registry + GitHub API），未标注的即为"未查"。

## 一、从目的里抽出两个特征

先把文档里的原句摆出来，命名只能从这三句里长出来：

| 出处 | 原句 | 抽出的特征 |
|---|---|---|
| [01-goal.md](01-goal.md) | 「让 LLM **像真人一样**进行网络 IO」 | **B：像人**（人类等价，痕迹与真人无法区分） |
| [00-context.md](00-context.md) | 「有头的意思是，有'**人头**'」「能不能**像人在场**」 | **A：亲自**（本人在场；不是代理、不是云、不是脚本替身） |
| [01-goal.md](01-goal.md) | 「它看到的、点到的、留下的痕迹，与一个**坐在浏览器前的真人**无法区分」 | A+B 的合成判据 |

一句话总结：

> 名字要指的是**"一个本人在场的人"**，而不是**"一个会点网页的工具"**。

这也是它和 browser-use / Stagehand / Playwright 的分界：那些名字都在说"能操作"，我们要说的是"在场"。

## 二、造词的三条硬约束

1. **一个词**：包名、bin 名、域名、GitHub 仓库名都要能放得下，不能是短语。
2. **两个语素至少各露一次**：只露"人"就退回 humanoid/avatar 那一类；只露"网"就退回 navigate/net 那一类。
3. **中英文都读得出来**：docs 是中文的，名字会天天出现在中文句子里。

## 三、语素库

造词只需要三列，任选一列拼两列即可：

| 特征 | 拉丁 / 希腊 | 英语 |
|---|---|---|
| **A 亲自 / 本人** | `ipse`（本人，强调代词，ipse dixit）、`ipsi-`（组合形）、`praesens`（在场、亲临）、`adsum`（我在、报到）、`adesse`（在旁）、`propria`（in propria persona：以本人身份出庭）、`pro se`（亲自出庭） | in person、in the flesh、first-hand |
| **B 像人 / 人** | `persona`（面具→位格）、`homo/homin-`（人科）、`prosopon`（希腊语：脸/面具/位格，person 的词源）、`humanus` | person、human、-man |
| **C 上网 / 通道** | `navis/navigare`（船/航行→navigate）、`rete`（网）、`via`（路）、`iter`（旅程）、`ianua`（门）、`limen`（门槛） | net、web、browse |

## 四、候选（实测）

### 甲类：两个字根都摆出来 —— 直接满足"构造"要求

| 名字 | 构造 | 读法 | 特征 | npm | GitHub | 品牌撞名 |
|---|---|---|---|---|---|---|
| **ipsona** | `ipse` + `persona`（省 -pers-） | ip-SO-na | A+B | 空 | 空 | 无 |
| **hominipse** | `homin-`（人科）+ `ipse` | ho-mi-NIP-se | A+B | 空 | 空 | 无 |
| **personipse** | `person` + `ipse` | per-so-NIP-se | A+B | 空 | 空 | 无 |
| **ipsenav** | `ipse` + `nav(is)` | IP-se-nav | A+C | 空 | 空 | 无 |
| **ipsebrowse** | `ipse` + `browse` | IP-se-browse | A+C | 空 | 空 | 无 |
| **navipse** | `nav` + `ipse` | na-VIP-se | A+C | 空 | 空 | 无 |

### 乙类：一个拉丁词本身已经同时含两义

| 名字 | 本义 | 读法 | 特征 | npm | GitHub | 品牌撞名 |
|---|---|---|---|---|---|---|
| **praesens** | 在场、亲临（prae + esse） | 普雷森斯 /ˈpreː.sens/ | A（在场即亲临） | 空 | 被占（0 库空号） | 波兰软件公司 PRAESENS、Shopify 代理商 praesens.co |
| **adsum** | 我在、报到（拉丁点名应答） | 阿德苏姆 /ˈad.sum/ | A | 空 | 被占（1 库） | 英国税务科技 Adsum、印度学习 App |
| **adesse** | 在旁、在场（不定式） | a-DES-se | A | 空 | 被占（1 库） | — |
| **ipse** | 本人 | IP-se | A | 空 | 未查（限流） | 太短，易读成 "IP" |
| **hominis** | 人的（属格） | HO-mi-nis | B | 空 | 未查（限流） | — |

> 说明：GitHub 的"被占"多为 0 库空号，实际做仓库时加后缀即可（`praesens-dev` / `praesens-io`，后者 npm 也空）。乙类的品牌撞名都在**互不相关的行业**（电商代理、税务 SaaS），不算致命，但 README 里要写一句"与同名公司无关"。

### 已被占的（供排除）

npm 已占：`manu`、`incarnate`、`humanly`、`ipseity`、`ipsea`（2026-05 新发的 1.0.0）。
GitHub 已占：`inperson`（Org）、`qinshen`、`by-hand`、`humanet`、`pro-se`、`personate`、`hands-on`、`zhenren`、`praesentia`（Org，7 库，活跃）。

## 五、排序理由

**甲类（造词）**
- `ipsona` 最好：6 个字母，最短；`ipse`+`persona` 两个词根都在；读音干净；像一个产品名而不是压缩包名。
- `hominipse` 次之：`homin-` 让它天然归入"人科"，`ipse` 收尾，"hominid 的兄弟"这个联想是对的。
- `personipse` 太长（10 字母），`persons` + `ipse` 的接缝读起来打结。
- `ipsenav` / `ipsebrowse` / `navipse`：只命中 A+C，**缺"人"**——而"像人"正是与所有 browser automation 的分界线，不该在名字里丢掉。

**乙类（真词）**
- `praesens` 的语义最准：它说的就是 00-context 里那句"能不能像人在场"，而且**不需要解释造词法**——查一下词典就懂。
- `adsum` 最有力：5 个字母，拉丁课堂点名时答"到！"就是这个字。缺点是不含"人"。
- `adesse` / `hominis` 偏弱。

**关于"browsipse"（用户提案）**
方向对在 `ipse`——它是这三个特征里最难找的那一半。但有三处要修：

1. **保留了 `brows-`**：新名会继续和 `browsim`（已知撞名：一家商业 AI Web 自动化产品 + 一篇 MUNI 硕士论文）共享检索前缀，改名等于白改。
2. **`-ipse` 在词尾、前面是 `s`**：`browsipse` 读成 "brow-sipse"，一眼像拼写错误或医学术语（-ipsis？）。
3. **前缀 `ai-`**：`ai-browsipse` 把"AI"放在最前，而"AI 能上网"是行业共识（browser-use 121.9k star 就在做这个），**不构成差异**；我们的差异在"亲自"和"像人"。

修正版：把 `ipse` 提到词首，语义顺序也顺了——**本人 → 上网**，即 `ipsenav` / `ipsebrowse`。

## 六、推荐

**主推 `praesens`，中文名「在场」。**

理由：这两个特征里，"像人"是形容词、是判据，"亲自在场"才是名词性的主张——它说的是一件正在发生的事。`praesens` 恰好只有这一个意思，而且是个真词，不需要向任何人解释"这是怎么造的"。

**如果你要求名字里字面看得见"人"：`ipsona`。**

**如果你要一个听起来像基础设施、又完全没人用过的：`hominipse`。**

### 迁移方式（双名策略，推荐）

不必一次性改 513 处（77 个文件里的 `browsim`）：

- **对外名字**改：`package.json` 的 `name`/`bin`、README 标题、docs 标题、GitHub 仓库名；
- **内部标识**留：`BrowsimError`、`window.__browsimMutationVersion`、`BROWSIM_*` 环境变量、`.browsim` 状态目录、`.browsim.lock` 先不动，等下一个大版本再批量改；
- **别名**加：`bin` 里同时挂新旧两个命令名，`BROWSIM_*` 与 `PRAESENS_*` 双读一版，给外部宿主一个过渡期。

代码内部的 228 处（`src/`）是纯机械替换，可以留到最后一次性做。

### 决定（2026-11-24，所有者拍板）

采用 **`ipsenav`**。

- **构成**：`ipse`「本人、亲自」+ `navis / navigare`「船、航行 → navigate」，两个语素都摆在字面里，语义顺序也对：先"本人在场"，再"上网"。
- **取舍**：它只字面含"本人 + 航行"，**不含独立的"人"语素**——`hominipse`、`ipsona` 才含。这里接受了这个损失："像人"由定位句（"人类等价的浏览器 I/O 层"）承担，不由名字承担；`ipse` 本身已经排掉"代理 / 云 / 脚本替身"三种读法。
- **可用性**：npm 空、GitHub 空、未发现同名品牌（2026-11-24 实测）。
- **落地**：v0.14.0 一次性改完（下面"迁移方式"一节里的 513 / 77 是当时的实测数，最终按全量替换执行），旧名保留一版兼容。决策与迁移细节见 [04-decisions.md](04-decisions.md) D23。

## 七、未验证 / 待定

- GitHub 上 `ipse`、`hominis` 两个 handle 因 API 限流未查。
- `praesens` 的中文社区是否已有同名项目未查。
- 域名 `.dev` / `.io` / `.com` 均未查（当前项目不依赖域名）。
