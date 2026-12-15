import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const base = 'http://localhost:5173';
async function shot(name, url, vp, scheme, fn) {
  const ctx = await b.newContext({ viewport: vp, colorScheme: scheme });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto(base + url);
  await p.waitForTimeout(500);
  if (fn) await fn(p);
  await p.screenshot({ path: `e2e/screens/${name}.png` });
  if (errs.length) console.log(name, 'ERRORS', errs.join(' | '));
  await ctx.close();
}
const phone = { width: 390, height: 844 }, desk = { width: 1280, height: 800 };
await shot('home-phone-light', '/', phone, 'light');
await shot('home-desk-dark', '/', desk, 'dark');
await shot('game-phone-light', '/play/durak', phone, 'light');
await shot('solo-phone-dark', '/solo/durak?speed=test', phone, 'dark', async (p) => {
  await p.click('.seg[data-key=opponents] button[data-value="3"]');
  await p.click('#go'); await p.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { const c = await p.$('.dk-card.playable'); if (c) { await c.click({ force: true }); await p.waitForTimeout(400); } }
});
await shot('solo-desk-light', '/solo/durak?speed=test', desk, 'light', async (p) => {
  await p.click('.seg[data-key=opponents] button[data-value="2"]');
  await p.click('#go'); await p.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { const c = await p.$('.dk-card.playable'); if (c) { await c.click({ force: true }); await p.waitForTimeout(400); } }
});
await shot('lobby-phone-light', '/play/durak', phone, 'light', async (p) => {
  await p.click('#create'); await p.fill('#nameIn', 'Tanya'); await p.click('button[value=ok]');
  await p.waitForSelector('.codecard'); await p.click('#addBot'); await p.waitForTimeout(300);
});
await b.close();
