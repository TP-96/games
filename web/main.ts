import './site.css';
import { CATALOG, CatalogGame, TableHandle, gameById } from './catalog.js';
import { LocalTransport, RemoteTransport, Transport, serverUrl, ConnStatus } from './net.js';
import type { PublicRoom, RoomSettings, ServerMsg, WireStep } from '../platform/types.js';
import { esc } from '../games/durak/ui/table.js';
import { applyStyle, openStylePicker } from './style-prefs.js';
import { cardFaceHtml } from '../games/durak/ui/cardface.js';
import { parseCard } from '../games/durak/engine/cards.js';

const SITE = 'Parlour';
const app = document.getElementById('app')!;
const dialog = document.getElementById('dialog') as HTMLDialogElement;
const params = new URLSearchParams(location.search);

// ------------------------------------------------------------------ small stores

const store = {
  get(k: string) {
    try { return localStorage.getItem(k); } catch { return null; }
  },
  set(k: string, v: string) {
    try { localStorage.setItem(k, v); } catch { /* private mode */ }
  },
};
const getName = () => store.get('hub.name') ?? '';
const tokens = (): Record<string, string> => {
  try { return JSON.parse(store.get('hub.tokens') ?? '{}'); } catch { return {}; }
};
const saveToken = (code: string, token: string) => {
  const t = tokens();
  t[code] = token;
  // Keep the 20 most recent.
  const keys = Object.keys(t);
  for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete t[k];
  store.set('hub.tokens', JSON.stringify(t));
};

function speed() {
  if (params.get('speed') === 'test') return { anim: 40, think: 20, settle: 40, deal: 2 };
  const s = store.get('hub.speed');
  if (s === 'fast') return { anim: 260, think: 350, settle: 450, deal: 40 };
  return { anim: 420, think: 700, settle: 750, deal: 60 };
}

// ------------------------------------------------------------------ theme

type Theme = 'system' | 'light' | 'dark';
const THEME_ICON: Record<Theme, string> = {
  system: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor"/></svg>',
  light: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  dark: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>',
};
const theme = (): Theme => (store.get('hub.theme') as Theme) || 'system';
function applyTheme() {
  const t = theme();
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  document.querySelectorAll<HTMLElement>('[data-theme-btn]').forEach((b) => {
    b.innerHTML = THEME_ICON[t];
    b.title = `Theme: ${t}`;
    b.setAttribute('aria-label', `Theme: ${t}`);
  });
}
document.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('[data-theme-btn]')) {
    const order: Theme[] = ['system', 'light', 'dark'];
    store.set('hub.theme', order[(order.indexOf(theme()) + 1) % 3]);
    applyTheme();
  }
});

const STYLE_ICON =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="5" width="10" height="14" rx="2" transform="rotate(-8 8.5 12)"/><rect x="10.5" y="5" width="10" height="14" rx="2" transform="rotate(8 15.5 12)" fill="var(--page)"/></svg>';
document.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('[data-style-btn]')) openStylePicker(dialog, (id) => cardFaceHtml(parseCard(id)));
});
applyStyle();

// ------------------------------------------------------------------ routing

let cleanup: (() => void) | null = null;
function go(path: string, replace = false) {
  if (replace) history.replaceState(null, '', path + location.search);
  else history.pushState(null, '', path + location.search);
  route();
}
window.addEventListener('popstate', () => route());
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-link]');
  if (a && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    go(a.getAttribute('href')!);
  }
});

function route() {
  cleanup?.();
  cleanup = null;
  if (dialog.open) dialog.close();
  const path = location.pathname.replace(/\/+$/, '') || '/';
  let m: RegExpMatchArray | null;
  if ((m = path.match(/^\/r\/([A-Za-z0-9]{3,8})$/))) return roomPage(m[1].toUpperCase());
  if ((m = path.match(/^\/play\/([a-z0-9-]+)$/)) && gameById(m[1])) return gamePage(gameById(m[1])!);
  if ((m = path.match(/^\/solo\/([a-z0-9-]+)$/)) && gameById(m[1])) return soloPage(gameById(m[1])!);
  return homePage();
}

