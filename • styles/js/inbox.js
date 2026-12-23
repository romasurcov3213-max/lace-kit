/* ==========================================================================
   lace kit — js/inbox.js
   окно «Разбор заявки»: сырой текст → детерминированный парсер → скоринг 0–100
   → детектор дыр в ТЗ с вопросами клиенту → «В работу» (storage.createDeal)
   by bleeding lace
   ========================================================================== */

import storage, { STAGES, LANGS, CURRENCIES, ENTRY_TYPES, LS_PREFIX } from './storage.js';
import { toast } from './shell.js';

const DRAFT_KEY = `${LS_PREFIX || 'lacekit:v2:'}inboxDraft`;

/* ---------- базовые утилиты ---------- */

const asArr = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);
const optVal = (x) => (x && typeof x === 'object' ? String(x.code ?? x.id ?? x.value ?? '') : String(x ?? ''));

const LANG_LIST = (() => {
  const a = asArr(LANGS).map(optVal).filter(Boolean);
  return a.length ? a : ['en', 'uk', 'ru'];
})();
const CUR_LIST = (() => {
  const a = asArr(CURRENCIES).map(optVal).filter(Boolean).map((s) => s.toUpperCase());
  return a.length ? a : ['USD', 'EUR', 'GBP', 'UAH', 'RUB'];
})();
const ENTRY_LIST = (() => {
  const a = asArr(ENTRY_TYPES).map(optVal).filter(Boolean);
  return a.length ? a : ['inbound', 'outbound', 'referral', 'repeat'];
})();

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const uniq = (arr) => [...new Set(arr)];

const langKey = (v) => {
  const s = String(v || '').toLowerCase();
  if (s.startsWith('uk') || s.startsWith('ua')) return 'uk';
  if (s.startsWith('ru')) return 'ru';
  return 'en';
};
const langValue = (k) => LANG_LIST.find((v) => langKey(v) === k) || k;
const curValue = (c) => {
  const u = String(c || '').toUpperCase();
  return CUR_LIST.includes(u) ? u : CUR_LIST[0];
};
const LANG_LABEL = { en: 'English', uk: 'Українська', ru: 'Русский' };

const ENTRY_LABELS = {
  inbound: 'Входящая заявка',
  outbound: 'Мой отклик',
  referral: 'Рекомендация',
  repeat: 'Повторный клиент',
  cold: 'Холодный заход',
  job_post: 'Вакансия / job post',
  invite: 'Приглашение',
  platform: 'Платформа',
};
const entryLabel = (v) => ENTRY_LABELS[String(v).toLowerCase()] || String(v);

const PLATFORM_OPTIONS = [
  ['', '—'],
  ['upwork', 'Upwork'],
  ['fiverr', 'Fiverr'],
  ['linkedin', 'LinkedIn'],
  ['kwork', 'Kwork'],
  ['telegram', 'Telegram'],
  ['whatsapp', 'WhatsApp'],
  ['email', 'Email'],
  ['referral', 'Рекомендация'],
  ['site', 'Сайт / форма'],
  ['other', 'Другое'],
];
const ESCROW_PLATFORMS = new Set(['upwork', 'fiverr', 'kwork', 'freelancer']);

const fmtNum = (n) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0));
function fmtMoney(n, cur) {
  const v = Math.round(Number(n) || 0);
  try {
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: 0 }).format(v);
  } catch {
    return `${fmtNum(v)} ${cur || ''}`.trim();
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
const parseISO = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
};
const fmtDateRu = (iso) => {
  const d = parseISO(iso);
  return d ? d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
};

function parseNum(raw) {
  let s = String(raw ?? '').replace(/[\s\u00a0\u202f]/g, '');
  if (!s) return NaN;
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    if (s.lastIndexOf('.') > s.lastIndexOf(',')) s = s.replace(/,/g, '');
    else s = s.replace(/\./g, '').replace(',', '.');
  } else if (hasComma) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (hasDot) {
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  }
  return parseFloat(s);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* падаем на запасной вариант */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;left:-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ---------- regex-помощники (юникод, границы слов для кириллицы) ---------- */

const WB = '\\p{L}\\d';
const NB = `(?![${WB}])`;
const rxs = (src) => new RegExp(`(?<![${WB}])(?:${src})`, 'iu'); // граница только слева (основы слов)
const rxw = (src) => new RegExp(`(?<![${WB}])(?:${src})${NB}`, 'iu'); // граница с обеих сторон

/* ---------- словари: тип работ, стек, теги ---------- */

const WORK_TYPES = [
  { id: 'landing', label: 'Лендинг', kind: 'web', hours: 16, tag: 'landing',
    re: rxs('landing|лендинг|лэндинг|одностор|one[- ]?page|посадочн') },
  { id: 'site', label: 'Сайт', kind: 'web', hours: 40, tag: 'website',
    re: rxs('website|web site|corporate site|multi-?page|sites?(?![\\p{L}])|сайт|многостранич|багатосторін|веб-?сайт') },
  { id: 'shop', label: 'Интернет-магазин', kind: 'shop', hours: 60, tag: 'ecommerce',
    re: rxs('shopify|woocommerce|online (?:store|shop)|e-?commerce|интернет-?магазин|інтернет-?магазин|магазин') },
  { id: 'redesign', label: 'Редизайн', kind: 'web', hours: 30, tag: 'redesign',
    re: rxs('redesign|re-design|ре-?дизайн|рестайлинг|рестайлінг') },
  { id: 'webapp', label: 'Веб-приложение', kind: 'app', hours: 120, tag: 'saas',
    re: rxs('web ?app|saas|dashboard|admin panel|личн[\\p{L}]* кабинет|особист[\\p{L}]* кабінет|веб-?додат|веб-?приложен') },
  { id: 'crm', label: 'CRM', kind: 'app', hours: 40, tag: 'crm',
    re: rxw('crm|amo ?crm|hubspot|pipedrive|salesforce|bitrix24|bitrix|битрикс|бітрікс') },
  { id: 'mobile', label: 'Мобильное приложение', kind: 'app', hours: 200, tag: 'mobile',
    re: rxs('mobile app|ios app|android app|flutter|react native|мобильн[\\p{L}]* приложен|мобільн[\\p{L}]* додат') },
  { id: 'bot', label: 'Бот', kind: 'automation', hours: 24, tag: 'bot',
    re: rxs('chat ?bot|telegram bot|bots?(?![\\p{L}])|бот(?:ы|а|у|ом|ов|и)?(?![\\p{L}])') },
  { id: 'integration', label: 'Интеграция', kind: 'automation', hours: 14, tag: 'integration',
    re: rxs('integrat|api(?![\\p{L}])|webhooks?|интеграц|інтеграц') },
  { id: 'automation', label: 'Автоматизация', kind: 'automation', hours: 20, tag: 'automation',
    re: rxs('automat|zapier|n8n|make\\.com|автоматиз') },
  { id: 'logo', label: 'Логотип', kind: 'brand', hours: 10, tag: 'branding',
    re: rxs('logo|логотип|лого(?![\\p{L}])') },
  { id: 'brand', label: 'Брендинг', kind: 'brand', hours: 45, tag: 'branding',
    re: rxs('brand ?identity|branding|brand ?book|брендинг|брендбук|бренд-?бук|айдентик|фирменн[\\p{L}]* стил|фірмов[\\p{L}]* стил') },
  { id: 'uiux', label: 'UI/UX дизайн', kind: 'design', hours: 30, tag: 'design',
    re: rxw('ui|ux|figma|mock-?ups?|prototypes?|wireframes?|макет[\\p{L}]*|прототип[\\p{L}]*') },
  { id: 'video', label: 'Видео', kind: 'video', hours: 12, tag: 'video',
    re: rxs('video|montage|reels?(?![\\p{L}])|видео|відео|монтаж|ролик|youtube|шорт') },
  { id: 'copy', label: 'Тексты', kind: 'content', hours: 8, tag: 'content',
    re: rxs('copywrit|blog posts?|articles?|статей|статьи|статті|копирайт|копірайт|контент-?план') },
  { id: 'seo', label: 'SEO / аудит', kind: 'other', hours: 12, tag: 'seo',
    re: rxw('seo|audit|аудит') },
  { id: 'support', label: 'Поддержка', kind: 'other', hours: 20, tag: 'retainer',
    re: rxs('maintenance|retainer|ретейнер|техподдержк|тех\\.? ?підтримк') },
  { id: 'migration', label: 'Миграция', kind: 'web', hours: 18, tag: 'migration',
    re: rxs('migrat|миграц|міграц') },
  { id: 'bugfix', label: 'Багфикс', kind: 'other', hours: 6, tag: 'bugfix',
    re: rxs('bug ?fix|bugs?(?![\\p{L}])|баг(?:и|ов|ів|)(?![\\p{L}])') },
];

const TAG_HINTS = [
  ['fintech', rxs('fintech|banking|neobank|финтех|фінтех')],
  ['legal', rxs('law firm|legal(?![\\p{L}])|lawyer|attorney|юридич|адвокат|юрист')],
  ['saas', rxs('saas')],
  ['bilingual', rxs('bilingual|multi-?lingual|двомов|двуязы|двуяз|мультимов|мультиязы')],
];

