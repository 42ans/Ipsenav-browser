/**
 * 测试用：在 Chrome 允许的端口上起本地 HTTP 服务。
 *
 * 背景：Chrome 有一份"受限端口"清单（`kRestrictedPorts`），导航到这些端口直接报
 * `net::ERR_UNSAFE_PORT`，页面根本不会加载。本机 Windows 的动态端口范围是
 * 1024–15000（`netsh int ipv4 show dynamicport tcp` 实测 Start 1024 / 13977 个），
 * 而 `server.listen(0)` 就从这个范围取端口，于是测试会随机撞上 6000、6665–6669、
 * 10080 之类被拉黑的端口——2026-12-01 全量跑就因此一次挂掉 12 个用例（都在
 * `test.before` 的导航上），单跑同一文件又是绿的。
 *
 * 放在 `test/` 外层（而不是 `test/support/`）：Node 的默认匹配会把 `test/` 下所有
 * `.js` 当成测试文件，放进去会多出一个"空测试"。
 *
 * 这里改成：绑定 0 → 检查端口是否受限 → 受限就关掉重绑，最多 20 次。端口仍然是
 * 系统分配的随机值，只是拒绝落在黑名单里。
 */

/** Chrome 视为不安全的端口（Chromium `net/base/port_util.cc` 的 kRestrictedPorts）。 */
const UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 138, 139, 143, 161,
  179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587,
  601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000,
  6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

/**
 * 在 `127.0.0.1` 上绑定一个 Chrome 允许的随机端口。
 *
 * @param {import('node:net').Server} server 已创建、尚未 listen 的服务
 * @param {string} [host]
 * @returns {Promise<number>} 实际端口
 */
export async function listenSafe(server, host = '127.0.0.1') {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const { port } = server.address();
    if (!UNSAFE_PORTS.has(port)) return port;
    await new Promise((resolve) => server.close(resolve));
  }
  throw new Error('listenSafe：连续 20 次都没拿到 Chrome 允许的端口');
}