function header(extra = '') {
  return `<header class="top">
    <a class="brand" href="/" data-link><span class="mark"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.3C9.2 19.2 2.4 14.3 2.4 8.7 2.4 5.6 4.8 3.2 7.8 3.2c1.8 0 3.3.9 4.2 2.3.9-1.4 2.4-2.3 4.2-2.3 3 0 5.4 2.4 5.4 5.5 0 5.6-6.8 10.5-9.6 12.6Z"/></svg></span>${SITE}</a>
    <span class="spacer"></span>${extra}
    <button class="icon" data-style-btn title="Table style" aria-label="Table style">${STYLE_ICON}</button>
    <button class="icon" data-theme-btn></button>
  </header>`;
}

// ------------------------------------------------------------------ home

function homePage() {
  document.title = `${SITE} · card games with friends`;
  app.innerHTML = `${header()}
  <main class="home">
    <section class="hero">
      <div>
        <h1>Card games with <span>friends.</span></h1>
        <p>Make a room, send the code, play. Nothing to install and no accounts. Computer players fill any empty seats.</p>
      </div>
      <div class="join">
        <h2>Got a code?</h2>
        <form id="joinForm" autocomplete="off">
          <input class="code" id="codeInput" maxlength="5" placeholder="ABCDE" aria-label="Room code" inputmode="text" autocapitalize="characters" spellcheck="false" />
          <button class="btn solid">Join</button>
        </form>
        <p class="err" id="joinErr"></p>
      </div>
    </section>
    <div class="section-head"><h2>Games</h2></div>
    <div class="grid">
      ${CATALOG.map(tileHtml).join('')}
      <div class="soon">More games are on the way.</div>
    </div>
    <p class="foot">${SITE} keeps rooms for 12 hours after the last move.</p>
  </main>`;
  applyTheme();
  const input = document.getElementById('codeInput') as HTMLInputElement;
  input.addEventListener('input', () => {
    input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    document.getElementById('joinErr')!.textContent = '';
  });
  document.getElementById('joinForm')!.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = input.value;
    if (code.length !== 5) {
      document.getElementById('joinErr')!.textContent = 'Codes are 5 letters and numbers.';
      return;
    }
    go(`/r/${code}`);
  });
}

function tileHtml(g: CatalogGame) {
  return `<article class="tile">
    <div class="art">${g.art()}</div>
    <div class="body">
      <h3>${g.title}</h3>
      <p>${g.tagline}</p>
      <div class="meta"><span>${g.players}</span><span>${g.minutes}</span></div>
      <div class="actions">
        <a class="btn solid" href="/play/${g.id}" data-link>Play ${g.title}</a>
      </div>
    </div>
  </article>`;
}

// ------------------------------------------------------------------ game page

function gamePage(g: CatalogGame) {
  document.title = `${g.title} · ${SITE}`;
  app.innerHTML = `${header()}
  <main class="gamepage">
    <div class="banner">${g.art()}</div>
    <div>
      <h1>${g.title}</h1>
      <p class="lead">${g.tagline}</p>
    </div>
    <div class="choices">
      <div class="choice">
        <h2>Play with friends</h2>
        <p>Start a room and share its code or link. Up to ${g.maxPlayers} players, with computer players for empty seats.</p>
        <button class="btn solid" id="create">Create a room</button>
      </div>
      <div class="choice">
        <h2>Play the computer</h2>
        <p>A quick game against computer players, right here in your browser.</p>
        <a class="btn" href="/solo/${g.id}" data-link>Start a solo game</a>
      </div>
    </div>
    <section class="prose"><h2 style="margin-bottom:12px">How to play</h2>${g.rulesHtml}</section>
  </main>`;
  applyTheme();
  document.getElementById('create')!.addEventListener('click', async () => {
    const name = await askName();
    if (!name) return;
    sessionStorage.setItem('hub.create', g.id);
    go('/r/new');
  });
}

