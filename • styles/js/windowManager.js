/* lace kit — js/windowManager.js
 * by bleeding lace
 * Floating windows: drag, resize, snap, minimize/maximize/pin/close,
 * presets, persistence, vertical stack below 900px.
 */
import {
  getLayout, saveLayout, normalizeLayout, on as onStorage, WINDOW_TYPES
} from './storage.js';

const MIRROR_KEY = 'lacekit:v2:wm';
const STACK_QUERY = '(max-width: 899.98px)';
const SNAP_ZONE = 24;
const DRAG_THRESHOLD = 4;
const GAP = 8;
const HARD_MIN = { w: 240, h: 160 };
const NOMINAL = { w: 1280, h: 720 };
const DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

const DEFAULT_DEFS = {
  deals: { title: 'deals', minW: 360, minH: 260 },
  inbox: { title: 'inbox', minW: 340, minH: 300 },
  margin: { title: 'scope & margin guard', minW: 320, minH: 280 },
  replies: { title: 'replies', minW: 340, minH: 280 },
  objections: { title: 'objection playbook', minW: 280, minH: 240 },
  offer: { title: 'offer builder', minW: 420, minH: 320 },
  scope: { title: 'scope sheet', minW: 320, minH: 240 },
  change: { title: 'change requests', minW: 320, minH: 240 },
  packs: { title: 'packs & themes', minW: 320, minH: 240 },
  milestones: { title: 'milestones & invoices', minW: 360, minH: 260 },
  decisions: { title: 'decision log', minW: 300, minH: 240 },
  roi: { title: 'roi', minW: 280, minH: 220 },
  analytics: { title: 'analytics', minW: 360, minH: 260 },
  showcase: { title: 'showcase', minW: 420, minH: 320 }
};

/* cells are [type, x, y, w, h] as fractions of the workspace */
export const PRESETS = {
  1: { name: 'разбор', cells: [['inbox', 0, 0, 0.42, 1], ['deals', 0.42, 0, 0.58, 1]] },
  2: { name: 'переписка', cells: [['deals', 0, 0, 0.3, 1], ['replies', 0.3, 0, 0.42, 1], ['objections', 0.72, 0, 0.28, 1]] },
  3: { name: 'оффер', cells: [['margin', 0, 0, 0.36, 0.55], ['scope', 0, 0.55, 0.36, 0.45], ['offer', 0.36, 0, 0.64, 1]] },
  grid: { name: 'grid', cells: [['deals', 0, 0, 0.5, 0.5], ['inbox', 0.5, 0, 0.5, 0.5], ['margin', 0, 0.5, 0.5, 0.5], ['replies', 0.5, 0.5, 0.5, 0.5]] }
};

