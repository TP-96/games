import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
for (const [deck, scheme] of [['hockey','light'],['classic','dark']]) {
  const p = await (await b.newContext({ viewport: { width: 1100, height: 560 }, colorScheme: scheme })).newPage();
  await p.addInitScript((d) => localStorage.setItem('hub.style', JSON.stringify({ deck: d, table: d === 'hockey' ? 'rink' : 'green', back: d === 'hockey' ? 'maple' : 'crimson' })), deck);
  await p.goto('http://localhost:5173/');
  await p.evaluate(async () => {
    const m = await import('/games/durak/ui/cardface.ts');
    const e = await import('/games/durak/engine/cards.ts');
    document.body.insertAdjacentHTML('beforeend', '<div id="s" style="display:flex;flex-wrap:wrap;gap:14px;padding:16px;background:var(--felt);position:fixed;inset:0;z-index:99"></div>');
    const ids = ['JS','QH','KD','AC','AH','6S','7D','8C','9H','10S'];
    const s = document.getElementById('s');
    for (const id of ids) { const c = e.parseCard(id); s.insertAdjacentHTML('beforeend', `<div class="art-card cf suit-${c.suit}" style="--w:150px;position:relative;margin:0;left:0;top:0;transform:none">${m.cardFaceHtml(c)}</div>`); }
    s.insertAdjacentHTML('beforeend', '<div class="back" style="--cw:150px;position:relative;width:150px;height:210px;border-radius:15px;overflow:hidden"></div>');
  });
  await p.waitForTimeout(300);
  await p.screenshot({ path: `e2e/screens/sheet-${deck}.png` });
}
await b.close();
