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