function askName(title = 'What should we call you?'): Promise<string | null> {
  return new Promise((resolve) => {
    dialog.innerHTML = `<form method="dialog" id="nameForm">
      <h2>${title}</h2>
      <div><label class="label" for="nameIn">Your name</label>
      <input class="text" id="nameIn" maxlength="20" autocomplete="nickname" value="${esc(getName())}" required /></div>
      <div class="row"><button class="btn ghost" value="cancel" formnovalidate>Cancel</button><button class="btn solid" value="ok">Continue</button></div>
    </form>`;
    const input = dialog.querySelector('input')!;
    dialog.onclose = () => {
      const v = input.value.trim();
      if (dialog.returnValue === 'ok' && v) {
        store.set('hub.name', v);
        resolve(v);
      } else resolve(null);
    };
    dialog.showModal();
    input.select();
  });
}

// ------------------------------------------------------------------ room (online and solo)

interface RoomCtx {
  transport: Transport;
  game: CatalogGame | null;
  room: PublicRoom | null;
  me: string;
  code: string;
  table: TableHandle | null;
  gameKey: number | null;
  seat: number | null;
  lastView: unknown;
  status: ConnStatus;
  clockOffset: number;
  solo: boolean;
}

function roomPage(codeOrNew: string) {
  const creating = codeOrNew === 'NEW';
  const gameId = sessionStorage.getItem('hub.create');
  if (creating && !gameId) return go('/', true);
  const ctx = newCtx(new RemoteTransport(serverUrl()), false);
  app.innerHTML = `${header()}<div class="center">Connecting…</div>`;
  applyTheme();
  const begin = async () => {
    let name = getName();
    if (creating) {
      sessionStorage.removeItem('hub.create');
      ctx.transport.send({ t: 'create', gameId: gameId!, name });
      return;
    }
    const token = tokens()[codeOrNew];
    if (!token && !name) {
      name = (await askName('Join the game')) ?? '';
      if (!name) return go('/');
    }
    ctx.code = codeOrNew;
    ctx.transport.send({ t: 'join', code: codeOrNew, name: name || 'Player', token });
  };
  wire(ctx);
  void begin();
  cleanup = () => {
    ctx.table?.destroy();
    ctx.transport.close();
  };
}

function soloPage(g: CatalogGame) {
  document.title = `${g.title} · solo · ${SITE}`;
  const saved = (() => {
    try { return JSON.parse(store.get(`hub.solo.${g.id}`) ?? '{}'); } catch { return {}; }
  })();
  const opp = saved.opponents ?? 1;
  const diff = saved.difficulty ?? 'normal';
  const gs: Record<string, unknown> = saved.game ?? {};
  app.innerHTML = `${header()}
  <main class="lobby">
    <h1 style="font-size:clamp(32px,9vw,52px);font-weight:800;font-stretch:118%">${g.title}, solo</h1>
    <div class="settings" id="soloSettings">
      <div class="set"><span class="label">Computer opponents</span>${seg('opponents', Array.from({ length: g.maxPlayers - 1 }, (_, i) => [String(i + 1), String(i + 1)]), String(opp), false)}</div>
      <div class="set"><span class="label">Difficulty</span>${seg('difficulty', [['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], diff, false)}</div>
      ${g.settings.map((s) => settingHtml(s, gs, false)).join('')}
    </div>
  </main>
  <div class="dock"><button class="btn solid" id="go">Deal the cards</button></div>`;
  applyTheme();
  const sel: Record<string, string> = { opponents: String(opp), difficulty: diff };
  const gameSel: Record<string, unknown> = { ...gs };
  bindSettings(document.getElementById('soloSettings')!, (key, value) => {
    if (key === 'opponents' || key === 'difficulty') sel[key] = String(value);
    else gameSel[key] = value;
  });
  document.getElementById('go')!.addEventListener('click', () => {
    store.set(`hub.solo.${g.id}`, JSON.stringify({ opponents: Number(sel.opponents), difficulty: sel.difficulty, game: gameSel }));
    startSolo(g, Number(sel.opponents), sel.difficulty, gameSel);
  });
}

