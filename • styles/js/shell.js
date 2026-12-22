/* lace kit — js/shell.js
 * by bleeding lace
 * Desktop shell: topbar (brand, layout switcher 1 / 2 / 3 / 2x2, active lead chip, theme, privacy-blur,
 * cmd/ctrl + k trigger), bottom dock (minimized windows + footer brand), toasts and the command palette.
 * Depends only on js/storage.js and js/windowManager.js. Window modules plug in through
 * bootShell({ windows: [...] }) and registerCommandProvider().
 */

import storage, { LS_PREFIX } from './storage.js';
import windowManager, { PRESETS } from './windowManager.js';

const THEME_LS = `${LS_PREFIX}theme`;
const THEME_MODES = ['dark', 'light', 'system'];
const MAX_TOASTS = 4;
const MAX_PALETTE_RESULTS = 60;
const EMPTY_QUERY_DEAL_LIMIT = 5;

/* ======================================================================
 * helpers
 * ==================================================================== */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
));

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const svg = (inner, size = 14) =>
  `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

const I = {
  search: svg('<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.3 3.3"/>'),
  eye: svg('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.9"/>'),
  eyeOff: svg('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.9"/><path d="M2.5 2.5l11 11"/>'),
  sun: svg('<circle cx="8" cy="8" r="2.8"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>'),
  moon: svg('<path d="M13 9.4A5.5 5.5 0 0 1 6.6 3 5.5 5.5 0 1 0 13 9.4z"/>'),
  layout: svg('<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M8 2.5v11M2 8h6"/>'),
  download: svg('<path d="M8 2.5v8M5 7.5l3 3 3-3M3 13h10"/>'),
  upload: svg('<path d="M8 10.5v-8M5 5.5l3-3 3 3M3 13h10"/>'),
  trash: svg('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'),
  plus: svg('<path d="M8 3v10M3 8h10"/>'),
  deal: svg('<rect x="2" y="5" width="12" height="8" rx="1.5"/><path d="M6 5V3.5h4V5"/>'),
  window: svg('<rect x="2" y="3" width="12" height="10" rx="1.6"/><path d="M2 6h12"/>'),
  lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.4"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>')
};

const isMac = /Mac|iPhone|iPad/i.test((navigator.platform || '') + ' ' + (navigator.userAgent || ''));
const MOD_LABEL = isMac ? '⌘' : 'Ctrl';

/* ======================================================================
 * module state
 * ==================================================================== */
const state = {
  booted: false,
  wm: null,
  api: null,
  app: null,
  topbar: null,
  workspace: null,
  dock: null,
  settings: null,
  toastsEnabled: true,
  providers: [],
  cleanups: [],
  leadSeq: 0
};

/* ======================================================================
 * theme (dark / light / system) — mirrored to localStorage to avoid a flash on load
 * ==================================================================== */
function systemQuery() {
  return window.matchMedia('(prefers-color-scheme: light)');
}

function resolveTheme(mode) {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  return systemQuery().matches ? 'light' : 'dark';
}

function paintTheme(mode) {
  const m = THEME_MODES.includes(mode) ? mode : 'dark';
  const resolved = resolveTheme(m);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeMode = m;
  root.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#f4f5f8' : '#0b0d10');
  return { mode: m, resolved };
}

/** Call from an inline script in index.html <head> / before boot to avoid a theme flash. */
export function applyEarlyTheme() {
  let mode = 'dark';
  try { mode = localStorage.getItem(THEME_LS) || 'dark'; } catch (_) { /* noop */ }
  return paintTheme(mode);
}

function applyTheme(mode) {
  const out = paintTheme(mode);
  try { localStorage.setItem(THEME_LS, out.mode); } catch (_) { /* noop */ }
  syncThemeButton();
  return out;
}

export async function setTheme(mode) {
  const m = THEME_MODES.includes(mode) ? mode : 'dark';
  applyTheme(m);
  await storage.updateSettings({ theme: m });
  return m;
}

export async function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  await setTheme(next);
  return next;
}

function syncThemeButton() {
  const btn = state.topbar && state.topbar.querySelector('[data-act="theme"]');
  if (!btn) return;
  const light = document.documentElement.dataset.theme === 'light';
  btn.innerHTML = light ? I.moon : I.sun;
  btn.setAttribute('aria-pressed', light ? 'true' : 'false');
  const label = light ? 'Включить тёмную тему' : 'Включить светлую тему';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

/* ======================================================================
 * privacy-blur
 * ==================================================================== */
function applyPrivacy(enabled) {
  const root = document.documentElement;
  root.dataset.privacy = enabled ? 'on' : 'off';
  root.classList.toggle('lk-privacy-on', !!enabled);
  syncPrivacyButton(!!enabled);
}

function syncPrivacyButton(enabled) {
  const btn = state.topbar && state.topbar.querySelector('[data-act="privacy"]');
  if (!btn) return;
  btn.innerHTML = enabled ? I.eyeOff : I.eye;
  btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  const label = enabled ? 'Показать суммы и имена клиентов' : 'Скрыть суммы и имена клиентов (privacy-blur)';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

export async function setPrivacy(enabled) {
  applyPrivacy(!!enabled);
  const p = await storage.setPrivacy(!!enabled);
  return p.enabled;
}

export async function togglePrivacy() {
  const next = document.documentElement.dataset.privacy !== 'on';
  await setPrivacy(next);
  toast(next ? 'Privacy-blur включён: суммы и имена скрыты' : 'Privacy-blur выключен', { type: 'info', timeout: 2200 });
  return next;
}

/* ======================================================================
 * toasts
 * ==================================================================== */
let toastHost = null;
const toastItems = new Set();

function ensureToastHost() {
  if (toastHost && toastHost.isConnected) return toastHost;
  toastHost = h('div', { class: 'lk-toasts', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'false' });
  document.body.appendChild(toastHost);
  return toastHost;
}

/**
 * toast(message, { type: 'info'|'ok'|'warn'|'error', title, timeout, action: { label, onClick } })
 * Returns a dismiss function. Errors are always shown, even when toasts are disabled in settings.
 */
export function toast(message, options = {}) {
  const o = typeof options === 'string' ? { type: options } : (options || {});
  const type = ['ok', 'warn', 'error', 'info'].includes(o.type) ? o.type : 'info';
  if (!state.toastsEnabled && type !== 'error') return () => {};

  const host = ensureToastHost();
  const defaults = { info: 3800, ok: 3200, warn: 5200, error: 7000 };
  const timeout = Number.isFinite(o.timeout) ? o.timeout : defaults[type];

  const el = h('div', { class: `lk-toast${type === 'info' ? '' : ` lk-toast--${type}`}` });
  if (type === 'error') el.setAttribute('role', 'alert');

  const body = h('div', { style: 'flex:1 1 auto;min-width:0;overflow-wrap:anywhere;' });
  if (o.title) body.append(h('strong', { text: String(o.title), style: 'display:block;font-weight:600;' }));
  body.append(h('span', { text: String(message ?? '') }));
  el.append(body);

  let timer = null;
  const entry = { el };

  function dismiss() {
    if (el.dataset.gone) return;
    el.dataset.gone = '1';
    clearTimeout(timer);
    toastItems.delete(entry);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 170);
  }
  function arm(ms) {
    clearTimeout(timer);
    if (ms > 0) timer = setTimeout(dismiss, ms);
  }

  if (o.action && typeof o.action.onClick === 'function') {
    el.append(h('button', {
      type: 'button',
      class: 'lk-btn lk-btn--sm',
      text: String(o.action.label || 'ок'),
      onclick: (e) => {
        e.stopPropagation();
        try { o.action.onClick(); } finally { dismiss(); }
      }
    }));
  }

  el.addEventListener('click', dismiss);
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', () => arm(1600));

  host.append(el);
  toastItems.add(entry);
  while (toastItems.size > MAX_TOASTS) {
    const first = toastItems.values().next().value;
    first.el.dispatchEvent(new Event('click'));
    toastItems.delete(first);
  }
  arm(timeout);
  return dismiss;
}

if (typeof window !== 'undefined') {
  // Decoupled bridge: window.dispatchEvent(new CustomEvent('lk:toast', { detail: { message, type } }))
  window.addEventListener('lk:toast', (e) => {
    const d = e.detail || {};
    toast(d.message, d);
  });
}

/* ======================================================================
 * command palette
 * ==================================================================== */
const pal = {
  open: false,
  mode: 'commands', // 'commands' | 'prompt'
  el: null,
  input: null,
  list: null,
  hint: null,
  commands: [],
  filtered: [],
  index: 0,
  prompt: null,
  prevFocus: null,
  seq: 0
};

function norm(s) {
  return String(s ?? '').toLowerCase().replace(/ё/g, 'е');
}

function matchScore(query, hay) {
  const q = norm(query).trim();
  if (!q) return 1;
  const text = norm(hay);
  const tokens = q.split(/\s+/).filter(Boolean);
  let total = 0;
  for (const t of tokens) {
    const i = text.indexOf(t);
    if (i !== -1) {
      const wordStart = i === 0 || /[\s:—\-/.(]/.test(text[i - 1]);
      total += 100 - Math.min(i, 60) + (wordStart ? 30 : 0);
      continue;
    }
    if (t.length < 3) return 0;
    let p = 0;
    for (const ch of t) {
      p = text.indexOf(ch, p);
      if (p === -1) return 0;
      p += 1;
    }
    total += 1;
  }
  return total / tokens.length;
}

export function registerCommandProvider(fn) {
  if (typeof fn !== 'function') return () => {};
  state.providers.push(fn);
  return () => {
    const i = state.providers.indexOf(fn);
    if (i !== -1) state.providers.splice(i, 1);
  };
}

function guard(fn) {
  return async () => {
    try {
      await fn();
    } catch (err) {
      console.error('[lace kit]', err);
      toast(err && err.message ? err.message : 'Не удалось выполнить действие', { type: 'error' });
    }
  };
}

function buildBaseCommands() {
  const wm = state.wm;
  const cmds = [];
  const wins = wm.getWindows();
  const byType = new Map(wins.map((w) => [w.type, w]));
  const activeId = wm.getActiveWindowId();
  const aw = wins.find((w) => w.id === activeId && w.state !== 'minimized');
  const stacked = wm.isStacked();
  const currentPreset = wm.getCurrentPreset();

  if (aw) {
    const g = 'Текущее окно';
    const t = aw.title;
    if (!stacked) {
      cmds.push({ group: g, title: `Прижать влево: ${t}`, icon: I.window, keywords: 'snap left влево половина', run: () => wm.snapWindow(aw.id, 'left') });
      cmds.push({ group: g, title: `Прижать вправо: ${t}`, icon: I.window, keywords: 'snap right вправо половина', run: () => wm.snapWindow(aw.id, 'right') });
      cmds.push({
        group: g,
        title: `${aw.state === 'maximized' ? 'Восстановить размер' : 'Развернуть'}: ${t}`,
        icon: I.window,
        keywords: 'maximize restore развернуть восстановить',
        run: () => wm.toggleMaximize(aw.id)
      });
    }
    cmds.push({
      group: g,
      title: `${aw.pinned ? 'Открепить' : 'Закрепить поверх'}: ${t}`,
      hint: aw.pinned ? 'pin' : '',
      icon: I.window,
      keywords: 'pin закрепить открепить поверх',
      run: () => wm.togglePin(aw.id)
    });
    cmds.push({ group: g, title: `Свернуть в док: ${t}`, icon: I.window, keywords: 'minimize свернуть док', run: () => wm.minimizeWindow(aw.id) });
    cmds.push({ group: g, title: `Закрыть окно: ${t}`, icon: I.window, keywords: 'close закрыть', run: () => wm.closeWindow(aw.id) });
  }

  for (const spec of wm.getSpecs()) {
    const w = byType.get(spec.type);
    cmds.push({
      group: 'Окна',
      title: `Открыть: ${spec.title}`,
      hint: w ? (w.state === 'minimized' ? 'свёрнуто' : 'открыто') : (spec.ready ? '' : 'скоро'),
      icon: spec.icon || I.window,
      keywords: `${spec.type} window окно open`,
      run: () => wm.openWindow(spec.type)
    });
  }
  const minimized = wins.filter((w) => w.state === 'minimized');
  if (wins.some((w) => w.state !== 'minimized')) {
    cmds.push({
      group: 'Окна',
      title: 'Свернуть все окна',
      icon: I.window,
      keywords: 'minimize all свернуть все',
      run: () => { for (const w of wm.getWindows()) wm.minimizeWindow(w.id); }
    });
  }
  if (minimized.length) {
    cmds.push({
      group: 'Окна',
      title: 'Развернуть все свёрнутые',
      hint: String(minimized.length),
      icon: I.window,
      keywords: 'restore all развернуть все',
      run: () => { for (const w of wm.getMinimizedWindows()) wm.restoreWindow(w.id); }
    });
  }
  if (wins.length) {
    cmds.push({ group: 'Окна', title: 'Закрыть все окна', icon: I.window, keywords: 'close all закрыть все', run: () => wm.closeAll() });
  }

  for (const p of PRESETS) {
    cmds.push({
      group: 'Раскладки',
      title: `Раскладка ${p.name}`,
      hint: currentPreset === p.key ? 'текущая' : '',
      icon: I.layout,
      keywords: `${p.description} layout preset раскладка пресет`,
      run: () => wm.applyPreset(p.key)
    });
  }
  cmds.push({
    group: 'Раскладки',
    title: 'Reset layout',
    hint: 'сбросить раскладку',
    icon: I.layout,
    keywords: 'reset layout сбросить раскладку сброс по умолчанию',
    run: async () => {
      await wm.resetLayout();
      toast('Раскладка сброшена к пресету 1 — Разбор', { type: 'ok' });
    }
  });

  const light = document.documentElement.dataset.theme === 'light';
  const privacyOn = document.documentElement.dataset.privacy === 'on';
  cmds.push({
    group: 'Вид',
    title: light ? 'Тема: тёмная' : 'Тема: светлая',
    icon: light ? I.moon : I.sun,
    keywords: 'theme dark light тема переключить',
    run: () => toggleTheme()
  });
  if (!state.settings || state.settings.theme !== 'system') {
    cmds.push({ group: 'Вид', title: 'Тема: как в системе', icon: I.sun, keywords: 'theme system тема системная авто', run: () => setTheme('system') });
  }
  cmds.push({
    group: 'Вид',
    title: privacyOn ? 'Privacy-blur: показать суммы и имена' : 'Privacy-blur: скрыть суммы и имена',
    icon: privacyOn ? I.eye : I.eyeOff,
    keywords: 'privacy blur приватность скрыть размытие суммы имена',
    run: () => togglePrivacy()
  });

  cmds.push({
    group: 'Данные',
    title: 'Экспорт JSON',
    hint: 'без ключей и лицензии',
    icon: I.download,
    keywords: 'export json экспорт сделки',
    run: async () => { await storage.downloadJson(); toast('JSON сохранён', { type: 'ok' }); }
  });
  cmds.push({
    group: 'Данные',
    title: 'Экспорт CSV',
    icon: I.download,
    keywords: 'export csv экспорт таблица',
    run: async () => { await storage.downloadCsv(); toast('CSV сохранён', { type: 'ok' }); }
  });
  cmds.push({
    group: 'Данные',
    title: 'Шифрованный бэкап .lacekit',
    hint: 'PBKDF2 + AES-GCM',
    icon: I.lock,
    keywords: 'backup lacekit бэкап шифрование пароль резервная копия',
    run: cmdBackup
  });
  cmds.push({
    group: 'Данные',
    title: 'Импорт файла (.json, .csv, .lacekit, lace-pack)',
    icon: I.upload,
    keywords: 'import импорт pack пак восстановить restore',
    run: cmdImport
  });
  cmds.push({
    group: 'Данные',
    title: 'Сбросить демо-сделки',
    hint: 'заменит все сделки',
    icon: I.trash,
    keywords: 'reset demo demo сброс демо данные',
    run: async () => {
      if (!window.confirm('Заменить все сделки шестью демо-сделками? Текущие сделки будут удалены.')) return;
      await storage.resetDemo();
      toast('Демо-сделки восстановлены', { type: 'ok' });
    }
  });

  cmds.push({
    group: 'Сделки',
    title: 'Новая заявка (разбор)',
    icon: I.plus,
    keywords: 'new lead inbox новая заявка лид разбор вставить',
    run: () => wm.openWindow('inbox')
  });
  if (storage.getActiveLeadId()) {
    cmds.push({
      group: 'Сделки',
      title: 'Снять выбор активной сделки',
      icon: I.deal,
      keywords: 'clear active lead снять сбросить активную сделку',
      run: () => storage.setActiveLeadId(null)
    });
  }
  return cmds;
}

async function collectAsyncCommands() {
  const out = [];
  try {
    const deals = await storage.listDeals();
    const activeId = storage.getActiveLeadId();
    for (const d of deals) {
      out.push({
        group: 'Сделки',
        kind: 'deal',
        title: d.title,
        sub: d.client.name || d.client.company || '',
        hint: d.id === activeId ? 'активная' : d.stage,
        icon: I.deal,
        keywords: `${d.client.name} ${d.client.company} ${d.tags.join(' ')} ${d.source.platform} ${d.stage} сделка deal`,
        run: async () => {
          await storage.setActiveLeadId(d.id);
          toast('Активная сделка выбрана', { type: 'ok', timeout: 1800 });
        }
      });
    }
  } catch (err) {
    console.warn('[lace kit] palette: could not load deals', err);
  }
  for (const provider of state.providers) {
    try {
      const res = await provider({ wm: state.wm, storage, toast });
      if (Array.isArray(res)) {
        for (const c of res) if (c && c.title && typeof c.run === 'function') out.push({ group: 'Прочее', ...c });
      }
    } catch (err) {
      console.warn('[lace kit] palette provider failed', err);
    }
  }
  return out;
}

/* ---------- data commands ---------- */
async function cmdBackup() {
  const p1 = await askSecret({
    title: 'Шифрованный бэкап .lacekit',
    description: 'Придумайте пароль (минимум 8 символов). Без него восстановить копию невозможно.',
    placeholder: 'Пароль'
  });
  if (p1 === null) return;
  if (p1.length < 8) { toast('Пароль короче 8 символов', { type: 'warn' }); return; }
  const p2 = await askSecret({ title: 'Повторите пароль', description: 'Введите тот же пароль ещё раз.', placeholder: 'Повторите пароль' });
  if (p2 === null) return;
  if (p1 !== p2) { toast('Пароли не совпали', { type: 'error' }); return; }
  await storage.downloadBackup(p1);
  toast('Бэкап .lacekit сохранён. Храните пароль отдельно.', { type: 'ok', timeout: 7000 });
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, style: 'display:none' });
    input.addEventListener('change', () => { resolve((input.files && input.files[0]) || null); input.remove(); });
    input.addEventListener('cancel', () => { resolve(null); input.remove(); });
    document.body.appendChild(input);
    input.click();
  });
}

async function cmdImport() {
  const file = await pickFile('.json,.csv,.lacekit,application/json,text/csv');
  if (!file) return;
  const name = file.name.toLowerCase();
  const text = await storage.readFileAsText(file);

  if (name.endsWith('.lacekit')) {
    if (!window.confirm('Восстановление из бэкапа заменит текущие данные. Продолжить?')) return;
    const pw = await askSecret({ title: 'Восстановление из .lacekit', description: 'Введите пароль бэкапа.', placeholder: 'Пароль' });
    if (pw === null) return;
    const r = await storage.restoreBackup(text, pw, { mode: 'replace' });
    toast(`Бэкап восстановлен: сделок ${r.deals}, паков ${r.packs}`, { type: 'ok', timeout: 5000 });
    return;
  }

  if (name.endsWith('.csv')) {
    const r = await storage.importCsv(text, { mode: 'merge' });
    toast(`CSV импортирован: сделок ${r.deals}${r.warnings.length ? `, пропущено строк ${r.warnings.length}` : ''}`, { type: r.warnings.length ? 'warn' : 'ok', timeout: 5000 });
    return;
  }

  const r = await storage.importJson(text, { mode: 'merge' });
  if (r.kind === 'pack') {
    toast(`Пак установлен: ${r.packId}${r.warnings.length ? ` (предупреждений: ${r.warnings.length})` : ''}`, { type: r.warnings.length ? 'warn' : 'ok', timeout: 5000 });
  } else {
    toast(`JSON импортирован: сделок ${r.deals}, раскладок ${r.layouts}, паков ${r.packs}`, { type: 'ok', timeout: 5000 });
  }
}

/* ---------- palette DOM ---------- */
function mountPalette() {
  const input = h('input', {
    type: 'text',
    placeholder: 'Команда, окно или сделка…',
    autocomplete: 'off',
    spellcheck: 'false',
    role: 'combobox',
    'aria-expanded': 'true',
    'aria-controls': 'lk-palette-list',
    'aria-autocomplete': 'list',
    'aria-label': 'Командная палитра'
  });
  const list = h('ul', { class: 'lk-palette-list', id: 'lk-palette-list', role: 'listbox', 'aria-label': 'Результаты' });
  const hint = h('div', { class: 'lk-palette-hint' });
  const box = h('div', { class: 'lk-palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Командная палитра' }, input, list, hint);
  const backdrop = h('div', { class: 'lk-palette-backdrop' }, box);

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) { e.preventDefault(); closePalette(); }
  });
  input.addEventListener('input', () => {
    if (pal.mode !== 'commands') return;
    pal.index = 0;
    renderList();
  });
  input.addEventListener('keydown', onPaletteKeydown);

  document.body.appendChild(backdrop);
  pal.el = backdrop;
  pal.input = input;
  pal.list = list;
  pal.hint = hint;
  pal.open = true;
}

function setHint(mode) {
  if (!pal.hint) return;
  pal.hint.textContent = '';
  const kbd = (t) => h('kbd', { class: 'lk-kbd', text: t });
  if (mode === 'prompt') {
    pal.hint.append(h('span', {}, kbd('Enter'), 'подтвердить'), h('span', {}, kbd('Esc'), 'отмена'));
  } else {
    pal.hint.append(
      h('span', {}, kbd('↑'), kbd('↓'), 'навигация'),
      h('span', {}, kbd('Enter'), 'выбрать'),
      h('span', {}, kbd('Esc'), 'закрыть')
    );
  }
}

function filterCommands() {
  const q = pal.input ? pal.input.value.trim() : '';
  if (!q) {
    let deals = 0;
    return pal.commands.filter((c) => {
      if (c.kind !== 'deal') return true;
      deals += 1;
      return deals <= EMPTY_QUERY_DEAL_LIMIT;
    }).slice(0, MAX_PALETTE_RESULTS);
  }
  const scored = [];
  pal.commands.forEach((c, i) => {
    const titleScore = matchScore(q, `${c.title} ${c.sub || ''}`) * 2;
    const allScore = matchScore(q, `${c.title} ${c.sub || ''} ${c.keywords || ''} ${c.group || ''}`);
    const s = Math.max(titleScore, allScore);
    if (s > 0) scored.push({ c, s, i });
  });
  scored.sort((a, b) => (b.s - a.s) || (a.i - b.i));
  return scored.slice(0, MAX_PALETTE_RESULTS).map((x) => x.c);
}

function renderList() {
  if (!pal.list) return;
  const list = pal.list;
  list.textContent = '';

  if (pal.mode === 'prompt') {
    const p = pal.prompt || {};
    list.append(
      h('li', { class: 'lk-palette-group', role: 'presentation', text: p.title || 'Ввод' }),
      h('li', { class: 'lk-palette-empty', role: 'presentation', text: p.description || '' })
    );
    pal.input.removeAttribute('aria-activedescendant');
    setHint('prompt');
    return;
  }

  setHint('commands');
  pal.filtered = filterCommands();
  if (pal.index >= pal.filtered.length) pal.index = Math.max(0, pal.filtered.length - 1);

  if (!pal.filtered.length) {
    list.append(h('li', { class: 'lk-palette-empty', role: 'presentation', text: 'Ничего не найдено' }));
    pal.input.removeAttribute('aria-activedescendant');
    return;
  }

  const showGroups = !pal.input.value.trim();
  let lastGroup = null;
  pal.filtered.forEach((c, i) => {
    if (showGroups && c.group !== lastGroup) {
      lastGroup = c.group;
      list.append(h('li', { class: 'lk-palette-group', role: 'presentation', text: c.group || '' }));
    }
    const label = h('span', { class: 'lk-palette-item__label' }, c.title);
    if (c.sub) label.append(h('span', { class: 'lk-palette-item__sub lk-client', text: `· ${c.sub}` }));
    const li = h('li', {
      class: 'lk-palette-item',
      role: 'option',
      id: `lk-pal-opt-${i}`,
      'aria-selected': i === pal.index ? 'true' : 'false',
      'data-index': i
    }, h('span', { class: 'lk-palette-item__icon', html: c.icon || I.window }), label);
    if (c.hint) li.append(h('small', { text: c.hint }));
    li.addEventListener('mousemove', () => { if (pal.index !== i) setIndex(i, false); });
    li.addEventListener('click', () => runCommand(c));
    list.append(li);
  });
  setIndex(pal.index, true);
}

function setIndex(next, scroll = true) {
  const n = pal.filtered.length;
  if (!n || !pal.list) return;
  pal.index = ((next % n) + n) % n;
  for (const el of pal.list.querySelectorAll('.lk-palette-item')) {
    const on = Number(el.dataset.index) === pal.index;
    el.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on) {
      pal.input.setAttribute('aria-activedescendant', el.id);
      if (scroll) el.scrollIntoView({ block: 'nearest' });
    }
  }
}

function onPaletteKeydown(e) {
  if (e.isComposing) return;
  switch (e.key) {
    case 'ArrowDown':
      if (pal.mode !== 'commands') return;
      e.preventDefault();
      setIndex(pal.index + 1);
      break;
    case 'ArrowUp':
      if (pal.mode !== 'commands') return;
      e.preventDefault();
      setIndex(pal.index - 1);
      break;
    case 'PageDown':
      if (pal.mode !== 'commands') return;
      e.preventDefault();
      setIndex(Math.min(pal.filtered.length - 1, pal.index + 6));
      break;
    case 'PageUp':
      if (pal.mode !== 'commands') return;
      e.preventDefault();
      setIndex(Math.max(0, pal.index - 6));
      break;
    case 'Home':
      if (pal.mode !== 'commands' || pal.input.selectionStart > 0) return;
      e.preventDefault();
      setIndex(0);
      break;
    case 'End':
      if (pal.mode !== 'commands' || pal.input.selectionStart < pal.input.value.length) return;
      e.preventDefault();
      setIndex(pal.filtered.length - 1);
      break;
    case 'Enter':
      e.preventDefault();
      if (pal.mode === 'prompt') submitPrompt();
      else if (pal.filtered[pal.index]) runCommand(pal.filtered[pal.index]);
      break;
    case 'Escape':
      e.preventDefault();
      e.stopPropagation();
      closePalette();
      break;
    case 'Tab':
      e.preventDefault();
      break;
    default:
  }
}

async function runCommand(cmd) {
  closePalette();
  await guard(() => cmd.run())();
}

function submitPrompt() {
  const value = pal.input ? pal.input.value : '';
  if (!value || !pal.prompt) return;
  const p = pal.prompt;
  pal.prompt = null;
  closePalette();
  p.resolve(value);
}

export function openPalette(query = '') {
  if (!state.booted) return;
  if (pal.open) {
    if (pal.mode === 'commands') {
      pal.input.value = query;
      pal.index = 0;
      renderList();
      pal.input.focus();
    }
    return;
  }
  pal.prevFocus = document.activeElement;
  mountPalette();
  pal.mode = 'commands';
  pal.index = 0;
  pal.input.value = query;
  pal.commands = buildBaseCommands();
  renderList();
  pal.input.focus();

  const seq = ++pal.seq;
  collectAsyncCommands().then((extra) => {
    if (!pal.open || pal.seq !== seq || pal.mode !== 'commands') return;
    // deals go before providers inside `extra`, and both come after base commands
    pal.commands = pal.commands.concat(extra);
    renderList();
  });
}

export function closePalette({ restoreFocus = true } = {}) {
  if (!pal.open) return;
  const pending = pal.prompt;
  pal.prompt = null;
  pal.open = false;
  pal.seq += 1;
  if (pal.el) pal.el.remove();
  pal.el = null;
  pal.input = null;
  pal.list = null;
  pal.hint = null;
  pal.mode = 'commands';
  pal.commands = [];
  pal.filtered = [];
  const prev = pal.prevFocus;
  pal.prevFocus = null;
  if (restoreFocus && prev && prev.isConnected && typeof prev.focus === 'function') {
    try { prev.focus({ preventScroll: true }); } catch (_) { /* noop */ }
  }
  if (pending) pending.resolve(null);
}

/** Secret prompt rendered inside the palette (password input). Resolves with a string or null on cancel. */
export function askSecret({ title = 'Пароль', description = '', placeholder = 'Пароль' } = {}) {
  return new Promise((resolve) => {
    if (pal.open) closePalette({ restoreFocus: false });
    pal.prevFocus = document.activeElement;
    mountPalette();
    pal.mode = 'prompt';
    pal.prompt = { resolve, title, description };
    pal.input.type = 'password';
    pal.input.placeholder = placeholder;
    pal.input.setAttribute('autocomplete', 'new-password');
    pal.input.setAttribute('aria-label', title);
    renderList();
    pal.input.focus();
  });
}

function onGlobalKeydown(e) {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod || e.altKey || e.shiftKey) return;
  // e.code keeps the shortcut working on non-latin layouts (ru / uk)
  if (e.code === 'KeyK' || String(e.key).toLowerCase() === 'k') {
    e.preventDefault();
    e.stopPropagation();
    if (pal.open) {
      if (pal.mode === 'commands') closePalette();
    } else {
      openPalette();
    }
  }
}

/* ======================================================================
 * shell DOM
 * ==================================================================== */
function topbarHtml() {
  const presetButtons = PRESETS.map((p) =>
    `<button type="button" class="lk-segmented__btn" data-preset="${esc(p.key)}" aria-pressed="false" aria-label="Раскладка ${esc(p.name)}" title="${esc(p.name)} — ${esc(p.description)}">${esc(p.shortLabel)}</button>`
  ).join('');
  return `
    <div class="lk-topbar__left">
      <span class="lk-brand" aria-label="lace kit by bleeding lace">
        <span class="lk-brand__name">lace kit</span>
        <span class="lk-brand__sub">by bleeding lace</span>
      </span>
      <div class="lk-active-chip" data-lead-chip>
        <button type="button" class="lk-active-chip__main" data-act="open-deals" title="Активная сделка — открыть список сделок">
          <span class="lk-active-chip__dot" aria-hidden="true"></span>
          <span class="lk-active-chip__title lk-client" data-lead-title>сделка не выбрана</span>
        </button>
        <button type="button" class="lk-active-chip__clear" data-act="clear-lead" aria-label="Снять выбор активной сделки" title="Снять выбор" hidden>
          ${svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>', 10)}
        </button>
      </div>
    </div>
    <div class="lk-topbar__center">
      <div class="lk-segmented" role="group" aria-label="Раскладки окон">${presetButtons}</div>
    </div>
    <div class="lk-topbar__right">
      <button type="button" class="lk-btn lk-btn--ghost" data-act="palette" title="Командная палитра (${MOD_LABEL} + K)" aria-label="Командная палитра">
        ${I.search}
        <span class="lk-btn__label">команды</span>
        <span class="lk-kbd-group"><kbd class="lk-kbd">${MOD_LABEL}</kbd><kbd class="lk-kbd">K</kbd></span>
      </button>
      <button type="button" class="lk-btn lk-btn--ghost lk-icon-btn" data-act="privacy" aria-pressed="false"></button>
      <button type="button" class="lk-btn lk-btn--ghost lk-icon-btn" data-act="theme" aria-pressed="false"></button>
    </div>
  `;
}

function dockHtml() {
  return `
    <div class="lk-dock__launcher">
      <button type="button" class="lk-btn lk-btn--sm" data-act="launcher" title="Открыть окно">${I.plus}<span>окно</span></button>
    </div>
    <div class="lk-dock__minimized" data-dock-minimized></div>
    <div class="lk-dock__footer">
      <span class="lk-badge" data-storage-badge title="Хранилище"></span>
      <span class="lk-brand">
        <span class="lk-brand__name">lace kit</span>
        <span class="lk-brand__sub">by bleeding lace</span>
      </span>
    </div>
  `;
}

function ensureShellDom(root) {
  let app = root.classList && root.classList.contains('lk-app') ? root : root.querySelector('.lk-app');
  if (!app) {
    app = h('div', { class: 'lk-app' });
    root.appendChild(app);
  }
  let topbar = app.querySelector('.lk-topbar');
  if (!topbar) {
    topbar = h('header', { class: 'lk-topbar', role: 'banner' });
    app.prepend(topbar);
  }
  let workspace = app.querySelector('#lk-workspace, .lk-workspace, .lk-desktop');
  if (!workspace) {
    workspace = h('main', { class: 'lk-workspace', id: 'lk-workspace' });
    topbar.after(workspace);
  }
  let dock = app.querySelector('#lk-dock, .lk-dock');
  if (!dock) {
    dock = h('footer', { class: 'lk-dock', id: 'lk-dock' });
    app.appendChild(dock);
  }
  if (!topbar.children.length) topbar.innerHTML = topbarHtml();
  if (!dock.children.length) dock.innerHTML = dockHtml();
  return { app, topbar, workspace, dock };
}

function syncPresetButtons() {
  if (!state.topbar || !state.wm) return;
  const cur = String(state.wm.getCurrentPreset());
  for (const b of state.topbar.querySelectorAll('[data-preset]')) {
    b.setAttribute('aria-pressed', b.dataset.preset === cur ? 'true' : 'false');
  }
}

function syncStorageBadge() {
  const badge = state.dock && state.dock.querySelector('[data-storage-badge]');
  if (!badge) return;
  const kind = storage.backendKind();
  const labels = { indexeddb: 'idb', localstorage: 'ls', memory: 'mem' };
  badge.textContent = labels[kind] || '—';
  badge.title = `Хранилище: ${kind || 'не инициализировано'}`;
  badge.classList.toggle('lk-badge--warn', kind === 'memory');
}

async function refreshLeadChip() {
  const chip = state.topbar && state.topbar.querySelector('[data-lead-chip]');
  if (!chip) return;
  const seq = ++state.leadSeq;
  const id = storage.getActiveLeadId();
  const deal = id ? await storage.getDeal(id) : null;
  if (seq !== state.leadSeq) return;
  const title = chip.querySelector('[data-lead-title]');
  const clear = chip.querySelector('[data-act="clear-lead"]');
  chip.classList.toggle('has-lead', !!deal);
  title.textContent = deal ? deal.title : 'сделка не выбрана';
  title.classList.toggle('lk-client', !!deal);
  if (clear) clear.hidden = !deal;
}

function bindShellEvents() {
  const onTopbarClick = (e) => {
    const presetBtn = e.target.closest('[data-preset]');
    if (presetBtn) {
      const key = presetBtn.dataset.preset;
      state.wm.applyPreset(key);
      return;
    }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    switch (act.dataset.act) {
      case 'palette': openPalette(); break;
      case 'privacy': guard(togglePrivacy)(); break;
      case 'theme': guard(toggleTheme)(); break;
      case 'open-deals': state.wm.openWindow('deals'); break;
      case 'clear-lead': guard(() => storage.setActiveLeadId(null))(); break;
      default:
    }
  };
  const onDockClick = (e) => {
    const act = e.target.closest('[data-act="launcher"]');
    if (act) openPalette('открыть ');
  };
  state.topbar.addEventListener('click', onTopbarClick);
  state.dock.addEventListener('click', onDockClick);
  state.cleanups.push(() => state.topbar.removeEventListener('click', onTopbarClick));
  state.cleanups.push(() => state.dock.removeEventListener('click', onDockClick));

  document.addEventListener('keydown', onGlobalKeydown, true);
  state.cleanups.push(() => document.removeEventListener('keydown', onGlobalKeydown, true));

  const mq = systemQuery();
  const onSystemTheme = () => {
    if (state.settings && state.settings.theme === 'system') applyTheme('system');
  };
  mq.addEventListener('change', onSystemTheme);
  state.cleanups.push(() => mq.removeEventListener('change', onSystemTheme));

  state.cleanups.push(storage.on('activeLead', () => { refreshLeadChip(); }));
  state.cleanups.push(storage.on('deals', () => { refreshLeadChip(); }));
  state.cleanups.push(storage.on('privacy', ({ enabled }) => applyPrivacy(!!enabled)));
  state.cleanups.push(storage.on('settings', async () => {
    const s = await storage.getSettings();
    state.settings = s;
    state.toastsEnabled = s.ui.toasts !== false;
    applyTheme(s.theme);
    applyPrivacy(!!s.privacy.enabled);
  }));
  state.cleanups.push(state.wm.on('change', syncPresetButtons));
}

async function loadWindowModules(list, api) {
  for (const item of list) {
    try {
      if (typeof item === 'function') {
        await item(state.wm, api);
      } else if (typeof item === 'string') {
        const mod = await import(item);
        const fn = mod.register || mod.default;
        if (typeof fn === 'function') await fn(state.wm, api);
      }
    } catch (err) {
      console.warn('[lace kit] window module failed to load:', item, err);
    }
  }
}

/* ======================================================================
 * boot
 * ==================================================================== */
/**
 * bootShell({
 *   root,          // element that hosts .lk-app (default: #lk-app or document.body)
 *   windowManager, // custom manager instance (default: shared singleton)
 *   windows: []    // functions (wm, shell) => void, or module specifiers exporting register(wm, shell)
 * })
 */
export async function bootShell(options = {}) {
  if (state.booted) return state.api;

  applyEarlyTheme();
  document.title = 'lace kit — by bleeding lace';

  const root = options.root || document.getElementById('lk-app') || document.body;
  const dom = ensureShellDom(root);
  state.app = dom.app;
  state.topbar = dom.topbar;
  state.workspace = dom.workspace;
  state.dock = dom.dock;
  state.wm = options.windowManager || windowManager;

  await storage.init();
  state.settings = await storage.getSettings();
  state.toastsEnabled = state.settings.ui.toasts !== false;
  applyTheme(state.settings.theme);
  applyPrivacy(!!state.settings.privacy.enabled);
  syncStorageBadge();

  const api = {
    wm: state.wm,
    toast,
    openPalette,
    closePalette,
    askSecret,
    registerCommandProvider,
    setTheme,
    toggleTheme,
    setPrivacy,
    togglePrivacy,
    destroy
  };
  state.api = api;

  bindShellEvents();

  // window modules register their mount() before layout hydration, so restored windows come up with content
  await loadWindowModules(options.windows || [], api);

  await state.wm.init({ workspaceEl: state.workspace, dockEl: state.dock });
  state.booted = true;

  syncPresetButtons();
  await refreshLeadChip();

  if (storage.backendKind() === 'memory') {
    toast('Постоянное хранилище недоступно: данные сохранятся только до закрытия вкладки. Сделайте экспорт.', { type: 'warn', timeout: 9000 });
  }
  return api;
}

export function destroy() {
  closePalette({ restoreFocus: false });
  for (const fn of state.cleanups) {
    try { fn(); } catch (_) { /* noop */ }
  }
  state.cleanups = [];
  if (state.wm) state.wm.destroy();
  if (toastHost) { toastHost.remove(); toastHost = null; }
  toastItems.clear();
  state.booted = false;
  state.api = null;
}

export default { bootShell, toast, openPalette, closePalette, askSecret, registerCommandProvider, setTheme, toggleTheme, setPrivacy, togglePrivacy, applyEarlyTheme, destroy };
