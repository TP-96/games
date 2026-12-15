/**
 * Per-player look: table, card back, card faces and suit colours. Saved on this device only,
 * so every player at a table can pick their own.
 */
export interface StylePrefs {
  table: string;
  back: string;
  face: 'auto' | 'light' | 'dark';
  four: boolean;
  deck: 'classic' | 'hockey';
}

export const TABLES: { id: string; name: string; color: string }[] = [
  { id: 'green', name: 'Club green', color: '#13624a' },
  { id: 'navy', name: 'Navy', color: '#1a3260' },
  { id: 'burgundy', name: 'Burgundy', color: '#5e1a26' },
  { id: 'graphite', name: 'Graphite', color: '#2b2e33' },
  { id: 'walnut', name: 'Walnut', color: '#5b3b24' },
  { id: 'sand', name: 'Sand', color: '#d8c9a9' },
  { id: 'rink', name: 'Ice rink', color: '#e9f1f6' },
];

export const BACKS: { id: string; name: string }[] = [
  { id: 'crimson', name: 'Crimson' },
  { id: 'midnight', name: 'Midnight' },
  { id: 'forest', name: 'Forest' },
  { id: 'ink', name: 'Ink grid' },
  { id: 'saffron', name: 'Saffron' },
  { id: 'lilac', name: 'Lilac' },
  { id: 'maple', name: 'Maple' },
];

/** One-tap looks. */
export const PRESETS: { id: string; name: string; prefs: Partial<StylePrefs> }[] = [
  { id: 'classic', name: 'Classic', prefs: { deck: 'classic', table: 'green', back: 'crimson' } },
  { id: 'hockey', name: 'Hockey night', prefs: { deck: 'hockey', table: 'rink', back: 'maple' } },
];

const KEY = 'hub.style';
const DEFAULTS: StylePrefs = { table: 'green', back: 'crimson', face: 'auto', four: false, deck: 'classic' };

export function loadStyle(): StylePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const p = { ...DEFAULTS, ...raw } as StylePrefs;
    if (!TABLES.some((t) => t.id === p.table)) p.table = DEFAULTS.table;
    if (!BACKS.some((b) => b.id === p.back)) p.back = DEFAULTS.back;
    if (!['auto', 'light', 'dark'].includes(p.face)) p.face = 'auto';
    p.four = !!p.four;
    if (p.deck !== 'hockey') p.deck = 'classic';
    return p;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveStyle(p: StylePrefs) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

export function applyStyle(p: StylePrefs = loadStyle()) {
  const r = document.documentElement;
  r.dataset.table = p.table;
  r.dataset.back = p.back;
  r.dataset.deck = p.deck;
  if (p.face === 'auto') delete r.dataset.face;
  else r.dataset.face = p.face;
  if (p.four) r.dataset.four = '';
  else delete r.dataset.four;
}

const sample = (id: string, faceHtml: (id: string) => string) => `<div class="sp-card cf suit-${id.slice(-1)}">${faceHtml(id)}</div>`;

/** Opens the picker in `dialog`. Changes apply live and are saved as they are made. */
export function openStylePicker(dialog: HTMLDialogElement, faceHtml: (id: string) => string) {
  const p = loadStyle();
  const render = () => {
    dialog.innerHTML = `<form method="dialog" class="style-picker">
      <h2>Table style</h2>
      <div class="sp-preview" aria-hidden="true">
        <div class="sp-felt">
          <div class="sp-back back"></div>
          ${sample('KH', faceHtml)}
          ${sample('QS', faceHtml)}
          ${sample('JD', faceHtml)}
          ${sample('AC', faceHtml)}
        </div>
      </div>
      <fieldset><legend class="label">Quick looks</legend><div class="seg" data-key="preset">${PRESETS.map(
        (x) => `<button type="button" data-preset="${x.id}" aria-pressed="${Object.entries(x.prefs).every(([k, v]) => p[k as keyof StylePrefs] === v)}">${x.name}</button>`,
      ).join('')}</div></fieldset>
      <fieldset><legend class="label">Card art</legend><div class="seg" data-key="deck">${(['classic', 'hockey'] as const)
        .map((d) => `<button type="button" data-value="${d}" aria-pressed="${p.deck === d}">${d === 'classic' ? 'Classic' : 'Hockey'}</button>`)
        .join('')}</div></fieldset>
      <fieldset><legend class="label">Table</legend><div class="sp-swatches">
        ${TABLES.map((t) => `<button type="button" class="sp-swatch sp-table" data-table="${t.id}" aria-pressed="${p.table === t.id}" style="--c:${t.color}"><span></span>${t.name}</button>`).join('')}
      </div></fieldset>
      <fieldset><legend class="label">Card back</legend><div class="sp-swatches">
        ${BACKS.map((b) => `<button type="button" class="sp-swatch sp-backbtn" data-back="${b.id}" aria-pressed="${p.back === b.id}"><span class="back" data-b="${b.id}"></span>${b.name}</button>`).join('')}
      </div></fieldset>
      <fieldset><legend class="label">Card faces</legend>
        <div class="seg" data-key="face">${(['auto', 'light', 'dark'] as const)
          .map((f) => `<button type="button" data-value="${f}" aria-pressed="${p.face === f}">${f === 'auto' ? 'Match theme' : f === 'light' ? 'Light' : 'Dark'}</button>`)
          .join('')}</div>
      </fieldset>
      <label class="switch"><input type="checkbox" id="spFour" ${p.four ? 'checked' : ''}/> Four-colour suits (blue diamonds, green clubs)</label>
      <div class="row"><button class="btn solid" value="done">Done</button></div>
    </form>`;
  };
  render();
  dialog.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[type=button]');
    if (!b) return;
    if (b.dataset.preset) Object.assign(p, PRESETS.find((x) => x.id === b.dataset.preset)!.prefs);
    else if (b.dataset.table) p.table = b.dataset.table;
    else if (b.closest('[data-key=deck]')) p.deck = b.dataset.value as StylePrefs['deck'];
    else if (b.dataset.back) p.back = b.dataset.back;
    else if (b.closest('[data-key=face]')) p.face = b.dataset.value as StylePrefs['face'];
    else return;
    saveStyle(p);
    applyStyle(p);
    render();
  };
  dialog.onchange = (e) => {
    if ((e.target as HTMLElement).id === 'spFour') {
      p.four = (e.target as HTMLInputElement).checked;
      saveStyle(p);
      applyStyle(p);
    }
  };
  dialog.onclose = () => {
    dialog.onclick = null;
    dialog.onchange = null;
  };
  dialog.showModal();
}
