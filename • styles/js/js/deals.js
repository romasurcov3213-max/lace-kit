/* lace kit — js/deals.js
 * by bleeding lace
 * Deals window: Kanban with Pointer Events drag & drop, sortable/searchable/filterable table,
 * shared activeLeadId, and 2–3 deal comparison based on the real net hourly rate.
 */

import storage from './storage.js';

const STAGES = ['inbox', 'scoping', 'proposal', 'negotiation', 'won', 'lost'];
const STAGE_LABELS = {
  inbox: 'заявки',
  scoping: 'разбор',
  proposal: 'оффер',
  negotiation: 'переговоры',
  won: 'выиграно',
  lost: 'проиграно'
};
const STAGE_COLORS = {
  inbox: '#8b95a7',
  scoping: '#d9a441',
  proposal: '#6366f1',
  negotiation: '#8b5cf6',
  won: '#34b27b',
  lost: '#e5534b'
};
const MAX_COMPARE = 3;
const COMPARE_STORE_KEY = 'lacekit:v2:dealsCompareIds';
const VIEW_STORE_KEY = 'lacekit:v2:dealsView';
const SORT_STORE_KEY = 'lacekit:v2:dealsSort';

const SORTS = {
  updated_desc: { label: 'недавно обновлённые', compare: (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) },
  updated_asc: { label: 'давно обновлённые', compare: (a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')) },
  created_desc: { label: 'новые сделки', compare: (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) },
  score_desc: { label: 'скоринг: высокий → низкий', compare: (a, b) => num(b.score?.total) - num(a.score?.total) },
  score_asc: { label: 'скоринг: низкий → высокий', compare: (a, b) => num(a.score?.total) - num(b.score?.total) },
  quote_desc: { label: 'бюджет: высокий → низкий', compare: (a, b) => num(b.budget?.max) - num(a.budget?.max) },
  quote_asc: { label: 'бюджет: низкий → высокий', compare: (a, b) => num(a.budget?.max) - num(b.budget?.max) },
  rate_desc: { label: 'ставка: высокая → низкая', compare: (a, b) => num(b.margin?.realRate) - num(a.margin?.realRate) },
  rate_asc: { label: 'ставка: низкая → высокая', compare: (a, b) => num(a.margin?.realRate) - num(b.margin?.realRate) },
  client_asc: { label: 'клиент: а → я', compare: (a, b) => clientName(a).localeCompare(clientName(b), 'ru') },
  stage_asc: { label: 'этап: от заявки до результата', compare: (a, b) => stageIndex(a.stage) - stageIndex(b.stage) }
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
));
const stageIndex = (s) => {
  const i = STAGES.indexOf(s);
  return i === -1 ? 999 : i;
};
const clientName = (d) => d?.client?.name || d?.client?.company || 'без имени';
const dealTitle = (d) => d?.title || 'без названия';

function readLs(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch (_) {
    return fallback;
  }
}

function writeLs(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch (_) { /* noop */ }
}

function readCompareIds() {
  try {
    const value = JSON.parse(localStorage.getItem(COMPARE_STORE_KEY) || '[]');
    return Array.isArray(value) ? value.filter((x) => typeof x === 'string').slice(0, MAX_COMPARE) : [];
  } catch (_) {
    return [];
  }
}

function writeCompareIds(ids) {
  writeLs(COMPARE_STORE_KEY, JSON.stringify(ids.slice(0, MAX_COMPARE)));
}

function money(value, currency = 'USD', compact = false) {
  const n = num(value);
  const code = String(currency || 'USD').toUpperCase();
  const symbols = { USD: '$', EUR: '€', GBP: '£', UAH: '₴', PLN: 'zł', CAD: 'C$', AUD: 'A$' };
  const symbol = symbols[code] || `${code} `;
  try {
    return new Intl.NumberFormat('ru-RU', {
      style: 'currency',
      currency: code,
      notation: compact ? 'compact' : 'standard',
      maximumFractionDigits: n < 100 ? 2 : 0
    }).format(n);
  } catch (_) {
    return `${symbol}${n.toLocaleString('ru-RU')}`;
  }
}

function rate(value, currency = 'USD') {
  const n = num(value);
  const code = String(currency || 'USD').toUpperCase();
  try {
    return new Intl.NumberFormat('ru-RU', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: 0
    }).format(n) + '/ч';
  } catch (_) {
    return `${n.toFixed(0)} ${code}/ч`;
  }
}

function pct(value) {
  return `${num(value).toFixed(num(value) === 0 ? 0 : 1)}%`;
}

function scoreClass(value) {
  const n = num(value);
  if (n >= 75) return 'lk-badge--ok';
  if (n >= 50) return 'lk-badge--warn';
  return 'lk-badge--bad';
}

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short' }).format(d);
}

