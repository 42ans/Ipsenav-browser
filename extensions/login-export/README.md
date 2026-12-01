# Ipsenav 登录态导出（Chrome 扩展）

一个只有 `chrome.cookies` 与 `chrome.downloads` 权限的 MV3 扩展。装在**你日常用的 Chrome** 里，
点一下把已登录站点的 cookie 导出成 JSON，然后在本机用 `ipsenav login` 写进一个持久 profile。

> 不想装扩展：`node src/cli.js login --profile work --browser` 会打开一个 Ipsenav 自己的临时浏览器，
> 你在里面登录后回车，只把 cookie 复制进 profile（窗口关闭即删，不碰日常 Chrome，也不保存密码）。见 D28。

```powershell
# 1) 先在扩展里点「复制 JSON」（或「保存为文件」）
# 2) 在仓库里导入（会自动起一个 headless Chrome 写入，然后关闭）
Get-Clipboard -Raw | node src/cli.js login --profile work
# 或
node src/cli.js login --profile work --file "$env:USERPROFILE\Downloads\ipsenav-login-xxx.json"

# 3) 之后所有命令带上同一个 profile，就是已登录状态
node src/cli.js observe --profile work --url https://example.com --level focus
```

## 安装（一次性）

1. Chrome 打开 `chrome://extensions`，右上角打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选这个目录（`extensions/login-export`）。
3. 工具栏里会出现扩展图标；点开它，页面显示 cookie 数量与站点数。

Chrome 会提示这个扩展可以读取所有网站的数据——这是 `chrome.cookies` 与 `<all_urls>` 的必然代价，
只在你自己的浏览器里装，不要把 `.crx` 转给别人。

## 为什么不能直接读 / 复制日常 Chrome

我们实测过两条更直接的路，都不通（2026-11-26，Chrome 157 / Windows 11）：

| 路线 | 结果 |
|---|---|
| 复制 `User Data` 到我们自己的 profile 再用同一个 `chrome.exe` 启动 | 源库 503 条 v20 cookie，启动后 `Storage.getCookies` 返回 **0**；换 binary、换目录、用 junction 都一样 |
| 对日常 Chrome 开 `--remote-debugging-port` 直接 attach | Chrome 136+ 规定：默认 user-data-dir 上该开关**被忽略** |

原因是 Chrome 127+ 的 App-Bound Encryption：cookie 是 v20，密钥在 `Local State` 的
`app_bound_encrypted_key`，绑定 "Chrome 安装 + 当前用户 + 原始 profile 身份"，复制品解不开。
唯一还能拿到明文的是"页面所在的浏览器自己"。所以只有两条路：这个扩展（`chrome.cookies`），
或让用户在我们自己启动的浏览器里登录一次（`login --browser`，CDP 直接读）。

## 边界

- 只导 cookie，**不导密码、不导 localStorage、不导历史**。有些纯 JWT 站点把 token 放 localStorage，
  这类站点导入后仍可能要求登录。
- 导出 JSON 是明文登录凭证：导入后清空剪贴板 / 删文件；`ipsenav login` 默认会在导入成功后删除源文件。
- 扩展不联网、不上传任何数据（没有 `host_permissions` 之外的网络调用）。
- `ipsenav login` 也接受 Cookie-Editor 一类扩展的裸 JSON 数组（字段相同）；但它们的权限通常更大，
  能用这个最小扩展就用这个。
