/**
 * Agent 示例：observe → 决策 → act 的循环（规则版，不含 LLM）。
 *
 * 目的不是"演示智能"，而是演示宿主该怎样用这三个动作面：
 * - 先拿全量快照认页面；
 * - 用 act 完成一步；
 * - 再用 base 增量确认结果（token 远小于全量）；
 * - 出错时按结构化错误决定重试或重新观察。
 *
 * 产物：out/agent-demo.json、out/agent-demo.png
 */
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Session } from '../src/session.js';
import { OUT_DIR } from '../src/paths.js';
import { writeJson } from '../src/util.js';

const report = { site: 'https://www.saucedemo.com/', steps: [], ok: false };
const session = await Session.open({ headless: true });

const log = (message, data = {}) => {
  report.steps.push({ at: new Date().toISOString(), message, ...data });
  console.log(`[agent] ${message}`, Object.keys(data).length ? JSON.stringify(data) : '');
};

const find = (snapshot, role, pattern) =>
  snapshot.page.nodes.find((node) => node.role === role && pattern.test(node.name));

try {
  await session.navigate(report.site, { timeout: 30000 });
  let snapshot = await session.observe({ level: 'semantic' });
  log('observe#1 认页面', { nodes: snapshot.page.nodes.length, bytes: JSON.stringify(snapshot).length });

  const username = find(snapshot, 'textbox', /username/i);
  const password = find(snapshot, 'textbox', /password/i);
  const login = find(snapshot, 'button', /login/i);
  if (!username || !password || !login) throw new Error('登录表单结构变化，找不到字段');
  log('决定：填账号密码并登录', { refs: [username.ref, password.ref, login.ref] });

  const loginRun = await session.act([
    { op: 'fill', ref: username.ref, text: 'standard_user', wpm: 90 },
    { op: 'fill', ref: password.ref, text: 'secret_sauce', wpm: 90 },
    { op: 'click', ref: login.ref, pause: 80 },
    { op: 'waitFor', url: 'inventory', timeout: 25000 },
    { op: 'waitFor', selector: '.inventory_item', timeout: 15000 },
  ]);
  if (!loginRun.ok) throw new Error(`登录失败: ${loginRun.error.code} ${loginRun.error.message}`);
  log('act 完成：登录', { executed: loginRun.executed, p95: loginRun.timing.deviationMs.p95 });

  const diff = await session.observe({ base: snapshot.snapshotId });
  if (diff.reset) {
    log('observe#2 已跨页，基线重置（全量）', { nodes: diff.page.nodes.length, bytes: JSON.stringify(diff).length });
  } else {
    log('observe#2 增量确认', {
      added: diff.page.added.length,
      removed: diff.page.removed.length,
      changed: diff.page.changed.length,
      bytes: JSON.stringify(diff).length,
    });
  }

  snapshot = await session.observe({ level: 'semantic' });
  const addToCart = find(snapshot, 'button', /add to cart/i);
  if (!addToCart) throw new Error('商品页没有加购按钮');
  log('决定：把第一个商品加入购物车', { ref: addToCart.ref });

  const cartRun = await session.act([
    { op: 'click', ref: addToCart.ref, pause: 80 },
    { op: 'waitFor', expression: 'document.querySelector(".shopping_cart_badge")?.textContent === "1"', timeout: 5000 },
  ]);
  if (!cartRun.ok) throw new Error(`加购失败: ${cartRun.error.code} ${cartRun.error.message}`);

  const badge = await session.eval('document.querySelector(".shopping_cart_badge")?.textContent ?? null');
  log('act 完成：加购', { badge });

  const shot = await session.screenshot();
  await writeFile(path.join(OUT_DIR, 'agent-demo.png'), shot);
  report.ok = badge === '1';
  report.badge = badge;
} catch (error) {
  report.error = { message: error.message, code: error.code };
} finally {
  await session.close();
  await writeJson(path.join(OUT_DIR, 'agent-demo.json'), report);
}

console.log(report.ok ? '\n✓ agent demo 成功' : `\n✗ agent demo 失败: ${report.error?.message}`);
process.exitCode = report.ok ? 0 : 1;