const STACK = [
  ['Shopify', 'shopify'], ['WordPress', 'wordpress|wp(?![\\p{L}])'], ['WooCommerce', 'woocommerce|woo commerce'],
  ['Webflow', 'webflow'], ['Wix', 'wix(?![\\p{L}])'], ['Squarespace', 'squarespace'], ['Tilda', 'tilda|тильда'],
  ['Framer', 'framer'], ['React', 'react(?![\\p{L}])(?!\\s+native)'], ['React Native', 'react native'],
  ['Next.js', 'next\\.?js'], ['Vue', 'vue(?:\\.?js)?(?![\\p{L}])'], ['Nuxt', 'nuxt'], ['Angular', 'angular'],
  ['Svelte', 'svelte'], ['Node.js', 'node\\.?js'], ['Express', 'express\\.?js'], ['Django', 'django'],
  ['Flask', 'flask(?![\\p{L}])'], ['FastAPI', 'fastapi'], ['Laravel', 'laravel'], ['PHP', 'php(?![\\p{L}])'],
  ['Ruby on Rails', 'ruby on rails'], ['Python', 'python'], ['TypeScript', 'typescript'],
  ['JavaScript', 'javascript'], ['HTML/CSS', 'html|css(?![\\p{L}])'], ['Tailwind', 'tailwind'],
  ['Bootstrap', 'bootstrap'], ['Figma', 'figma'], ['Photoshop', 'photoshop'], ['Illustrator', 'illustrator'],
  ['After Effects', 'after effects'], ['Premiere Pro', 'premiere'], ['DaVinci Resolve', 'davinci'],
  ['Blender', 'blender'], ['Stripe', 'stripe'], ['PayPal', 'paypal'], ['LiqPay', 'liqpay'],
  ['Zapier', 'zapier'], ['Make', 'make']
import * as ibxStorage from './storage.js';

/* ============================================================
   lace kit · inbox — разбор заявки (хвост файла)
   Всё ниже использует уникальные имена с префиксом ibx.
   ============================================================ */

const IBX_FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com',
  'icloud.com', 'me.com', 'mail.com', 'aol.com', 'proton.me', 'protonmail.com',
  'yandex.ru', 'yandex.com', 'ya.ru', 'ukr.net', 'i.ua', 'bk.ru', 'mail.ru',
  'inbox.ru', 'list.ru', 'rambler.ru', 'meta.ua'
]);

const IBX_CAT_LABELS = {
  budget: 'Бюджет', deadline: 'Сроки', deliverables: 'Состав работ', goals: 'Цели',
  content: 'Контент', design: 'Дизайн', tech: 'Технологии', integrations: 'Интеграции',
  revisions: 'Правки', decision: 'Решения', metrics: 'Метрики', support: 'Поддержка',
  payment: 'Оплата', languages: 'Языки', communication: 'Связь', access: 'Доступы'
};

const IBX_FACTOR_LABELS = {
  budgetFit: 'Бюджет и ставка',
  clarity: 'Ясность ТЗ',
  clientQuality: 'Клиент',
  scopeSafety: 'Защита от ползучего ТЗ',
  timeline: 'Сроки'
};

const IBX_FACTOR_WEIGHTS = { budgetFit: 0.30, clarity: 0.25, clientQuality: 0.15, scopeSafety: 0.20, timeline: 0.10 };

const IBX_ENTRY_LABELS = {
  invite: 'Приглашение',
  inbound: 'Входящая заявка',
  cold: 'Холодный заход',
  outbound: 'Исходящий заход',
  proposal: 'Отклик на вакансию',
  job_post: 'Отклик на вакансию',
  job: 'Отклик на вакансию',
  referral: 'Рекомендация',
  warm: 'Тёплый заход',
  repeat: 'Повторный клиент'
};

const IBX_SAMPLE = [
  "Hi! I'm Daniel from Northwind Studio (daniel@northwind.io).",
  'We need a simple Shopify store for our skincare brand:',
  '- about 40 products with variants',
  '- bilingual EN/DE',
  '- Klaviyo email integration and Stripe payments',
  '- blog and basic SEO',
  "Budget is $3-5k, ideally ready in 6 weeks. It should be a quick job, and we expect unlimited revisions until we're happy.",
  'Found you on Upwork: https://www.upwork.com/jobs/~0123456789'
].join('\n');

/* ---------- базовые утилиты ---------- */

const ibxEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const ibxClamp = (n, a, b) => Math.min(b, Math.max(a, n));
const ibxPad = (n) => String(n).padStart(2, '0');
const ibxFmtDate = (d) => `${d.getFullYear()}-${ibxPad(d.getMonth() + 1)}-${ibxPad(d.getDate())}`;
const ibxList = (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []));
const ibxToast = (message, type = 'info') => {
  try { window.dispatchEvent(new CustomEvent('lk:toast', { detail: { message, type } })); } catch (_) { /* noop */ }
};

function ibxMoney(n, cur) {
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: 0 }).format(v);
  } catch (_) {
    return `${Math.round(v)} ${cur || ''}`.trim();
  }
}

function ibxPick(value, list, fallback) {
  const arr = ibxList(list);
  if (!arr.length) return value || fallback;
  if (arr.includes(value)) return value;
  return arr.includes(fallback) ? fallback : arr[0];
}

/* ---------- язык ---------- */

function ibxDetectLang(t) {
  const cyr = (t.match(/[а-яіїєґё]/gi) || []).length;
  const lat = (t.match(/[a-z]/gi) || []).length;
  if (cyr > 10 && cyr > lat * 0.6) {
    const uk = (t.match(/[іїєґ]/gi) || []).length;
    const ru = (t.match(/[ыэёъ]/gi) || []).length;
    return uk > ru ? 'uk' : 'ru';
  }
  return 'en';
}

/* ---------- бюджет ---------- */

const IBX_CUR_SRC = '(?:\\$|us\\$|usd(?![a-z])|€|eur(?![a-z])|euro(?![a-z])|євро|евро|£|gbp(?![a-z])|₴|uah(?![a-z])|грн\\.?|гривн[а-яіїє]*|₽|рубл[а-яё]*|руб\\.|долл?ар[а-яіїє]*)';
const IBX_NUM_SRC = '\\d{1,3}(?:[ ,.\\u00a0]\\d{3})+|\\d+(?:[.,]\\d+)?';
const IBX_K_SRC = '(?:\\s?(?:k|к|тис\\.?|тыс\\.?)(?![a-zа-яіїєё]))';
const ibxNumRe = (n) => `(?<${n}>${IBX_NUM_SRC})(?<${n}k>${IBX_K_SRC})?`;
const IBX_RANGE_SEP = '(?:-|–|—|to|до)';

const IBX_BUDGET_PRE = new RegExp(
  `(?<![a-zа-яіїєё])(?<cur>${IBX_CUR_SRC})\\s*${ibxNumRe('a')}(?:\\s*${IBX_RANGE_SEP}\\s*(?:${IBX_CUR_SRC})?\\s*${ibxNumRe('b')})?`,
  'gi'
);
const IBX_BUDGET_POST = new RegExp(
  `(?<![\\d.,])${ibxNumRe('a')}(?:\\s*${IBX_RANGE_SEP}\\s*${ibxNumRe('b')})?\\s*(?<cur>${IBX_CUR_SRC})`,
  'gi'
);
const IBX_BUDGET_KW = new RegExp(
  `(?:budget|бюджет[а-яіїє]*)[^\\d\\n$€£₴₽]{0,25}${ibxNumRe('a')}(?:\\s*${IBX_RANGE_SEP}\\s*${ibxNumRe('b')})?(?:\\s*(?<cur>${IBX_CUR_SRC}))?`,
  'gi'
);

function ibxNum(s) {
  const v = String(s).replace(/\u00a0/g, ' ').trim();
  if (/^\d{1,3}(?:[ ,.]\d{3})+$/.test(v)) return Number(v.replace(/[ ,.]/g, ''));
  return Number(v.replace(',', '.'));
}

function ibxCurCode(raw, fallback) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return fallback;
  if (/^(?:\$|us\$|usd|долл?ар)/.test(s)) return 'USD';
  if (/^(?:€|eur|euro|євро|евро)/.test(s)) return 'EUR';
  if (/^(?:£|gbp)/.test(s)) return 'GBP';
  if (/^(?:₴|uah|грн|гривн)/.test(s)) return 'UAH';
  if (/^(?:₽|руб)/.test(s)) return 'RUB';
  return fallback;
}

function ibxParseBudget(text, fallbackCur) {
  const cands = [];
  const collect = (re, kw) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const g = m.groups || {};
      if (g.a == null) continue;
      let a = ibxNum(g.a);
      let b = g.b != null ? ibxNum(g.b) : null;
      const ak = !!g.ak;
      const bk = !!g.bk;
      if (ak) a *= 1000;
      if (b != null) {
        if (bk) b *= 1000;
        if (bk && !ak && a < 1000) a *= 1000;
        if (ak && !bk && b < 1000) b *= 1000;
        if (b < a / 10) b = null;
      }
      let min = b != null ? Math.min(a, b) : a;
      let max = b != null ? Math.max(a, b) : a;
      if (!Number.isFinite(max) || max < 5 || max > 5e7) continue;
      const end = m.index + m[0].length;
      const after = text.slice(end, end + 24);
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      if (/^\s*(?:m(?![a-z])|mln|million|млн|мільйон|миллион|b(?![a-z])|bn|billion|млрд)/i.test(after)) continue;
      const hourly =
        /^\s*(?:\/|per\s|в\s|за\s|на\s)?\s*(?:h(?![a-z])|hr|hour|час|годин|год(?![а-я]))/i.test(after) ||
        /hourly|почасов|погодинн/i.test(after.slice(0, 20)) ||
        /hourly|почасов|погодинн|hour(?:ly)?\s+rate|ставк[аи]\s+в\s+час/i.test(before);
      if (b == null && /(?:up\s*to|до|максимум|not\s*more\s*than|max(?:imum)?\.?|не\s*больше|не\s*більше)\s*$/i.test(before)) min = 0;
      const near = /budget|бюджет/i.test(before);
      cands.push({
        index: m.index,
        min,
        max,
        hourly,
        near: near || kw,
        cur: ibxCurCode(g.cur, fallbackCur),
        raw: m[0].trim()
      });
    }
  };
  collect(IBX_BUDGET_PRE, false);
  collect(IBX_BUDGET_POST, false);
  collect(IBX_BUDGET_KW, true);
  if (!cands.length) {
    return { found: false, min: 0, max: 0, type: 'fixed', currency: fallbackCur, raw: '' };
  }
  cands.sort((x, y) => x.index - y.index);
  const best = cands.find((c) => c.near) || cands[0];
  return {
    found: true,
    min: Math.round(best.min),
    max: Math.round(best.max),
    type: best.hourly ? 'hourly' : 'fixed',
    currency: best.cur,
    raw: best.raw
  };
}