function startSolo(g: CatalogGame, opponents: number, difficulty: string, gameSettings: Record<string, unknown>) {
  const ctx = newCtx(new LocalTransport(), true);
  wire(ctx);
  const t = ctx.transport;
  t.send({ t: 'create', gameId: g.id, name: getName() || 'You' });
  t.send({ t: 'removeSeat', seat: 1 });
  t.send({ t: 'settings', settings: { game: gameSettings, botDifficulty: difficulty as RoomSettings['botDifficulty'], turnSeconds: 0 } });
  for (let i = 0; i < opponents; i++) t.send({ t: 'addBot' });
  t.send({ t: 'start' });
  cleanup = () => {
    ctx.table?.destroy();
    t.close();
  };
}

function newCtx(transport: Transport, solo: boolean): RoomCtx {
  return { transport, game: null, room: null, me: '', code: '', table: null, gameKey: null, seat: null, lastView: null, status: 'connecting', clockOffset: 0, solo };
}

function wire(ctx: RoomCtx) {
  ctx.transport.onMessage((m) => onServer(ctx, m));
  ctx.transport.onStatus((s) => {
    ctx.status = s;
    const el = document.getElementById('conn');
    if (el) el.textContent = s === 'open' ? '' : s === 'offline' ? 'Offline' : 'Reconnecting…';
  });
  ctx.transport.onReconnect(() => {
    if (ctx.code) ctx.transport.send({ t: 'join', code: ctx.code, name: getName() || 'Player', token: tokens()[ctx.code] });
  });
}

function onServer(ctx: RoomCtx, m: ServerMsg) {
  switch (m.t) {
    case 'welcome':
      ctx.code = m.code;
      ctx.me = m.memberId;
      if (!ctx.solo) {
        saveToken(m.code, m.token);
        if (location.pathname !== `/r/${m.code}`) history.replaceState(null, '', `/r/${m.code}${location.search}`);
      }
      return;
    case 'room': {
      ctx.room = m.room;
      ctx.me = m.you;
      ctx.game = gameById(m.room.gameId) ?? null;
      if (!m.room.inGame) {
        if (ctx.solo) return; // solo games skip the lobby
        ctx.table?.destroy();
        ctx.table = null;
        ctx.gameKey = null;
        renderLobby(ctx);
      } else {
        ensureStage(ctx);
        updateStageMeta(ctx);
      }
      return;
    }
    case 'sync': {
      ensureStage(ctx);
      const fresh = ctx.gameKey !== m.gameKey && m.index === 0;
      ctx.gameKey = m.gameKey;
      ctx.seat = m.seat;
      ctx.lastView = m.view;
      hideResult();
      ctx.table!.sync(m.view, { ...seatMeta(ctx), deadline: m.deadline, away: m.away, clockOffset: ctx.clockOffset }, fresh);
      ctx.table!.onIdle = () => maybeShowResult(ctx);
      return;
    }
    case 'steps': {
      if (!ctx.table || m.gameKey !== ctx.gameKey) return;
      if (m.steps.length) ctx.lastView = m.steps[m.steps.length - 1].final;
      ctx.table.steps(m.steps as WireStep<unknown>[], { deadline: m.deadline, away: m.away });
      return;
    }
    case 'pong':
      ctx.clockOffset = m.now - Date.now();
      return;
    case 'error':
      onError(ctx, m.message, m.code);
      return;
  }
}

function onError(ctx: RoomCtx, message: string, code?: string) {
  if (code === 'not_found' || code === 'bad_code') {
    app.innerHTML = `${header()}<div class="center"><div><h2 style="margin-bottom:8px">Room not found</h2><p>${esc(message)}</p><p><a class="btn solid" href="/" data-link>Back home</a></p></div></div>`;
    applyTheme();
    ctx.transport.close();
    return;
  }
  ctx.table?.unlock();
  flash(message);
}

