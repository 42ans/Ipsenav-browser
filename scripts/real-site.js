/**
 * 真实网站冒烟：saucedemo 登录 → 商品页 → 观察 → 截图。
 * 这是"LLM 用原语 + 观察完成一个真实网页任务"的最小证据。
 * 产物：out/real-site.json、out/real-site.png
 */
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Session } from '../src/session.js';
import { OUT_DIR } from '../src/paths.js';
import { writeJson } from '../src/util.js';

const report = { url: 'https://www.saucedemo.com/', steps: [], ok: false };
const session = await Session.open({ headless: true });

try {
  const t0 = Date.now();
  await session.navigate(report.url, { timeout: 30000 });
  report.loadMs = Date.now() - t0;

  const login = await session.observe({ level: 'semantic' });
  report.steps.push({ step: 'observe#login', url: login.page.url, nodes: login.page.nodes.length, bytes: JSON.stringify(login).length });

  const user = login.page.nodes.find((node) => node.role === 'textbox' && /username/i.test(node.name));
  const pass = login.page.nodes.find((node) => node.role === 'textbox' && /password/i.test(node.name));
  const button = login.page.nodes.find((node) => node.role === 'button' && /login/i.test(node.name));

  report.fields = { user: user?.ref ?? null, pass: pass?.ref ?? null, button: button?.ref ?? null };
  if (!user || !pass || !button) {
    report.steps.push({ step: 'fields', found: false, nodes: login.page.nodes.map((n) => `${n.role}:${n.name}`) });
    throw new Error('未找到登录表单字段');
  }

  const run = await session.act([
    { op: 'fill', ref: user.ref, text: 'standard_user', wpm: 80 },
    { op: 'fill', ref: pass.ref, text: 'secret_sauce', wpm: 80 },
    { op: 'click', ref: button.ref, pause: 80 },
    { op: 'waitFor', url: 'inventory', timeout: 25000 },
    { op: 'waitFor', selector: '.inventory_item', timeout: 15000 },
  ]);
  report.steps.push({ step: 'login', ok: run.ok, timing: run.timing, error: run.error });

  const inventory = await session.observe({ level: 'semantic' });
  report.steps.push({
    step: 'observe#inventory',
    url: inventory.page.url,
    title: inventory.page.title,
    nodes: inventory.page.nodes.length,
    bytes: JSON.stringify(inventory).length,
  });
  report.items = inventory.page.nodes.filter((n) => /add to cart/i.test(n.name)).length;

  const png = await session.screenshot();
  await writeFile(path.join(OUT_DIR, 'real-site.png'), png);
  report.screenshotBytes = png.length;

  report.ok = run.ok && report.items > 0;
} catch (error) {
  report.error = { message: error.message, code: error.code };
} finally {
  await session.close();
  await writeJson(path.join(OUT_DIR, 'real-site.json'), report);
}

console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