/* ---------- сроки ---------- */

const IBX_URGENT_RE = /asap|urgent|rush\s+job|need\s+it\s+(?:today|tomorrow|yesterday)|срочн|как\s+можно\s+скорее|терміново|негайно|якнайшвидше|як\s+найшвидше/i;

const IBX_MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'мая|май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const IBX_MONTHS_UK = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
const IBX_MONTHS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const IBX_MONTH_EN_RE = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;

function ibxMonthIndex(word) {
  const w = String(word || '').toLowerCase();
  if (w.length < 3) return -1;
  if (/^[a-z]+$/.test(w)) {
    if (!IBX_MONTH_EN_RE.test(w)) return -1;
    return IBX_MONTHS_EN.indexOf(w.slice(0, 3));
  }
  const ru = IBX_MONTHS_RU.findIndex((stem) => stem.split('|').some((s) => w.startsWith(s)));
  if (ru >= 0) return ru;
  return IBX_MONTHS_UK.findIndex((s) => w.startsWith(s));
}

function ibxUnitDays(unit) {
  const u = String(unit || '').toLowerCase();
  if (/^(?:d|дн|ден|дні)/.test(u)) return 1;
  if (/^(?:w|нед|тиж)/.test(u)) return 7;
  if (/^(?:m|мес|міс)/.test(u)) return 30;
  return 1;
}

function ibxParseDeadline(text, lang) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const urgent = IBX_URGENT_RE.test(text);
  const cands = [];
  const mk = (y, m, d) => {
    const dt = new Date(y, m, d);
    return dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d ? dt : null;
  };
  const add = (dt, idx, raw) => { if (dt) cands.push({ dt, idx, raw }); };
  const withYear = (m, d, y) => {
    if (y) return mk(y, m, d);
    let dt = mk(today.getFullYear(), m, d);
    if (dt && dt.getTime() < today.getTime() - 864e5) dt = mk(today.getFullYear() + 1, m, d);
    return dt;
  };
  let m;

  const iso = /(?<!\d)(20\d{2})-(\d{2})-(\d{2})(?!\d)/g;
  while ((m = iso.exec(text))) add(mk(+m[1], +m[2] - 1, +m[3]), m.index, m[0]);

  const numeric = /(?<![\d.])(\d{1,2})([./])(\d{1,2})\2(20\d{2}|\d{2})(?!\d)/g;
  while ((m = numeric.exec(text))) {
    const a = +m[1];
    const b = +m[3];
    let y = +m[4];
    if (y < 100) y += 2000;
    let day = a;
    let mon = b;
    if (m[2] === '/' && lang === 'en' && a <= 12) { mon = a; day = b; }
    add(mk(y, mon - 1, day), m.index, m[0]);
  }

  const dayFirst = /(?<![\d.:/-])(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-zа-яіїєё]{3,12})\.?(?:,?\s*(20\d{2}))?/gi;
  while ((m = dayFirst.exec(text))) {
    const mi = ibxMonthIndex(m[2]);
    if (mi < 0) continue;
    add(withYear(mi, +m[1], m[3] ? +m[3] : 0), m.index, m[0]);
  }

  const monthFirst = /(?<![a-z])([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?!\d)(?:,?\s*(20\d{2}))?/gi;
  while ((m = monthFirst.exec(text))) {
    const mi = ibxMonthIndex(m[1]);
    if (mi < 0) continue;
    add(withYear(mi, +m[2], m[3] ? +m[3] : 0), m.index, m[0]);
  }

  if (cands.length) {
    cands.sort((x, y) => x.idx - y.idx);
    const nearRe = /(?<![a-zа-яіїєё])(?:deadline|due|by|until|before|launch|go\s*live|дедлайн|срок|до|к|не\s+позже|термін|запуск)(?![a-zа-яіїєё])/i;
    const pick = cands.find((c) => nearRe.test(text.slice(Math.max(0, c.idx - 30), c.idx))) || cands[0];
    return {
      date: ibxFmtDate(pick.dt),
      days: Math.round((pick.dt.getTime() - today.getTime()) / 864e5),
      urgent,
      raw: pick.raw
    };
  }

  const fromDays = (days, raw) => {
    const dt = new Date(today.getTime() + days * 864e5);
    return { date: ibxFmtDate(dt), days, urgent, raw };
  };

  const rel = /(?<![a-zа-яіїєё])(?:in|within|for|за|через|протягом|впродовж|у\s+межах|deadline\s*(?:is|:)?|timeline\s*(?:of|is|:)?|срок\w*\s*[:—-]?|термін\w*\s*[:—-]?)\s*(\d{1,3})\s*[- ]?(days?|weeks?|months?|дн[а-яіїє]*|ден[а-яіїє]*|недел[а-яё]*|тиждн[а-яіїє]*|тижн[а-яіїє]*|месяц[а-я]*|місяц[а-яіїє]*)/i;
  m = rel.exec(text);
  if (m) return fromDays(+m[1] * ibxUnitDays(m[2]), m[0].trim());

  const rel2 = /(\d{1,3})[- ](day|week|month)s?\s+(?:deadline|timeline|turnaround|project|delivery)/i;
  m = rel2.exec(text);
  if (m) return fromDays(+m[1] * ibxUnitDays(m[2]), m[0].trim());

  if (/tomorrow|завтра/i.test(text)) return fromDays(1, 'завтра');
  if (/next\s+week|на\s+следующей\s+неделе|на\s+следующую\s+неделю|наступного\s+тижня|на\s+наступному\s+тижні/i.test(text)) return fromDays(7, 'через неделю');
  if (/end\s+of\s+(?:the\s+)?month|конец\s+месяца|конца\s+месяца|кінець\s+місяця|кінця\s+місяця/i.test(text)) {
    const eom = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    return fromDays(Math.max(0, Math.round((eom.getTime() - today.getTime()) / 864e5)), 'конец месяца');
  }
  if (/next\s+month|в\s+следующем\s+месяце|наступного\s+місяця/i.test(text)) return fromDays(30, 'через месяц');

  return { date: '', days: null, urgent, raw: urgent ? 'срочно' : '' };
}

/* ---------- стек ---------- */

const IBX_NEEDLE_CACHE = new Map();

function ibxNeedleRe(needle) {
  const key = String(needle).toLowerCase();
  if (IBX_NEEDLE_CACHE.has(key)) return IBX_NEEDLE_CACHE.get(key);
  const src = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\?\s+/g, '[\\s-]?');
  const re = new RegExp(`(?<![a-z0-9])${src}(?![a-z0-9])`, 'i');
  IBX_NEEDLE_CACHE.set(key, re);
  return re;
}

function ibxParseStack(text) {
  const out = [];
  const seen = new Set();
  for (const entry of STACK) {
    const label = Array.isArray(entry) ? entry[0] : entry && entry.label;
    const needle = Array.isArray(entry) ? entry[1] : entry && (entry.key || entry.needle);
    if (!label) continue;
    const re = needle instanceof RegExp ? needle : ibxNeedleRe(needle != null ? needle : label);
    if (seen.has(label)) continue;
    if (re.test(text)) {
      seen.add(label);
      out.push({ label: String(label), key: typeof needle === 'string' ? needle.toLowerCase() : String(label).toLowerCase() });
    }
  }
  return out;
}

/* ---------- состав работ, заголовок, сводка ---------- */

function ibxDeliverables(text) {
  const out = [];
  for (const line of text.split(/\n/)) {
    const m = line.match(/^\s*(?:[-*•·–—▪●]|\d{1,2}[.)]|\[\s?[xX ]?\s?\])\s+(.{3,})$/);
    if (m) out.push(m[1].trim().slice(0, 120));
    if (out.length >= 14) break;
  }
  if (!out.length) {
    const re = /(?:need|want|looking\s+for|require|нужн[ао]?|нужен|хочу|хотим|ищем|потрібн[оа]?|потрібен|хочемо|шукаємо|необходим[оа]?)\s+([^.!?\n:]{6,120})/gi;
    let m;
    while ((m = re.exec(text)) && out.length < 3) out.push(m[1].trim());
  }
  return out;
}

const IBX_NEED_RE = /(?:need|want|looking\s+for|require|build|create|develop|нужн[ао]?|нужен|хочу|хотим|ищем|потрібн[оа]?|потрібен|хочемо|шукаємо|необходим[оа]?)/i;
const IBX_GREET_RE = /^(?:hi|hello|hey|dear|good\s+(?:morning|afternoon|day|evening)|привет|здравствуйте|добрый|доброго|вітаю|привіт|добрий)/i;