function flash(msg: string) {
  let el = document.getElementById('flash');
  if (!el) {
    el = document.createElement('div');
    el.id = 'flash';
    el.style.cssText = 'position:fixed;left:50%;top:70px;transform:translateX(-50%);z-index:2000;background:var(--red);color:#fff;padding:8px 14px;border-radius:6px;font-weight:650;font-size:14px;max-width:calc(100vw - 24px);';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout((el as unknown as { t?: number }).t);
  (el as unknown as { t?: number }).t = window.setTimeout(() => (el!.hidden = true), 2600);
}

function seatMeta(ctx: RoomCtx) {
  const r = ctx.room;
  if (!r) return { seats: [] };
  // The game's seats are the lobby seats at the time it started; the room keeps that order.
  return {
    seats: r.seats.map((s) => ({
      bot: s.kind === 'bot',
      online: s.kind === 'human' ? (r.members.find((m) => m.id === s.memberId)?.online ?? false) : true,
    })),
  };
}

// ---------------------------------------------------------------- lobby

function seg(key: string, opts: [string, string][], value: string, disabled: boolean) {
  return `<div class="seg" role="group" data-key="${key}">${opts
    .map(([v, l]) => `<button type="button" data-value="${v}" aria-pressed="${v === value}" ${disabled ? 'disabled' : ''}>${l}</button>`)
    .join('')}</div>`;
}

function settingHtml(s: CatalogGame['settings'][number], values: Record<string, unknown>, disabled: boolean) {
  if (s.kind === 'choice') {
    return `<div class="set"><span class="label">${s.label}</span>${seg(`game.${s.key}`, s.options.map((o) => [o.value, o.label]), String(values[s.key] ?? s.options[0].value), disabled)}</div>`;
  }
  return `<div class="set"><label class="switch"><input type="checkbox" data-key="game.${s.key}" ${values[s.key] ?? true ? 'checked' : ''} ${disabled ? 'disabled' : ''}/> ${s.label}</label></div>`;
}

function bindSettings(root: HTMLElement, onChange: (key: string, value: unknown) => void) {
  root.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg button');
    if (!b || b.disabled) return;
    const segEl = b.closest<HTMLElement>('.seg')!;
    segEl.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    const key = segEl.dataset.key!;
    onChange(key.replace(/^game\./, ''), b.dataset.value);
  });
  root.addEventListener('change', (e) => {
    const i = e.target as HTMLInputElement;
    if (i.type === 'checkbox' && i.dataset.key) onChange(i.dataset.key.replace(/^game\./, ''), i.checked);
  });
}

