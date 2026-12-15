// End-to-end test: builds nothing itself. Run `npm run build` first; this starts `vite preview`,
// drives real games through the UI with clicks only (never calling the engine directly),
// and fails on any console error, stuck game, or illegal UI state.
//
//   CHROME_PATH=/path/to/chrome node e2e/play.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const PORT = 4179;
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const GAMES = Number(process.env.GAMES || 4);
mkdirSync('e2e/screens', { recursive: true });

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((res, rej) => {
  server.stdout.on('data', (d) => String(d).includes(String(PORT)) && res());
  server.on('exit', () => rej(new Error('preview server exited')));
  setTimeout(() => rej(new Error('preview server timeout')), 20000);
});

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
let failures = 0;
const fail = (msg) => { failures++; console.error('FAIL:', msg); };
// The UI keeps moving while we look at it (bots act on timers), so an element may vanish between
// query and click. Treat that as "look again", not as a failure.
async function tap(el, opts = {}) {
  try { await el.click({ timeout: 600, ...opts }); return true; } catch { return false; }
}

async function playGames(label, settings, viewport, scheme, games) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((s) => localStorage.setItem('durak.settings', JSON.stringify(s)), settings);
  await page.goto(`http://localhost:${PORT}/?speed=test&seed=${label.length * 1000}`);
  await page.waitForSelector('.card');

  const results = [];
  let clicks = 0;
  let lastSig = '';
  let stuckSince = Date.now();
  let shot = false;
  while (results.length < games) {
    if (Date.now() - stuckSince > 15000) { fail(`${label}: no progress for 15 s`); break; }
    await page.waitForTimeout(25);
    const over = await page.$('#dlgOver[open]');
    if (over) {
      const st = await page.evaluate(() => {
        const s = window.__durak.state();
        return { loser: s.loser, cards: s.players.map((p) => p.hand.length), deck: s.deck.length };
      });
      const title = await page.textContent('#overTitle');
      if (st.deck !== 0) fail(`${label}: game over with cards in stock`);
      const holders = st.cards.filter((n) => n > 0).length;
      if (holders > 1) fail(`${label}: more than one player holding cards at game over`);
      results.push(title);
      await page.click('#btnAgain');
      await page.waitForTimeout(150);
      stuckSince = Date.now();
      continue;
    }
    const info = await page.evaluate(() => {
      const s = window.__durak.state();
      return { sig: JSON.stringify([s.table, s.players.map((p) => p.hand.length), s.taking, s.passed, s.bout]), busy: window.__durak.busy(), status: s.status, table: s.table.length };
    });
    if (info.sig !== lastSig) { lastSig = info.sig; stuckSince = Date.now(); }
    if (info.busy || info.status !== 'playing') continue;

    if (!shot && clicks > 4 && info.table >= 3) {
      await page.waitForTimeout(150);
      await page.screenshot({ path: `e2e/screens/${label}.png` });
      shot = true;
    }

    const target = await page.$('.card.target');
    if (target) { if (await tap(target)) clicks++; continue; }
    const transfer = await page.$('#btnTransfer:not([hidden])');
    if (transfer && Math.random() < 0.5) { if (await tap(transfer)) clicks++; continue; }
    const playable = await page.$$('.card.mine.playable');
    const take = await page.$('#btnTake:not([hidden])');
    const done = await page.$('#btnDone:not([hidden])');
    if (done && (playable.length === 0 || Math.random() < 0.4)) { if (await tap(done)) clicks++; continue; }
    if (playable.length > 0 && !(take && Math.random() < 0.1)) {
      const card = playable[Math.floor(Math.random() * playable.length)];
      if (await tap(card, { force: true })) clicks++;
      continue;
    }
    if (take) { if (await tap(take)) clicks++; continue; }
  }
  if (errors.length) fail(`${label}: console errors: ${errors.join(' | ')}`);
  console.log(`${label}: ${results.length} games via ${clicks} clicks -> ${results.join(', ')}`);
  await ctx.close();
}

const base = { difficulty: 'normal', firstBoutLimitFive: true, theme: 'system', speed: 'normal' };
try {
  await playGames('desktop-light-2p', { ...base, opponents: 1, variant: 'podkidnoy' }, { width: 1280, height: 800 }, 'light', GAMES);
  await playGames('desktop-dark-4p-perevodnoy', { ...base, opponents: 3, variant: 'perevodnoy', difficulty: 'hard' }, { width: 1280, height: 800 }, 'dark', GAMES);
  await playGames('mobile-dark-3p', { ...base, opponents: 2, variant: 'podkidnoy', difficulty: 'easy' }, { width: 390, height: 844 }, 'dark', GAMES);
  await playGames('mobile-light-6p', { ...base, opponents: 5, variant: 'perevodnoy' }, { width: 390, height: 844 }, 'light', Math.max(1, GAMES / 2));
} finally {
  await browser.close();
  server.kill();
}
if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('E2E OK');