function ibxSentences(text) {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function ibxTitle(text) {
  const sents = ibxSentences(text).filter((s) => !/^[-*•·–—▪●\d]/.test(s) || s.length > 30);
  let pick = sents.find((s) => IBX_NEED_RE.test(s) && s.length > 12);
  if (!pick) pick = sents.find((s) => !(IBX_GREET_RE.test(s) && s.length < 40) && s.length > 8) || sents[0] || 'Новая заявка';
  pick = pick.replace(/[\s:;,.!?—-]+$/, '').replace(/\s+/g, ' ');
  if (pick.length > 80) pick = `${pick.slice(0, 79).replace(/\s+\S*$/, '')}…`;
  return pick || 'Новая заявка';
}

function ibxSummary(text) {
  const sents = ibxSentences(text).filter((s) => !(IBX_GREET_RE.test(s) && s.length < 40));
  let out = sents.slice(0, 3).join(' ');
  if (out.length > 280) out = `${out.slice(0, 279).replace(/\s+\S*$/, '')}…`;
  return out;
}

/* ---------- клиент и источник ---------- */

function ibxClientInfo(text) {
  const emailM = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const email = emailM ? emailM[0] : '';
  const domain = email ? email.split('@')[1].toLowerCase() : '';
  const corporate = !!domain && !IBX_FREE_MAIL.has(domain);

  let name = '';
  let m = text.match(/(?:[Mm]y name is|[Ii]['’]m|[Ii] am|[Tt]his is|[Rr]egards,?|[Bb]est(?: regards)?,?|[Tt]hanks,?|[Tt]hank you,?|[Cc]heers,?|[Ss]incerely,?)\s*\n?\s*([A-Z][a-z]{1,20}(?:\s[A-Z][a-z]{1,20})?)(?![a-z])/);
  if (m && !/ing$/i.test(m[1]) && !/^(?:Not|Sure|Excited|Happy|Glad|Looking)$/.test(m[1])) name = m[1].trim();
  if (!name) {
    m = text.match(/(?:[Мм]еня\s+зовут|[Мм]ене\s+звати|[Сс]\s+уважением,?|[Зз]\s+повагою,?|[Сс]пасибо,?|[Дд]якую,?|[Яя]\s+[—-]\s*)\s*\n?\s*([А-ЯІЇЄҐ][а-яіїєґё']{1,20}(?:\s[А-ЯІЇЄҐ][а-яіїєґё']{1,20})?)/);
    if (m) name = m[1].trim();
  }

  let company = '';
  m = text.match(/(?:[Cc]ompany|[Aa]gency|[Ss]tudio|[Bb]rand|[Cc]lient)\s+(?:is\s+|called\s+|named\s+)?[“"«]?([A-Z][A-Za-z0-9&.-]{1,24}(?:\s[A-Z][A-Za-z0-9&.-]{1,24})?)/);
  if (m) company = m[1];
  if (!company) {
    m = text.match(/([A-Z][\w&.-]+(?:\s[A-Z][\w&.-]+)?)\s+(?:Inc|LLC|Ltd|GmbH|Corp|Co)\b\.?/);
    if (m) company = m[1];
  }
  if (!company) {
    m = text.match(/from\s+([A-Z][A-Za-z0-9&.-]{1,24}(?:\s(?:Studio|Agency|Labs|Group|Digital|Media|Design|Tech))?)/);
    if (m && /Studio|Agency|Labs|Group|Digital|Media|Design|Tech/.test(m[1])) company = m[1];
  }
  if (!company) {
    m = text.match(/(?:[Кк]омпани[яи]|[Аа]гентств[оа]|[Сс]туди[яи]|ТОВ|ООО|ФОП)\s+[«"“]?([A-Za-zА-ЯІЇЄҐ][A-Za-zА-Яа-яІЇЄҐіїєґ0-9&.-]{1,24}(?:\s[A-Za-zА-ЯІЇЄҐ][A-Za-zА-Яа-яІЇЄҐіїєґ0-9&.-]{1,24})?)/);
    if (m) company = m[1];
  }
  if (!company && corporate) {
    const base = domain.split('.')[0] || '';
    company = base ? base.charAt(0).toUpperCase() + base.slice(1) : '';
  }

  const tzM = text.match(/\b(?:UTC|GMT)\s?[+-]\d{1,2}(?::\d{2})?|\b(?:EST|EDT|PST|PDT|CST|CET|CEST|EET|EEST|MSK)\b/);
  return { name, company, email, corporate, timezone: tzM ? tzM[0] : '' };
}

function ibxSource(text) {
  const urlM = text.match(/https?:\/\/[^\s)<>"']+/i);
  const url = urlM ? urlM[0].replace(/[.,;]+$/, '') : '';
  const hay = `${url} ${text}`.toLowerCase();
  let platform = '';
  const known = ['upwork', 'fiverr', 'linkedin', 'freelancer', 'toptal', 'telegram', 'whatsapp', 'behance', 'dribbble', 'kwork', 'djinni'];
  for (const k of known) {
    if (hay.includes(k)) { platform = k; break; }
  }
  if (!platform && /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) platform = 'email';
  return { platform, url };
}

function ibxGuessEntryType(text, types) {
  const find = (re) => types.find((v) => re.test(String(v)));
  let v;
  if (/invit|пригла|запросил|запросили|запрош/i.test(text)) v = find(/invit/i);
  if (!v && /cold|холодн/i.test(text)) v = find(/cold/i);
  if (!v && /referr|рекоменд|порад/i.test(text)) v = find(/refer/i);
  if (!v) v = find(/inbound|inquiry|direct|job|post|proposal/i);
  return v || types[0] || '';
}

/* ---------- красные флаги ---------- */

const IBX_FLAGS = [
  {
    id: 'unpaid-test', group: 'money', severity: 'high', label: 'Бесплатное тестовое задание',
    re: /(?:unpaid|free)\s+(?:test|trial|sample|task|work)|test\s+(?:task|project)\s+(?:for\s+free|unpaid)|(?:бесплатн|безкоштовн)\w*\s+(?:тест|пробн|прототип)|тестов\w+\s+(?:задани|завдан)\w*\s+(?:бесплатн|безкоштовн|без\s+оплат)/i
  },
  {
    id: 'equity', group: 'money', severity: 'high', label: 'Оплата долей, процентом или «экспозицией»',
    re: /equity|rev(?:enue)?[\s-]?share|exposure|за\s+долю|доля\s+в\s+(?:проекте|бизнесе)|частк\w+\s+в\s+(?:проєкті|бізнесі)|процент\w*\s+(?:с|від|з)\s+(?:продаж|прибыл|прибут)/i
  },
  {
    id: 'no-budget', group: 'money', severity: 'high', label: 'Заявлено «нет бюджета»',
    re: /no\s+budget|zero\s+budget|без\s+бюджета|нет\s+бюджета|немає\s+бюджету|без\s+бюджету/i
  },
  {
    id: 'cheap', group: 'money', severity: 'medium', label: 'Упор на дешевизну и ограниченный бюджет',
    re: /\bcheap(?:est|ly)?\b|low[\s-]?budget|tight\s+budget|limited\s+budget|небольш\w+\s+бюджет|скромн\w+\s+бюджет|ограниченн\w+\s+бюджет|невелик\w+\s+бюджет|обмежен\w+\s+бюджет|недорог|дешев|дёшев/i
  },
  {
    id: 'late-pay', group: 'money', severity: 'high', label: 'Оплата только после результата, без предоплаты',
    re: /pay(?:ment)?\s+(?:after|upon|on)\s+(?:launch|completion|delivery|approval)|no\s+(?:deposit|upfront)|net\s*(?:60|90)|оплат\w*\s+(?:после|по\s+факту|по\s+результат)|без\s+(?:предоплат|передоплат)|оплат\w*\s+(?:після|за\s+результат)/i
  },
  {
    id: 'off-platform', group: 'client', severity: 'medium', label: 'Уход с платформы',
    re: /off[\s-]?platform|outside\s+(?:of\s+)?(?:upwork|fiverr|the\s+platform)|вне\s+платформ|поза\s+платформ/i
  },
  {
    id: 'minimizing', group: 'scope', severity: 'medium', label: 'Занижение объёма («простой», «быстрая задача»)',
    re: /(?:simple|easy|quick|small|tiny|basic)\s+(?:site|website|task|job|change|tweak|app|page|store|fix)|(?:just|only)\s+(?:a\s+)?(?:few|couple)|на\s+пару\s+(?:часов|дней)|за\s+пару\s+(?:часов|дней)|(?:прост|несложн|нескладн|легк)\w*\s+(?:сайт|задач|проект|магазин|лендинг)|на\s+(?:пару|кілька)\s+годин/i
  },
  {
    id: 'unlimited', group: 'scope', severity: 'high', label: 'Безлимитные правки «до полного удовлетворения»',
    re: /unlimited\s+(?:revisions|changes|edits)|until\s+(?:i['’]m|we['’]re|i\s+am|we\s+are)\s+(?:happy|satisfied)|безлимитн\w*\s+правк|неограниченн\w*\s+(?:правк|доработ)|до\s+полного\s+удовлетворени|необмежен\w*\s+(?:правк|доопрацюв)|до\s+повного\s+задоволення/i
  },
  {
    id: 'scale', group: 'scope', severity: 'medium', label: 'Масштаб платформы под видом «небольшой задачи»',
    re: /marketplace|social\s+network|super[\s-]?app|uber\s+for|airbnb\s+for|маркетплейс|соцсет|соціальн\w+\s+мереж|клон\s/i
  },
  {
    id: 'clone', group: 'scope', severity: 'medium', label: 'Просьба скопировать чужой продукт',
    re: /clone\s+of|exact(?:ly)?\s+(?:copy|like)|copy\s+(?:this|that|their)\s+(?:site|website)|скопировать\s+сайт|как\s+у\s+конкурент|скопіювати\s+сайт/i
  },
  {
    id: 'vague', group: 'scope', severity: 'medium', label: 'Клиент сам не знает, что нужно',
    re: /not\s+sure\s+(?:what|how)|don['’]t\s+know\s+(?:what|how|yet)|figure\s+(?:it\s+)?out\s+as\s+we\s+go|ещё\s+не\s+знаю|пока\s+не\s+знаем|по\s+ходу\s+дела|решим\s+в\s+процессе|ще\s+не\s+знаю|поки\s+не\s+знаємо|по\s+ходу\s+справи/i
  },
  {
    id: 'urgent', group: 'time', severity: 'medium', label: 'Срочность («asap», «срочно»)',
    re: IBX_URGENT_RE
  },
  {
    id: 'approvals', group: 'client', severity: 'medium', label: 'Решение зависит от третьих лиц',
    re: /(?:partner|board|committee|boss|investors?)\s+(?:will|needs?\s+to|must)\s+(?:approve|decide|review|sign)|нужно\s+согласовать\s+с|потрібно\s+узгодити\s+з|согласует\s+(?:совет|комитет|партн)|узгодить\s+(?:рада|комітет|партн)/i
  },
  {
    id: 'ghosted', group: 'client', severity: 'medium', label: 'Предыдущий исполнитель «пропал» или «подвёл»',
    re: /(?:previous|last|old)\s+(?:developer|freelancer|agency|designer)\s+(?:disappeared|ghosted|scammed|stole|failed|left)|предыдущ\w+\s+(?:разработчик|подрядчик|фрилансер|дизайнер)\s+(?:пропал|кинул|слил|не\s+справил)|попередн\w+\s+(?:розробник|підрядник|фрілансер|дизайнер)\s+(?:зник|кинув|не\s+впорав)/i
  },
  {
    id: 'nda', group: 'client', severity: 'low', label: 'NDA до обсуждения деталей',
    re: /nda\s+(?:first|before)|sign\s+(?:an?\s+)?nda|подписать\s+nda|підписати\s+nda/i
  }
];

const IBX_FLAG_WEIGHT = { high: 14, medium: 7, low: 2 };

function ibxFlags(text) {
  const out = [];
  for (const def of IBX_FLAGS) {
    const m = def.re.exec(text);
    if (m) {
      out.push({
        id: def.id,
        group: def.group,
        severity: def.severity,
        label: def.label,
        snippet: m[0].trim().replace(/\s+/g, ' ').slice(0, 60)
      });
    }
  }
  return out;
}

/* ---------- дыры в ТЗ ---------- */

const IBX_GAPS = [
  {
    category: 'budget', severity: 'high',
    q: {
      en: 'What budget range have you set aside for this project?',
      ru: 'На какой бюджет вы рассчитываете по этому проекту?',
      uk: 'На який бюджет ви розраховуєте щодо цього проєкту?'
    },
    missing: (c) => !c.budget.found
  },
  {
    category: 'deadline', severity: 'high',
    q: {
      en: 'By what date do you need the project live, and is there a hard external deadline (launch, event, campaign)?',
      ru: 'К какой дате нужен результат и есть ли жёсткий внешний дедлайн (запуск, мероприятие, кампания)?',
      uk: 'До якої дати потрібен результат і чи є жорсткий зовнішній дедлайн (запуск, подія, кампанія)?'
    },
    missing: (c) => !(c.deadline.date || c.deadline.urgent || /deadline|due\s|launch|дедлайн|срок|термін|запуск/i.test(c.t))
  },
  {
    category: 'deliverables', severity: 'high',
    q: {
      en: 'Could you list the pages, features and deliverables you expect in the first release?',
      ru: 'Можете перечислить страницы, функции и результаты, которые нужны в первом релизе?',
      uk: 'Чи можете перелічити сторінки, функції та результати, потрібні в першому релізі?'
    },
    missing: (c) => c.deliverables.length < 3
  },
  {
    category: 'goals', severity: 'medium',
    q: {
      en: 'What is the main goal of the project and who is the target audience?',
      ru: 'Какова главная цель проекта и кто ваша целевая аудитория?',
      uk: 'Яка головна мета проєкту і хто ваша цільова аудиторія?'
    },
    missing: (c) => !/goal|objective|audience|target|customers?|conversion|users?|цел[ьи]|аудитор|цільов|мета\s|мета,|користувач|покупател|клиент/i.test(c.t)
  },
  {
    category: 'content', severity: 'medium',
    q: {
      en: 'Who will provide the copy, photos and other content, and in what state is it today?',
      ru: 'Кто предоставит тексты, фото и прочий контент и в каком он сейчас состоянии?',
      uk: 'Хто надасть тексти, фото та інший контент і в якому він зараз стані?'
    },
    missing: (c) => !/content|copy(?:writing)?|texts?\b|photos?|images?|контент|текст|фото|материал|матеріал|наполнен|наповнен/i.test(c.t)
  },
  {
    category: 'design', severity: 'medium',
    q: {
      en: 'Do you already have designs or brand guidelines, or should design be included in the scope?',
      ru: 'Есть ли готовый дизайн или брендбук, или дизайн нужно включить в объём работ?',
      uk: 'Чи є готовий дизайн або брендбук, чи дизайн потрібно включити в обсяг робіт?'
    },
    missing: (c) => !/design|figma|mock-?ups?|wireframes?|brand|logo|ui\/ux|дизайн|макет|бренд|логотип|стиль/i.test(c.t)
  },
  {
    category: 'tech', severity: 'medium',
    q: {
      en: 'Is there a preferred platform or tech stack, or an existing system this has to fit into?',
      ru: 'Есть ли предпочтительная платформа или стек, либо существующая система, в которую нужно встроиться?',
      uk: 'Чи є бажана платформа або стек, або наявна система, у яку потрібно вбудуватися?'
    },
    missing: (c) => !(c.stack.length || /cms|wordpress|platform|framework|hosting|платформ|движок|двигун|стек|технолог/i.test(c.t))
  },
  {
    category: 'integrations', severity: 'high',
    q: {
      en: 'Which external systems must be integrated, and will you provide API documentation and test access?',
      ru: 'С какими внешними системами нужна интеграция и предоставите ли вы документацию API и тестовый доступ?',
      uk: 'З якими зовнішніми системами потрібна інтеграція і чи надасте ви документацію API та тестовий доступ?'
    },
    missing: (c) => c.traits.integration && !/api\s+(?:doc|access)|documentation|sandbox|test\s+access|документаци|доступ/i.test(c.t)
  },
  {
    category: 'revisions', severity: 'medium',
    q: {
      en: 'How many revision rounds do you expect, and who consolidates the feedback?',
      ru: 'Сколько кругов правок вы предполагаете и кто собирает обратную связь?',
      uk: 'Скільки раундів правок ви передбачаєте і хто збирає зворотний зв’язок?'
    },
    missing: (c) => !/revision|round|edits?|правк|итераци|ітерац|доработ|доопрац/i.test(c.t)
  },
  {
    category: 'decision', severity: 'medium',
    q: {
      en: 'Who makes the final decisions and approves the deliverables?',
      ru: 'Кто принимает финальные решения и утверждает результаты?',
      uk: 'Хто ухвалює фінальні рішення і затверджує результати?'
    },
    missing: (c) => !/approv|decision|stakeholder|manager|owner|ceo|founder|утвержд|согласов|затверд|узгодж|владелец|власник|директор|основател|засновник/i.test(c.t)
  },
  {
    category: 'metrics', severity: 'low',
    q: {
      en: 'How will you measure whether the project is successful?',
      ru: 'Как вы будете оценивать успех проекта?',
      uk: 'Як ви оцінюватимете успіх проєкту?'
    },
    missing: (c) => !/kpi|metric|conversion|traffic|seo|rank|lighthouse|speed|метрик|конверс|трафик|показател|показник/i.test(c.t)
  },
  {
    category: 'support', severity: 'low',
    q: {
      en: 'Do you need hosting, domain setup or maintenance after launch?',
      ru: 'Нужны ли хостинг, настройка домена или поддержка после запуска?',
      uk: 'Чи потрібні хостинг, налаштування домену або підтримка після запуску?'
    },
    missing: (c) => !/maintenance|support|hosting|after\s+launch|post-launch|поддержк|підтримк|сопровожд|хостинг|домен|domain/i.test(c.t)
  },
  {
    category: 'payment', severity: 'medium',
    q: {
      en: 'What payment terms work for you (deposit, milestone payments, invoice period)?',
      ru: 'Какие условия оплаты вам подходят (предоплата, оплата по этапам, срок инвойса)?',
      uk: 'Які умови оплати вам підходять (передоплата, оплата за етапами, строк інвойсу)?'
    },
    missing: (c) => !/deposit|prepay|milestone|invoice|pay(?:ment)?|предоплат|передоплат|оплат|этап|етап/i.test(c.t)
  },
  {
    category: 'languages', severity: 'medium',
    q: {
      en: 'Which languages are required and who provides the translations?',
      ru: 'Какие языки нужны и кто предоставляет переводы?',
      uk: 'Які мови потрібні і хто надає переклади?'
    },
    missing: (c) => c.traits.multi
  },
  {
    category: 'communication', severity: 'low',
    q: {
      en: 'Which communication channel and working hours or time zone do you prefer?',
      ru: 'Какой канал связи и рабочие часы или часовой пояс вам удобны?',
      uk: 'Який канал зв’язку та робочі години або часовий пояс вам зручні?'
    },
    missing: (c) => !/time\s*zone|timezone|utc|gmt|\bcall\b|meeting|slack|zoom|созвон|часов\w+\s+пояс|зустріч|дзвін|встреч/i.test(c.t)
  },
  {
    category: 'access', severity: 'medium',
    q: {
      en: 'Can you share access to the current site, hosting and repository?',
      ru: 'Можете предоставить доступ к текущему сайту, хостингу и репозиторию?',
      uk: 'Чи можете надати доступ до поточного сайту, хостингу та репозиторію?'
    },
    missing: (c) => c.traits.existing && !/access|доступ/i.test(c.t)
  }
];

/* ---------- общий разбор ---------- */

function ibxEstimateHours(p) {
  let h = 8;
  h += Math.min(p.deliverables.length, 14) * 5;
  h += Math.min(p.stack.length, 5) * 3;
  if (p.traits.integration) h += 10;
  if (p.traits.multi) h += 8;
  if (p.flags.some((f) => f.id === 'scale')) h += 20;
  h += Math.min(p.text.length / 150, 24);
  return Math.round(ibxClamp(h, 8, 400));
}

function ibxParse(raw, cfg) {
  const text = String(raw || '').trim();
  const lang = ibxDetectLang(text);
  const budget = ibxParseBudget(text, cfg.currency);
  const deadline = ibxParseDeadline(text, lang);
  const stack = ibxParseStack(text);
  const deliverables = ibxDeliverables(text);
  const client = ibxClientInfo(text);
  const source = ibxSource(text);
  const traits = {
    integration: /payment|stripe|paypal|crm|\bapi\b|integrat|zapier|erp|mailchimp|hubspot|salesforce|klaviyo|telegram\s*bot|webhook|интеграц|інтеграц|платёжн|платіжн|эквайринг|1с|1c/i.test(text),
    multi: /multi[\s-]?lingual|bilingual|translation|localiz|локализ|мультиязы|двуязы|двомов|багатомов|переклад|перевод/i.test(text),
    existing: /existing|current\s+(?:site|website)|redesign|re-design|migrat|текущ\w+\s+сайт|поточн\w+\s+сайт|редизайн|перенос|міграц|переезд/i.test(text)
  };
  const flags = ibxFlags(text);
  const p = {
    text, lang, budget, deadline, stack, deliverables, client, source, traits, flags,
    title: ibxTitle(text),
    summary: ibxSummary(text),
    gaps: [],
    estHours: 0
  };
  p.estHours = ibxEstimateHours(p);

  const gctx = { t: text, budget, deadline, stack, deliverables, traits };
  p.gaps = IBX_GAPS.filter((g) => g.missing(gctx)).map((g) => ({
    id: `gap_${g.category}`,
    category: g.category,
    severity: g.severity,
    q: g.q
  }));

  const T = cfg.hourlyTarget || 40;
  if (budget.found) {
    const top = budget.max || budget.min;
    if (budget.type === 'hourly') {
      if (top < T * 0.6) {
        p.flags.push({ id: 'lowrate', group: 'money', severity: 'high', label: 'Почасовая ставка клиента ниже вашей цели', snippet: budget.raw });
      }
    } else if (top / (p.estHours * 1.2) < T * 0.5) {
      p.flags.push({ id: 'underfund', group: 'money', severity: 'medium', label: 'Бюджет не покрывает оценку часов', snippet: budget.raw });
    }
  }
  if (deadline.days != null && deadline.days < 7 && !p.flags.some((f) => f.id === 'urgent')) {
    p.flags.push({ id: 'tight', group: 'time', severity: 'medium', label: 'До дедлайна меньше недели', snippet: deadline.raw });
  }
  return p;
}

/* ---------- скоринг 0–100 ---------- */

function ibxScore(p, resolved, cfg) {
  const T = cfg.hourlyTarget || 40;
  const H = p.estHours;
  const open = p.gaps.filter((g) => !resolved.has(g.id));
  const fw = (grp) => p.flags
    .filter((f) => f.group === grp)
    .reduce((s, f) => s + (IBX_FLAG_WEIGHT[f.severity] || 5), 0);

  let budgetFit = 35;
  let impliedRate = 0;
  if (p.budget.found) {
    const top = p.budget.max || p.budget.min;
    impliedRate = p.budget.type === 'hourly' ? top : top / (H * 1.2);
    const r = impliedRate / T;
    budgetFit = r >= 1.3 ? 100 : r >= 1 ? 85 : r >= 0.8 ? 65 : r >= 0.6 ? 45 : r >= 0.4 ? 25 : 10;
  }

  const gapPenalty = { high: 12, medium: 7, low: 3 };
  let clarity = 100 - open.reduce((s, g) => s + (gapPenalty[g.severity] || 5), 0);
  if (p.text.length < 200) clarity -= 10;
  clarity = ibxClamp(clarity, 5, 100);

  const clientQuality = ibxClamp(
    58 +
      (p.client.email ? (p.client.corporate ? 14 : 3) : 0) +
      (p.client.name ? 8 : 0) +
      (p.client.company ? 10 : 0) +
      (p.budget.found ? 6 : 0) +
      (p.deadline.date ? 4 : 0) -
      fw('client') - fw('money'),
    5, 100
  );

  const scopeSafety = ibxClamp(
    95 - fw('scope') * 1.4 -
      (open.some((g) => g.category === 'revisions') ? 8 : 0) -
      (open.some((g) => g.category === 'deliverables') ? 12 : 0) -
      (open.some((g) => g.category === 'decision') ? 4 : 0),
    5, 100
  );

  let timeline;
  if (p.deadline.date && p.deadline.days != null) {
    const cap = Math.max(0, p.deadline.days) * (5 / 7) * 4;
    const ratio = cap / Math.max(1, H);
    timeline = ratio >= 1.5 ? 100 : ratio >= 1 ? 80 : ratio >= 0.7 ? 55 : ratio >= 0.5 ? 35 : 15;
  } else if (p.deadline.urgent) {
    timeline = 35;
  } else {
    timeline = 55;
  }
  timeline = ibxClamp(timeline - fw('time'), 5, 100);

  const factors = {
    budgetFit: Math.round(budgetFit),
    clarity: Math.round(clarity),
    clientQuality: Math.round(clientQuality),
    scopeSafety: Math.round(scopeSafety),
    timeline: Math.round(timeline)
  };
  const total = Math.round(ibxClamp(
    Object.keys(IBX_FACTOR_WEIGHTS).reduce((s, k) => s + factors[k] * IBX_FACTOR_WEIGHTS[k], 0),
    0, 100
  ));
  return { total, factors, impliedRate, openGaps: open.length };
}

function ibxVerdict(total) {
  if (total >= 75) return { label: 'Брать', cls: 'lk-badge--ok', color: 'var(--lk-success, #34d399)' };
  if (total >= 55) return { label: 'Брать с условиями', cls: 'lk-badge--accent', color: 'var(--lk-accent, #6366F1)' };
  if (total >= 35) return { label: 'Только после уточнений', cls: 'lk-badge--warn', color: 'var(--lk-warning, #f59e0b)' };
  return { label: 'Лучше отказаться', cls: 'lk-badge--bad', color: 'var(--lk-danger, #ef4444)' };
}

function ibxBarColor(v) {
  if (v >= 75) return 'var(--lk-success, #34d399)';
  if (v >= 50) return 'var(--lk-accent, #6366F1)';
  if (v >= 30) return 'var(--lk-warning, #f59e0b)';
  return 'var(--lk-danger, #ef4444)';
}

/* ---------- настройки ---------- */

function ibxCfg(s) {
  const pickNum = (...vals) => {
    for (const v of vals) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
  };
  const d = (s && s.defaults) || {};
  const mg = (s && s.margin) || {};
  return {
    hourlyTarget: pickNum(s && s.hourlyTarget, d.hourlyTarget, mg.hourlyTarget, s && s.rate) || 40,
    currency: (s && s.currency) || d.currency || 'USD',
    bufferPct: pickNum(s && s.bufferPct, d.bufferPct, mg.bufferPct) || 20,
    overheadPct: pickNum(s && s.overheadPct, d.overheadPct, mg.overheadPct) || 10,
    feesPct: pickNum(s && s.feesPct, d.feesPct, mg.feesPct) || 5
  };
}

/* ---------- окно ---------- */

function ibxMount(bodyEl, ctx) {
  const LS_KEY = `${ibxStorage.LS_PREFIX || 'lacekit:v2:'}inboxDraft`;
  const entryTypes = ibxList(ibxStorage.ENTRY_TYPES).map(String);
  const state = {
    text: '',
    parsed: null,
    resolved: new Set(),
    qLang: null,
    edited: {},
    fields: { name: '', company: '', email: '', platform: '', url: '', entryType: entryTypes[0] || '' },
    activeDeal: null,
    busy: false
  };
  let cfg = ibxCfg(null);
  let timer = 0;
  let saveTimer = 0;
  let destroyed = false;

  const root = document.createElement('div');
  root.className = 'lk-inbox';
  root.style.cssText = 'display:flex;flex-direction:column;gap:12px;min-height:100%';

  const typeOptions = (entryTypes.length ? entryTypes : ['inbound'])
    .map((v) => `<option value="${ibxEsc(v)}">${ibxEsc(IBX_ENTRY_LABELS[v] || v)}</option>`)
    .join('');

  root.innerHTML = `
    <section class="lk-inbox__input" style="display:flex;flex-direction:column;gap:8px">
      <div class="lk-row lk-row--wrap lk-gap-8" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
        <label class="lk-label lk-grow" style="flex:1 1 140px">Сырой текст заявки</label>
        <button type="button" class="lk-btn lk-btn--ghost lk-btn--sm" data-act="sample">Пример</button>
        <button type="button" class="lk-btn lk-btn--ghost lk-btn--sm" data-act="from-active" disabled>Из активной</button>
        <button type="button" class="lk-btn lk-btn--ghost lk-btn--sm" data-act="clear">Очистить</button>
      </div>
      <textarea class="lk-textarea" data-el="text" rows="8" spellcheck="false"
        placeholder="Вставьте письмо, сообщение или описание вакансии — разбор появится ниже"></textarea>
      <div class="lk-row lk-row--wrap lk-gap-8" style="display:flex;flex-wrap:wrap;gap:8px">
        <input class="lk-input lk-grow lk-client" style="flex:1 1 140px;min-width:120px" data-field="name" placeholder="Имя клиента" autocomplete="off">
        <input class="lk-input lk-grow lk-client" style="flex:1 1 140px;min-width:120px" data-field="company" placeholder="Компания" autocomplete="off">
        <input class="lk-input lk-grow lk-client" style="flex:1 1 180px;min-width:140px" data-field="email" placeholder="Email" autocomplete="off">
      </div>
      <div class="lk-row lk-row--wrap lk-gap-8" style="display:flex;flex-wrap:wrap;gap:8px">
        <input class="lk-input lk-grow" style="flex:1 1 110px;min-width:100px" data-field="platform" placeholder="Площадка" autocomplete="off">
        <input class="lk-input lk-grow lk-mono" style="flex:2 1 180px;min-width:140px" data-field="url" placeholder="Ссылка на заявку" autocomplete="off">
        <select class="lk-select" style="flex:1 1 150px;min-width:130px" data-field="entryType">${typeOptions}</select>
      </div>
    </section>
    <section class="lk-inbox__result" data-el="result"></section>
  `;
  bodyEl.appendChild(root);

  const refs = {
    text: root.querySelector('[data-el="text"]'),
    result: root.querySelector('[data-el="result"]'),
    fromActive: root.querySelector('[data-act="from-active"]'),
    fields: {}
  };
  root.querySelectorAll('[data-field]').forEach((el) => { refs.fields[el.dataset.field] = el; });
  if (state.fields.entryType) refs.fields.entryType.value = state.fields.entryType;

  /* ----- вспомогательное ----- */

  function qLangNow() {
    return state.qLang || (state.parsed && state.parsed.lang) || 'ru';
  }

  function setField(key, value) {
    if (state.edited[key]) return;
    state.fields[key] = value || '';
    const el = refs.fields[key];
    if (el) el.value = state.fields[key];
  }

  function applyFields(p) {
    setField('name', p.client.name);
    setField('company', p.client.company);
    setField('email', p.client.email);
    setField('platform', p.source.platform);
    setField('url', p.source.url);
    if (!state.edited.entryType) {
      const v = ibxGuessEntryType(p.text, entryTypes);
      if (v) {
        state.fields.entryType = v;
        refs.fields.entryType.value = v;
      }
    }
  }

  function saveDraftSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        if (state.text.trim()) localStorage.setItem(LS_KEY, state.text);
        else localStorage.removeItem(LS_KEY);
      } catch (_) { /* noop */ }
    }, 400);
  }

  function updateFromActiveBtn() {
    const raw = state.activeDeal && state.activeDeal.brief && state.activeDeal.brief.raw;
    refs.fromActive.disabled = !raw;
  }

  function buildGaps(p) {
    const lang = qLangNow();
    return p.gaps.map((g) => ({
      id: g.id,
      category: g.category,
      question: g.q[lang] || g.q.en,
      severity: g.severity,
      resolved: state.resolved.has(g.id)
    }));
  }

  function buildPartial() {
    const p = state.parsed;
    const sc = ibxScore(p, state.resolved, cfg);
    const cur = ibxPick(p.budget.currency, ibxStorage.CURRENCIES, 'USD');
    const f = state.fields;
    const T = cfg.hourlyTarget;
    const H = p.estHours;
    const buf = cfg.bufferPct;
    const eff = H * (1 + buf / 100);
    const feeShare = 1 - (cfg.feesPct + cfg.overheadPct) / 100;
    let quote;
    if (p.budget.found && p.budget.type === 'hourly') quote = Math.round((p.budget.max || p.budget.min) * H);
    else if (p.budget.found) quote = p.budget.max || p.budget.min;
    else quote = Math.ceil((eff * T * 1.25) / Math.max(0.3, feeShare) / 10) * 10;

    const margin = {
      hourlyTarget: T,
      estimatedHours: H,
      bufferPct: buf,
      overheadPct: cfg.overheadPct,
      feesPct: cfg.feesPct,
      quote
    };
    try {
      const calc = ibxStorage.calcMargin && ibxStorage.calcMargin(margin);
      if (calc && typeof calc === 'object') {
        if (Number.isFinite(calc.realRate)) margin.realRate = calc.realRate;
        if (Number.isFinite(calc.marginPct)) margin.marginPct = calc.marginPct;
      }
    } catch (_) { /* noop */ }

    const notes = p.flags.length
      ? `Красные флаги при разборе: ${p.flags.map((x) => x.label).join('; ')}.`
      : '';
    const tags = Array.from(new Set(
      p.stack.map((s) => String(s.key).toLowerCase().replace(/[^a-z0-9а-яіїєґ.+#-]+/g, '-').replace(/^-+|-+$/g, '')).filter(Boolean)
    )).slice(0, 8);

    return {
      title: p.title,
      stage: 'scoping',
      language: ibxPick(p.lang, ibxStorage.LANGS, 'en'),
      currency: cur,
      client: {
        name: f.name.trim(),
        company: f.company.trim(),
        email: f.email.trim(),
        country: '',
        timezone: p.client.timezone || ''
      },
      source: {
        platform: f.platform.trim(),
        url: f.url.trim(),
        entryType: f.entryType || entryTypes[0] || '',
        receivedAt: new Date().toISOString()
      },
      budget: {
        min: p.budget.found ? p.budget.min : 0,
        max: p.budget.found ? p.budget.max : 0,
        type: p.budget.type
      },
      brief: {
        raw: p.text,
        summary: p.summary,
        deadline: p.deadline.date || '',
        deliverables: p.deliverables.slice()
      },
      gaps: buildGaps(p),
      score: { total: sc.total, factors: sc.factors, updatedAt: new Date().toISOString() },
      margin,
      tags,
      notes
    };
  }

  /* ----- рендер результата ----- */

  function renderResult() {
    const st = bodyEl.scrollTop;
    const p = state.parsed;
    if (!p) {
      refs.result.innerHTML = '<div class="lk-empty">Вставьте текст заявки — оценка, красные флаги и вопросы клиенту появятся здесь.</div>';
      bodyEl.scrollTop = st;
      return;
    }
    const sc = ibxScore(p, state.resolved, cfg);
    const verdict = ibxVerdict(sc.total);
    const cur = ibxPick(p.budget.currency, ibxStorage.CURRENCIES, 'USD');
    const qLang = qLangNow();
    const card = 'style="padding:8px 10px;display:flex;flex-direction:column;gap:2px;min-width:0"';
    const cap = 'class="lk-faint" style="font-size:11px;text-transform:none"';

    const budgetHtml = p.budget.found
      ? `<span class="lk-money lk-num">${ibxEsc(p.budget.min && p.budget.min !== p.budget.max ? `${ibxMoney(p.budget.min, cur)} – ${ibxMoney(p.budget.max, cur)}` : ibxMoney(p.budget.max, cur))}</span> <span class="lk-dim">${p.budget.type === 'hourly' ? '/ час' : 'фикс'}</span>`
      : '<span class="lk-warn">не указан</span>';

    let deadlineHtml = '<span class="lk-warn">не указан</span>';
    if (p.deadline.date) {
      let human = p.deadline.date;
      try { human = new Date(`${p.deadline.date}T00:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { /* noop */ }
      deadlineHtml = `<span class="lk-num">${ibxEsc(human)}</span> <span class="lk-dim lk-num">(${p.deadline.days >= 0 ? `через ${p.deadline.days} дн.` : `${Math.abs(p.deadline.days)} дн. назад`})</span>`;
    } else if (p.deadline.urgent) {
      deadlineHtml = '<span class="lk-badge lk-badge--warn">срочно, без даты</span>';
    }

    const stackHtml = p.stack.length
      ? p.stack.map((s) => `<span class="lk-badge">${ibxEsc(s.label)}</span>`).join(' ')
      : '<span class="lk-dim">не указан</span>';

    const rateHtml = p.budget.found
      ? `<span class="lk-money lk-num">≈ ${ibxEsc(ibxMoney(sc.impliedRate, cur))}</span><span class="lk-dim"> / ч</span>`
      : '<span class="lk-dim">нет данных</span>';

    const factorsHtml = Object.keys(IBX_FACTOR_LABELS).map((k) => {
      const v = sc.factors[k];
      return `
        <div style="display:grid;grid-template-columns:minmax(120px,1.2fr) 2fr 34px;gap:8px;align-items:center">
          <span class="lk-dim" style="font-size:12px">${ibxEsc(IBX_FACTOR_LABELS[k])}</span>
          <div style="height:4px;border-radius:2px;overflow:hidden;background:var(--lk-surface-3, rgba(255,255,255,0.08))">
            <div style="height:100%;width:${v}%;background:${ibxBarColor(v)}"></div>
          </div>
          <span class="lk-score lk-num" style="text-align:right;font-variant-numeric:tabular-nums">${v}</span>
        </div>`;
    }).join('');

    const sevBadge = { high: ['lk-badge--bad', 'критично'], medium: ['lk-badge--warn', 'важно'], low: ['', 'желательно'] };

    const flagsHtml = p.flags.length
      ? p.flags.map((f) => {
        const b = sevBadge[f.severity] || sevBadge.low;
        return `
          <li style="display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-top:1px solid var(--lk-border, rgba(255,255,255,0.08))">
            <span class="lk-badge ${b[0]}" style="flex:none">${b[1]}</span>
            <span style="min-width:0">${ibxEsc(f.label)}${f.snippet ? ` <code class="lk-mono lk-faint" style="font-size:11px">«${ibxEsc(f.snippet)}»</code>` : ''}</span>
          </li>`;
      }).join('')
      : '<li class="lk-dim" style="padding:6px 0">Красных флагов не найдено</li>';

    const gapsHtml = p.gaps.length
      ? p.gaps.map((g) => {
        const b = sevBadge[g.severity] || sevBadge.low;
        const done = state.resolved.has(g.id);
        return `
          <li style="display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-top:1px solid var(--lk-border, rgba(255,255,255,0.08));${done ? 'opacity:.55' : ''}">
            <input type="checkbox" data-gap="${ibxEsc(g.id)}" ${done ? 'checked' : ''} aria-label="Вопрос уточнён" style="flex:none;margin-top:3px">
            <span style="min-width:0;flex:1">
              <span class="lk-faint" style="font-size:11px">${ibxEsc(IBX_CAT_LABELS[g.category] || g.category)}</span>
              <span class="lk-badge ${b[0]}" style="margin-left:6px">${b[1]}</span>
              <span style="display:block;${done ? 'text-decoration:line-through' : ''}">${ibxEsc(g.q[qLang] || g.q.en)}</span>
            </span>
          </li>`;
      }).join('')
      : '<li class="lk-dim" style="padding:6px 0">Дыр в ТЗ не найдено</li>';

    const qBtn = (code, label) => `<button type="button" class="lk-segmented__btn${qLang === code ? ' is-active' : ''}" data-act="qlang" data-qlang="${code}" aria-pressed="${qLang === code}">${label}</button>`;

    refs.result.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="lk-card" style="padding:12px;display:flex;flex-direction:column;gap:10px">
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">
            <div style="display:flex;align-items:baseline;gap:4px">
              <span class="lk-score lk-num" style="font-size:34px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;color:${verdict.color}">${sc.total}</span>
              <span class="lk-dim lk-num">/100</span>
            </div>
            <span class="lk-badge ${verdict.cls}">${verdict.label}</span>
            <span class="lk-dim" style="font-size:12px">открытых вопросов: <span class="lk-num">${sc.openGaps}</span></span>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">${factorsHtml}</div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px">
          <div class="lk-card" ${card}><span ${cap}>Бюджет</span><span>${budgetHtml}</span></div>
          <div class="lk-card" ${card}><span ${cap}>Срок</span><span>${deadlineHtml}</span></div>
          <div class="lk-card" ${card}><span ${cap}>Оценка работы</span><span>~<span class="lk-hours lk-num">${p.estHours}</span> ч</span></div>
          <div class="lk-card" ${card}><span ${cap}>Ставка по бюджету</span><span>${rateHtml}</span></div>
          <div class="lk-card" ${card}><span ${cap}>Язык заявки</span><span class="lk-mono">${ibxEsc(p.lang.toUpperCase())}</span></div>
          <div class="lk-card" ${card}><span ${cap}>Стек</span><span style="display:flex;flex-wrap:wrap;gap:4px">${stackHtml}</span></div>
        </div>

        <div class="lk-card" style="padding:10px 12px">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
            <strong style="font-weight:600">Красные флаги</strong>
            <span class="lk-badge ${p.flags.length ? 'lk-badge--warn' : 'lk-badge--ok'} lk-num">${p.flags.length}</span>
          </div>
          <ul style="list-style:none;margin:0;padding:0">${flagsHtml}</ul>
        </div>

        <div class="lk-card" style="padding:10px 12px">
          <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center;margin-bottom:4px">
            <strong style="font-weight:600">Дыры в ТЗ <span class="lk-dim lk-num">(${sc.openGaps}/${p.gaps.length})</span></strong>
            <span class="lk-segmented" role="group" aria-label="Язык вопросов">
              ${qBtn('ru', 'RU')}${qBtn('en', 'EN')}${qBtn('uk', 'UK')}
            </span>
          </div>
          <ul style="list-style:none;margin:0;padding:0">${gapsHtml}</ul>
        </div>

        <div style="position:sticky;bottom:0;display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;padding:8px 0;background:var(--lk-surface, #11141A);border-top:1px solid var(--lk-border, rgba(255,255,255,0.08))">
          <button type="button" class="lk-btn" data-act="copy" ${sc.openGaps ? '' : 'disabled'}>Копировать вопросы</button>
          <button type="button" class="lk-btn" data-act="update-active" ${state.activeDeal ? '' : 'disabled'}>Обновить активную</button>
          <button type="button" class="lk-btn lk-btn--primary" data-act="create" ${state.busy ? 'disabled' : ''}>В работу</button>
        </div>
      </div>`;
    bodyEl.scrollTop = st;
  }

  /* ----- анализ ----- */

  function run() {
    if (destroyed) return;
    const text = state.text.trim();
    if (!text) {
      state.parsed = null;
      state.resolved.clear();
      renderResult();
      return;
    }
    state.parsed = ibxParse(text, cfg);
    const ids = new Set(state.parsed.gaps.map((g) => g.id));
    state.resolved.forEach((id) => { if (!ids.has(id)) state.resolved.delete(id); });
    applyFields(state.parsed);
    renderResult();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 220);
  }

  function setText(value) {
    state.text = value;
    refs.text.value = value;
    saveDraftSoon();
    run();
  }

  function resetForm() {
    state.edited = {};
    state.fields = { name: '', company: '', email: '', platform: '', url: '', entryType: entryTypes[0] || '' };
    Object.keys(refs.fields).forEach((k) => { refs.fields[k].value = state.fields[k] || ''; });
    state.resolved.clear();
    state.qLang = null;
    setText('');
  }

  /* ----- действия ----- */

  async function copyQuestions() {
    const p = state.parsed;
    if (!p) return;
    const lang = qLangNow();
    const open = p.gaps.filter((g) => !state.resolved.has(g.id));
    if (!open.length) { ibxToast('Нет открытых вопросов', 'info'); return; }
    const first = (state.fields.name || '').trim().split(/\s+/)[0] || '';
    const intro = {
      en: `Hi${first ? ` ${first}` : ''}, thanks for the details! Before I can give you an accurate estimate, a few questions:`,
      ru: `Здравствуйте${first ? `, ${first}` : ''}! Спасибо за описание. Чтобы дать точную оценку, уточню несколько моментов:`,
      uk: `Вітаю${first ? `, ${first}` : ''}! Дякую за опис. Щоб дати точну оцінку, уточню кілька моментів:`
    }[lang];
    const outro = { en: 'Thanks!', ru: 'Спасибо!', uk: 'Дякую!' }[lang];
    const body = open.map((g, i) => `${i + 1}. ${g.q[lang] || g.q.en}`).join('\n');
    const out = `${intro}\n\n${body}\n\n${outro}`;
    try {
      await navigator.clipboard.writeText(out);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = out;
      ta.style.cssText = 'position:fixed;opacity:0;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (__) { /* noop */ }
      ta.remove();
    }
    ibxToast('Вопросы клиенту скопированы', 'ok');
  }

  async function createLead() {
    if (!state.parsed || state.busy) return;
    state.busy = true;
    renderResult();
    try {
      const deal = await ibxStorage.createDeal(buildPartial());
      const id = deal && typeof deal === 'object' ? deal.id : deal;
      if (id) await ctx.setActiveLeadId(id);
      ibxToast('Заявка взята в работу — сделка создана', 'ok');
      state.busy = false;
      try { localStorage.removeItem(LS_KEY); } catch (_) { /* noop */ }
      resetForm();
    } catch (err) {
      state.busy = false;
      renderResult();
      ibxToast(`Не удалось создать сделку: ${err && err.message ? err.message : err}`, 'error');
    }
  }

  async function updateActive() {
    const d = state.activeDeal;
    if (!d || !state.parsed) return;
    try {
      const part = buildPartial();
      const patch = {
        language: part.language,
        source: { platform: part.source.platform, url: part.source.url, entryType: part.source.entryType },
        brief: part.brief,
        gaps: part.gaps,
        score: part.score
      };
      if (state.parsed.budget.found) patch.budget = part.budget;
      if (part.tags.length) patch.tags = Array.from(new Set([...(d.tags || []), ...part.tags]));
      await ibxStorage.updateDeal(d.id, patch);
      ibxToast('Активная сделка обновлена по разбору', 'ok');
    } catch (err) {
      ibxToast(`Не удалось обновить сделку: ${err && err.message ? err.message : err}`, 'error');
    }
  }

  /* ----- события ----- */

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t === refs.text) {
      state.text = t.value;
      saveDraftSoon();
      schedule();
      return;
    }
    const key = t && t.dataset && t.dataset.field;
    if (key && key !== 'entryType') {
      state.fields[key] = t.value;
      state.edited[key] = true;
    }
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.field === 'entryType') {
      state.fields.entryType = t.value;
      state.edited.entryType = true;
      return;
    }
    if (t && t.dataset && t.dataset.gap) {
      if (t.checked) state.resolved.add(t.dataset.gap);
      else state.resolved.delete(t.dataset.gap);
      renderResult();
    }
  });

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    if (act === 'sample') {
      state.edited = {};
      setText(IBX_SAMPLE);
    } else if (act === 'clear') {
      resetForm();
    } else if (act === 'from-active') {
      const raw = state.activeDeal && state.activeDeal.brief && state.activeDeal.brief.raw;
      if (!raw) { ibxToast('В активной сделке нет исходного текста заявки', 'warn'); return; }
      state.edited = {};
      setText(raw);
    } else if (act === 'qlang') {
      state.qLang = btn.dataset.qlang;
      renderResult();
    } else if (act === 'copy') {
      copyQuestions();
    } else if (act === 'create') {
      createLead();
    } else if (act === 'update-active') {
      updateActive();
    }
  });

  /* ----- инициализация ----- */

  try {
    const draft = localStorage.getItem(LS_KEY);
    if (draft) { state.text = draft; refs.text.value = draft; }
  } catch (_) { /* noop */ }

  Promise.resolve()
    .then(() => ibxStorage.getSettings())
    .then((s) => {
      if (destroyed) return;
      cfg = ibxCfg(s);
      if (state.text.trim()) run();
    })
    .catch(() => {});

  Promise.resolve()
    .then(() => ctx.getActiveLead())
    .then((d) => {
      if (destroyed) return;
      state.activeDeal = d || null;
      updateFromActiveBtn();
      if (state.parsed) renderResult();
    })
    .catch(() => {});

  if (state.text.trim()) run();
  else renderResult();

  return {
    onLeadChange(id, deal) {
      if (destroyed) return;
      state.activeDeal = deal || null;
      updateFromActiveBtn();
      if (state.parsed) renderResult();
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      clearTimeout(saveTimer);
      try {
        if (state.text.trim()) localStorage.setItem(LS_KEY, state.text);
      } catch (_) { /* noop */ }
      root.remove();
    }
  };
}

export function register(wm) {
  wm.registerWindow('inbox', {
    title: 'Входящие',
    minW: 360,
    minH: 300,
    defaultW: 560,
    defaultH: 600,
    mount: ibxMount
  });
}

export default register;