function renderLobby(ctx: RoomCtx) {
  const r = ctx.room!;
  const g = ctx.game;
  if (!g) return;
  document.title = `Room ${r.code} · ${g.title} · ${SITE}`;
  const isHost = r.hostId === ctx.me;
  const meMember = r.members.find((m) => m.id === ctx.me);
  const mySeat = meMember?.seat ?? null;
  const hostName = r.members.find((m) => m.host)?.name ?? 'the host';
  const link = `${location.origin}/r/${r.code}`;
  const full = r.seats.length >= g.maxPlayers;
  const spectators = r.members.filter((m) => m.seat === null);
  const losses = Object.entries(r.history.losses).sort((a, b) => b[1] - a[1]);
  const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.focus;

  app.innerHTML = `${header(`<span class="conn" id="conn"></span><span class="code-chip">${r.code}</span>`)}
  <main class="lobby">
    <div>
      <h1 style="font-size:clamp(30px,8vw,48px);font-weight:800;font-stretch:118%">${g.title}</h1>
    </div>
    <section class="codecard">
      <span class="label" style="margin:0">Room code</span>
      <div class="big" aria-label="Room code ${r.code}">${[...r.code].map((c) => `<span>${c}</span>`).join('')}</div>
      <p>Friends can enter this code on the home page, or open the link.</p>
      <div class="row">
        <button class="btn small" id="copyLink" data-focus="copy">Copy invite link</button>
        ${'share' in navigator ? '<button class="btn small" id="shareLink">Share…</button>' : ''}
      </div>
    </section>
    <section class="panel">
      <h2>Players <small>${r.seats.length} of ${g.maxPlayers}</small></h2>
      <ul class="seats">
        ${r.seats
          .map((s, i) => {
            const isMe = s.kind === 'human' && s.memberId === ctx.me;
            const m = s.kind === 'human' ? r.members.find((x) => x.id === s.memberId) : null;
            const name = s.kind === 'bot' ? s.name : s.name;
            const pills = [
              m?.host ? '<span class="pill host">host</span>' : '',
              s.kind === 'bot' ? `<span class="pill">computer · ${s.difficulty}</span>` : '',
              isMe ? '<span class="pill">you</span>' : '',
            ].join('');
            const dot = s.kind === 'human' ? `<i class="dot ${m?.online ? 'on' : ''}" title="${m?.online ? 'online' : 'offline'}"></i>` : '';
            const canRemove = isHost && !(s.kind === 'human' && s.memberId === r.hostId);
            return `<li><span class="n">${i + 1}</span><span class="who">${dot}${esc(name)}${pills}</span>${
              canRemove ? `<button class="icon" data-remove="${i}" aria-label="Remove ${esc(name)}" title="Remove">✕</button>` : ''
            }</li>`;
          })
          .join('')}
        ${isHost && !full ? `<li class="add"><button class="btn ghost" id="addBot" data-focus="addbot">+ Add a computer player</button></li>` : ''}
      </ul>
      ${spectators.length ? `<p style="color:var(--muted);font-size:14px;margin:10px 0 0">Watching: ${spectators.map((m) => esc(m.name)).join(', ')}</p>` : ''}
      ${mySeat === null && !full ? '<p><button class="btn small" id="takeSeat">Take a seat</button></p>' : ''}
      ${mySeat === null && full ? '<p style="color:var(--muted);font-size:14px">All seats are taken. You can watch the game.</p>' : ''}
    </section>
    <section class="panel">
      <h2>Settings ${isHost ? '' : `<small>Set by ${esc(hostName)}</small>`}</h2>
      <div class="settings" id="settings">
        ${g.settings.map((s) => settingHtml(s, r.settings.game, !isHost)).join('')}
        <div class="set"><span class="label">Computer players</span>${seg('botDifficulty', [['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], r.settings.botDifficulty, !isHost)}</div>
        <div class="set"><span class="label">Time per move</span>${seg('turnSeconds', [['0', 'Off'], ['15', '15s'], ['30', '30s'], ['45', '45s'], ['90', '90s']], String(r.settings.turnSeconds), !isHost)}</div>
      </div>
    </section>
    ${r.history.games ? `<section class="panel"><h2>This room <small>${r.history.games} game${r.history.games === 1 ? '' : 's'}</small></h2><div class="score">${losses.length ? losses.map(([n, c]) => `<span>${esc(n)} · durak ${c}×</span>`).join('') : '<span>No durak yet</span>'}</div></section>` : ''}
    <p><button class="btn ghost small" id="leave">Leave room</button></p>
  </main>
  <div class="dock">${
    isHost
      ? `<button class="btn solid" id="start" ${r.seats.length < 2 ? 'disabled' : ''}>Start game</button>`
      : `<span class="wait">Waiting for ${esc(hostName)} to start…</span>`
  }</div>`;
  applyTheme();
  const t = ctx.transport;
  if (focusKey) document.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus();
  document.getElementById('copyLink')?.addEventListener('click', async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    try {
      await navigator.clipboard.writeText(link);
      b.textContent = 'Link copied';
    } catch {
      b.textContent = link;
    }
  });
  document.getElementById('shareLink')?.addEventListener('click', () => {
    navigator.share?.({ title: `Play ${g.title}`, text: `Join my ${g.title} game, code ${r.code}`, url: link }).catch(() => undefined);
  });
  document.getElementById('addBot')?.addEventListener('click', () => t.send({ t: 'addBot' }));
  document.getElementById('takeSeat')?.addEventListener('click', () => t.send({ t: 'takeSeat' }));
  document.getElementById('start')?.addEventListener('click', () => t.send({ t: 'start' }));
  document.getElementById('leave')!.addEventListener('click', () => {
    t.send({ t: 'leave' });
    setTimeout(() => go('/'), 50);
  });
  app.querySelectorAll<HTMLElement>('[data-remove]').forEach((b) => b.addEventListener('click', () => t.send({ t: 'removeSeat', seat: Number(b.dataset.remove) })));
  if (isHost) {
    bindSettings(document.getElementById('settings')!, (key, value) => {
      if (key === 'botDifficulty') t.send({ t: 'settings', settings: { botDifficulty: value as RoomSettings['botDifficulty'] } });
      else if (key === 'turnSeconds') t.send({ t: 'settings', settings: { turnSeconds: Number(value) } });
      else t.send({ t: 'settings', settings: { game: { ...r.settings.game, [key]: value } } });
    });
  }
}

