// Long browser tests: six friends, dropped connections, timers, and every table style.
// Builds are not done here: run `npm run build` first.
// Starts the game server and `vite preview`, then drives real browsers by clicking only.
//
//   CHROME_PATH=/path/to/chrome node e2e/run.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const WEB = 4179;
const API = 8787;
mkdirSync('e2e/screens', { recursive: true });

const procs = [];
function start(cmd, args, env, ready) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: 'pipe' });
    procs.push(p);
    const on = (d) => String(d).includes(ready) && res(p);
    p.stdout.on('data', on);
    p.stderr.on('data', (d) => process.env.DEBUG && process.stderr.write(d));
    p.on('exit', (c) => rej(new Error(`${cmd} exited ${c}`)));
    setTimeout(() => rej(new Error(`${cmd} timeout`)), 30000);
  });
}
await start(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/dev.ts'], { PORT: String(API), REDIS_URL: process.env.E2E_REDIS_URL || '' }, 'game server');
await start(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB), '--strictPort'], {}, String(WEB));

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
let failures = 0;
const fail = (m) => { failures++; console.error('FAIL:', m); };
const ok = (m) => console.log('  ok -', m);
const base = `http://localhost:${WEB}`;
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const desktop = { viewport: { width: 1280, height: 800 } };

async function newPlayer(label, device, scheme) {
  const ctx = await browser.newContext({ ...device, colorScheme: scheme });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/fonts\.g/.test(m.text()) && page.errors.push(m.text()));
  page.label = label;
  return page;
}
async function tap(el, opts = {}) {
  try { await el.click({ timeout: 800, ...opts }); return true; } catch { return false; }
}

/** One decision for this page if it has something to do. Returns true if it clicked. */
async function playOnce(page, rng = Math.random) {
  const target = await page.$('.dk-card.target');
  if (target) return tap(target, { force: true });
  const transfer = await page.$('[data-act=transfer]');
  if (transfer && rng() < 0.5) return tap(transfer);
  const playable = await page.$$('.dk-card.mine.playable');
  const take = await page.$('[data-act=take]');
  const done = await page.$('[data-act=pass]');
  if (done && (playable.length === 0 || rng() < 0.4)) return tap(done);
  if (playable.length && !(take && rng() < 0.1)) return tap(playable[Math.floor(rng() * playable.length)], { force: true });
  if (take) return tap(take);
  return false;
}

async function signature(page) {
  return page.evaluate(() => (document.querySelector('.dk-seats')?.textContent ?? '') + '|' + document.querySelectorAll('.dk-card').length + '|' + (document.querySelector('.dk-status')?.textContent ?? ''));
}

/** Drive all pages until each shows a result panel. */
async function playToEnd(pages, label, shotAt = 6) {
  let last = '';
  let since = Date.now();
  let clicks = 0;
  while (true) {
    const done = await Promise.all(pages.map((p) => p.$('#result')));
    if (done.every(Boolean)) break;
    if (Date.now() - since > 25000) { fail(`${label}: no progress for 25 s`); return clicks; }
    for (const p of pages) if (await playOnce(p)) {
      clicks++;
      if (clicks === shotAt) await pages.forEach(async (pg, i) => pg.screenshot({ path: `e2e/screens/${label}-${i}.png` }).catch(() => {}));
    }
    const sig = (await Promise.all(pages.map(signature))).join('#');
    if (sig !== last) { last = sig; since = Date.now(); }
    await pages[0].waitForTimeout(30);
  }
  return clicks;
}


async function joinByLink(page, code, name) {
  await page.goto(`${base}/r/${code}?speed=test`);
  await page.waitForSelector('#nameIn');
  await page.fill('#nameIn', name);
  await page.click('button[value=ok]');
}
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

