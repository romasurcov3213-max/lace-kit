/* ============================================================
   lace kit · margin — Scope & Margin Guard
   Часы по этапам, буфер на правки, комиссия площадки, налог,
   чистая прибыль и реальная ставка в час.
   Контракт schemaVersion: 2, поле deal.margin:
   { hourlyTarget, estimatedHours, bufferPct, overheadPct, feesPct,
     quote, realRate, marginPct }
   feesPct     = комиссия площадки
   overheadPct = налог + прочие расходы
   Разбивка по этапам и налог/прочее хранятся рядом в localStorage.
   ============================================================ */

import * as mgStorage from './storage.js';

const MG_LS_PREFIX = mgStorage.LS_PREFIX || 'lacekit:v2:';

const MG_STAGES = [
  { key: 'discovery', label: 'Аналитика и ТЗ', share: 0.10 },
  { key: 'design', label: 'Дизайн', share: 0.22 },
  { key: 'build', label: 'Разработка', share: 0.40 },
  { key: 'content', label: 'Контент и наполнение', share: 0.06 },
  { key: 'qa', label: 'Тесты и запуск', share: 0.12 },
  { key: 'pm', label: 'Созвоны и управление', share: 0.10 }
];

const MG_BUFFER_PRESETS = [0, 10, 20, 30, 40];
const MG_FEE_PRESETS = [
  { label: 'Прямой', value: 0 },
  { label: 'Stripe', value: 3 },
  { label: 'Upwork', value: 10 },
  { label: 'Fiverr', value: 20 }
];
const MG_OVERRUNS = [0, 15, 30, 50, 100];

/* ---------- утилиты ---------- */

const mgEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const mgClamp = (n, a, b) => Math.min(b, Math.max(a, n));
const mgR2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const mgR1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const mgToast = (message, type = 'info') => {
  try { window.dispatchEvent(new CustomEvent('lk:toast', { detail: { message, type } })); } catch (_) { /* noop */ }
};