const svg = (d) => `<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const ICONS = {
  pin: svg('M4 1.5h4M4.5 1.5v4L3 7.5h6L7.5 5.5v-4M6 7.5v3'),
  minimize: svg('M2.5 8.5h7'),
  maximize: svg('M2.5 2.5h7v7h-7z'),
  close: svg('M3 3l6 6M9 3l-6 6')
};

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

export function createWindowManager({ workspace, dock, registry = {} }) {
  if (!workspace || !dock) throw new Error('windowManager: workspace and dock elements are required');

  const defs = {};
  for (const type of WINDOW_TYPES) defs[type] = { ...DEFAULT_DEFS[type], ...(registry[type] || {}) };

  const wins = new Map();          // id -> { rec, el, body, titleEl, btns, cleanup, prevState }
  const listeners = new Set();
  const disposers = [];
  const media = window.matchMedia(STACK_QUERY);
  const preview = el('div', 'lk-snap-preview', { 'aria-hidden': 'true' });
  preview.hidden = true;
  workspace.appendChild(preview);

  let preset = 1;                  // 1 | 2 | 3 | 'custom'
  let layoutName = PRESETS[1].name;
  let activeId = null;
  let saveTimer = 0;
  let gesture = null;
  let initialized = false;

  /* ---------- geometry ---------- */
  const stacked = () => media.matches;

  function area() {
    if (stacked()) return { ...NOMINAL };
    return { w: workspace.clientWidth || NOMINAL.w, h: workspace.clientHeight || NOMINAL.h };
  }

  /* keeps a rect fully inside the workspace without touching the stored one */
  function fit(r) {
    const a = area();
    const w = clamp(r.w, Math.min(HARD_MIN.w, a.w), a.w);
    const h = clamp(r.h, Math.min(HARD_MIN.h, a.h), a.h);
    return { x: clamp(r.x, 0, a.w - w), y: clamp(r.y, 0, a.h - h), w, h };
  }

  function halfRect(side) {
    const a = area();
    const half = Math.floor(a.w / 2);
    return side === 'left'
      ? { x: 0, y: 0, w: half, h: a.h }
      : { x: half, y: 0, w: a.w - half, h: a.h };
  }

  function displayRect(rec) {
    if (rec.state === 'maximized') { const a = area(); return { x: 0, y: 0, w: a.w, h: a.h }; }
    if (rec.snap) return halfRect(rec.snap);
    return fit(rec);
  }

  function cellRect([, fx, fy, fw, fh]) {
    const a = area();
    const W = a.w - GAP;
    const H = a.h - GAP;
    return {
      x: Math.round(fx * W) + GAP,
      y: Math.round(fy * H) + GAP,
      w: Math.round(fw * W) - GAP,
      h: Math.round(fh * H) - GAP
    };
  }

  const activePreset = () => (PRESETS[preset] || (layoutName === 'grid' ? PRESETS.grid : null));

  function markCustom() { preset = 'custom'; layoutName = 'custom'; }

  /* ---------- rendering ---------- */
  function paint(win) {
    const { rec } = win;
    const node = win.el;
    node.dataset.state = rec.state;
    if (rec.snap) node.dataset.snap = rec.snap; else delete node.dataset.snap;
    node.classList.toggle('is-pinned', rec.pinned);
    node.classList.toggle('is-active', rec.id === activeId);
    const r = displayRect(rec);
    node.style.left = `${r.x}px`;
    node.style.top = `${r.y}px`;
    node.style.width = `${r.w}px`;
    node.style.height = `${r.h}px`;
    node.style.zIndex = String(rec.z + (rec.pinned ? 1000 : 0));
    win.btns.pin.setAttribute('aria-pressed', String(rec.pinned));
    const maxLabel = rec.state === 'maximized' ? 'восстановить' : 'развернуть';
    win.btns.maximize.setAttribute('aria-label', maxLabel);
    win.btns.maximize.title = maxLabel;
  }

  function paintAll() { for (const win of wins.values()) paint(win); }

  function paintDock() {
    const items = [...wins.values()].filter((w) => w.rec.state === 'minimized');
    dock.replaceChildren();
    if (!items.length) {
      const hint = el('span', 'lk-dock__hint');
      hint.textContent = 'свёрнутые окна появятся здесь';
      dock.appendChild(hint);
      return;
    }
    for (const win of items) {
      const btn = el('button', 'lk-dock__item', { type: 'button', 'data-window': win.rec.id });
      btn.textContent = win.titleEl.textContent;
      if (win.titleEl.classList.contains('lk-client')) btn.classList.add('lk-client');
      btn.addEventListener('click', () => restore(win.rec.id));
      dock.appendChild(btn);
    }
  }

  function snapshot() {
    return {
      preset,
      name: layoutName,
      activeWindowId: activeId,
      stacked: stacked(),
      windows: [...wins.values()].map((w) => ({ ...w.rec }))
    };
  }

  function notify() {
    const state = snapshot();
    for (const fn of listeners) {
      try { fn(state); } catch (e) { console.error('[lace kit] layout listener', e); }
    }
  }

  /* ---------- persistence ---------- */
  function serialize() {
    const a = area();
    return {
      id: 'current',
      name: layoutName,
      preset,
      viewport: { w: a.w, h: a.h },
      windows: [...wins.values()].map((w) => ({ ...w.rec })),
      activeWindowId: activeId,
      updatedAt: new Date().toISOString()
    };
  }

  function writeMirror(layout) {
    try { localStorage.setItem(MIRROR_KEY, JSON.stringify(layout)); } catch (_) { /* quota or blocked */ }
  }

  function readMirror() {
    try {
      const raw = localStorage.getItem(MIRROR_KEY);
      return raw ? normalizeLayout(JSON.parse(raw)) : null;
    } catch (_) { return null; }
  }

  function flush() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!initialized) return;
    const layout = serialize();
    writeMirror(layout);
    saveLayout(layout).catch((e) => console.error('[lace kit] layout save', e));
  }

  function commit() {
    paintDock();
    notify();
    if (!initialized) return;
    writeMirror(serialize());
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 250);
  }

  /* ---------- z-order and focus ---------- */
  function reindex(topId) {
    const ordered = [...wins.values()].sort((a, b) =>
      (a.rec.id === topId) - (b.rec.id === topId) || a.rec.z - b.rec.z);
    ordered.forEach((w, i) => { w.rec.z = i + 1; });
  }

  function setActive(id) {
    activeId = id;
    if (id) reindex(id);
    paintAll();
  }

  function focus(id) {
    const win = wins.get(id);
    if (!win || win.rec.state === 'minimized') return;
    const onTop = win.rec.z === wins.size;
    if (activeId === id && onTop) return;
    setActive(id);
    commit();
  }

  function focusTopmost() {
    const top = [...wins.values()]
      .filter((w) => w.rec.state !== 'minimized')
      .sort((a, b) => (b.rec.pinned - a.rec.pinned) || (b.rec.z - a.rec.z))[0];
    setActive(top ? top.rec.id : null);
  }

  /* ---------- content ---------- */
  function emptyState(text) {
    const node = el('div', 'lk-empty');
    node.textContent = text;
    return node;
  }

  function unmount(win) {
    win.token = null;
    const fn = win.cleanup;
    win.cleanup = null;
    if (typeof fn === 'function') {
      try { fn(); } catch (e) { console.error('[lace kit] window cleanup', e); }
    }
    win.body.replaceChildren();
  }

  function mount(win) {
    unmount(win);
    const def = defs[win.rec.type];
    const token = {};
    win.token = token;
    if (typeof def.render !== 'function') {
      win.body.appendChild(emptyState('это окно появится в следующих днях сборки'));
      return;
    }
    const ctx = {
      id: win.rec.id,
      type: win.rec.type,
      close: () => close(win.rec.id),
      setTitle(text, { sensitive = false } = {}) {
        win.titleEl.textContent = text;
        win.titleEl.classList.toggle('lk-client', sensitive);
        paintDock();
      }
    };
    const fail = (e) => {
      console.error(`[lace kit] render ${win.rec.type}`, e);
      win.body.replaceChildren(emptyState('не удалось открыть окно'));
    };
    try {
      Promise.resolve(def.render(win.body, ctx)).then((cleanup) => {
        if (typeof cleanup !== 'function') return;
        if (win.token === token) win.cleanup = cleanup;
        else cleanup();
      }, fail);
    } catch (e) { fail(e); }
  }

  /* ---------- window DOM ---------- */
  function build(rec) {
    const def = defs[rec.type];
    const titleId = `lk-title-${rec.id}`;
    const node = el('section', 'lk-window', { role: 'dialog', 'aria-labelledby': titleId, tabindex: '-1', 'data-window': rec.id, 'data-type': rec.type });
    const header = el('header', 'lk-window__header');
    const titleEl = el('h2', 'lk-window__title', { id: titleId });
    titleEl.textContent = def.title;
    const actions = el('div', 'lk-window__actions');
    const btns = {};
    const labels = { pin: 'закрепить поверх', minimize: 'свернуть', maximize: 'развернуть', close: 'закрыть' };
    for (const act of Object.keys(labels)) {
      const b = el('button', 'lk-window__btn', { type: 'button', 'data-act': act, 'aria-label': labels[act], title: labels[act] });
      b.innerHTML = ICONS[act];
      actions.appendChild(b);
      btns[act] = b;
    }
    header.append(titleEl, actions);
    const body = el('div', 'lk-window__body');
    node.append(header, body);
    for (const dir of DIRS) node.appendChild(el('div', `lk-resize lk-resize--${dir}`, { 'data-dir': dir, 'aria-hidden': 'true' }));

    const win = { rec, el: node, header, body, titleEl, btns, cleanup: null, token: null, prevState: 'normal' };

    node.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('[data-act="close"], [data-act="minimize"]')) focus(rec.id);
    }, true);
    node.addEventListener('focusin', () => focus(rec.id));
    actions.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const run = { pin: togglePin, minimize, maximize: toggleMaximize, close };
      run[b.dataset.act](rec.id);
    });
    header.addEventListener('pointerdown', (e) => startDrag(e, win));
    header.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button, input, select, textarea, a')) toggleMaximize(rec.id);
    });
    node.addEventListener('pointerdown', (e) => {
      const handle = e.target.closest('.lk-resize');
      if (handle && handle.parentElement === node) startResize(e, win, handle);
    });

    wins.set(rec.id, win);
    workspace.appendChild(node);
    return win;
  }

  function destroyWindow(id) {
    const win = wins.get(id);
    if (!win) return;
    if (gesture && gesture.win === win) gesture.finish(true);
    unmount(win);
    win.el.remove();
    wins.delete(id);
  }

  /* ---------- pointer gestures ---------- */
  function track(e, target, { move, end }) {
    const pointerId = e.pointerId;
    let done = false;
    const onMove = (ev) => { if (ev.pointerId === pointerId) move(ev); };
    const onUp = (ev) => { if (ev.pointerId === pointerId) finish(false); };
    const onCancel = (ev) => { if (ev.pointerId === pointerId) finish(true); };
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(true);
    };
    function finish(cancelled) {
      if (done) return;
      done = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      document.documentElement.classList.remove('lk-gesturing');
      gesture = null;
      end(cancelled);
    }
    target.setPointerCapture(pointerId);
    document.documentElement.classList.add('lk-gesturing');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    return finish;
  }

  const canGesture = (e) => !gesture && !stacked() && e.isPrimary && e.button === 0;

  function saveState(rec) {
    return { x: rec.x, y: rec.y, w: rec.w, h: rec.h, state: rec.state, snap: rec.snap, restore: rec.restore, preset, layoutName };
  }

  function loadState(rec, s) {
    const { preset: p, layoutName: n, ...fields } = s;
    Object.assign(rec, fields);
    preset = p;
    layoutName = n;
  }

  function showPreview(side) {
    preview.hidden = !side;
    if (!side) return;
    const r = halfRect(side);
    preview.style.left = `${r.x + 4}px`;
    preview.style.top = `${r.y + 4}px`;
    preview.style.width = `${r.w - 8}px`;
    preview.style.height = `${r.h - 8}px`;
  }

  function startDrag(e, win) {
    if (!canGesture(e) || e.target.closest('button, input, select, textarea, a')) return;
    const { rec } = win;
    const before = saveState(rec);
    let startX = e.clientX;
    let startY = e.clientY;
    let base = null;
    let freeRect = null;
    let side = null;

    const finish = track(e, win.header, {
      move(ev) {
        const bounds = workspace.getBoundingClientRect();
        if (!base) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
          const shown = displayRect(rec);
          if (rec.state === 'maximized' || rec.snap) {
            /* tear off: go back to the free size, keep the grab point */
            const size = rec.snap && rec.restore ? rec.restore : fit(rec);
            const ratio = clamp((startX - bounds.left - shown.x) / shown.w, 0, 1);
            base = fit({ x: Math.round(startX - bounds.left - ratio * size.w), y: shown.y, w: size.w, h: size.h });
          } else {
            base = shown;
          }
          freeRect = { ...base };
          Object.assign(rec, base, { state: 'normal', snap: null, restore: null });
          markCustom();
          win.el.classList.add('is-dragging');
        }
        const next = fit({ ...base, x: Math.round(base.x + ev.clientX - startX), y: Math.round(base.y + ev.clientY - startY) });
        rec.x = next.x;
        rec.y = next.y;
        const px = ev.clientX - bounds.left;
        side = px <= SNAP_ZONE ? 'left' : px >= bounds.width - SNAP_ZONE ? 'right' : null;
        paint(win);
        showPreview(side);
      },
      end(cancelled) {
        showPreview(null);
        win.el.classList.remove('is-dragging');
        if (!base) return;
        if (cancelled) loadState(rec, before);
        else if (side) Object.assign(rec, halfRect(side), { snap: side, restore: freeRect });
        paint(win);
        commit();
      }
    });
    gesture = { win, finish };
  }

  function startResize(e, win, handle) {
    const { rec } = win;
    if (!canGesture(e) || rec.state === 'maximized') return;
    e.preventDefault();
    e.stopPropagation();
    const dir = handle.dataset.dir;
    const before = saveState(rec);
    const start = displayRect(rec);
    const a = area();
    const def = defs[rec.type];
    const minW = Math.min(def.minW || HARD_MIN.w, a.w);
    const minH = Math.min(def.minH || HARD_MIN.h, a.h);
    let moved = false;

    const finish = track(e, handle, {
      move(ev) {
        const dx = Math.round(ev.clientX - e.clientX);
        const dy = Math.round(ev.clientY - e.clientY);
        if (!moved && !dx && !dy) return;
        moved = true;
        let left = start.x;
        let top = start.y;
        let right = start.x + start.w;
        let bottom = start.y + start.h;
        if (dir.includes('w')) left = clamp(start.x + dx, 0, right - minW);
        if (dir.includes('e')) right = clamp(right + dx, left + minW, a.w);
        if (dir.includes('n')) top = clamp(start.y + dy, 0, bottom - minH);
        if (dir.includes('s')) bottom = clamp(bottom + dy, top + minH, a.h);
        Object.assign(rec, { x: left, y: top, w: right - left, h: bottom - top, snap: null, restore: null });
        markCustom();
        paint(win);
      },
      end(cancelled) {
        if (!moved) return;
        if (cancelled) loadState(rec, before);
        paint(win);
        commit();
      }
    });
    gesture = { win, finish };
  }

  /* ---------- public actions ---------- */
  function open(type) {
    if (!defs[type]) return null;
    const existing = [...wins.values()].find((w) => w.rec.type === type);
    if (existing) {
      if (existing.rec.state === 'minimized') restore(existing.rec.id);
      else focus(existing.rec.id);
      existing.el.focus({ preventScroll: !stacked() });
      return existing.rec.id;
    }
    const a = area();
    const def = defs[type];
    const offset = (wins.size % 6) * 28;
    const w = Math.min(Math.max(def.minW || HARD_MIN.w, 560), a.w);
    const h = Math.min(Math.max(def.minH || HARD_MIN.h, 440), a.h);
    const rect = fit({ x: 32 + offset, y: 24 + offset, w, h });
    const win = build({ id: `w_${type}`, type, ...rect, z: wins.size + 1, state: 'normal', pinned: false, snap: null, restore: null });
    markCustom();
    mount(win);
    setActive(win.rec.id);
    commit();
    win.el.focus({ preventScroll: !stacked() });
    return win.rec.id;
  }

  function close(id) {
    if (!wins.has(id)) return;
    destroyWindow(id);
    markCustom();
    if (activeId === id) focusTopmost();
    commit();
  }

  function minimize(id) {
    const win = wins.get(id);
    if (!win || win.rec.state === 'minimized') return;
    win.prevState = win.rec.state;
    win.rec.state = 'minimized';
    paint(win);
    if (activeId === id) focusTopmost();
    commit();
  }

  function restore(id) {
    const win = wins.get(id);
    if (!win) return;
    if (win.rec.state === 'minimized') win.rec.state = win.prevState || 'normal';
    setActive(id);
    commit();
  }

  function toggleMaximize(id) {
    const win = wins.get(id);
    if (!win || stacked()) return;
    win.rec.state = win.rec.state === 'maximized' ? 'normal' : 'maximized';
    setActive(id);
    commit();
  }

  function togglePin(id) {
    const win = wins.get(id);
    if (!win) return;
    win.rec.pinned = !win.rec.pinned;
    setActive(id);
    commit();
  }

  function snapTo(id, side) {
    const win = wins.get(id);
    if (!win || stacked()) return;
    const { rec } = win;
    if (side === 'left' || side === 'right') {
      const free = rec.snap ? rec.restore : fit(rec);
      Object.assign(rec, halfRect(side), { snap: side, restore: free, state: 'normal' });
    } else if (rec.snap) {
      Object.assign(rec, rec.restore || fit(rec), { snap: null, restore: null });
    } else {
      return;
    }
    markCustom();
    setActive(id);
    commit();
  }

  function applyPreset(key) {
    const def = PRESETS[key];
    if (!def) return;
    if (gesture) gesture.finish(true);
    const wanted = new Set(def.cells.map((c) => c[0]));

    /* windows outside the preset keep their content and go to the dock */
    for (const win of wins.values()) {
      if (!wanted.has(win.rec.type) && !win.rec.pinned && win.rec.state !== 'minimized') {
        win.prevState = win.rec.state;
        win.rec.state = 'minimized';
      }
    }

    def.cells.forEach((cell, i) => {
      const type = cell[0];
      let win = [...wins.values()].find((w) => w.rec.type === type);
      const fresh = !win;
      if (fresh) win = build({ id: `w_${type}`, type, x: 0, y: 0, w: 480, h: 360, z: wins.size + 1, state: 'normal', pinned: false, snap: null, restore: null });
      Object.assign(win.rec, cellRect(cell), { state: 'normal', snap: null, restore: null });
      win.el.style.order = String(i);
      if (fresh) mount(win);
    });

    preset = key === 'grid' ? 'custom' : Number(key);
    layoutName = def.name;
    const first = [...wins.values()].find((w) => w.rec.type === def.cells[0][0]);
    setActive(first.rec.id);
    commit();
  }

  function reset() {
    if (gesture) gesture.finish(true);
    const keep = new Set(PRESETS[1].cells.map((c) => c[0]));
    for (const [id, win] of [...wins]) {
      win.rec.pinned = false;
      if (!keep.has(win.rec.type)) destroyWindow(id);
    }
    applyPreset(1);
  }

  /* ---------- viewport changes ---------- */
  function relayout() {
    if (gesture) gesture.finish(true);
    if (!stacked()) {
      const def = activePreset();
      if (def) {
        for (const cell of def.cells) {
          const win = [...wins.values()].find((w) => w.rec.type === cell[0]);
          if (win && !win.rec.snap) Object.assign(win.rec, cellRect(cell));
        }
      }
      for (const win of wins.values()) {
        if (win.rec.snap) Object.assign(win.rec, halfRect(win.rec.snap));
      }
    }
    workspace.classList.toggle('is-stacked', stacked());
    paintAll();
    notify();
  }

  /* ---------- load ---------- */
  function hydrate(layout) {
    for (const id of [...wins.keys()]) destroyWindow(id);
    activeId = null;
    if (!layout || layout.name === 'default') { applyPreset(1); return; }
    preset = layout.preset;
    layoutName = layout.name;
    const ordered = [...layout.windows].sort((a, b) => a.z - b.z);
    for (const rec of ordered) {
      const win = build({ ...rec });
      mount(win);
    }
    activeId = wins.has(layout.activeWindowId) ? layout.activeWindowId : null;
    relayout();
    if (!activeId) focusTopmost();
    commit();
  }

  async function init() {
    if (initialized) return snapshot();
    let layout = null;
    try { layout = await getLayout('current'); } catch (e) { console.error('[lace kit] layout load', e); }
    const mirror = readMirror();
    if (mirror && (!layout || layout.name === 'default' || mirror.updatedAt > layout.updatedAt)) layout = mirror;

    workspace.classList.toggle('is-stacked', stacked());
    initialized = true;
    hydrate(layout);

    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(relayout);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(workspace);
    media.addEventListener('change', schedule);
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHide);
    const offLayouts = onStorage('layouts', async ({ op }) => {
      if (op !== 'reset' && op !== 'import') return;
      clearTimeout(saveTimer);
      hydrate(await getLayout('current'));
    });

    disposers.push(
      () => cancelAnimationFrame(frame),
      () => observer.disconnect(),
      () => media.removeEventListener('change', schedule),
      () => window.removeEventListener('pagehide', flush),
      () => document.removeEventListener('visibilitychange', onHide),
      offLayouts
    );
    return snapshot();
  }

  function register(type, def) {
    if (!defs[type]) return;
    Object.assign(defs[type], def);
    for (const win of wins.values()) {
      if (win.rec.type !== type) continue;
      win.titleEl.textContent = defs[type].title;
      mount(win);
    }
    paintDock();
  }

  function destroy() {
    if (gesture) gesture.finish(true);
    flush();
    initialized = false;
    disposers.splice(0).forEach((fn) => fn());
    for (const id of [...wins.keys()]) destroyWindow(id);
    preview.remove();
    dock.replaceChildren();
    listeners.clear();
  }

  return {
    init, destroy, register,
    open, close, focus, minimize, restore, toggleMaximize, togglePin, snapTo,
    applyPreset, reset,
    getState: snapshot,
    getActiveWindowId: () => activeId,
    titleOf: (type) => (defs[type] ? defs[type].title : type),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}