function icon(name, size = 14) {
  const paths = {
    search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.3 3.3"/>',
    close: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
    kanban: '<rect x="2" y="3" width="3.5" height="10" rx="1"/><rect x="6.25" y="3" width="3.5" height="6.5" rx="1"/><rect x="10.5" y="3" width="3.5" height="8" rx="1"/>',
    table: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 6.5h12M6 6.5V13M10 6.5V13"/>',
    filter: '<path d="M2.5 3h11l-4.3 5v4.7l-2.4 1.3V8L2.5 3z"/>',
    compare: '<rect x="2" y="3" width="5" height="10" rx="1"/><rect x="9" y="3" width="5" height="10" rx="1"/><path d="M8 2v12"/>',
    more: '<circle cx="3" cy="8" r=".8" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r=".8" fill="currentColor" stroke="none"/><circle cx="13" cy="8" r=".8" fill="currentColor" stroke="none"/>'
  };
  return `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
}

function createElement(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

function deriveNetRate(deal) {
  const margin = deal?.margin || {};
  const quote = num(margin.quote);
  const hours = num(margin.estimatedHours);
  const target = num(margin.hourlyTarget);
  const overhead = num(margin.overheadPct);
  const fees = num(margin.feesPct);
  const buffer = num(margin.bufferPct);
  const effectiveHours = hours * (1 + buffer / 100);
  const net = quote * (1 - (overhead + fees) / 100);
  const realRate = effectiveHours > 0 ? net / effectiveHours : num(margin.realRate);
  const marginPct = net > 0 && effectiveHours > 0 ? ((net - target * effectiveHours) / net) * 100 : num(margin.marginPct);
  return {
    quote,
    hours,
    effectiveHours,
    net,
    realRate,
    marginPct,
    target
  };
}

export function registerDealsWindow(wm, shell = {}) {
  wm.registerWindow('deals', {
    title: 'Сделки',
    icon: icon('kanban'),
    minW: 360,
    minH: 250,
    defaultW: 680,
    defaultH: 500,
    flush: true,
    mount(root, ctx) {
      const toast = typeof shell.toast === 'function'
        ? shell.toast
        : (message, options) => console.info('[lace kit]', message, options);

      let deals = [];
      let view = readLs(VIEW_STORE_KEY, 'kanban');
      if (view !== 'kanban' && view !== 'table') view = 'kanban';
      let sortKey = readLs(SORT_STORE_KEY, 'updated_desc');
      if (!SORTS[sortKey]) sortKey = 'updated_desc';
      let search = '';
      let nicheFilter = '';
      let stageFilter = '';
      let includeArchived = false;
      let compareIds = readCompareIds();
      let compareModal = null;
      let drag = null;
      let destroyed = false;
      let requestSeq = 0;

      const viewLabel = () => (view === 'kanban' ? 'Kanban' : 'Таблица');

      const rootEl = createElement('div', { class: 'lk-deals' });
      const toolbar = createElement('div', { class: 'lk-deals__toolbar' });
      const searchWrap = createElement('div', { class: 'lk-deals__search' });
      const searchInput = createElement('input', {
        class: 'lk-input',
        type: 'search',
        placeholder: 'Поиск: сделка, клиент, тег…',
        autocomplete: 'off',
        'aria-label': 'Поиск сделок'
      });
      const searchClear = createElement('button', {
        class: 'lk-deals__search-clear',
        type: 'button',
        'aria-label': 'Очистить поиск',
        title: 'Очистить поиск',
        html: icon('close', 11),
        hidden: true
      });
      searchWrap.append(
        createElement('span', { html: icon('search', 13), 'aria-hidden': 'true' }),
        searchInput,
        searchClear
      );

      const toolbarSeparator = createElement('span', { class: 'lk-deals__toolbar-separator' });
      const viewSwitch = createElement('div', { class: 'lk-deals__view', role: 'group', 'aria-label': 'Вид сделок' });
      const kanbanButton = createElement('button', {
        class: 'lk-deals__view-btn',
        type: 'button',
        'data-view': 'kanban',
        'aria-pressed': view === 'kanban' ? 'true' : 'false',
        title: 'Kanban',
        html: `${icon('kanban', 12)}<span>Kanban</span>`
      });
      const tableButton = createElement('button', {
        class: 'lk-deals__view-btn',
        type: 'button',
        'data-view': 'table',
        'aria-pressed': view === 'table' ? 'true' : 'false',
        title: 'Таблица',
        html: `${icon('table', 12)}<span>Таблица</span>`
      });
      viewSwitch.append(kanbanButton, tableButton);

      const filterButton = createElement('button', {
        class: 'lk-btn lk-btn--sm',
        type: 'button',
        'data-act': 'toggle-filters',
        'aria-expanded': 'false',
        title: 'Фильтры и сортировка',
        html: `${icon('filter', 12)}<span>фильтры</span>`
      });
      const compareButton = createElement('button', {
        class: 'lk-btn lk-btn--sm',
        type: 'button',
        'data-act': 'compare',
        title: 'Сравнить 2–3 сделки',
        html: `${icon('compare', 12)}<span>сравнить</span>`
      });

      toolbar.append(searchWrap, toolbarSeparator, viewSwitch, filterButton, compareButton);

      const filters = createElement('div', { class: 'lk-deals__filters', hidden: true });
      const nicheSelect = createElement('select', { class: 'lk-input lk-deals__filter', 'aria-label': 'Фильтр по нише' });
      const stageSelect = createElement('select', { class: 'lk-input lk-deals__filter', 'aria-label': 'Фильтр по этапу' });
      const sortSelect = createElement('select', { class: 'lk-input lk-deals__filter lk-deals__filter--sort', 'aria-label': 'Сортировка' });
      const archivedLabel = createElement('label', { class: 'lk-row', style: 'gap:5px;flex:none;font-size:11px;color:var(--lk-text-dim);cursor:pointer;' });
      const archivedInput = createElement('input', { type: 'checkbox' });
      archivedLabel.append(archivedInput, document.createTextNode('архив'));
      const resetFilters = createElement('button', {
        class: 'lk-btn lk-btn--sm lk-deals__filter-reset',
        type: 'button',
        text: 'сбросить'
      });
      filters.append(nicheSelect, stageSelect, sortSelect, archivedLabel, resetFilters);

      const content = createElement('div', { class: 'lk-deals__content' });
      const kanbanPane = createElement('div', { class: 'lk-deals__view-pane lk-kanban' });
      const tablePane = createElement('div', { class: 'lk-deals__view-pane', hidden: view !== 'table' });
      content.append(kanbanPane, tablePane);
      rootEl.append(toolbar, filters, content);
      root.append(rootEl);

      function setView(next) {
        view = next === 'table' ? 'table' : 'kanban';
        writeLs(VIEW_STORE_KEY, view);
        kanbanButton.setAttribute('aria-pressed', view === 'kanban' ? 'true' : 'false');
        tableButton.setAttribute('aria-pressed', view === 'table' ? 'true' : 'false');
        kanbanPane.hidden = view !== 'kanban';
        tablePane.hidden = view !== 'table';
        render();
      }

      function allNiches() {
        const values = new Set();
        for (const d of deals) {
          for (const tag of d.tags || []) values.add(String(tag));
          const niche = d.source?.platform;
          if (niche) values.add(String(niche));
        }
        return Array.from(values).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ru'));
      }

      function refreshFilterOptions() {
        const nicheValue = nicheFilter;
        const stageValue = stageFilter;
        nicheSelect.textContent = '';
        nicheSelect.append(createElement('option', { value: '', text: 'все ниши' }));
        for (const niche of allNiches()) nicheSelect.append(createElement('option', { value: niche, text: niche }));
        nicheSelect.value = allNiches().includes(nicheValue) ? nicheValue : '';
        nicheFilter = nicheSelect.value;

        stageSelect.textContent = '';
        stageSelect.append(createElement('option', { value: '', text: 'все этапы' }));
        for (const stage of STAGES) stageSelect.append(createElement('option', { value: stage, text: STAGE_LABELS[stage] }));
        stageSelect.value = stageValue;
        stageFilter = stageSelect.value;

        sortSelect.textContent = '';
        for (const [key, config] of Object.entries(SORTS)) {
          sortSelect.append(createElement('option', { value: key, text: config.label }));
        }
        sortSelect.value = sortKey;
      }

      function filteredDeals() {
        const q = search.trim().toLowerCase();
        let rows = deals.filter((d) => includeArchived || !d.archived);
        if (stageFilter) rows = rows.filter((d) => d.stage === stageFilter);
        if (nicheFilter) {
          rows = rows.filter((d) =>
            (d.tags || []).some((tag) => String(tag).toLowerCase() === nicheFilter.toLowerCase()) ||
            String(d.source?.platform || '').toLowerCase() === nicheFilter.toLowerCase()
          );
        }
        if (q) {
          rows = rows.filter((d) => {
            const haystack = [
              d.title,
              d.client?.name,
              d.client?.company,
              d.client?.email,
              d.source?.platform,
              d.stage,
              ...(d.tags || [])
            ].join(' ').toLowerCase();
            return haystack.includes(q);
          });
        }
        const sort = SORTS[sortKey] || SORTS.updated_desc;
        return rows.slice().sort(sort.compare);
      }

      function setActive(deal, { focusWindow = false } = {}) {
        if (!deal?.id) return;
        storage.setActiveLeadId(deal.id).catch((err) => {
          console.error('[lace kit] cannot set activeLeadId', err);
          toast('Не удалось выбрать сделку', { type: 'error' });
        });
        if (focusWindow) ctx.focus();
      }

      function toggleCompare(dealId) {
        const id = String(dealId);
        if (compareIds.includes(id)) {
          compareIds = compareIds.filter((x) => x !== id);
        } else {
          if (compareIds.length >= MAX_COMPARE) {
            toast('Можно сравнивать не больше 3 сделок', { type: 'warn' });
            return;
          }
          compareIds.push(id);
        }
        writeCompareIds(compareIds);
        render();
        if (compareModal) renderCompare();
      }

      function compareButtonState() {
        const count = compareIds.length;
        compareButton.disabled = count < 2;
        compareButton.title = count < 2
          ? 'Отметьте 2–3 сделки для сравнения'
          : `Сравнить ${count} сделки`;
        compareButton.classList.toggle('is-active', count >= 2);
        compareButton.setAttribute('aria-pressed', count >= 2 ? 'true' : 'false');
        const text = compareButton.querySelector('span');
        if (text) text.textContent = count ? `сравнить ${count}` : 'сравнить';
      }

      function renderCard(deal) {
        const active = storage.getActiveLeadId() === deal.id;
        const selected = compareIds.includes(deal.id);
        const rateInfo = deriveNetRate(deal);
        const card = createElement('article', {
          class: `lk-deal-card${active ? ' is-active' : ''}${selected ? ' is-selected' : ''}`,
          'data-deal-id': deal.id,
          tabindex: '0',
          role: 'button',
          'aria-pressed': active ? 'true' : 'false',
          title: 'Выбрать сделку; перетащите между этапами'
        });

        const top = createElement('div', { class: 'lk-deal-card__top' });
        const title = createElement('div', { class: 'lk-deal-card__title', text: dealTitle(deal) });
        const compare = createElement('button', {
          class: 'lk-deal-card__compare',
          type: 'button',
          'data-act': 'compare',
          'aria-pressed': selected ? 'true' : 'false',
          'aria-label': `${selected ? 'Убрать из' : 'Добавить в'} сравнение: ${dealTitle(deal)}`,
          title: 'Добавить к сравнению',
          html: icon('compare', 12)
        });
        top.append(title, compare);

        const client = createElement('div', { class: 'lk-deal-card__client lk-client', text: clientName(deal) });
        const metrics = createElement('div', { class: 'lk-deal-card__metrics' });
        metrics.append(
          createElement('div', { class: 'lk-deal-card__metric' },
            createElement('span', { class: 'lk-deal-card__metric-label', text: 'бюджет' }),
            createElement('span', { class: 'lk-deal-card__metric-value lk-money', text: money(deal.budget?.max, deal.currency, true) })
          ),
          createElement('div', { class: 'lk-deal-card__metric' },
            createElement('span', { class: 'lk-deal-card__metric-label', text: 'чистая ставка' }),
            createElement('span', { class: 'lk-deal-card__metric-value lk-money', text: rate(rateInfo.realRate, deal.currency) })
          ),
          createElement('div', { class: 'lk-deal-card__metric' },
            createElement('span', { class: 'lk-deal-card__metric-label', text: 'маржа' }),
            createElement('span', { class: `lk-deal-card__metric-value ${rateInfo.marginPct < 0 ? 'lk-neg' : 'lk-pos'}`, text: pct(rateInfo.marginPct) })
          )
        );

        const footer = createElement('div', { class: 'lk-deal-card__footer' });
        const tags = createElement('div', { class: 'lk-deal-card__tags' });
        const visibleTags = (deal.tags || []).slice(0, 2);
        for (const tag of visibleTags) tags.append(createElement('span', { class: 'lk-deal-card__tag', text: tag }));
        if (!visibleTags.length) tags.append(createElement('span', { class: 'lk-deal-card__tag', text: deal.source?.platform || 'direct' }));
        const score = createElement('span', {
          class: `lk-deal-card__score lk-badge ${scoreClass(deal.score?.total)}`,
          text: `score ${num(deal.score?.total)}`
        });
        footer.append(tags, score);
        card.append(top, client, metrics, footer);

        card.addEventListener('click', (event) => {
          if (event.target.closest('[data-act="compare"]')) return;
          setActive(deal);
        });
        card.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setActive(deal);
          }
        });
        compare.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          toggleCompare(deal.id);
        });

        card.addEventListener('pointerdown', (event) => {
          if (event.button !== 0) return;
          if (event.target.closest('[data-act="compare"], button, input, select, a')) return;
          beginCardDrag(event, card, deal);
        });

        return card;
      }

      function renderKanban(rows) {
        kanbanPane.textContent = '';
        for (const stage of STAGES) {
          const stageDeals = rows.filter((d) => d.stage === stage);
          const column = createElement('section', {
            class: 'lk-kanban__column',
            'data-stage': stage,
            style: `--lk-column-color:${STAGE_COLORS[stage]}`
          });
          const header = createElement('header', { class: 'lk-kanban__column-header' });
          header.append(
            createElement('span', { class: 'lk-kanban__column-title', text: STAGE_LABELS[stage] }),
            createElement('span', { class: 'lk-kanban__column-count lk-num', text: String(stageDeals.length) })
          );
          const cards = createElement('div', { class: 'lk-kanban__cards', 'data-stage': stage });
          if (!stageDeals.length) cards.append(createElement('div', { class: 'lk-kanban__empty', text: 'перетащите сделку сюда' }));
          else for (const deal of stageDeals) cards.append(renderCard(deal));
          column.append(header, cards);
          kanbanPane.append(column);
        }
      }

      function sortIndicator(key) {
        if (sortKey !== key) return '';
        return sortKey.endsWith('_asc') ? '↑' : '↓';
      }

      function renderTable(rows) {
        tablePane.textContent = '';
        const wrap = createElement('div', { class: 'lk-deals__table-wrap' });
        const table = createElement('table', { class: 'lk-table lk-deals__table' });
        const thead = createElement('thead');
        const headRow = createElement('tr');
        const columns = [
          { key: 'compare', label: '' },
          { key: 'title', label: 'Сделка' },
          { key: 'stage', label: 'Этап' },
          { key: 'client', label: 'Клиент' },
          { key: 'quote', label: 'Бюджет', num: true },
          { key: 'score', label: 'Score', num: true },
          { key: 'rate', label: 'Чистая ставка', num: true },
          { key: 'margin', label: 'Маржа', num: true },
          { key: 'updated', label: 'Обновлено', num: true },
          { key: 'actions', label: '' }
        ];
        for (const col of columns) {
          const th = createElement('th', {
            class: col.num ? 'is-num' : '',
            'data-sort-key': col.key,
            scope: 'col'
          });
          if (col.key === 'compare' || col.key === 'actions') th.removeAttribute('data-sort-key');
          else th.append(createElement('span', { class: 'lk-deals__sort' }, document.createTextNode(col.label), createElement('span', { class: 'lk-deals__sort-arrow', text: sortIndicator(col.key) })));
          headRow.append(th);
        }
        thead.append(headRow);
        const tbody = createElement('tbody');
        if (!rows.length) {
          const tr = createElement('tr');
          tr.append(createElement('td', { colspan: String(columns.length), class: 'lk-empty', text: 'Сделки не найдены' }));
          tbody.append(tr);
        } else {
          for (const deal of rows) {
            const active = storage.getActiveLeadId() === deal.id;
            const selected = compareIds.includes(deal.id);
            const rateInfo = deriveNetRate(deal);
            const tr = createElement('tr', {
              class: active ? 'is-active' : '',
              'aria-selected': active ? 'true' : 'false',
              'data-deal-id': deal.id
            });

            const compareCell = createElement('td');
            compareCell.append(createElement('button', {
              class: 'lk-deals__table-action',
              type: 'button',
              'data-act': 'compare',
              'aria-pressed': selected ? 'true' : 'false',
              title: selected ? 'Убрать из сравнения' : 'Добавить к сравнению',
              'aria-label': `${selected ? 'Убрать из' : 'Добавить в'} сравнение: ${dealTitle(deal)}`,
              html: icon('compare', 12)
            }));

            const titleCell = createElement('td', { 'data-sort-key': 'title' });
            titleCell.append(createElement('div', { class: 'lk-deals__cell-title' },
              createElement('strong', { text: dealTitle(deal) }),
              createElement('small', { text: `${deal.source?.platform || 'direct'} · ${deal.source?.entryType || 'cold'}` })
            ));

            const stageCell = createElement('td', { 'data-sort-key': 'stage' }, createElement('span', {
              class: 'lk-badge',
              style: `color:${STAGE_COLORS[deal.stage] || 'var(--lk-text-dim)'};border-color:${STAGE_COLORS[deal.stage] || 'var(--lk-border)'}`,
              text: STAGE_LABELS[deal.stage] || deal.stage
            }));

            const clientCell = createElement('td', { 'data-sort-key': 'client' });
            clientCell.append(createElement('span', { class: 'lk-deals__table-client lk-client', text: clientName(deal) }));

            const quoteCell = createElement('td', { class: 'is-num lk-money', 'data-sort-key': 'quote', text: money(deal.budget?.max, deal.currency) });
            const scoreCell = createElement('td', { class: 'is-num', 'data-sort-key': 'score' });
            scoreCell.append(createElement('span', { class: `lk-badge ${scoreClass(deal.score?.total)}`, text: String(num(deal.score?.total)) }));
            const rateCell = createElement('td', { class: 'is-num lk-money', 'data-sort-key': 'rate', text: rate(rateInfo.realRate, deal.currency) });
            const marginCell = createElement('td', {
              class: `is-num ${rateInfo.marginPct < 0 ? 'lk-neg' : 'lk-pos'}`,
              'data-sort-key': 'margin',
              text: pct(rateInfo.marginPct)
            });
            const updatedCell = createElement('td', { class: 'is-num', 'data-sort-key': 'updated', text: formatDate(deal.updatedAt) });

            const actionsCell = createElement('td');
            const actions = createElement('div', { class: 'lk-deals__table-actions' });
            actions.append(
              createElement('button', {
                class: 'lk-deals__table-action',
                type: 'button',
                'data-act': 'open',
                title: 'Открыть сделку',
                'aria-label': `Открыть: ${dealTitle(deal)}`,
                html: icon('table', 12)
              }),
              createElement('button', {
                class: 'lk-deals__table-action',
                type: 'button',
                'data-act': 'more',
                title: 'Действия',
                'aria-label': `Действия: ${dealTitle(deal)}`,
                html: icon('more', 12)
              })
            );
            actionsCell.append(actions);

            tr.append(compareCell, titleCell, stageCell, clientCell, quoteCell, scoreCell, rateCell, marginCell, updatedCell, actionsCell);
            tbody.append(tr);
          }
        }
        table.append(thead, tbody);
        wrap.append(table);
        tablePane.append(wrap);
      }

      function render() {
        if (destroyed) return;
        refreshFilterOptions();
        const rows = filteredDeals();
        renderKanban(rows);
        renderTable(rows);
        compareButtonState();
        if (compareModal) renderCompare();
      }

      /* ---------- Kanban drag & drop via Pointer Events ---------- */
      function beginCardDrag(event, card, deal) {
        if (view !== 'kanban' || destroyed) return;
        const startX = event.clientX;
        const startY = event.clientY;
        let started = false;
        let ghost = null;
        let pointerId = event.pointerId;
        const originalParent = card.parentElement;
        const originalNext = card.nextElementSibling;

        const onMove = (moveEvent) => {
          if (moveEvent.pointerId !== pointerId) return;
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          if (!started) {
            if (Math.hypot(dx, dy) < 5) return;
            started = true;
            drag = { dealId: deal.id, fromStage: deal.stage, toStage: deal.stage };
            card.classList.add('is-dragging');
            card.setPointerCapture(pointerId);
            ghost = card.cloneNode(true);
            ghost.classList.add('is-dragging');
            ghost.style.position = 'fixed';
            ghost.style.zIndex = '9999';
            ghost.style.width = `${card.getBoundingClientRect().width}px`;
            ghost.style.pointerEvents = 'none';
            ghost.style.opacity = '0.92';
            document.body.appendChild(ghost);
          }

          ghost.style.left = `${moveEvent.clientX + 12}px`;
          ghost.style.top = `${moveEvent.clientY + 12}px`;

          const target = columnAtPoint(moveEvent.clientX, moveEvent.clientY);
          for (const column of kanbanPane.querySelectorAll('.lk-kanban__column')) {
            column.classList.toggle('is-over', column === target);
          }
          drag.toStage = target?.dataset.stage || drag.toStage;
        };

        const onUp = (upEvent) => {
          if (upEvent.pointerId !== pointerId) return;
          cleanup();
          if (!started) {
            setActive(deal);
            return;
          }
          const target = columnAtPoint(upEvent.clientX, upEvent.clientY);
          const toStage = target?.dataset.stage;
          if (!toStage || toStage === deal.stage) {
            render();
            return;
          }
          moveDealToStage(deal, toStage);
        };

        const onCancel = () => {
          cleanup();
          render();
        };

        const cleanup = () => {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          document.removeEventListener('pointercancel', onCancel);
          for (const column of kanbanPane.querySelectorAll('.lk-kanban__column')) column.classList.remove('is-over');
          card.classList.remove('is-dragging');
          if (ghost) ghost.remove();
          try { card.releasePointerCapture(pointerId); } catch (_) { /* noop */ }
          drag = null;
        };

        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onCancel);
      }

      function columnAtPoint(x, y) {
        const elements = document.elementsFromPoint(x, y);
        return elements.find((el) => el.closest && el.closest('.lk-kanban__column'))?.closest('.lk-kanban__column') || null;
      }

      async function moveDealToStage(deal, stage) {
        if (!STAGES.includes(stage) || deal.stage === stage) return;
        const previous = deal.stage;
        deal.stage = stage;
        render();
        try {
          await storage.moveDeal(deal.id, stage);
          toast(`Сделка перемещена: ${STAGE_LABELS[stage]}`, { type: 'ok', timeout: 1800 });
        } catch (err) {
          console.error('[lace kit] moveDeal failed', err);
          deal.stage = previous;
          render();
          toast('Не удалось переместить сделку', { type: 'error' });
        }
      }

      /* ---------- Deal Compare ---------- */
      function openCompare() {
        const selected = deals.filter((d) => compareIds.includes(d.id));
        if (selected.length < 2) {
          toast('Отметьте минимум 2 сделки', { type: 'warn' });
          return;
        }
        if (compareModal) return;
        compareModal = createElement('div', { class: 'lk-compare-backdrop' });
        compareModal.addEventListener('mousedown', (event) => {
          if (event.target === compareModal) closeCompare();
        });
        document.body.appendChild(compareModal);
        renderCompare();
        const closeButton = compareModal.querySelector('[data-act="close-compare"]');
        closeButton?.focus();
      }

      function closeCompare() {
        if (!compareModal) return;
        compareModal.remove();
        compareModal = null;
      }

      function renderCompare() {
        if (!compareModal) return;
        const selected = deals.filter((d) => compareIds.includes(d.id)).slice(0, MAX_COMPARE);
        compareModal.textContent = '';
        if (selected.length < 2) {
          compareModal.append(createElement('div', { class: 'lk-compare' },
            createElement('div', { class: 'lk-compare__header' },
              createElement('div', { class: 'lk-compare__heading' },
                createElement('strong', { text: 'Deal Compare' }),
                createElement('small', { text: 'Нужно отметить минимум 2 сделки' })
              )
            ),
            createElement('div', { class: 'lk-compare__body' }, createElement('div', { class: 'lk-compare-empty lk-empty', text: 'Выберите сделки в списке.' })),
            createElement('div', { class: 'lk-compare__footer' },
              createElement('span', { class: 'lk-compare__note', text: 'Сравнение хранится локально.' }),
              createElement('button', { class: 'lk-btn', type: 'button', text: 'закрыть', onclick: closeCompare })
            )
          ));
          return;
        }

        const metrics = selected.map((deal) => ({ deal, info: deriveNetRate(deal) }));
        const rates = metrics.map((m) => m.info.realRate);
        const bestRate = Math.max(...rates);
        const worstRate = Math.min(...rates);
        const margins = metrics.map((m) => m.info.marginPct);
        const bestMargin = Math.max(...margins);
        const worstMargin = Math.min(...margins);
        const scores = metrics.map((m) => num(m.deal.score?.total));
        const bestScore = Math.max(...scores);
        const worstScore = Math.min(...scores);
        const budgetValues = metrics.map((m) => num(m.deal.budget?.max));
        const bestBudget = Math.max(...budgetValues);
        const worstBudget = Math.min(...budgetValues);

        const dialog = createElement('div', { class: 'lk-compare', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Сравнение сделок' });
        const header = createElement('header', { class: 'lk-compare__header' });
        header.append(
          createElement('div', { class: 'lk-compare__heading' },
            createElement('strong', { text: 'Deal Compare' }),
            createElement('small', { text: 'Реальная чистая ставка в час: quote − overhead − fees, делённая на часы с буфером.' })
          ),
          createElement('button', { class: 'lk-btn lk-btn--ghost lk-icon-btn', type: 'button', 'data-act': 'close-compare', 'aria-label': 'Закрыть сравнение', html: icon('close', 13) })
        );

        const body = createElement('div', { class: 'lk-compare__body' });
        const grid = createElement('div', { class: 'lk-compare__grid', style: `--lk-compare-columns:${selected.length}` });

        grid.append(createElement('div', { class: 'lk-compare__cell lk-compare__cell--head', text: 'Показатель' }));
        for (const { deal } of metrics) {
          const head = createElement('div', { class: 'lk-compare__cell lk-compare__cell--head' });
          const block = createElement('div', { class: 'lk-compare__deal' });
          block.append(
            createElement('strong', { text: dealTitle(deal) }),
            createElement('small', { class: 'lk-client', text: clientName(deal) }),
            createElement('span', { class: 'lk-compare__badge', text: STAGE_LABELS[deal.stage] || deal.stage })
          );
          const remove = createElement('button', {
            class: 'lk-compare__remove',
            type: 'button',
            'data-remove-compare': deal.id,
            title: 'Убрать из сравнения',
            'aria-label': `Убрать из сравнения: ${dealTitle(deal)}`,
            html: icon('close', 10)
          });
          block.append(remove);
          head.append(block);
          grid.append(head);
        }

        const addRow = (label, renderValue, classForValue = () => '') => {
          grid.append(createElement('div', { class: 'lk-compare__cell', text: label }));
          metrics.forEach(({ deal, info }) => {
            const value = renderValue(deal, info);
            const cls = classForValue(deal, info);
            grid.append(createElement('div', { class: `lk-compare__cell lk-compare__cell--value${cls ? ` ${cls}` : ''}` }, value));
          });
        };

        addRow('Этап', (deal) => STAGE_LABELS[deal.stage] || deal.stage);
        addRow('Бюджет', (deal) => money(deal.budget?.max, deal.currency), (deal) => {
          const v = num(deal.budget?.max);
          return v === bestBudget ? 'lk-compare__cell--best' : v === worstBudget ? 'lk-compare__cell--worst' : '';
        });
        addRow('Часы / буфер', (deal, info) => `${info.hours.toLocaleString('ru-RU')} ч + ${num(deal.margin?.bufferPct)}%`);
        addRow('Чистая выручка', (deal, info) => money(info.net, deal.currency));
        addRow('Реальная ставка', (deal, info) => rate(info.realRate, deal.currency), (deal, info) => {
          if (info.realRate === bestRate) return 'lk-compare__cell--best';
          if (info.realRate === worstRate) return 'lk-compare__cell--worst';
          return '';
        });
        addRow('Целевая ставка', (deal, info) => rate(info.target, deal.currency));
        addRow('Маржа', (deal, info) => pct(info.marginPct), (deal, info) => {
          if (info.marginPct === bestMargin) return 'lk-compare__cell--best';
          if (info.marginPct === worstMargin) return 'lk-compare__cell--worst';
          return '';
        });
        addRow('Скоринг', (deal) => String(num(deal.score?.total)), (deal) => {
          const v = num(deal.score?.total);
          return v === bestScore ? 'lk-compare__cell--best' : v === worstScore ? 'lk-compare__cell--worst' : '';
        });
        addRow('Дедлайн', (deal) => deal.brief?.deadline || '—');
        addRow('Источник', (deal) => `${deal.source?.platform || 'direct'} / ${deal.source?.entryType || 'cold'}`);
        addRow('Язык', (deal) => String(deal.language || 'en').toUpperCase());
        addRow('Теги', (deal) => (deal.tags || []).join(', ') || '—');
        addRow('Клиент', (deal) => clientName(deal));
        addRow('Контакт', (deal) => deal.client?.email || '—');
        addRow('Пробелы', (deal) => String((deal.gaps || []).filter((g) => !g.resolved).length));
        addRow('Решения', (deal) => String((deal.decisions || []).length));
        addRow('Обновлено', (deal) => formatDate(deal.updatedAt));

        body.append(grid);
        const footer = createElement('footer', { class: 'lk-compare__footer' });
        footer.append(
          createElement('span', { class: 'lk-compare__note', text: 'Зелёным — лучшее значение, красным — худшее. При равенстве значения не выделяются.' }),
          createElement('button', { class: 'lk-btn', type: 'button', text: 'закрыть', onclick: closeCompare })
        );
        dialog.append(header, body, footer);
        compareModal.append(dialog);
      }

      /* ---------- event bindings ---------- */
      const onSearchInput = () => {
        search = searchInput.value;
        searchClear.hidden = !search;
        render();
      };
      const onSearchClear = () => {
        search = '';
        searchInput.value = '';
        searchClear.hidden = true;
        render();
        searchInput.focus();
      };
      const onViewClick = (event) => {
        const button = event.target.closest('[data-view]');
        if (!button) return;
        setView(button.dataset.view);
      };
      const onToolbarClick = (event) => {
        const act = event.target.closest('[data-act]');
        if (!act) return;
        if (act.dataset.act === 'toggle-filters') {
          filters.hidden = !filters.hidden;
          act.setAttribute('aria-expanded', filters.hidden ? 'false' : 'true');
          act.classList.toggle('is-active', !filters.hidden);
          return;
        }
        if (act.dataset.act === 'compare') openCompare();
      };
      const onFilterChange = () => {
        nicheFilter = nicheSelect.value;
        stageFilter = stageSelect.value;
        sortKey = SORTS[sortSelect.value] ? sortSelect.value : 'updated_desc';
        writeLs(SORT_STORE_KEY, sortKey);
        render();
      };
      const onResetFilters = () => {
        nicheFilter = '';
        stageFilter = '';
        search = '';
        searchInput.value = '';
        searchClear.hidden = true;
        sortKey = 'updated_desc';
        includeArchived = false;
        archivedInput.checked = false;
        writeLs(SORT_STORE_KEY, sortKey);
        filters.hidden = true;
        filterButton.setAttribute('aria-expanded', 'false');
        filterButton.classList.remove('is-active');
        render();
      };
      const onTableClick = (event) => {
        const row = event.target.closest('tr[data-deal-id]');
        if (!row) return;
        const deal = deals.find((d) => d.id === row.dataset.dealId);
        if (!deal) return;
        const act = event.target.closest('[data-act]');
        if (act?.dataset.act === 'compare') {
          event.stopPropagation();
          toggleCompare(deal.id);
          return;
        }
        if (act?.dataset.act === 'open') {
          event.stopPropagation();
          setActive(deal, { focusWindow: true });
          return;
        }
        if (act?.dataset.act === 'more') {
          event.stopPropagation();
          setActive(deal);
          showDealMenu(deal, act);
          return;
        }
        setActive(deal);
      };
      const onTableSort = (event) => {
        const th = event.target.closest('th[data-sort-key]');
        if (!th) return;
        const key = th.dataset.sortKey;
        if (!SORTS[key]) return;
        sortKey = key;
        writeLs(SORT_STORE_KEY, sortKey);
        render();
      };
      const onCompareModalClick = (event) => {
        const remove = event.target.closest('[data-remove-compare]');
        if (remove) {
          toggleCompare(remove.dataset.removeCompare);
          return;
        }
        if (event.target.closest('[data-act="close-compare"]')) closeCompare();
      };
      const onCompareKeydown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeCompare();
        }
      };
      const onArchivedChange = () => {
        includeArchived = archivedInput.checked;
        render();
      };

      function showDealMenu(deal, anchor) {
        document.querySelector('.lk-deal-menu')?.remove();
        const menu = createElement('div', { class: 'lk-deal-menu lk-palette', style: 'position:fixed;z-index:9200;width:220px;padding:5px;box-shadow:0 8px 24px rgba(0,0,0,.3);' });
        const add = (label, run) => {
          const button = createElement('button', { class: 'lk-palette-item', type: 'button' }, createElement('span', { class: 'lk-palette-item__label', text: label }));
          button.addEventListener('click', () => { menu.remove(); run(); });
          menu.append(button);
        };
        add('открыть разбор', () => { setActive(deal); wm.openWindow('inbox'); });
        add('дублировать', async () => {
          try {
            const copy = await storage.duplicateDeal(deal.id);
            toast('Сделка продублирована', { type: 'ok' });
            setActive(copy);
          } catch (err) {
            toast(err.message || 'Не удалось дублировать', { type: 'error' });
          }
        });
        add(deal.archived ? 'вернуть из архива' : 'в архив', async () => {
          try {
            await storage.archiveDeal(deal.id, !deal.archived);
            toast(deal.archived ? 'Сделка возвращена' : 'Сделка отправлена в архив', { type: 'ok' });
          } catch (err) {
            toast(err.message || 'Не удалось изменить архив', { type: 'error' });
          }
        });
        add('закрыть сделку', async () => {
          await storage.moveDeal(deal.id, 'lost');
          toast('Сделка помечена как проигранная', { type: 'info' });
        });
        document.body.appendChild(menu);
        const rect = anchor.getBoundingClientRect();
        const left = Math.min(window.innerWidth - 230, Math.max(8, rect.right - 220));
        const top = Math.min(window.innerHeight - 190, Math.max(8, rect.bottom + 4));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        const close = (event) => {
          if (menu.contains(event.target)) return;
          menu.remove();
          document.removeEventListener('pointerdown', close, true);
          document.removeEventListener('keydown', onKey, true);
        };
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            menu.remove();
            document.removeEventListener('pointerdown', close, true);
            document.removeEventListener('keydown', onKey, true);
          }
        };
        setTimeout(() => {
          document.addEventListener('pointerdown', close, true);
          document.addEventListener('keydown', onKey, true);
        }, 0);
      }

      searchInput.addEventListener('input', onSearchInput);
      searchClear.addEventListener('click', onSearchClear);
      viewSwitch.addEventListener('click', onViewClick);
      toolbar.addEventListener('click', onToolbarClick);
      nicheSelect.addEventListener('change', onFilterChange);
      stageSelect.addEventListener('change', onFilterChange);
      sortSelect.addEventListener('change', onFilterChange);
      resetFilters.addEventListener('click', onResetFilters);
      archivedInput.addEventListener('change', onArchivedChange);
      tablePane.addEventListener('click', onTableClick);
      tablePane.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        const row = event.target.closest('tr[data-deal-id]');
        if (!row) return;
        const deal = deals.find((d) => d.id === row.dataset.dealId);
        if (deal) setActive(deal);
      });
      tablePane.addEventListener('dblclick', onTableSort);
      tablePane.addEventListener('click', (event) => {
        const th = event.target.closest('th[data-sort-key]');
        if (!th) return;
        const key = th.dataset.sortKey;
        if (!SORTS[key]) return;
        sortKey = key;
        writeLs(SORT_STORE_KEY, sortKey);
        render();
      });
      document.addEventListener('keydown', onCompareKeydown, true);

      async function load() {
        const seq = ++requestSeq;
        const rows = await storage.listDeals({ includeArchived: true });
        if (destroyed || seq !== requestSeq) return;
        deals = rows;
        const existing = new Set(deals.map((d) => d.id));
        const nextCompare = compareIds.filter((id) => existing.has(id)).slice(0, MAX_COMPARE);
        if (nextCompare.length !== compareIds.length) {
          compareIds = nextCompare;
          writeCompareIds(compareIds);
        }
        render();
      }

      const offDeals = storage.on('deals', load);
      const offLead = storage.on('activeLead', render);
      const offImport = storage.on('packs', load);

      setView(view);
      load().catch((err) => {
        console.error('[lace kit] load deals failed', err);
        toast('Не удалось загрузить сделки', { type: 'error' });
      });

      return {
        destroy() {
          destroyed = true;
          requestSeq += 1;
          offDeals();
          offLead();
          offImport();
          document.removeEventListener('keydown', onCompareKeydown, true);
          closeCompare();
          document.querySelector('.lk-deal-menu')?.remove();
        },
        onLeadChange() {
          render();
        },
        onResize() {
          // CSS grid handles responsive sizing; retained for manager lifecycle symmetry.
        }
      };
    }
  });
}

export default registerDealsWindow;