// ---------------------------------------------------------------- the game stage

function ensureStage(ctx: RoomCtx) {
  if (ctx.table && document.getElementById('stage')) return;
  const g = ctx.game ?? gameById(ctx.room?.gameId ?? '') ?? CATALOG[0];
  ctx.game = g;
  const chip = ctx.solo ? '' : `<span class="conn" id="conn"></span><span class="code-chip" title="Room code">${ctx.room?.code ?? ''}</span>`;
  app.innerHTML = `<div class="room">${header(`${chip}<button class="btn small ghost" id="leaveGame">${ctx.solo ? 'Quit' : 'Leave'}</button>`)}<div class="stage" id="stage"></div></div>`;
  applyTheme();
  ctx.table?.destroy();
  ctx.table = g.createTable((action) => ctx.transport.send({ t: 'act', action }), speed);
  document.getElementById('stage')!.appendChild(ctx.table.el);
  document.getElementById('leaveGame')!.addEventListener('click', () => {
    if (ctx.solo) return go(`/play/${g.id}`);
    const over = ctx.lastView && g.outcome(ctx.lastView).over;
    if (!over && ctx.seat !== null && !confirmLeave()) return;
    ctx.transport.send({ t: 'leave' });
    setTimeout(() => go('/'), 50);
  });
  document.title = `${g.title} · ${SITE}`;
}

function confirmLeave() {
  // A built-in dialog keeps this simple and works on phones.
  return window.confirm('Leave this game? A computer player will take over your cards.');
}

function updateStageMeta(ctx: RoomCtx) {
  ctx.table?.setMeta(seatMeta(ctx));
  if (document.getElementById('result')) maybeShowResult(ctx);
}

function hideResult() {
  document.getElementById('result')?.remove();
}

function maybeShowResult(ctx: RoomCtx) {
  const g = ctx.game;
  if (!g || !ctx.lastView || !ctx.room) return;
  const o = g.outcome(ctx.lastView);
  if (!o.over) return hideResult();
  if (ctx.table?.busy) return;
  const isHost = ctx.room.hostId === ctx.me;
  const losses = Object.entries(ctx.room.history.losses).sort((a, b) => b[1] - a[1]);
  const html = `<div class="result" id="result" role="dialog" aria-label="${esc(o.title)}">
    <h2 class="${o.won === true ? 'win' : o.won === false ? 'lose' : ''}">${esc(o.title)}</h2>
    <p>${esc(o.detail)}</p>
    ${!ctx.solo && losses.length ? `<div class="score">${losses.map(([n, c]) => `<span>${esc(n)} · durak ${c}×</span>`).join('')}</div>` : ''}
    <div class="row">${
      isHost
        ? `<button class="btn solid" id="again">Play again</button>${ctx.solo ? `<a class="btn" href="/solo/${g.id}" data-link>Change setup</a>` : '<button class="btn" id="toLobby">Back to lobby</button>'}`
        : `<span class="wait" style="color:var(--muted);font-weight:600;align-self:center">Waiting for the host…</span>`
    }</div>
  </div>`;
  hideResult();
  document.getElementById('stage')?.insertAdjacentHTML('beforeend', html);
  document.getElementById('again')?.addEventListener('click', () => {
    hideResult();
    ctx.transport.send({ t: 'toLobby' });
    ctx.transport.send({ t: 'start' });
  });
  document.getElementById('toLobby')?.addEventListener('click', () => ctx.transport.send({ t: 'toLobby' }));
}

// ------------------------------------------------------------------ hooks for the browser tests

declare global {
  interface Window { __hub: unknown }
}
window.__hub = { version: 1 };

applyTheme();
route();