function mgNumOr(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function mgParse(s) {
  const n = Number(String(s ?? '').replace(/\s|\u00a0/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function mgMoney(n, cur, digits = 0) {
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat('ru-RU', {
      style: 'currency',
      currency: cur || 'USD',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(v);
  } catch (_) {
    return `${v.toFixed(digits)} ${cur || ''}`.trim();
  }
}

function mgNum(n, digits = 1) {
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits }).format(v);
  } catch (_) {
    return String(mgR2(v));
  }
}

const mgPct = (n, digits = 1) => `${mgNum(n, digits)}%`;
const mgSigned = (n, digits = 1) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${mgNum(Math.abs(n), digits)}`;

function mgCfg(s) {
  const d = (s && s.defaults) || {};
  const mg = (s && s.margin) || {};
  const pick = (...vals) => {
    for (const v of vals) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0 && v !== null && v !== undefined && v !== '') return n;
    }
    return null;
  };
  return {
    hourlyTarget: pick(s && s.hourlyTarget, d.hourlyTarget, mg.hourlyTarget, s && s.rate) || 40,
    bufferPct: pick(s && s.bufferPct, d.bufferPct, mg.bufferPct) ?? 20,
    overheadPct: pick(s && s.overheadPct, d.overheadPct, mg.overheadPct) ?? 10,
    feesPct: pick(s && s.feesPct, d.feesPct, mg.feesPct) ?? 5
  };
}

function mgSig(m) {
  return [m.hourlyTarget, m.estimatedHours, m.bufferPct, m.overheadPct, m.feesPct, m.quote]
    .map((n) => mgR2(n))
    .join('|');
}

/* ---------- расчёт (те же формулы, что storage.calcMargin) ---------- */

function mgHoursTotal(stages) {
  return MG_STAGES.reduce((s, st) => s + (Number(stages[st.key]) || 0), 0);
}

function mgCalc(s, overrunPct = 0) {
  const hours = mgHoursTotal(s.stages);
  const bufHours = hours * (s.buffer / 100);
  const eff = (hours + bufHours) * (1 + overrunPct / 100);
  const feeAmt = s.quote * (s.fee / 100);
  const taxAmt = s.quote * (s.tax / 100);
  const otherAmt = s.quote * (s.other / 100);
  const net = s.quote - feeAmt - taxAmt - otherAmt;
  const workCost = s.target * eff;
  const surplus = net - workCost;
  const realRate = eff > 0 ? net / eff : 0;
  const marginPct = net > 0 ? (surplus / net) * 100 : 0;
  const share = Math.max(0, 1 - (s.fee + s.tax + s.other) / 100);
  return { hours, bufHours, eff, feeAmt, taxAmt, otherAmt, net, workCost, surplus, realRate, marginPct, share };
}

function mgQuoteFor(s, marginTarget) {
  const c = mgCalc(s);
  if (c.eff <= 0 || s.target <= 0 || c.share <= 0) return 0;
  const m = mgClamp(marginTarget, 0, 90);
  const needNet = (s.target * c.eff) / (1 - m / 100);
  return needNet / c.share;
}

function mgVerdict(ratio, hasData) {
  if (!hasData) return { label: 'Нет данных', cls: '' };
  if (ratio >= 1.15) return { label: 'Есть запас', cls: 'lk-badge--ok' };
  if (ratio >= 1) return { label: 'В цель', cls: 'lk-badge--accent' };
  if (ratio >= 0.8) return { label: 'Ниже цели', cls: 'lk-badge--warn' };
  return { label: 'Режет ставку', cls: 'lk-badge--bad' };
}

function mgSplitHours(total) {
  const out = {};
  let used = 0;
  MG_STAGES.forEach((st) => {
    if (st.key === 'build') return;
    const v = Math.round(total * st.share * 2) / 2;
    out[st.key] = v;
    used += v;
  });
  out.build = Math.max(0, mgR2(total - used));
  return out;
}

/* ---------- сайдкар (разбивка, которой нет в контракте) ---------- */

const mgDetailKey = (id) => `${MG_LS_PREFIX}marginDetail:${id}`;

function mgReadDetail(id) {
  try {
    const raw = localStorage.getItem(mgDetailKey(id));
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function mgWriteDetail(id, st) {
  try {
    localStorage.setItem(mgDetailKey(id), JSON.stringify({
      stages: st.stages,
      fee: st.fee,
      tax: st.tax,
      other: st.other
    }));
  } catch (_) { /* noop */ }
}

/* ---------- окно ---------- */

function mgMount(bodyEl, ctx) {
  const st = {
    id: null,
    deal: null,
    cur: 'USD',
    quote: 0,
    target: 40,
    buffer: 20,
    fee: 0,
    tax: 0,
    other: 0,
    stages: Object.fromEntries(MG_STAGES.map((s) => [s.key, 0]))
  };
  let cfg = mgCfg(null);
  let dealsList = [];
  let dirty = false;
  let saveTimer = 0;
  let listTimer = 0;
  let savedTimer = 0;
  let destroyed = false;
  let unsubDeals = null;

  const root = document.createElement('div');
  root.className = 'lk-margin';

  const stageRows = MG_STAGES.map((s) => `
    <div class="lk-margin__stage">
      <label class="lk-margin__stage-name" for="lk-mg-${ctx.windowId}-${s.key}">${mgEsc(s.label)}</label>
      <input id="lk-mg-${ctx.windowId}-${s.key}" class="lk-input lk-num lk-margin__num" inputmode="decimal" autocomplete="off" data-in="st:${s.key}" aria-label="Часы: ${mgEsc(s.label)}">
      <span class="lk-margin__bar" aria-hidden="true"><i data-bar="${s.key}"></i></span>
      <span class="lk-num lk-faint lk-margin__share" data-out="share:${s.key}"></span>
    </div>`).join('');

  const bufferBtns = MG_BUFFER_PRESETS.map((v) => (
    `<button type="button" class="lk-segmented__btn" data-act="buffer" data-val="${v}" aria-pressed="false">${v}%</button>`
  )).join('');

  const feeBtns = MG_FEE_PRESETS.map((p) => (
    `<button type="button" class="lk-segmented__btn" data-act="fee" data-val="${p.value}" aria-pressed="false">${mgEsc(p.label)}</button>`
  )).join('');

  const sensRows = MG_OVERRUNS.map((o, i) => `
    <tr data-sens="${i}">
      <td class="lk-num">${o === 0 ? 'по плану' : `+${o}%`}</td>
      <td class="is-num lk-num" data-out="s${i}:h"></td>
      <td class="is-num lk-num lk-money" data-out="s${i}:rate"></td>
      <td class="is-num lk-num" data-out="s${i}:m"></td>
    </tr>`).join('');

  root.innerHTML = `
    <div class="lk-margin__head">
      <select class="lk-select" data-el="deal" aria-label="Сделка"></select>
      <span class="lk-badge" data-out="verdict" hidden></span>
      <span class="lk-faint lk-margin__saved" data-out="saved" aria-live="polite"></span>
    </div>
    <div class="lk-margin__sub"><span class="lk-client" data-out="client"></span></div>

    <div class="lk-empty" data-el="empty" hidden>
      Выберите сделку в списке или в окне «Сделки» — здесь появится расчёт маржи и реальной ставки в час.
    </div>

    <div class="lk-margin__body" data-el="content" hidden>
      <section class="lk-margin__kpis" aria-label="Итоги">
        <div class="lk-margin__kpi lk-margin__kpi--main">
          <span class="lk-margin__kpi-cap">Реальная ставка</span>
          <span class="lk-margin__kpi-val"><span class="lk-num lk-money" data-out="rate"></span><span class="lk-dim"> / ч</span></span>
          <span class="lk-margin__kpi-sub lk-num" data-out="rateSub"></span>
        </div>
        <div class="lk-margin__kpi">
          <span class="lk-margin__kpi-cap">Чистый доход</span>
          <span class="lk-margin__kpi-val lk-num lk-money" data-out="net"></span>
          <span class="lk-margin__kpi-sub">после комиссии, налога и расходов</span>
        </div>
        <div class="lk-margin__kpi">
          <span class="lk-margin__kpi-cap">Чистая прибыль</span>
          <span class="lk-margin__kpi-val lk-num lk-money" data-out="surplus"></span>
          <span class="lk-margin__kpi-sub lk-num" data-out="surplusSub"></span>
        </div>
        <div class="lk-margin__kpi">
          <span class="lk-margin__kpi-cap">Маржа</span>
          <span class="lk-margin__kpi-val lk-num lk-pct" data-out="margin"></span>
          <span class="lk-margin__kpi-sub">над стоимостью вашего времени</span>
        </div>
      </section>

      <div class="lk-margin__cols">
        <section class="lk-margin__card">
          <h3 class="lk-margin__h">Цена и цель</h3>
          <div class="lk-margin__fields">
            <label class="lk-field">
              <span class="lk-label">Цена для клиента</span>
              <input class="lk-input lk-num lk-money lk-margin__num" inputmode="decimal" autocomplete="off" data-in="quote">
            </label>
            <label class="lk-field">
              <span class="lk-label">Цель, в час</span>
              <input class="lk-input lk-num lk-margin__num" inputmode="decimal" autocomplete="off" data-in="target">
            </label>
          </div>
        </section>

        <section class="lk-margin__card">
          <h3 class="lk-margin__h">Часы по этапам</h3>
          <div class="lk-margin__stages">${stageRows}</div>
          <div class="lk-margin__total">
            <span>Итого</span>
            <span class="lk-num"><span data-out="hours"></span> ч</span>
          </div>
        </section>

        <section class="lk-margin__card">
          <h3 class="lk-margin__h">Буфер на правки</h3>
          <div class="lk-margin__fields">
            <label class="lk-field">
              <span class="lk-label">Буфер, %</span>
              <input class="lk-input lk-num lk-margin__num" inputmode="decimal" autocomplete="off" data-in="buffer">
            </label>
            <div class="lk-field">
              <span class="lk-label">Быстро</span>
              <span class="lk-segmented" role="group" aria-label="Буфер">${bufferBtns}</span>
            </div>
          </div>
          <div class="lk-margin__note lk-num">
            +<span data-out="bufHours"></span> ч → <strong data-out="effHours"></strong> ч в расчёте
          </div>
        </section>

        <section class="lk-margin__card">
          <h3 class="lk-margin__h">Комиссия, налог, расходы</h3>
          <div class="lk-margin__fields lk-margin__fields--3">
            <label class="lk-field">
              <span class="lk-label">Площадка, %</span>
              <input class="lk-input lk-num lk-margin__num" inputmode="decimal" autocomplete="off" data-in="fee">
            </label>
            <label class="lk-field">
              <span class="lk-label">Налог, %</span>
              <input class="lk-input lk-num lk-margin__num" inputmode="decimal" autocomplete="off" data-in="tax">
            </label>
            <label class="lk-field">
              <span class="lk-label">Прочее, %</span>
              <input class="lk-input lk-num lk-margin__num" inputmode="decimal" autocomplete="off" data-in="other">
            </label>
          </div>
          <div class="lk-field">
            <span class="lk-label">Комиссия площадки</span>
            <span class="lk-segmented" role="group" aria-label="Комиссия площадки">${feeBtns}</span>
          </div>
        </section>
      </div>

      <section class="lk-margin__card">
        <h3 class="lk-margin__h">Куда уходит цена</h3>
        <div class="lk-margin__stack" aria-hidden="true">
          <i class="lk-margin__seg lk-margin__seg--fee" data-seg="fee"></i>
          <i class="lk-margin__seg lk-margin__seg--tax" data-seg="tax"></i>
          <i class="lk-margin__seg lk-margin__seg--other" data-seg="other"></i>
          <i class="lk-margin__seg lk-margin__seg--work" data-seg="work"></i>
          <i class="lk-margin__seg lk-margin__seg--profit" data-seg="profit"></i>
        </div>
        <dl class="lk-margin__lines">
          <div><dt><i class="lk-margin__dot lk-margin__seg--fee"></i><span data-out="feeLbl"></span></dt><dd class="lk-num lk-money" data-out="feeAmt"></dd></div>
          <div><dt><i class="lk-margin__dot lk-margin__seg--tax"></i><span data-out="taxLbl"></span></dt><dd class="lk-num lk-money" data-out="taxAmt"></dd></div>
          <div><dt><i class="lk-margin__dot lk-margin__seg--other"></i><span data-out="otherLbl"></span></dt><dd class="lk-num lk-money" data-out="otherAmt"></dd></div>
          <div><dt><i class="lk-margin__dot lk-margin__seg--work"></i><span data-out="workLbl"></span></dt><dd class="lk-num lk-money" data-out="workCost"></dd></div>
          <div><dt><i class="lk-margin__dot lk-margin__seg--profit"></i><span data-out="profitLbl">Чистая прибыль</span></dt><dd class="lk-num lk-money" data-out="profitAmt"></dd></div>
        </dl>
      </section>

      <section class="lk-margin__card lk-margin__guard">
        <h3 class="lk-margin__h">Scope guard</h3>
        <p class="lk-margin__runway" data-out="runway"></p>
        <div class="lk-margin__row">
          <button type="button" class="lk-btn lk-btn--sm" data-act="price" data-margin="0">Цена под цель · <span class="lk-num lk-money" data-out="p0"></span></button>
          <button type="button" class="lk-btn lk-btn--sm" data-act="price" data-margin="20">С маржой 20% · <span class="lk-num lk-money" data-out="p20"></span></button>
        </div>
        <table class="lk-table lk-margin__table">
          <thead>
            <tr><th>Перерасход часов</th><th class="is-num">Часы</th><th class="is-num">Ставка / ч</th><th class="is-num">Маржа</th></tr>
          </thead>
          <tbody>${sensRows}</tbody>
        </table>
        <div class="lk-margin__cr" data-el="cr" hidden>
          <span class="lk-dim">Утверждённые доплаты:</span>
          <span class="lk-num"><span class="lk-money" data-out="crPrice"></span> · +<span data-out="crHours"></span> ч</span>
          <span class="lk-dim">ставка с доплатами:</span>
          <strong class="lk-num"><span class="lk-money" data-out="crRate"></span> / ч</strong>
        </div>
      </section>
    </div>`;
  bodyEl.appendChild(root);

  const els = {
    deal: root.querySelector('[data-el="deal"]'),
    empty: root.querySelector('[data-el="empty"]'),
    content: root.querySelector('[data-el="content"]'),
    cr: root.querySelector('[data-el="cr"]'),
    inputs: {},
    outs: {},
    bars: {},
    segs: {}
  };
  root.querySelectorAll('[data-in]').forEach((el) => { els.inputs[el.dataset.in] = el; });
  root.querySelectorAll('[data-out]').forEach((el) => { els.outs[el.dataset.out] = el; });
  root.querySelectorAll('[data-bar]').forEach((el) => { els.bars[el.dataset.bar] = el; });
  root.querySelectorAll('[data-seg]').forEach((el) => { els.segs[el.dataset.seg] = el; });

  const setOut = (key, text) => {
    const el = els.outs[key];
    if (el) el.textContent = text;
  };
  const toggleSign = (key, value) => {
    const el = els.outs[key];
    if (!el) return;
    el.classList.toggle('lk-pos', value > 0.0001);
    el.classList.toggle('lk-neg', value < -0.0001);
  };

  /* ----- загрузка сделки ----- */

  const fmtField = (n) => (n ? String(mgR2(n)) : '');

  function fillInputs() {
    els.inputs.quote.value = fmtField(st.quote);
    els.inputs.target.value = fmtField(st.target);
    els.inputs.buffer.value = String(mgR2(st.buffer));
    els.inputs.fee.value = String(mgR2(st.fee));
    els.inputs.tax.value = String(mgR2(st.tax));
    els.inputs.other.value = String(mgR2(st.other));
    MG_STAGES.forEach((s) => { els.inputs[`st:${s.key}`].value = fmtField(st.stages[s.key]); });
  }

  function readDeal(deal) {
    const m = deal.margin || {};
    st.id = deal.id;
    st.deal = deal;
    st.cur = deal.currency || 'USD';
    st.quote = Math.max(0, mgNumOr(m.quote, 0));
    st.target = Math.max(0, mgNumOr(m.hourlyTarget, 0)) || cfg.hourlyTarget;
    st.buffer = Math.max(0, mgNumOr(m.bufferPct, cfg.bufferPct));
    const feesPct = Math.max(0, mgNumOr(m.feesPct, cfg.feesPct));
    const overheadPct = Math.max(0, mgNumOr(m.overheadPct, cfg.overheadPct));
    const hours = Math.max(0, mgNumOr(m.estimatedHours, 0));

    const detail = mgReadDetail(deal.id);
    st.fee = feesPct;
    st.tax = overheadPct;
    st.other = 0;
    st.stages = mgSplitHours(hours);

    if (detail) {
      const d = detail;
      const feeOk = Math.abs((Number(d.fee) || 0) - feesPct) < 0.01;
      const ovOk = Math.abs((Number(d.tax) || 0) + (Number(d.other) || 0) - overheadPct) < 0.01;
      if (feeOk && ovOk) {
        st.tax = Math.max(0, Number(d.tax) || 0);
        st.other = Math.max(0, Number(d.other) || 0);
      }
      if (d.stages && typeof d.stages === 'object') {
        const loaded = {};
        MG_STAGES.forEach((s) => { loaded[s.key] = Math.max(0, Number(d.stages[s.key]) || 0); });
        if (Math.abs(mgHoursTotal(loaded) - hours) < 0.05) st.stages = loaded;
      }
    }
  }

  function clearState() {
    st.id = null;
    st.deal = null;
  }

  function applyView() {
    const has = !!st.id;
    els.empty.hidden = has;
    els.content.hidden = !has;
    if (!has) {
      setOut('client', '');
      setOut('verdict', '');
      els.outs.verdict.hidden = true;
      setOut('saved', '');
      ctx.setMeta('');
      els.deal.value = '';
      return;
    }
    const c = (st.deal && st.deal.client) || {};
    const who = [c.name, c.company].filter(Boolean).join(' · ');
    setOut('client', who);
    syncSelect();
    updateOutputs();
  }

  function loadDeal(deal) {
    if (!deal) {
      clearState();
      applyView();
      return;
    }
    readDeal(deal);
    fillInputs();
    applyView();
  }

  /* ----- список сделок ----- */

  function syncSelect() {
    const cur = st.id || '';
    const list = dealsList.slice();
    if (cur && !list.some((d) => d.id === cur) && st.deal) list.unshift(st.deal);
    const opts = [`<option value="">— выберите сделку —</option>`]
      .concat(list.map((d) => `<option value="${mgEsc(d.id)}">${mgEsc(d.title || d.id)}</option>`));
    els.deal.innerHTML = opts.join('');
    els.deal.value = cur;
  }

  async function refreshList() {
    try {
      const res = await Promise.resolve(mgStorage.listDeals({}));
      if (destroyed) return;
      dealsList = Array.isArray(res) ? res : [];
      syncSelect();
    } catch (_) { /* noop */ }
  }

  function refreshListSoon() {
    clearTimeout(listTimer);
    listTimer = setTimeout(refreshList, 150);
  }

  /* ----- вывод ----- */

  function updateOutputs() {
    if (!st.id) return;
    const cur = st.cur;
    const c = mgCalc(st);
    const hasData = c.eff > 0 && st.quote > 0 && st.target > 0;
    const ratio = st.target > 0 ? c.realRate / st.target : 0;
    const money = (n, d = 0) => mgMoney(n, cur, d);

    setOut('rate', money(c.realRate, 2));
    const deltaPct = st.target > 0 ? (c.realRate / st.target - 1) * 100 : 0;
    setOut('rateSub', st.target > 0 ? `цель ${money(st.target, 2)} · ${mgSigned(deltaPct)}%` : 'задайте цель в час');
    setOut('net', money(c.net));
    setOut('surplus', money(c.surplus));
    toggleSign('surplus', c.surplus);
    setOut('surplusSub', `${mgNum(c.eff)} ч × ${money(st.target, 2)} = ${money(c.workCost)}`);
    setOut('margin', hasData ? mgPct(c.marginPct) : '—');
    toggleSign('margin', hasData ? c.marginPct : 0);
    toggleSign('rate', hasData ? c.realRate - st.target : 0);

    const v = mgVerdict(ratio, hasData);
    const vEl = els.outs.verdict;
    vEl.hidden = !hasData;
    vEl.textContent = v.label;
    vEl.classList.remove('lk-badge--ok', 'lk-badge--accent', 'lk-badge--warn', 'lk-badge--bad');
    if (v.cls) vEl.classList.add(v.cls);

    ctx.setMeta(
      hasData ? `<span class="lk-num lk-money">${mgEsc(money(c.realRate, 2))}</span> / ч` : '',
      { html: true }
    );

    /* часы */
    const total = c.hours;
    setOut('hours', mgNum(total, 2));
    setOut('bufHours', mgNum(c.bufHours, 2));
    setOut('effHours', mgNum(c.eff, 2));
    MG_STAGES.forEach((s) => {
      const h = Number(st.stages[s.key]) || 0;
      const p = total > 0 ? (h / total) * 100 : 0;
      els.bars[s.key].style.width = `${mgR1(p)}%`;
      setOut(`share:${s.key}`, total > 0 ? `${Math.round(p)}%` : '');
    });

    /* пресеты */
    root.querySelectorAll('[data-act="buffer"]').forEach((b) => {
      const on = Math.abs(Number(b.dataset.val) - st.buffer) < 0.001;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    root.querySelectorAll('[data-act="fee"]').forEach((b) => {
      const on = Math.abs(Number(b.dataset.val) - st.fee) < 0.001;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });

    /* разбивка цены */
    setOut('feeLbl', `Комиссия площадки · ${mgPct(st.fee)}`);
    setOut('taxLbl', `Налог · ${mgPct(st.tax)}`);
    setOut('otherLbl', `Прочие расходы · ${mgPct(st.other)}`);
    setOut('workLbl', `Ваше время по цели · ${mgNum(c.eff)} ч`);
    setOut('feeAmt', `−${money(c.feeAmt)}`);
    setOut('taxAmt', `−${money(c.taxAmt)}`);
    setOut('otherAmt', `−${money(c.otherAmt)}`);
    setOut('workCost', `−${money(Math.min(c.workCost, Math.max(0, c.net)))}`);
    if (c.surplus >= 0) {
      setOut('profitLbl', 'Чистая прибыль');
      setOut('profitAmt', money(c.surplus));
    } else {
      setOut('profitLbl', 'Дефицит до цели');
      setOut('profitAmt', `−${money(Math.abs(c.surplus))}`);
    }
    toggleSign('profitAmt', c.surplus);

    const q = st.quote;
    const seg = (n) => (q > 0 ? mgClamp((n / q) * 100, 0, 100) : 0);
    els.segs.fee.style.width = `${seg(c.feeAmt)}%`;
    els.segs.tax.style.width = `${seg(c.taxAmt)}%`;
    els.segs.other.style.width = `${seg(c.otherAmt)}%`;
    els.segs.work.style.width = `${seg(Math.min(c.workCost, Math.max(0, c.net)))}%`;
    els.segs.profit.style.width = `${seg(Math.max(0, c.surplus))}%`;

    /* scope guard */
    const runway = els.outs.runway;
    runway.classList.remove('lk-pos', 'lk-neg');
    if (c.eff <= 0 || st.target <= 0 || st.quote <= 0) {
      runway.textContent = 'Укажите цену, часы и цель — покажу, сколько перерасхода выдержит сделка.';
    } else {
      const maxEff = c.net / st.target;
      const slack = maxEff - c.eff;
      const slackPct = c.eff > 0 ? (slack / c.eff) * 100 : 0;
      if (slack >= 0) {
        runway.textContent = `Запас: ${mgNum(slack)} ч (+${mgNum(slackPct, 0)}% к плану с буфером) до падения ставки ниже цели.`;
        runway.classList.add('lk-pos');
      } else {
        runway.textContent = `Перерасход: ${mgNum(Math.abs(slack))} ч (${mgNum(Math.abs(slackPct), 0)}%) — ставка уже ниже цели. Поднимите цену или срежьте объём.`;
        runway.classList.add('lk-neg');
      }
    }
    setOut('p0', money(mgQuoteFor(st, 0)));
    setOut('p20', money(mgQuoteFor(st, 20)));

    MG_OVERRUNS.forEach((o, i) => {
      const x = mgCalc(st, o);
      setOut(`s${i}:h`, mgNum(x.eff));
      setOut(`s${i}:rate`, x.eff > 0 ? money(x.realRate, 2) : '—');
      setOut(`s${i}:m`, x.eff > 0 && x.net > 0 ? mgPct(x.marginPct) : '—');
      const row = root.querySelector(`[data-sens="${i}"]`);
      if (row) row.classList.toggle('is-bad', x.eff > 0 && x.realRate < st.target);
    });

    /* утверждённые доплаты */
    const crs = (Array.isArray(st.deal && st.deal.changeRequests) ? st.deal.changeRequests : [])
      .filter((r) => r && r.status === 'approved');
    if (crs.length) {
      let crHours = 0;
      let crPrice = 0;
      crs.forEach((r) => {
        const h = Number(r.hours) || 0;
        const p = Number(r.price) || (h * (Number(r.rate) || 0));
        crHours += h;
        crPrice += p;
      });
      const crNet = crPrice * c.share;
      const rate = c.eff + crHours > 0 ? (c.net + crNet) / (c.eff + crHours) : 0;
      els.cr.hidden = false;
      setOut('crPrice', `+${money(crPrice)}`);
      setOut('crHours', mgNum(crHours));
      setOut('crRate', money(rate, 2));
    } else {
      els.cr.hidden = true;
    }
  }

  /* ----- сохранение ----- */

  function buildMargin() {
    const c = mgCalc(st);
    const margin = {
      hourlyTarget: mgR2(st.target),
      estimatedHours: mgR2(c.hours),
      bufferPct: mgR2(st.buffer),
      overheadPct: mgR2(st.tax + st.other),
      feesPct: mgR2(st.fee),
      quote: mgR2(st.quote)
    };
    let calc = null;
    try { calc = mgStorage.calcMargin ? mgStorage.calcMargin(margin) : null; } catch (_) { calc = null; }
    margin.realRate = calc && Number.isFinite(calc.realRate) ? calc.realRate : mgR2(c.realRate);
    margin.marginPct = calc && Number.isFinite(calc.marginPct) ? calc.marginPct : mgR1(c.marginPct);
    return margin;
  }

  function flashSaved() {
    setOut('saved', 'сохранено');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => setOut('saved', ''), 1600);
  }

  function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!dirty || !st.id) {
      dirty = false;
      return Promise.resolve();
    }
    dirty = false;
    const id = st.id;
    const margin = buildMargin();
    mgWriteDetail(id, st);
    return Promise.resolve(mgStorage.updateDeal(id, { margin }))
      .then(() => { if (!destroyed) flashSaved(); })
      .catch((err) => mgToast(`Не удалось сохранить маржу: ${err && err.message ? err.message : err}`, 'error'));
  }

  function scheduleSave() {
    if (!st.id) return;
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 500);
  }

  function changed() {
    updateOutputs();
    scheduleSave();
  }

  /* ----- события интерфейса ----- */

  root.addEventListener('input', (e) => {
    const t = e.target;
    const key = t && t.dataset && t.dataset.in;
    if (!key || !st.id) return;
    const v = mgParse(t.value);
    if (key === 'quote') st.quote = v;
    else if (key === 'target') st.target = v;
    else if (key === 'buffer') st.buffer = mgClamp(v, 0, 300);
    else if (key === 'fee') st.fee = mgClamp(v, 0, 100);
    else if (key === 'tax') st.tax = mgClamp(v, 0, 100);
    else if (key === 'other') st.other = mgClamp(v, 0, 100);
    else if (key.startsWith('st:')) st.stages[key.slice(3)] = v;
    else return;
    changed();
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t === els.deal) {
      const id = t.value;
      if (id) ctx.setActiveLeadId(id);
      return;
    }
    const key = t && t.dataset && t.dataset.in;
    if (key) {
      const norm = {
        quote: st.quote, target: st.target, buffer: st.buffer, fee: st.fee, tax: st.tax, other: st.other
      };
      if (key in norm) t.value = key === 'quote' || key === 'target' ? fmtField(norm[key]) : String(mgR2(norm[key]));
      else if (key.startsWith('st:')) t.value = fmtField(st.stages[key.slice(3)]);
    }
  });

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled || !st.id) return;
    const act = btn.dataset.act;
    if (act === 'buffer') {
      st.buffer = Number(btn.dataset.val) || 0;
      els.inputs.buffer.value = String(mgR2(st.buffer));
      changed();
    } else if (act === 'fee') {
      st.fee = Number(btn.dataset.val) || 0;
      els.inputs.fee.value = String(mgR2(st.fee));
      changed();
    } else if (act === 'price') {
      const q = mgQuoteFor(st, Number(btn.dataset.margin) || 0);
      if (q <= 0) {
        mgToast('Сначала укажите часы и цель в час', 'warn');
        return;
      }
      st.quote = Math.ceil(q);
      els.inputs.quote.value = fmtField(st.quote);
      changed();
    }
  });

  /* ----- реакция на хранилище ----- */

  async function reloadActive() {
    try {
      const id = mgStorage.getActiveLeadId();
      const deal = id ? await Promise.resolve(mgStorage.getDeal(id)) : null;
      if (destroyed) return;
      loadDeal(deal || null);
    } catch (_) { /* noop */ }
  }

  unsubDeals = mgStorage.on('deals', async (detail) => {
    if (destroyed) return;
    const op = detail && detail.op;
    const id = detail && detail.id;
    refreshListSoon();
    if (op === 'delete' && id === st.id) {
      dirty = false;
      clearTimeout(saveTimer);
      reloadActive();
      return;
    }
    if (op === 'import' || op === 'reset') {
      dirty = false;
      clearTimeout(saveTimer);
      reloadActive();
      return;
    }
    if (op === 'update' && id && id === st.id) {
      if (dirty) return;
      try {
        const deal = await Promise.resolve(mgStorage.getDeal(id));
        if (destroyed || dirty || !deal || deal.id !== st.id) return;
        const same = mgSig(deal.margin || {}) === mgSig(buildMargin());
        if (same) {
          st.deal = deal;
          st.cur = deal.currency || st.cur;
          const c = deal.client || {};
          setOut('client', [c.name, c.company].filter(Boolean).join(' · '));
          updateOutputs();
        } else {
          loadDeal(deal);
        }
      } catch (_) { /* noop */ }
    }
  });

  /* ----- инициализация ----- */

  applyView();
  refreshList();

  Promise.resolve()
    .then(() => mgStorage.getSettings())
    .then((s) => {
      if (destroyed) return;
      cfg = mgCfg(s);
    })
    .catch(() => {});

  Promise.resolve()
    .then(() => ctx.getActiveLead())
    .then((deal) => {
      if (destroyed || st.id) return;
      if (deal) loadDeal(deal);
    })
    .catch(() => {});

  return {
    onLeadChange(id, deal) {
      if (destroyed) return;
      const next = () => {
        if (destroyed) return;
        if (deal) loadDeal(deal);
        else if (id) {
          Promise.resolve(mgStorage.getDeal(id))
            .then((d) => { if (!destroyed) loadDeal(d || null); })
            .catch(() => {});
        } else loadDeal(null);
      };
      flushSave().then(next, next);
    },
    destroy() {
      destroyed = true;
      try { if (typeof unsubDeals === 'function') unsubDeals(); } catch (_) { /* noop */ }
      clearTimeout(listTimer);
      clearTimeout(savedTimer);
      if (dirty && st.id) {
        const id = st.id;
        const margin = buildMargin();
        mgWriteDetail(id, st);
        try { Promise.resolve(mgStorage.updateDeal(id, { margin })).catch(() => {}); } catch (_) { /* noop */ }
      }
      clearTimeout(saveTimer);
      root.remove();
    }
  };
}

export function register(wm) {
  wm.registerWindow('margin', {
    title: 'Маржа',
    minW: 380,
    minH: 320,
    defaultW: 620,
    defaultH: 660,
    mount: mgMount
  });
}

export default register;
