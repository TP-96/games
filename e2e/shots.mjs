// Screenshots of key screens for design review: node e2e/shots.mjs (needs `npm run dev` running).
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const base = process.env.BASE || 'http://localhost:5173';
async function shot(name, url, vp, scheme, style, fn) {
  const ctx = await b.newContext({ viewport: vp, colorScheme: scheme });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  if (style) await p.addInitScript((s) => localStorage.setItem('hub.style', JSON.stringify(s)), style);
  await p.goto(base + url);
  await p.waitForTimeout(400);
  if (fn) await fn(p);
  await p.screenshot({ path: `e2e/screens/${name}.png` });
  if (errs.length) console.log(name, 'ERRORS', errs.join(' | '));
  await ctx.close();
}
const phone = { width: 390, height: 844 }, desk = { width: 1280, height: 800 };
const solo = (opp) => async (p) => {
  await p.click(`.seg[data-key=opponents] button[data-value="${opp}"]`);
  await p.click('#go'); await p.waitForTimeout(1200);
  for (let i = 0; i < 4; i++) { const c = await p.$('.dk-card.playable'); if (c) { await c.click({ force: true }); await p.waitForTimeout(350); } }
};
await shot('cards-home-light', '/', phone, 'light');
await shot('cards-solo-phone-light', '/solo/durak?speed=test', phone, 'light', null, solo(2));
await shot('cards-solo-phone-dark', '/solo/durak?speed=test', phone, 'dark', { table: 'navy', back: 'midnight' }, solo(3));
await shot('cards-solo-desk-walnut', '/solo/durak?speed=test', desk, 'light', { table: 'walnut', back: 'saffron', four: true }, solo(2));
await shot('cards-solo-desk-dark-burgundy', '/solo/durak?speed=test', desk, 'dark', { table: 'burgundy', back: 'ink', face: 'light' }, solo(1));
await shot('picker-phone-dark', '/', phone, 'dark', { table: 'graphite', back: 'forest' }, async (p) => { await p.click('[data-style-btn]'); await p.waitForTimeout(300); });
await shot('hockey-phone-light', '/solo/durak?speed=test', phone, 'light', { deck: 'hockey', table: 'rink', back: 'maple' }, solo(2));
await shot('hockey-desk-dark', '/solo/durak?speed=test', desk, 'dark', { deck: 'hockey', table: 'rink', back: 'maple' }, solo(2));
await shot('hockey-picker-phone', '/', phone, 'light', { deck: 'hockey', table: 'rink', back: 'maple' }, async (p) => { await p.click('[data-style-btn]'); await p.waitForTimeout(300); });
await shot('picker-desk-light', '/', desk, 'light', { table: 'sand', back: 'lilac', four: true }, async (p) => { await p.click('[data-style-btn]'); await p.waitForTimeout(300); });
await b.close();
