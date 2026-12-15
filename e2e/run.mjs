// Browser tests. Builds are not done here: run `npm run build` first.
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

try {
  // ------------------------------------------------------------ multiplayer
  console.log('Friends in one room');
  const host = await newPlayer('host', desktop, 'light');
  const friend = await newPlayer('friend', phone, 'dark');
  await host.goto(`${base}/play/durak?speed=test`);
  await host.click('#create');
  await host.fill('#nameIn', 'Tanya');
  await host.click('button[value=ok]');
  await host.waitForSelector('.codecard');
  const code = (await host.textContent('.code-chip')).trim();
  /^[A-Z0-9]{5}$/.test(code) ? ok(`room created with code ${code}`) : fail(`bad code ${code}`);
  await host.click('[data-key=turnSeconds] [data-value="90"]');

  await friend.goto(`${base}/?speed=test`);
  await friend.fill('#codeInput', code.toLowerCase());
  await friend.click('#joinForm button');
  await friend.waitForSelector('#nameIn');
  await friend.fill('#nameIn', 'Misha');
  await friend.click('button[value=ok]');
  await friend.waitForSelector('.codecard');
  await host.waitForFunction(() => document.querySelectorAll('.seats li').length >= 3 && document.body.textContent.includes('Misha'));
  ok('friend joined by typing the code and appears in the host lobby');
  (await friend.$('#start')) ? fail('non-host sees Start') : ok('only the host can start');
  await host.screenshot({ path: 'e2e/screens/mp-lobby-host.png' });
  await friend.screenshot({ path: 'e2e/screens/mp-lobby-friend.png' });

  await host.click('#start');
  await Promise.all([host.waitForSelector('.dk-card.mine'), friend.waitForSelector('.dk-card.mine')]);
  ok('both players were dealt in');
  const handSize = async (p) => (await p.$$('.dk-card.mine')).length;
  await host.waitForTimeout(400);
  (await handSize(host)) === 6 && (await handSize(friend)) === 6 ? ok('6 cards each') : fail('hands are not 6 cards');
  const leak = await friend.evaluate(() => {
    const cards = [...document.querySelectorAll('.dk-card')];
    // Other players' cards are placeholders (ids h<seat>-<n>) with no face at all.
    const opp = cards.filter((e) => /^h\d+-/.test(e.dataset.id));
    return { opp: opp.length, withFace: opp.filter((e) => e.dataset.face === '1' || e.textContent.trim()).length };
  });
  leak.opp > 0 && leak.withFace === 0 ? ok(`the friend's page holds ${leak.opp} opponent cards with no faces in the DOM`) : fail(`opponent cards leaked: ${JSON.stringify(leak)}`);
  // Spectator joins by link mid-game.
  const watcher = await newPlayer('watcher', phone, 'light');
  await watcher.goto(`${base}/r/${code}?speed=test`);
  await watcher.waitForSelector('#nameIn');
  await watcher.fill('#nameIn', 'Olga');
  await watcher.click('button[value=ok]');
  await watcher.waitForSelector('.dk-card');
  (await watcher.$$('.dk-card.mine')).length === 0 ? ok('late joiner watches without a hand') : fail('spectator got a hand');

  // Play a while, then reload the friend's page mid-game: they must get their seat back.
  for (let i = 0; i < 12; i++) { for (const p of [host, friend]) await playOnce(p); await host.waitForTimeout(60); }
  const before = await handSize(friend);
  await friend.reload();
  await friend.waitForSelector('.dk-card.mine', { timeout: 10000 }).catch(() => {});
  await friend.waitForTimeout(500);
  const after = await handSize(friend);
  after > 0 && Math.abs(after - before) <= 6 ? ok(`friend reloaded and got their hand back (${after} cards)`) : fail(`after reload friend has ${after} cards`);

  const clicks = await playToEnd([host, friend], 'mp');
  ok(`game played to the end with ${clicks} clicks`);
  await watcher.waitForSelector('#result', { timeout: 10000 }).then(() => ok('spectator saw the result'), () => fail('spectator saw no result'));
  const titles = await Promise.all([host, friend].map((p) => p.textContent('#result h2')));
  ok(`results: host "${titles[0]}", friend "${titles[1]}"`);
  await host.screenshot({ path: 'e2e/screens/mp-result-host.png' });
  await friend.screenshot({ path: 'e2e/screens/mp-result-friend.png' });
  (await friend.$('#again')) ? fail('non-host can restart') : ok('only the host can start a rematch');
  await host.click('#again');
  await friend.waitForFunction(() => !document.querySelector('#result') && document.querySelectorAll('.dk-card.mine').length === 6, null, { timeout: 10000 })
    .then(() => ok('rematch dealt to the friend'), () => fail('rematch did not reach friend'));

  for (const p of [host, friend, watcher]) if (p.errors.length) fail(`${p.label} console errors: ${p.errors.join(' | ')}`);
  await Promise.all([host, friend, watcher].map((p) => p.context().close()));

  // ------------------------------------------------------------ solo
  for (const [label, device, scheme, opp, variant] of [
    ['solo-phone', phone, 'dark', '5', 'perevodnoy'],
    ['solo-desktop', desktop, 'light', '1', 'podkidnoy'],
  ]) {
    console.log(`Solo game (${label})`);
    const p = await newPlayer(label, device, scheme);
    await p.goto(`${base}/solo/durak?speed=test`);
    await p.click(`[data-key=opponents] [data-value="${opp}"]`);
    await p.click(`[data-key="game.variant"] [data-value="${variant}"]`);
    await p.click('#go');
    await p.waitForSelector('.dk-card.mine');
    const c = await playToEnd([p], label);
    ok(`finished with ${c} clicks: "${await p.textContent('#result h2')}"`);
    await p.click('#again');
    await p.waitForFunction(() => !document.querySelector('#result') && document.querySelectorAll('.dk-card.mine').length === 6, null, { timeout: 10000 })
      .then(() => ok('play again deals a new game'), () => fail('play again did not deal'));
    if (p.errors.length) fail(`${label} console errors: ${p.errors.join(' | ')}`);
    await p.context().close();
  }

  // ------------------------------------------------------------ bad code
  const p = await newPlayer('bad', phone, 'light');
  await p.goto(`${base}/r/ZZZZZ`);
  await p.waitForSelector('#nameIn');
  await p.fill('#nameIn', 'X');
  await p.click('button[value=ok]');
  await p.waitForSelector('text=Room not found', { timeout: 8000 }).then(() => ok('unknown code shows "Room not found"'), () => fail('no error for bad code'));
  await p.context().close();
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
console.log('E2E OK');