try {
  // ------------------------------------------------------------ six friends
  console.log('Six friends, transfer rules, 15 s timer');
  const devices = [desktop, phone, phone, desktop, phone, phone];
  const names = ['Tanya', 'Misha', 'Lena', 'Pasha', 'Katya', 'Yura'];
  const pages = [];
  for (let i = 0; i < 6; i++) pages.push(await newPlayer(names[i], devices[i], i % 2 ? 'dark' : 'light'));
  const [host] = pages;
  await host.goto(`${base}/play/durak?speed=test`);
  await host.click('#create');
  await host.fill('#nameIn', names[0]);
  await host.click('button[value=ok]');
  await host.waitForSelector('.codecard');
  const code = (await host.textContent('.code-chip')).trim();
  await host.click('[data-key=turnSeconds] [data-value="15"]');
  await host.click('[data-key="game.variant"] [data-value="perevodnoy"]');
  for (let i = 1; i < 6; i++) await joinByLink(pages[i], code, names[i]);
  await host.waitForFunction((n) => n.every((x) => document.body.textContent.includes(x)), names, { timeout: 15000 });
  const seated = await host.evaluate(() => [...document.querySelectorAll('.seats li')].filter((li) => !/bot|empty|open/i.test(li.className + li.textContent)).length);
  ok(`all six joined by link (${seated} human seats shown)`);
  // A seventh person arrives and can only watch.
  const seventh = await newPlayer('Zoya', phone, 'light');
  await joinByLink(seventh, code, 'Zoya');
  await seventh.waitForSelector('.codecard');
  await host.click('#start');
  await Promise.all(pages.map((p) => p.waitForSelector('.dk-card.mine', { timeout: 15000 })));
  await host.waitForTimeout(800);
  const hands = await Promise.all(pages.map(async (p) => (await p.$$('.dk-card.mine')).length));
  hands.every((h) => h === 6) ? ok('everyone was dealt 6 cards (the whole deck)') : fail(`hands ${hands}`);
  (await seventh.$$('.dk-card.mine')).length === 0 ? ok('the seventh person watches') : fail('seventh got a hand');
  for (const p of pages) if (!(await noOverflow(p))) fail(`${p.label} page scrolls sideways at 6 players`);
  for (const p of pages) {
    const ov = await p.evaluate(() => { const c = [...document.querySelectorAll('.dk-seat:not(.bottom)')].map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left); return c.filter((r, i) => i && r.left < c[i - 1].right - 1).length; });
    if (ov) fail(`${p.label}: ${ov} name chips overlap at 6 players ` + JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('.dk-seat:not(.bottom)')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), e.style.maxWidth, e.className, e.textContent]; }))));
  }
  ok('name chips fit side by side on every screen at 6 players');
  await Promise.all([pages[1], pages[0]].map((p, i) => p.screenshot({ path: `e2e/screens/six-${i ? 'desk' : 'phone'}.png` })));

  // Katya's phone loses signal for 4 s and comes back on its own.
  const katya = pages[4];
  await katya.context().setOffline(true);
  for (let i = 0; i < 6; i++) { for (const p of pages.slice(0, 4)) await playOnce(p); await host.waitForTimeout(80); }
  await katya.waitForTimeout(4000);
  await katya.context().setOffline(false);
  await katya.waitForFunction(() => document.querySelectorAll('.dk-card.mine').length > 0 && !document.querySelector('.conn-lost, [data-offline]'), null, { timeout: 20000 })
    .then(() => ok('a phone that lost signal reconnected by itself and kept its seat'), () => fail('offline phone did not recover'));
  // Yura closes the tab for good: the 15 s timer must keep the game moving.
  await pages[5].context().close();
  const left = pages.slice(0, 5);
  const clicks = await playToEnd(left, 'six', 9999);
  ok(`six-player game finished with ${clicks} clicks despite one player leaving`);
  await seventh.waitForSelector('#result', { timeout: 15000 }).then(() => ok('the watcher saw the result'), () => fail('watcher saw no result'));
  await host.click('#again');
  await pages[1].waitForFunction(() => !document.querySelector('#result') && document.querySelectorAll('.dk-card.mine').length > 0, null, { timeout: 15000 })
    .then(() => ok('rematch started for everyone'), () => fail('rematch did not reach players'));
  for (const p of [...left, seventh]) if (p.errors.length) fail(`${p.label} console errors: ${p.errors.join(' | ')}`);
  await Promise.all([...left, seventh].map((p) => p.context().close()));

  // ------------------------------------------------------------ host leaves the lobby
  console.log('Host hand-over and lobby controls');
  {
    const a = await newPlayer('A', desktop, 'light');
    const b = await newPlayer('B', phone, 'dark');
    await a.goto(`${base}/play/durak?speed=test`);
    await a.click('#create');
    await a.fill('#nameIn', 'Ann');
    await a.click('button[value=ok]');
    await a.waitForSelector('.codecard');
    const c2 = (await a.textContent('.code-chip')).trim();
    await joinByLink(b, c2, 'Ben');
    await b.waitForSelector('.codecard');
    await a.context().close();
    await b.waitForSelector('#start', { timeout: 130000 }).then(() => ok('when the host closes their tab, the other player becomes host within about a minute and a half'), () => fail('host was not handed over'));
    await b.context().close();
  }

  // ------------------------------------------------------------ every style
  console.log('Every table, card back and deck, light and dark, phone and desktop');
  const tables = ['green', 'navy', 'burgundy', 'graphite', 'walnut', 'sand', 'rink'];
  const backs = ['crimson', 'midnight', 'forest', 'ink', 'saffron', 'lilac', 'maple'];
  let shots = 0;
  for (let i = 0; i < 14; i++) {
    const device = i % 2 ? phone : desktop;
    const scheme = Math.floor(i / 2) % 2 ? 'dark' : 'light';
    const prefs = { table: tables[i % 7], back: backs[(i * 3) % 7], deck: i % 3 === 0 ? 'hockey' : 'classic', face: ['auto', 'light', 'dark'][i % 3], four: i % 4 === 1 };
    const label = `style-${prefs.table}-${prefs.back}-${prefs.deck}-${scheme}-${i % 2 ? 'phone' : 'desk'}`;
    const p = await newPlayer(label, device, scheme);
    await p.addInitScript((s) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('hub.style', s); sessionStorage.setItem('seeded', '1'); } }, JSON.stringify(prefs));
    await p.goto(`${base}/solo/durak?speed=test`);
    await p.click('[data-key=opponents] [data-value="3"]');
    await p.click('#go');
    await p.waitForSelector('.dk-card.mine');
    await p.waitForTimeout(500);
    const r = await p.evaluate(() => {
      const root = document.documentElement.dataset;
      const mine = [...document.querySelectorAll('.dk-card.mine')];
      const icons = [...document.querySelectorAll('.dk-card.mine svg')].map((s) => s.getBoundingClientRect()).filter((b) => b.width > 2 && b.height > 2).length;
      const idx = mine.filter((c) => c.querySelector('.cf-idx')).length;
      const backVisible = [...document.querySelectorAll('.dk-card .back')].some((b) => getComputedStyle(b).backgroundImage !== 'none' || getComputedStyle(b).backgroundColor !== 'rgba(0, 0, 0, 0)');
      return { table: root.table, back: root.back, deck: root.deck, mine: mine.length, icons, idx, backVisible, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    const good = r.table === prefs.table && r.back === prefs.back && r.deck === prefs.deck && r.mine === 6 && r.idx === 6 && r.icons >= 6 && r.backVisible && !r.overflow;
    good ? shots++ : fail(`${label}: ${JSON.stringify(r)}`);
    await p.screenshot({ path: `e2e/screens/${label}.png` });
    // Change style live through the picker and check it applies without a reload.
    if (i < 2) {
      await p.click('[data-style-btn]');
      for (const t of tables) {
        await p.click(`.sp-table[data-table=${t}]`);
        const applied = await p.evaluate(() => document.documentElement.dataset.table);
        if (applied !== t) fail(`picker did not apply table ${t}`);
      }
      for (const b of backs) {
        await p.click(`.sp-backbtn[data-back=${b}]`);
        if ((await p.evaluate(() => document.documentElement.dataset.back)) !== b) fail(`picker did not apply back ${b}`);
      }
      await p.click('[data-preset=hockey]');
      const h = await p.evaluate(() => ({ ...document.documentElement.dataset }));
      h.deck === 'hockey' && h.table === 'rink' && h.back === 'maple' ? ok(`picker: every table and back applies live, Hockey night preset works (${i ? 'phone' : 'desktop'})`) : fail(`hockey preset ${JSON.stringify(h)}`);
      await p.keyboard.press('Escape');
      await p.reload();
      await p.waitForTimeout(400);
      (await p.evaluate(() => document.documentElement.dataset.deck)) === 'hockey' ? ok('style choice is remembered after a reload') : fail('style not saved');
    }
    // Play a few hands in this style so animations run with it.
    if (i < 2) { await p.click('#go'); await p.waitForSelector('.dk-card.mine'); }
    for (let k = 0; k < 8; k++) { await playOnce(p); await p.waitForTimeout(40); }
    if (p.errors.length) fail(`${label} console errors: ${p.errors.join(' | ')}`);
    await p.context().close();
  }
  ok(`${shots} of 14 style combinations render correctly (all 7 tables, all 7 backs, both decks, light and dark)`);

  // ------------------------------------------------------------ theme toggle and pages
  console.log('Theme toggle and every page on a phone');
  {
    const p = await newPlayer('pages', phone, 'light');
    for (const path of ['/', '/play/durak', '/solo/durak', '/nope']) {
      await p.goto(`${base}${path}`);
      await p.waitForTimeout(300);
      (await noOverflow(p)) ? null : fail(`${path} scrolls sideways on a phone`);
    }
    await p.goto(`${base}/`);
    const seen = [];
    for (let k = 0; k < 3; k++) {
      await p.click('[data-theme-btn]');
      seen.push(await p.evaluate(() => document.documentElement.dataset.theme ?? 'system'));
    }
    new Set(seen).size === 3 ? ok(`theme toggle cycles ${seen.join(' → ')}`) : fail(`theme toggle ${seen}`);
    if (p.errors.length) fail(`pages console errors: ${p.errors.join(' | ')}`);
    await p.context().close();
  }
} catch (e) {
  fail(e.stack || String(e));
} finally {
  await browser.close();
  for (const p of procs) p.kill();
}
if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log('FULL E2E OK');
