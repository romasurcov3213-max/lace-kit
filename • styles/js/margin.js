/* ============================================================
   lace kit · replies — генератор откликов EN / UK / RU
   Форматы: сообщение в личку, развёрнутый отклик на биржу,
   фоллоу-ап через 3 дня.
   Движки: офлайн (без ключа) · OpenRouter · Gemini (BYOK).
   Контракт schemaVersion: 2, поле deal.replies:
   [{ id, kind, lang, tone, text, entryType, engine,
      createdAt, sentAt, followUpAt, outcome }]
   Тип захода хранится в deal.source.entryType и копируется в
   каждый отклик для аналитики конверсии.
   Профиль и настройки — в localStorage; API-ключи — только в
   браузере, запросы уходят напрямую провайдеру.
   ============================================================ */

import * as rpStorage from './storage.js';

const RP_LS = rpStorage.LS_PREFIX || 'lacekit:v2:';
const RP_SETTINGS_KEY = `${RP_LS}repliesSettings`;
const RP_KEYS_KEY = `${RP_LS}repliesKeys`;
const RP_DAY = 864e5;
const RP_FOLLOWUP_DAYS = 3;
const RP_AI_TIMEOUT = 60000;

const RP_LANGS = [
  { code: 'en', label: 'EN', name: 'English', locale: 'en-US' },
  { code: 'uk', label: 'UK', name: 'Ukrainian', locale: 'uk-UA' },
  { code: 'ru', label: 'RU', name: 'Russian', locale: 'ru-RU' }
];

const RP_KINDS = [
  { key: 'dm', label: 'Личка', badge: 'Личка' },
  { key: 'bid', label: 'Отклик на бирже', badge: 'Биржа' },
  { key: 'followup', label: 'Фоллоу-ап +3 дня', badge: 'Фоллоу-ап' }
];

const RP_TONES = [
  { key: 'business', label: 'Деловой' },
  { key: 'friendly', label: 'Дружелюбный' },
  { key: 'concise', label: 'Лаконичный' }
];

const RP_ENGINES = [
  { key: 'offline', label: 'Офлайн' },
  { key: 'openrouter', label: 'OpenRouter' },
  { key: 'gemini', label: 'Gemini' }
];

const RP_ENGINE_LABEL = { offline: 'офлайн', openrouter: 'OpenRouter', gemini: 'Gemini' };

const RP_ENTRY_LABELS = {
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

const RP_DEFAULTS = {
  profile: { name: '', role: '', years: '', portfolio: '', avail: '', proof: '', gender: 'm' },
  ai: { orModel: 'openai/gpt-4o-mini', gmModel: 'gemini-2.0-flash' },
  prefs: { engine: 'offline', tone: 'business', kind: 'dm' }
};

const RP_STACK = [
  ['Shopify', 'shopify'], ['WooCommerce', 'woo\\s?commerce'], ['WordPress', 'wordpress'],
  ['Webflow', 'webflow'], ['Wix', 'wix'], ['Squarespace', 'squarespace'], ['Tilda', 'tilda'],
  ['React', 'react'], ['Next.js', 'next\\.?js'], ['Vue', 'vue(?:\\.?js)?'], ['Angular', 'angular'],
  ['Node.js', 'node\\.?js'], ['TypeScript', 'typescript'], ['Python', 'python'], ['Django', 'django'],
  ['Laravel', 'laravel'], ['PHP', 'php'], ['Figma', 'figma'], ['Stripe', 'stripe'],
  ['Klaviyo', 'klaviyo'], ['HubSpot', 'hubspot'], ['Zapier', 'zapier'], ['Airtable', 'airtable'],
  ['Telegram', 'telegram'], ['Flutter', 'flutter']
].map(([label, src]) => [label, new RegExp(`(?<![a-z0-9])${src}(?![a-z0-9])`, 'i')]);

/* ---------- банк вопросов клиенту ---------- */

const RP_Q = {
  budget: {
    en: 'What budget range do you have in mind?',
    ru: 'На какой бюджет вы рассчитываете?',
    uk: 'На який бюджет ви розраховуєте?'
  },
  deadline: {
    en: 'Is there a hard deadline (launch, event, campaign)?',
    ru: 'Есть ли жёсткий дедлайн (запуск, мероприятие, кампания)?',
    uk: 'Чи є жорсткий дедлайн (запуск, подія, кампанія)?'
  },
  deliverables: {
    en: 'Which pages, features and deliverables are must-haves for the first release?',
    ru: 'Какие страницы, функции и результаты обязательны для первого релиза?',
    uk: 'Які сторінки, функції та результати обов’язкові для першого релізу?'
  },
  goals: {
    en: 'What is the main goal of the project, and who is the audience?',
    ru: 'Какова главная цель проекта и кто ваша аудитория?',
    uk: 'Яка головна мета проєкту і хто ваша аудиторія?'
  },
  content: {
    en: 'Who provides the copy and images, and what state are they in?',
    ru: 'Кто предоставляет тексты и изображения и в каком они состоянии?',
    uk: 'Хто надає тексти та зображення і в якому вони стані?'
  },
  design: {
    en: 'Do you already have designs or brand guidelines?',
    ru: 'Есть ли готовый дизайн или брендбук?',
    uk: 'Чи є готовий дизайн або брендбук?'
  },
  tech: {
    en: 'Is there a preferred platform or an existing system this must fit into?',
    ru: 'Есть ли предпочтительная платформа или система, в которую нужно встроиться?',
    uk: 'Чи є бажана платформа або система, у яку потрібно вбудуватися?'
  },
  integrations: {
    en: 'Which external systems need integrating, and is API documentation available?',
    ru: 'С какими внешними системами нужна интеграция и есть ли документация API?',
    uk: 'З якими зовнішніми системами потрібна інтеграція і чи є документація API?'
  },
  revisions: {
    en: 'How many revision rounds do you expect, and who consolidates feedback?',
    ru: 'Сколько кругов правок вы ожидаете и кто собирает обратную связь?',
    uk: 'Скільки раундів правок ви очікуєте і хто збирає зворотний зв’язок?'
  },
  decision: {
    en: 'Who makes the final decisions and approves the work?',
    ru: 'Кто принимает финальные решения и утверждает работу?',
    uk: 'Хто ухвалює фінальні рішення і затверджує роботу?'
  },
  payment: {
    en: 'What payment terms work for you (deposit, milestones)?',
    ru: 'Какие условия оплаты вам подходят (предоплата, этапы)?',
    uk: 'Які умови оплати вам підходять (передоплата, етапи)?'
  },
  access: {
    en: 'Can you share access to the current site and hosting?',
    ru: 'Можете предоставить доступ к текущему сайту и хостингу?',
    uk: 'Чи можете надати доступ до поточного сайту та хостингу?'
  },
  languages: {
    en: 'Which languages are required, and who provides translations?',
    ru: 'Какие языки нужны и кто предоставляет переводы?',
    uk: 'Які мови потрібні і хто надає переклади?'
  },
  support: {
    en: 'Do you need hosting or support after launch?',
    ru: 'Нужны ли хостинг или поддержка после запуска?',
    uk: 'Чи потрібні хостинг або підтримка після запуску?'
  },
  metrics: {
    en: 'How will you measure success?',
    ru: 'Как вы будете оценивать успех?',
    uk: 'Як ви оцінюватимете успіх?'
  },
  communication: {
    en: 'Which channel and working hours work best for you?',
    ru: 'Какой канал связи и рабочие часы вам удобны?',
    uk: 'Який канал зв’язку та робочі години вам зручні?'
  }
};

/* ---------- утилиты ---------- */

const rpEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const rpArr = (v) => (Array.isArray(v) ? v : []);
const rpToast = (message, type = 'info') => {
  try { window.dispatchEvent(new CustomEvent('lk:toast', { detail: { message, type } })); } catch (_) { /* noop */ }
};

function rpRead(key, store) {
  try {
    const raw = (store || localStorage).getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function rpWrite(key, value, store) {
  try { (store || localStorage).setItem(key, JSON.stringify(value)); } catch (_) { /* noop */ }
}

function rpRemove(key, store) {
  try { (store || localStorage).removeItem(key); } catch (_) { /* noop */ }
}

function rpHash(str) {
  let h = 2166136261;
  const s = String(str);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rpDot(s) {
  const v = String(s || '').trim();
  if (!v) return '';
  return /[.!?…»)"]$/.test(v) ? v : `${v}.`;
}

function rpPlural(n, forms) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b === 1) return forms[0];
  if (b >= 2 && b <= 4) return forms[1];
  return forms[2];
}

function rpLangOf(deal) {
  const l = String((deal && deal.language) || '').toLowerCase().slice(0, 2);
  if (l === 'ua') return 'uk';
  return l === 'ru' || l === 'uk' || l === 'en' ? l : 'en';
}

function rpLocale(lang) {
  const f = RP_LANGS.find((l) => l.code === lang);
  return f ? f.locale : 'en-US';
}

function rpEntryClass(v) {
  const s = String(v || '').toLowerCase();
  if (/invit/.test(s)) return 'invite';
  if (/cold|outbound/.test(s)) return 'cold';
  if (/refer|warm|recommend/.test(s)) return 'referral';
  if (/repeat|return/.test(s)) return 'repeat';
  if (/job|post|proposal|bid|vacanc/.test(s)) return 'job';
  return 'inbound';
}

function rpFmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  } catch (_) {
    return d.toISOString().slice(0, 10);
  }
}

function rpNewId() {
  return `rep_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function rpReplies(deal) {
  return rpArr(deal && deal.replies)
    .filter((r) => r && typeof r === 'object' && typeof r.text === 'string' && r.text.trim())
    .map((r) => ({
      id: r.id || rpNewId(),
      kind: r.kind || 'dm',
      lang: r.lang || 'en',
      tone: r.tone || 'business',
      text: r.text,
      entryType: r.entryType || '',
      engine: r.engine || 'offline',
      createdAt: r.createdAt || '',
      sentAt: r.sentAt || '',
      followUpAt: r.followUpAt || '',
      outcome: r.outcome || ''
    }));
}

function rpTopic(title, lang) {
  let t = String(title || '').replace(/["«»“”„]/g, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/[\s:;,.!?—-]+$/, '');
  if (t.length > 80) t = `${t.slice(0, 79).replace(/\s+\S*$/, '')}…`;
  if (t) return t;
  return { en: 'your project', ru: 'ваш проект', uk: 'ваш проєкт' }[lang] || 'your project';
}

function rpQuestions(deal, lang, max) {
  const gaps = rpArr(deal && deal.gaps).filter((g) => g && typeof g === 'object');
  const rank = { high: 0, medium: 1, low: 2 };
  const open = gaps
    .filter((g) => !g.resolved)
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3));
  const out = [];
  const seen = new Set();
  const take = (q) => {
    if (!q || seen.has(q) || out.length >= max) return;
    seen.add(q);
    out.push(q);
  };
  for (const g of open) {
    const cat = String(g.category || '');
    let q = RP_Q[cat] && RP_Q[cat][lang];
    if (!q && g.question && rpLangOf(deal) === lang) q = String(g.question);
    take(q);
  }
  if (!out.length && !gaps.length) {
    take(RP_Q.goals[lang]);
    take(RP_Q.deliverables[lang]);
  }
  return out;
}

/* ---------- контекст для генераторов ---------- */

function rpCtx(deal, o) {
  const lang = o.lang;
  const brief = (deal && deal.brief) || {};
  const client = (deal && deal.client) || {};
  const prof = o.profile || RP_DEFAULTS.profile;
  const first = String(client.name || '').trim().split(/\s+/)[0] || '';
  const partsAll = rpArr(brief.deliverables)
    .map((s) => String(s || '').replace(/[\s.;,]+$/, '').trim().slice(0, 70))
    .filter(Boolean)
    .slice(0, 5);
  const parts = partsAll.slice(0, 3);
  const hay = `${deal.title || ''} ${brief.raw || ''} ${partsAll.join(' ')}`;
  const stack = RP_STACK.filter(([, re]) => re.test(hay)).map(([label]) => label).slice(0, 4);
  const integ = /stripe|paypal|\bapi\b|crm|integrat|klaviyo|zapier|webhook|интеграц|інтеграц|платёж|платіж/i.test(hay);

  let deadlineStr = '';
  let days = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(brief.deadline || ''))) {
    const dt = new Date(`${brief.deadline}T00:00:00`);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (!Number.isNaN(dt.getTime())) {
      days = Math.round((dt.getTime() - today.getTime()) / RP_DAY);
      if (days >= 0) {
        const sameYear = dt.getFullYear() === today.getFullYear();
        try {
          deadlineStr = dt.toLocaleDateString(rpLocale(lang), sameYear
            ? { day: 'numeric', month: 'long' }
            : { day: 'numeric', month: 'long', year: 'numeric' });
        } catch (_) {
          deadlineStr = brief.deadline;
        }
      }
    }
  }

  const b = (deal && deal.budget) || {};
  const bMin = Number(b.min) || 0;
  const bMax = Number(b.max) || 0;
  let budgetStr = '';
  if (bMin || bMax) {
    const cur = deal.currency || 'USD';
    const fmt = (n) => {
      try {
        return new Intl.NumberFormat(rpLocale(lang), { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n);
      } catch (_) {
        return `${Math.round(n)} ${cur}`;
      }
    };
    budgetStr = bMin && bMax && bMin !== bMax ? `${fmt(bMin)}–${fmt(bMax)}` : fmt(bMax || bMin);
    if (b.type === 'hourly') budgetStr += { en: '/h', ru: '/ч', uk: '/год' }[lang];
  }

  const yearsN = Math.round(parseFloat(String(prof.years || '').replace(',', '.')) || 0);
  let yearsStr = '';
  if (yearsN > 0) {
    if (lang === 'en') yearsStr = `${yearsN} ${yearsN === 1 ? 'year' : 'years'}`;
    else if (lang === 'ru') yearsStr = `${yearsN} ${rpPlural(yearsN, ['год', 'года', 'лет'])}`;
    else yearsStr = `${yearsN} ${rpPlural(yearsN, ['рік', 'роки', 'років'])}`;
  }

  const female = prof.gender === 'f';
  return {
    lang,
    tone: o.tone,
    kind: o.kind,
    v: Math.max(0, o.variant || 0),
    seed: rpHash(`${deal.id || ''}|${o.kind}|${lang}`) % 97,
    first,
    company: String(client.company || '').trim(),
    topic: rpTopic(deal.title, lang),
    parts,
    partsAll,
    partsStr: parts.join(', '),
    stack,
    stackStr: stack.join(', '),
    integ,
    deadlineStr,
    days,
    tight: days != null && days >= 0 && days < 7,
    budgetStr,
    cls: rpEntryClass(o.entryType || (deal.source && deal.source.entryType)),
    me: String(prof.name || '').trim(),
    role: String(prof.role || '').trim(),
    years: yearsN,
    yearsStr,
    proof: String(prof.proof || '').trim(),
    portfolio: String(prof.portfolio || '').trim(),
    avail: String(prof.avail || '').trim(),
    extra: String(o.extra || '').trim(),
    g: (m, f) => (female ? f : m)
  };
}

const rpPickV = (arr, c, salt) => arr[(c.seed + c.v + salt) % arr.length];

/* ---------- офлайн-шаблоны ---------- */

const RP_T = {
  en: {
    hello: (c) => (c.tone === 'business'
      ? (c.first ? `Hello ${c.first},` : 'Hello,')
      : (c.first ? `Hi ${c.first},` : 'Hi there,')),
    sign: (c) => `${c.tone === 'business' ? 'Best regards' : 'Best'}${c.me ? `,\n${c.me}` : ''}`,
    open: (c) => {
      const t = c.topic;
      return {
        invite: [`Thanks for the invitation to "${t}".`, `Thank you for inviting me to "${t}" — happy to take a look.`],
        inbound: [`Thanks for reaching out about "${t}".`, `Thanks for your message about "${t}".`],
        job: [`Your post "${t}" caught my attention.`, `I read your post "${t}" carefully.`],
        cold: [`I'm reaching out about "${t}" — I think I can help.`, `A quick note about "${t}", where I think I can be useful.`],
        referral: [`I was recommended to you for "${t}", so I'll get straight to the point.`],
        repeat: [`Great to be in touch again about "${t}".`]
      };
    },
    understand: (c) => (c.parts.length
      ? `As I understand it, the core is ${c.partsStr}${c.stackStr ? ` (${c.stackStr})` : ''}.`
      : "Before suggesting anything, I'd like to clarify the goal and scope."),
    proof: (c) => {
      const role = c.role
        ? `I'm a ${c.role}${c.years ? ` with ${c.yearsStr} of experience` : ''}.`
        : (c.years ? `I have ${c.yearsStr} of experience.` : '');
      return [role, rpDot(c.proof)].filter(Boolean).join(' ');
    },
    port: (c) => (c.portfolio ? `Portfolio: ${c.portfolio}` : ''),
    ask: (c, qs) => {
      if (!qs.length) return '';
      if (qs.length === 1) return `One quick question: ${qs[0]}`;
      return `A couple of quick questions: ${qs.map((q, i) => `${i + 1}) ${q}`).join(' ')}`;
    },
    cta: (c) => (c.tone === 'business'
      ? "If it makes sense, I can send a short plan and estimate within a day. Would a 15-minute call work?"
      : "Happy to hop on a quick 15-minute call or keep it here — whatever is easier for you."),
    ctaShort: () => 'I can send a plan and estimate within a day — does that work?',
    bidIntro: () => "Here is how I would approach it.",
    L: {
      understood: 'What I understood:',
      approach: "How I'd work:",
      why: 'Why me:',
      questions: 'Before I fix a price, I need to clarify:'
    },
    steps: (c) => [
      'Short discovery call: confirm goals, scope, content and access.',
      c.parts.length ? `Build the core: ${c.partsStr}.` : 'Build the core deliverables.',
      c.integ ? 'Set up and test the integrations.' : '',
      'One structured review round with consolidated feedback, then testing.',
      'Launch and handover with short documentation.'
    ].filter(Boolean),
    timeline: (c) => (c.deadlineStr
      ? `Timeline: I'll plan backwards from ${c.deadlineStr}.${c.tight ? " With a deadline this close, I'd need to start right away and lock the scope early." : ''}`
      : "Timeline: I'll confirm it once the scope is clarified."),
    budgetLine: (c) => `I'll fit the scope to your budget of ${c.budgetStr} and flag anything that would go beyond it.`,
    scopeGuard: () => 'The scope will be fixed in writing before I start, with an agreed number of revision rounds.',
    bidCta: () => 'If this matches what you have in mind, I can send a fixed-price proposal after your answers.',
    fuOpen: (c) => ({
      default: [`Following up on my message about "${c.topic}" — did you get a chance to look at it?`, `Just circling back on "${c.topic}" in case my earlier message got buried.`],
      job: [`Following up on my proposal for "${c.topic}" — happy to answer any questions.`],
      cold: [`Just a quick follow-up on my note about "${c.topic}".`]
    }),
    fuValue: (c, qs) => (qs.length
      ? `One thing worth settling early: ${qs[0]}`
      : 'If it helps, I can send a short plan with a rough estimate.'),
    fuOut: (c) => (c.tone === 'business'
      ? "If the timing isn't right, no problem — just let me know and I won't keep following up."
      : "If priorities have changed, totally fine — just tell me and I'll stop pinging.")
  },

  ru: {
    hello: (c) => (c.tone === 'business'
      ? (c.first ? `Здравствуйте, ${c.first}!` : 'Здравствуйте!')
      : (c.first ? `Добрый день, ${c.first}!` : 'Добрый день!')),
    sign: (c) => `${c.tone === 'business' ? 'С уважением' : 'Хорошего дня'}${c.me ? `,\n${c.me}` : ''}`,
    open: (c) => {
      const t = c.topic;
      const g = c.g;
      return {
        invite: [`Спасибо за приглашение в проект «${t}».`, `Благодарю за приглашение — проект «${t}» мне интересен.`],
        inbound: [`Спасибо, что написали по проекту «${t}».`, `Благодарю за обращение по проекту «${t}».`],
        job: [`Ваше описание «${t}» привлекло моё внимание.`, `Внимательно прочита${g('л', 'ла')} ваше описание «${t}».`],
        cold: [`Пишу коротко по проекту «${t}» — думаю, смогу быть полезн${g('ым', 'ой')}.`, `Небольшое сообщение по проекту «${t}»: кажется, я могу помочь.`],
        referral: [`Меня рекомендовали вам по проекту «${t}», поэтому сразу к делу.`],
        repeat: [`Рад${g('', 'а')} снова быть на связи по проекту «${t}».`]
      };
    },
    understand: (c) => (c.parts.length
      ? `Насколько я понимаю, суть задачи — ${c.partsStr}${c.stackStr ? ` (${c.stackStr})` : ''}.`
      : 'Прежде чем что-то предлагать, хочу уточнить цель и объём работ.'),
    proof: (c) => {
      const role = c.role
        ? `Я — ${c.role}${c.years ? `, опыт — ${c.yearsStr}` : ''}.`
        : (c.years ? `Опыт — ${c.yearsStr}.` : '');
      return [role, rpDot(c.proof)].filter(Boolean).join(' ');
    },
    port: (c) => (c.portfolio ? `Портфолио: ${c.portfolio}` : ''),
    ask: (c, qs) => {
      if (!qs.length) return '';
      if (qs.length === 1) return `Один быстрый вопрос: ${qs[0]}`;
      return `Пара быстрых вопросов: ${qs.map((q, i) => `${i + 1}) ${q}`).join(' ')}`;
    },
    cta: (c) => (c.tone === 'business'
      ? 'Если уместно, пришлю короткий план и оценку в течение суток. Удобен созвон на 15 минут?'
      : 'Могу созвониться на 15 минут или ответить здесь — как вам удобнее.'),
    ctaShort: () => 'Пришлю план и оценку в течение суток — подойдёт?',
    bidIntro: (c) => `Вот как я подош${c.g('ёл', 'ла')} бы к задаче.`,
    L: {
      understood: `Что я понял${''}:`,
      approach: 'Как я буду работать:',
      why: 'Почему я:',
      questions: 'Перед тем как назвать фиксированную цену, нужно уточнить:'
    },
    steps: (c) => [
      'Короткий созвон: уточняем цели, объём, контент и доступы.',
      c.parts.length ? `Делаю основу: ${c.partsStr}.` : 'Делаю основные части проекта.',
      c.integ ? 'Настраиваю и тестирую интеграции.' : '',
      'Один структурированный круг правок с единым списком замечаний, затем тестирование.',
      'Запуск и передача проекта с краткой инструкцией.'
    ].filter(Boolean),
    timeline: (c) => (c.deadlineStr
      ? `Сроки: планирую работу от даты ${c.deadlineStr}.${c.tight ? ' При таком близком дедлайне нужно стартовать сразу и рано зафиксировать объём.' : ''}`
      : 'Сроки: назову после уточнения объёма.'),
    budgetLine: (c) => `Я подстрою объём под ваш бюджет (${c.budgetStr}) и заранее отмечу всё, что за него выходит.`,
    scopeGuard: () => 'Объём работ фиксируется письменно до старта, с оговорённым числом кругов правок.',
    bidCta: () => 'Если это совпадает с вашими ожиданиями, после ваших ответов пришлю предложение с фиксированной ценой.',
    fuOpen: (c) => ({
      default: [`Возвращаюсь к своему сообщению по проекту «${c.topic}» — удалось ли вам его посмотреть?`, `Напоминаю о себе по проекту «${c.topic}» на случай, если сообщение затерялось.`],
      job: [`Возвращаюсь к своему отклику на «${c.topic}» — готов${c.g('', 'а')} ответить на любые вопросы.`],
      cold: [`Коротко возвращаюсь к своему письму по проекту «${c.topic}».`]
    }),
    fuValue: (c, qs) => (qs.length
      ? `Один момент, который стоит решить заранее: ${qs[0]}`
      : 'Если удобно, пришлю короткий план с примерной оценкой.'),
    fuOut: (c) => (c.tone === 'business'
      ? 'Если сейчас не до этого — не проблема, просто дайте знать, и я не буду больше напоминать.'
      : 'Если приоритеты изменились — всё нормально, просто напишите, и я не буду беспокоить.')
  },

  uk: {
    hello: (c) => (c.tone === 'business'
      ? (c.first ? `Вітаю, ${c.first}!` : 'Вітаю!')
      : (c.first ? `Добрий день, ${c.first}!` : 'Добрий день!')),
    sign: (c) => `${c.tone === 'business' ? 'З повагою' : 'Гарного дня'}${c.me ? `,\n${c.me}` : ''}`,
    open: (c) => {
      const t = c.topic;
      const g = c.g;
      return {
        invite: [`Дякую за запрошення до проєкту «${t}».`, `Вдячн${g('ий', 'а')} за запрошення — проєкт «${t}» мені цікавий.`],
        inbound: [`Дякую, що написали щодо проєкту «${t}».`, `Дякую за звернення щодо проєкту «${t}».`],
        job: [`Ваш опис «${t}» привернув мою увагу.`, `Уважно прочитав${g('', 'ла')} ваш опис «${t}».`],
        cold: [`Пишу коротко щодо проєкту «${t}» — гадаю, зможу бути корисн${g('им', 'ою')}.`, `Невелике повідомлення щодо «${t}»: здається, я можу допомогти.`],
        referral: [`Мене порекомендували вам щодо проєкту «${t}», тож одразу до справи.`],
        repeat: [`Рад${g('ий', 'а')} знову бути на зв’язку щодо проєкту «${t}».`]
      };
    },
    understand: (c) => (c.parts.length
      ? `Наскільки я розумію, суть задачі — ${c.partsStr}${c.stackStr ? ` (${c.stackStr})` : ''}.`
      : 'Перш ніж щось пропонувати, хочу уточнити мету й обсяг робіт.'),
    proof: (c) => {
      const role = c.role
        ? `Я — ${c.role}${c.years ? `, досвід — ${c.yearsStr}` : ''}.`
        : (c.years ? `Досвід — ${c.yearsStr}.` : '');
      return [role, rpDot(c.proof)].filter(Boolean).join(' ');
    },
    port: (c) => (c.portfolio ? `Портфоліо: ${c.portfolio}` : ''),
    ask: (c, qs) => {
      if (!qs.length) return '';
      if (qs.length === 1) return `Одне швидке запитання: ${qs[0]}`;
      return `Кілька швидких запитань: ${qs.map((q, i) => `${i + 1}) ${q}`).join(' ')}`;
    },
    cta: (c) => (c.tone === 'business'
      ? 'Якщо доречно, надішлю короткий план і оцінку протягом доби. Зручно зідзвонитися на 15 хвилин?'
      : 'Можу зідзвонитися на 15 хвилин або відповісти тут — як вам зручніше.'),
    ctaShort: () => 'Надішлю план і оцінку протягом доби — підійде?',
    bidIntro: (c) => `Ось як я підійш${c.g('ов', 'ла')} би до задачі.`,
    L: {
      understood: 'Що я зрозумів(ла):',
      approach: 'Як я працюватиму:',
      why: 'Чому я:',
      questions: 'Перш ніж назвати фіксовану ціну, потрібно уточнити:'
    },
    steps: (c) => [
      'Короткий дзвінок: уточнюємо цілі, обсяг, контент і доступи.',
      c.parts.length ? `Роблю основу: ${c.partsStr}.` : 'Роблю основні частини проєкту.',
      c.integ ? 'Налаштовую та тестую інтеграції.' : '',
      'Один структурований раунд правок з єдиним списком зауважень, потім тестування.',
      'Запуск і передача проєкту з короткою інструкцією.'
    ].filter(Boolean),
    timeline: (c) => (c.deadlineStr
      ? `Терміни: планую роботу від дати ${c.deadlineStr}.${c.tight ? ' За такого близького дедлайну потрібно стартувати одразу й рано зафіксувати обсяг.' : ''}`
      : 'Терміни: назву після уточнення обсягу.'),
    budgetLine: (c) => `Я підлаштую обсяг під ваш бюджет (${c.budgetStr}) і заздалегідь позначу все, що виходить за його межі.`,
    scopeGuard: () => 'Обсяг робіт фіксується письмово до старту, із домовленою кількістю раундів правок.',
    bidCta: () => 'Якщо це збігається з вашими очікуваннями, після ваших відповідей надішлю пропозицію з фіксованою ціною.',
    fuOpen: (c) => ({
      default: [`Повертаюся до свого повідомлення щодо проєкту «${c.topic}» — чи вдалося вам його переглянути?`, `Нагадую про себе щодо «${c.topic}» на випадок, якщо повідомлення загубилося.`],
      job: [`Повертаюся до свого відгуку на «${c.topic}» — готов${c.g('ий', 'а')} відповісти на будь-які запитання.`],
      cold: [`Коротко повертаюся до свого листа щодо проєкту «${c.topic}».`]
    }),
    fuValue: (c, qs) => (qs.length
      ? `Один момент, який варто вирішити заздалегідь: ${qs[0]}`
      : 'Якщо зручно, надішлю короткий план із орієнтовною оцінкою.'),
    fuOut: (c) => (c.tone === 'business'
      ? 'Якщо зараз не на часі — не проблема, просто дайте знати, і я більше не нагадуватиму.'
      : 'Якщо пріоритети змінилися — все гаразд, просто напишіть, і я не турбуватиму.')
  }
};

RP_T.ru.L.understood = 'Что я понял(а):';

/* ---------- офлайн-генератор ---------- */

function rpOffline(deal, o) {
  const c = rpCtx(deal, o);
  const T = RP_T[o.lang] || RP_T.en;
  const hello = T.hello(c);
  const sign = T.sign(c);
  const extra = c.extra ? rpDot(c.extra) : '';
  const concise = c.tone === 'concise';
  const pickOpen = (salt) => {
    const m = T.open(c);
    return rpPickV(m[c.cls] || m.inbound, c, salt);
  };

  if (o.kind === 'followup') {
    const m = T.fuOpen(c);
    const arr = m[c.cls] || (c.cls === 'job' ? m.job : c.cls === 'cold' ? m.cold : null) || m.default;
    const qs = rpQuestions(deal, o.lang, 1);
    const body = [rpPickV(arr, c, 1)];
    if (!concise) body.push(T.fuValue(c, qs));
    if (extra) body.push(extra);
    return [hello, body.join(' '), T.fuOut(c), sign].filter(Boolean).join('\n\n');
  }

  if (o.kind === 'bid') {
    const qs = rpQuestions(deal, o.lang, 3);
    const blocks = [hello, `${pickOpen(0)} ${T.bidIntro(c)}`];
    if (c.partsAll.length) {
      blocks.push(`${T.L.understood}\n${c.partsAll.map((p) => `- ${p}`).join('\n')}`);
    } else {
      blocks.push(T.understand(c));
    }
    if (!concise) {
      blocks.push(`${T.L.approach}\n${T.steps(c).map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
    }
    blocks.push(T.timeline(c));
    if (c.budgetStr) blocks.push(T.budgetLine(c));
    if (!concise) {
      const why = [T.proof(c), T.port(c)].filter(Boolean).join('\n');
      if (why) blocks.push(`${T.L.why}\n${why}`);
    }
    if (extra) blocks.push(extra);
    if (qs.length) blocks.push(`${T.L.questions}\n${qs.map((q, i) => `${i + 1}. ${q}`).join('\n')}`);
    if (!concise) blocks.push(T.scopeGuard(c));
    blocks.push(T.bidCta(c));
    blocks.push(sign);
    return blocks.filter(Boolean).join('\n\n');
  }

  const qs = rpQuestions(deal, o.lang, 2);
  const build = (withProof) => {
    const p1 = [pickOpen(0), T.understand(c)];
    if (withProof && !concise) {
      p1.push(T.proof(c));
      p1.push(T.port(c));
    }
    if (extra) p1.push(extra);
    const cta = concise
      ? T.ctaShort(c)
      : [T.cta(c), c.avail ? rpDot(c.avail) : ''].filter(Boolean).join(' ');
    return [hello, p1.filter(Boolean).join(' '), T.ask(c, qs), cta, sign].filter(Boolean).join('\n\n');
  };
  let text = build(true);
  if (text.length > 720 && !concise) text = build(false);
  return text;
}

/* ---------- ИИ: промпт и вызовы ---------- */

function rpPrompt(deal, o) {
  const c = rpCtx(deal, o);
  const lang = RP_LANGS.find((l) => l.code === o.lang) || RP_LANGS[0];
  const brief = (deal && deal.brief) || {};
  const kindSpec = {
    dm: 'A short direct message: 450–700 characters, 3–5 sentences, no bullet points, exactly one clarifying question.',
    bid: 'A detailed proposal for a freelance marketplace: 1200–1800 characters. Include: what you understood, the approach in 3–5 short numbered steps, relevant experience (only from the profile), timeline, up to 3 clarifying questions, one clear next step.',
    followup: 'A follow-up sent 3 days after the first message got no reply: 200–400 characters, polite, adds one useful thought, gives an easy way to decline, no guilt-tripping.'
  }[o.kind];
  const toneSpec = {
    business: 'professional and polite, no slang',
    friendly: 'warm, human and relaxed, but still professional',
    concise: 'very concise and direct, no filler'
  }[o.tone];
  const entry = {
    invite: 'The client invited the freelancer to this project.',
    inbound: 'The client contacted the freelancer first.',
    job: 'The freelancer is replying to a public job post.',
    cold: 'This is a cold outreach: the client did not ask for it, so be respectful and specific.',
    referral: 'The freelancer was recommended to the client.',
    repeat: 'This is a returning client.'
  }[c.cls];

  const system = [
    'You draft messages for an independent freelancer who writes to a potential client.',
    `Write the message in ${lang.name}. Output only the message text: plain text, no markdown, no subject line, no preface, no quotes around it.`,
    `Tone: ${toneSpec}.`,
    `Format: ${kindSpec}`,
    'Rules: be specific to the brief; no flattery or buzzwords; never invent experience, numbers, clients, links or availability — use only facts from the freelancer profile; do not name a price unless a budget is given, and never promise to exceed it; ask only questions that actually unblock the estimate; end with one clear next step; do not mention that you are an AI.',
    o.lang !== 'en' && c.g('m', 'f') === 'f'
      ? 'The freelancer is female: use feminine verb forms where the language requires it.'
      : (o.lang !== 'en' ? 'The freelancer is male: use masculine verb forms where the language requires it.' : '')
  ].filter(Boolean).join('\n');

  const questions = rpQuestions(deal, o.lang, 3);
  const user = [
    `Situation: ${entry}`,
    `Project title: ${deal.title || '—'}`,
    c.first ? `Client first name: ${c.first}` : '',
    c.company ? `Client company: ${c.company}` : '',
    brief.summary ? `Summary: ${brief.summary}` : '',
    brief.raw ? `Original brief:\n${String(brief.raw).slice(0, 3500)}` : '',
    c.partsAll.length ? `Deliverables: ${c.partsAll.join('; ')}` : '',
    c.stackStr ? `Tech mentioned: ${c.stackStr}` : '',
    c.deadlineStr ? `Deadline: ${c.deadlineStr}` : '',
    c.budgetStr ? `Client budget: ${c.budgetStr}` : 'Client budget: not stated',
    questions.length ? `Open questions to choose from:\n${questions.map((q) => `- ${q}`).join('\n')}` : '',
    '',
    'Freelancer profile:',
    c.me ? `Name: ${c.me}` : 'Name: (not given — sign off without a name)',
    c.role ? `Role: ${c.role}` : '',
    c.years ? `Experience: ${c.years} years` : '',
    c.proof ? `Proof / relevant work: ${c.proof}` : 'Proof: (none given — do not claim any specific results)',
    c.portfolio ? `Portfolio: ${c.portfolio}` : '',
    c.avail ? `Availability: ${c.avail}` : '',
    c.extra ? `\nEmphasis requested by the freelancer: ${c.extra}` : ''
  ].filter((l) => l !== '').join('\n');

  return { system, user };
}

function rpApiMessage(status, data, raw) {
  const body = data && (data.error && (data.error.message || data.error)) || (data && data.message) || '';
  const msg = typeof body === 'string' ? body : JSON.stringify(body || '');
  if (status === 401 || status === 403) return `Ключ не принят или нет доступа (${status})${msg ? `: ${msg}` : ''}`;
  if (status === 402) return 'Недостаточно средств на аккаунте провайдера (402)';
  if (status === 404) return `Модель не найдена (404)${msg ? `: ${msg}` : ''}`;
  if (status === 429) return 'Превышен лимит запросов (429), попробуйте позже';
  return `Ошибка провайдера ${status}${msg ? `: ${msg}` : (raw ? `: ${String(raw).slice(0, 120)}` : '')}`;
}

async function rpReadJson(res) {
  const raw = await res.text();
  let data = null;
  try { data = JSON.parse(raw); } catch (_) { data = null; }
  if (!res.ok) throw new Error(rpApiMessage(res.status, data, raw));
  if (!data) throw new Error('Пустой или некорректный ответ провайдера');
  return data;
}

function rpCleanAI(text) {
  let t = String(text || '').replace(/\r/g, '').trim();
  t = t.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/i, '').trim();
  return t;
}

async function rpCallAI(provider, key, model, system, user, signal) {
  if (provider === 'openrouter') {
    const headers = {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'X-Title': 'lace kit'
    };
    if (location.origin && location.origin !== 'null' && /^https?:/.test(location.origin)) headers['HTTP-Referer'] = location.origin;
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        temperature: 0.7,
        max_tokens: 900
      })
    });
    const data = await rpReadJson(res);
    const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!text) throw new Error('Модель вернула пустой ответ');
    return rpCleanAI(text);
  }
  const clean = String(model || '').replace(/^models\//, '');
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(clean)}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 900 }
    })
  });
  const data = await rpReadJson(res);
  const cand = data.candidates && data.candidates[0];
  const text = cand && cand.content && rpArr(cand.content.parts).map((p) => p.text || '').join('');
  if (!text) throw new Error('Модель вернула пустой ответ (возможна блокировка фильтром)');
  return rpCleanAI(text);
}

/* ---------- настройки и ключи ---------- */

function rpLoadSettings() {
  const s = rpRead(RP_SETTINGS_KEY) || {};
  return {
    profile: { ...RP_DEFAULTS.profile, ...(s.profile || {}) },
    ai: { ...RP_DEFAULTS.ai, ...(s.ai || {}) },
    prefs: { ...RP_DEFAULTS.prefs, ...(s.prefs || {}) }
  };
}

function rpLoadKeys() {
  const local = rpRead(RP_KEYS_KEY, localStorage);
  const session = rpRead(RP_KEYS_KEY, sessionStorage);
  return {
    orKey: '',
    gmKey: '',
    ...(session || {}),
    ...(local || {}),
    remember: !(session && !local)
  };
}

function rpSaveKeys(keys) {
  const payload = { orKey: keys.orKey || '', gmKey: keys.gmKey || '' };
  if (keys.remember) {
    rpWrite(RP_KEYS_KEY, payload, localStorage);
    rpRemove(RP_KEYS_KEY, sessionStorage);
  } else {
    rpWrite(RP_KEYS_KEY, payload, sessionStorage);
    rpRemove(RP_KEYS_KEY, localStorage);
  }
}

/* ---------- окно ---------- */

function rpMount(bodyEl, ctx) {
  const st = {
    id: null,
    deal: null,
    lang: 'en',
    variant: 0,
    text: '',
    textEngine: 'offline',
    recordId: null,
    busy: false,
    abort: null,
    settings: rpLoadSettings(),
    keys: rpLoadKeys()
  };
  let dealsList = [];
  let destroyed = false;
  let unsubDeals = null;
  let listTimer = 0;
  let statsTimer = 0;
  let setTimer = 0;

  const P = () => st.settings.prefs;

  const root = document.createElement('div');
  root.className = 'lk-replies';

  const seg = (act, items, labelKey = 'label') => items
    .map((it) => `<button type="button" class="lk-segmented__btn" data-act="${act}" data-val="${rpEsc(it.key || it.code)}" aria-pressed="false">${rpEsc(it[labelKey] || it.label)}</button>`)
    .join('');

  const toneOptions = RP_TONES.map((t) => `<option value="${t.key}">${t.label}</option>`).join('');
  const entryTypes = rpArr(rpStorage.ENTRY_TYPES).map(String);

  root.innerHTML = `
    <div class="lk-replies__head">
      <select class="lk-select" data-el="deal" aria-label="Сделка"></select>
      <select class="lk-select lk-replies__entry" data-el="entry" aria-label="Тип захода" title="Тип захода (для аналитики конверсии)"></select>
      <button type="button" class="lk-btn lk-btn--ghost lk-btn--sm" data-act="settings" aria-expanded="false">Профиль и ключи</button>
    </div>
    <div class="lk-replies__sub">
      <span class="lk-client" data-out="client"></span>
      <span class="lk-badge" data-out="due" hidden></span>
    </div>

    <section class="lk-replies__card lk-replies__settings" data-el="settings" hidden>
      <h3 class="lk-replies__h">Профиль для откликов</h3>
      <div class="lk-replies__grid">
        <label class="lk-field"><span class="lk-label">Имя в подписи</span><input class="lk-input" data-set="profile.name" autocomplete="off"></label>
        <label class="lk-field"><span class="lk-label">Кто вы (роль)</span><input class="lk-input" data-set="profile.role" placeholder="Shopify-разработчик" autocomplete="off"></label>
        <label class="lk-field"><span class="lk-label">Опыт, лет</span><input class="lk-input lk-num" data-set="profile.years" inputmode="numeric" autocomplete="off"></label>
        <label class="lk-field"><span class="lk-label">Род в RU / UK</span>
          <select class="lk-select" data-set="profile.gender"><option value="m">Мужской</option><option value="f">Женский</option></select>
        </label>
        <label class="lk-field lk-replies__wide"><span class="lk-label">Ссылка на портфолио</span><input class="lk-input lk-mono" data-set="profile.portfolio" autocomplete="off"></label>
        <label class="lk-field lk-replies__wide"><span class="lk-label">Доказательства (реальные кейсы и цифры)</span><textarea class="lk-textarea" rows="2" data-set="profile.proof" placeholder="Только то, что можно подтвердить"></textarea></label>
        <label class="lk-field lk-replies__wide"><span class="lk-label">Доступность</span><input class="lk-input" data-set="profile.avail" placeholder="Могу начать со следующей недели" autocomplete="off"></label>
      </div>
      <h3 class="lk-replies__h">API-ключи (BYOK)</h3>
      <div class="lk-replies__grid">
        <label class="lk-field"><span class="lk-label">OpenRouter · ключ</span><input class="lk-input lk-mono" type="password" data-key="orKey" autocomplete="off" spellcheck="false"></label>
        <label class="lk-field"><span class="lk-label">OpenRouter · модель</span><input class="lk-input lk-mono" data-set="ai.orModel" autocomplete="off" spellcheck="false"></label>
        <label class="lk-field"><span class="lk-label">Gemini · ключ</span><input class="lk-input lk-mono" type="password" data-key="gmKey" autocomplete="off" spellcheck="false"></label>
        <label class="lk-field"><span class="lk-label">Gemini · модель</span><input class="lk-input lk-mono" data-set="ai.gmModel" autocomplete="off" spellcheck="false"></label>
      </div>
      <div class="lk-row lk-row--wrap lk-replies__row">
        <label class="lk-replies__check"><input type="checkbox" data-key="remember"> Запомнить ключи на этом устройстве</label>
        <button type="button" class="lk-btn lk-btn--ghost lk-btn--sm" data-act="clear-keys">Стереть ключи</button>
      </div>
      <p class="lk-replies__hint">Ключи хранятся только в вашем браузере. Запросы уходят напрямую к провайдеру: вместе с ними передаётся текст заявки. Без ключа работает офлайн-генератор.</p>
    </section>

    <div class="lk-empty" data-el="empty" hidden>
      Выберите сделку в списке или в окне «Сделки» — здесь появятся отклики по ней.
    </div>

    <div class="lk-replies__body" data-el="content" hidden>
      <section class="lk-replies__card">
        <div class="lk-replies__ctrl">
          <span class="lk-segmented" role="group" aria-label="Язык">${seg('lang', RP_LANGS.map((l) => ({ key: l.code, label: l.label })))}</span>
          <span class="lk-segmented" role="group" aria-label="Формат">${seg('kind', RP_KINDS)}</span>
        </div>
        <div class="lk-replies__ctrl">
          <select class="lk-select" data-set="prefs.tone" aria-label="Тон">${toneOptions}</select>
          <span class="lk-segmented" role="group" aria-label="Движок">${seg('engine', RP_ENGINES)}</span>
        </div>
        <textarea class="lk-textarea" rows="2" data-el="extra" placeholder="Акцент (необязательно): что подчеркнуть, какой кейс упомянуть, о чём не говорить"></textarea>
        <div class="lk-replies__ctrl">
          <button type="button" class="lk-btn lk-btn--primary" data-act="generate">Сгенерировать</button>
          <button type="button" class="lk-btn" data-act="variant">Другой вариант</button>
          <button type="button" class="lk-btn lk-btn--ghost" data-act="cancel" hidden>Отмена</button>
          <span class="lk-faint lk-replies__status" data-out="status" aria-live="polite"></span>
        </div>
        <p class="lk-replies__hint" data-out="aiNote" hidden>Текст заявки и профиль уйдут напрямую провайдеру по вашему ключу.</p>
      </section>

      <section class="lk-replies__card">
        <textarea class="lk-textarea lk-privacy-blur lk-replies__out" rows="12" data-el="out" spellcheck="false" placeholder="Здесь появится черновик — его можно править перед отправкой"></textarea>
        <div class="lk-replies__ctrl lk-replies__foot">
          <span class="lk-faint lk-num" data-out="count"></span>
          <span class="lk-grow"></span>
          <button type="button" class="lk-btn lk-btn--sm" data-act="copy">Копировать</button>
          <button type="button" class="lk-btn lk-btn--sm" data-act="save">Сохранить</button>
          <button type="button" class="lk-btn lk-btn--sm lk-btn--primary" data-act="sent">Копировать и отметить отправленным</button>
        </div>
      </section>

      <section class="lk-replies__card">
        <h3 class="lk-replies__h">История откликов <span class="lk-num lk-faint" data-out="histCount">0</span></h3>
        <ul class="lk-replies__history" data-el="history"></ul>
      </section>
    </div>

    <section class="lk-replies__card">
      <h3 class="lk-replies__h">Конверсия по типу захода</h3>
      <table class="lk-table lk-replies__table">
        <thead><tr><th>Тип захода</th><th class="is-num">Отправлено</th><th class="is-num">Ответили</th><th class="is-num">Конверсия</th></tr></thead>
        <tbody data-el="stats"></tbody>
      </table>
    </section>`;
  bodyEl.appendChild(root);

  const els = {
    deal: root.querySelector('[data-el="deal"]'),
    entry: root.querySelector('[data-el="entry"]'),
    settings: root.querySelector('[data-el="settings"]'),
    empty: root.querySelector('[data-el="empty"]'),
    content: root.querySelector('[data-el="content"]'),
    extra: root.querySelector('[data-el="extra"]'),
    out: root.querySelector('[data-el="out"]'),
    history: root.querySelector('[data-el="history"]'),
    stats: root.querySelector('[data-el="stats"]'),
    outs: {}
  };
  root.querySelectorAll('[data-out]').forEach((el) => { els.outs[el.dataset.out] = el; });
  const setOut = (k, v) => { if (els.outs[k]) els.outs[k].textContent = v; };

  /* ----- настройки в DOM ----- */

  function fillSettings() {
    root.querySelectorAll('[data-set]').forEach((el) => {
      const [a, b] = el.dataset.set.split('.');
      const v = st.settings[a] && st.settings[a][b];
      el.value = v == null ? '' : String(v);
    });
    root.querySelectorAll('[data-key]').forEach((el) => {
      if (el.dataset.key === 'remember') el.checked = !!st.keys.remember;
      else el.value = st.keys[el.dataset.key] || '';
    });
  }

  function saveSettingsSoon() {
    clearTimeout(setTimer);
    setTimer = setTimeout(() => rpWrite(RP_SETTINGS_KEY, st.settings), 300);
  }

  function renderSegs() {
    const map = { lang: st.lang, kind: P().kind, engine: P().engine };
    Object.keys(map).forEach((act) => {
      root.querySelectorAll(`[data-act="${act}"]`).forEach((b) => {
        const on = b.dataset.val === map[act];
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
    root.querySelector('[data-set="prefs.tone"]').value = P().tone;
    els.outs.aiNote.hidden = P().engine === 'offline';
  }

  /* ----- сделка ----- */

  function syncDealSelect() {
    const cur = st.id || '';
    const list = dealsList.slice();
    if (cur && !list.some((d) => d.id === cur) && st.deal) list.unshift(st.deal);
    els.deal.innerHTML = ['<option value="">— выберите сделку —</option>']
      .concat(list.map((d) => `<option value="${rpEsc(d.id)}">${rpEsc(d.title || d.id)}</option>`))
      .join('');
    els.deal.value = cur;
  }

  function syncEntrySelect() {
    const cur = (st.deal && st.deal.source && st.deal.source.entryType) || '';
    const types = entryTypes.slice();
    if (cur && !types.includes(cur)) types.push(cur);
    els.entry.innerHTML = ['<option value="">Тип захода…</option>']
      .concat(types.map((v) => `<option value="${rpEsc(v)}">${rpEsc(RP_ENTRY_LABELS[v] || v)}</option>`))
      .join('');
    els.entry.value = cur;
  }

  function currentEntry() {
    return (st.deal && st.deal.source && st.deal.source.entryType) || '';
  }

  function dueInfo() {
    const now = Date.now();
    let best = null;
    rpReplies(st.deal).forEach((r) => {
      if (!r.sentAt || r.outcome || r.kind === 'followup' || !r.followUpAt) return;
      const t = new Date(r.followUpAt).getTime();
      if (Number.isFinite(t) && (best === null || t < best)) best = t;
    });
    if (best === null) return null;
    const left = Math.ceil((best - now) / RP_DAY);
    return left <= 0 ? { due: true, text: 'фоллоу-ап: пора' } : { due: false, text: `фоллоу-ап через ${left} дн.` };
  }

  function renderMeta() {
    const has = !!st.id;
    const c = (st.deal && st.deal.client) || {};
    setOut('client', has ? [c.name, c.company].filter(Boolean).join(' · ') : '');
    const info = has ? dueInfo() : null;
    const badge = els.outs.due;
    badge.hidden = !info;
    badge.classList.remove('lk-badge--warn', 'lk-badge--accent');
    if (info) {
      badge.textContent = info.text;
      badge.classList.add(info.due ? 'lk-badge--warn' : 'lk-badge--accent');
    }
    ctx.setMeta(info ? info.text : '');
  }

  function applyView() {
    const has = !!st.id;
    els.empty.hidden = has;
    els.content.hidden = !has;
    syncDealSelect();
    syncEntrySelect();
    renderMeta();
    renderHistory();
  }

  function loadDeal(deal) {
    if (st.abort) st.abort.abort();
    if (!deal) {
      st.id = null;
      st.deal = null;
    } else {
      st.id = deal.id;
      st.deal = deal;
      st.lang = rpLangOf(deal);
    }
    st.variant = 0;
    st.text = '';
    st.recordId = null;
    els.out.value = '';
    updateCount();
    renderSegs();
    applyView();
  }

  /* ----- список сделок и статистика ----- */

  async function refreshList() {
    try {
      const res = await Promise.resolve(rpStorage.listDeals({}));
      if (destroyed) return;
      dealsList = Array.isArray(res) ? res : [];
      syncDealSelect();
    } catch (_) { /* noop */ }
  }

  function refreshListSoon() {
    clearTimeout(listTimer);
    listTimer = setTimeout(refreshList, 150);
  }

  async function renderStats() {
    let all = [];
    try {
      const res = await Promise.resolve(rpStorage.listDeals({ includeArchived: true }));
      all = Array.isArray(res) ? res : [];
    } catch (_) { all = []; }
    if (destroyed) return;
    const map = new Map();
    all.forEach((d) => {
      rpReplies(d).forEach((r) => {
        if (!r.sentAt) return;
        const key = r.entryType || (d.source && d.source.entryType) || '';
        const row = map.get(key) || { sent: 0, replied: 0 };
        row.sent += 1;
        if (r.outcome === 'replied') row.replied += 1;
        map.set(key, row);
      });
    });
    if (!map.size) {
      els.stats.innerHTML = '<tr><td colspan="4" class="lk-dim">Пока нет отправленных откликов</td></tr>';
      return;
    }
    const rows = Array.from(map.entries()).sort((a, b) => b[1].sent - a[1].sent);
    els.stats.innerHTML = rows.map(([key, v]) => {
      const rate = v.sent ? Math.round((v.replied / v.sent) * 100) : 0;
      return `<tr>
        <td>${rpEsc(key ? (RP_ENTRY_LABELS[key] || key) : 'Не указан')}</td>
        <td class="is-num lk-num">${v.sent}</td>
        <td class="is-num lk-num">${v.replied}</td>
        <td class="is-num lk-num lk-pct">${rate}%</td>
      </tr>`;
    }).join('');
  }

  function renderStatsSoon() {
    clearTimeout(statsTimer);
    statsTimer = setTimeout(renderStats, 250);
  }

  /* ----- история ----- */

  function renderHistory() {
    const list = rpReplies(st.deal)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    setOut('histCount', String(list.length));
    if (!list.length) {
      els.history.innerHTML = '<li class="lk-dim lk-replies__none">Пока нет сохранённых откликов по этой сделке</li>';
      return;
    }
    const now = Date.now();
    els.history.innerHTML = list.slice(0, 30).map((r) => {
      const kind = RP_KINDS.find((k) => k.key === r.kind);
      let status = '<span class="lk-badge">черновик</span>';
      if (r.outcome === 'replied') status = '<span class="lk-badge lk-badge--ok">ответил</span>';
      else if (r.outcome === 'no_reply') status = '<span class="lk-badge lk-badge--warn">без ответа</span>';
      else if (r.sentAt) {
        let txt = 'отправлено';
        let cls = 'lk-badge--accent';
        if (r.followUpAt && r.kind !== 'followup') {
          const left = Math.ceil((new Date(r.followUpAt).getTime() - now) / RP_DAY);
          if (left <= 0) { txt = 'пора писать фоллоу-ап'; cls = 'lk-badge--warn'; }
          else txt = `отправлено · фоллоу-ап через ${left} дн.`;
        }
        status = `<span class="lk-badge ${cls}">${txt}</span>`;
      }
      const btn = (act, label) => `<button type="button" class="lk-btn lk-btn--ghost lk-btn--sm" data-act="${act}">${label}</button>`;
      const acts = [btn('h-open', 'Открыть')];
      if (!r.sentAt) acts.push(btn('h-sent', 'Отправлено'));
      if (r.sentAt && !r.outcome) {
        acts.push(btn('h-replied', 'Ответил'));
        acts.push(btn('h-silent', 'Тишина'));
        if (r.kind !== 'followup') acts.push(btn('h-follow', 'Фоллоу-ап'));
      }
      acts.push(btn('h-del', 'Удалить'));
      return `
        <li class="lk-replies__item" data-rid="${rpEsc(r.id)}">
          <div class="lk-replies__item-top">
            <span class="lk-badge lk-badge--accent">${rpEsc(kind ? kind.badge : r.kind)}</span>
            <span class="lk-badge lk-mono">${rpEsc(String(r.lang).toUpperCase())}</span>
            <span class="lk-faint">${rpEsc(RP_ENGINE_LABEL[r.engine] || r.engine)}</span>
            <span class="lk-faint lk-num lk-replies__date">${rpEsc(rpFmtDate(r.createdAt))}</span>
            ${status}
          </div>
          <p class="lk-replies__snip lk-privacy-blur">${rpEsc(r.text)}</p>
          <div class="lk-replies__item-act">${acts.join('')}</div>
        </li>`;
    }).join('');
  }

  /* ----- вывод текста ----- */

  function updateCount() {
    const v = els.out.value;
    const chars = v.length;
    const words = v.trim() ? v.trim().split(/\s+/).length : 0;
    const limit = P().kind === 'dm' ? 720 : (P().kind === 'followup' ? 450 : 2000);
    const over = chars > limit;
    els.outs.count.textContent = `${chars} симв. · ${words} сл.${over ? ` · длиннее ${limit}` : ''}`;
    els.outs.count.classList.toggle('lk-warn', over);
  }

  function setText(text, engine) {
    st.text = text;
    st.textEngine = engine;
    st.recordId = null;
    els.out.value = text;
    updateCount();
  }

  function setBusy(b) {
    st.busy = b;
    root.querySelectorAll('[data-act="generate"], [data-act="variant"]').forEach((x) => { x.disabled = b; });
    root.querySelector('[data-act="cancel"]').hidden = !b;
    setOut('status', b ? 'Генерация…' : '');
  }

  /* ----- генерация ----- */

  function genOpts() {
    return {
      lang: st.lang,
      kind: P().kind,
      tone: P().tone,
      variant: st.variant,
      extra: els.extra.value,
      profile: st.settings.profile,
      entryType: currentEntry()
    };
  }

  function openSettings(open) {
    els.settings.hidden = !open;
    const b = root.querySelector('[data-act="settings"]');
    b.setAttribute('aria-expanded', String(open));
  }

  async function generate() {
    if (!st.deal || st.busy) return;
    const deal = st.deal;
    const o = genOpts();
    const engine = P().engine;

    if (engine === 'offline') {
      setText(rpOffline(deal, o), 'offline');
      return;
    }

    const key = String(engine === 'openrouter' ? st.keys.orKey : st.keys.gmKey).trim();
    if (!key) {
      openSettings(true);
      rpToast(`Добавьте API-ключ ${engine === 'openrouter' ? 'OpenRouter' : 'Gemini'} или переключитесь на офлайн`, 'warn');
      return;
    }
    const model = String(engine === 'openrouter' ? st.settings.ai.orModel : st.settings.ai.gmModel).trim()
      || (engine === 'openrouter' ? RP_DEFAULTS.ai.orModel : RP_DEFAULTS.ai.gmModel);

    setBusy(true);
    const ctl = new AbortController();
    st.abort = ctl;
    let timedOut = false;
    const tm = setTimeout(() => { timedOut = true; ctl.abort(); }, RP_AI_TIMEOUT);
    try {
      const { system, user } = rpPrompt(deal, o);
      const text = await rpCallAI(engine, key, model, system, user, ctl.signal);
      if (destroyed || st.deal !== deal) return;
      setText(text, engine);
    } catch (err) {
      if (destroyed) return;
      if (ctl.signal.aborted && !timedOut) {
        rpToast('Генерация отменена', 'info');
      } else {
        let msg = err && err.message ? err.message : String(err);
        if (timedOut) msg = 'Провайдер не ответил за 60 секунд';
        else if (err instanceof TypeError) msg = 'Нет соединения или запрос заблокирован сетью/CORS';
        rpToast(msg, 'error');
        if (st.deal === deal) {
          setText(rpOffline(deal, o), 'offline');
          rpToast('Показан офлайн-вариант', 'info');
        }
      }
    } finally {
      clearTimeout(tm);
      st.abort = null;
      if (!destroyed) setBusy(false);
    }
  }

  /* ----- сохранение откликов ----- */

  async function writeReplies(list) {
    if (!st.id) return;
    await Promise.resolve(rpStorage.updateDeal(st.id, { replies: list }));
    const fresh = await Promise.resolve(rpStorage.getDeal(st.id));
    if (destroyed) return;
    if (fresh && fresh.id === st.id) st.deal = fresh;
    renderMeta();
    renderHistory();
    renderStatsSoon();
  }

  async function patchReply(rid, patch) {
    const list = rpReplies(st.deal).map((r) => (r.id === rid ? { ...r, ...patch } : r));
    await writeReplies(list);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  async function saveCurrent(sent) {
    const text = els.out.value.trim();
    if (!text || !st.id) {
      rpToast('Сначала сгенерируйте или введите текст', 'warn');
      return;
    }
    const now = new Date().toISOString();
    const followUpAt = sent && P().kind !== 'followup'
      ? new Date(Date.now() + RP_FOLLOWUP_DAYS * RP_DAY).toISOString()
      : '';
    try {
      if (st.recordId && rpReplies(st.deal).some((r) => r.id === st.recordId)) {
        if (sent) await patchReply(st.recordId, { sentAt: now, followUpAt, text });
        else await patchReply(st.recordId, { text });
      } else {
        const rec = {
          id: rpNewId(),
          kind: P().kind,
          lang: st.lang,
          tone: P().tone,
          text,
          entryType: currentEntry(),
          engine: st.textEngine || 'offline',
          createdAt: now,
          sentAt: sent ? now : '',
          followUpAt,
          outcome: ''
        };
        await writeReplies(rpReplies(st.deal).concat([rec]));
        st.recordId = rec.id;
      }
      rpToast(sent
        ? (followUpAt ? 'Отмечено как отправленное — напомню про фоллоу-ап через 3 дня' : 'Отмечено как отправленное')
        : 'Отклик сохранён в сделку', 'ok');
    } catch (err) {
      rpToast(`Не удалось сохранить: ${err && err.message ? err.message : err}`, 'error');
    }
  }

  /* ----- события ----- */

  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t === els.out) {
      st.text = t.value;
      st.recordId = null;
      updateCount();
      return;
    }
    if (t.dataset && t.dataset.set) {
      const [a, b] = t.dataset.set.split('.');
      if (st.settings[a]) st.settings[a][b] = t.value;
      saveSettingsSoon();
      return;
    }
    if (t.dataset && t.dataset.key && t.dataset.key !== 'remember') {
      st.keys[t.dataset.key] = t.value;
      rpSaveKeys(st.keys);
    }
  });

  root.addEventListener('change', async (e) => {
    const t = e.target;
    if (t === els.deal) {
      if (t.value) ctx.setActiveLeadId(t.value);
      return;
    }
    if (t === els.entry) {
      if (!st.id) return;
      try {
        await Promise.resolve(rpStorage.updateDeal(st.id, { source: { entryType: t.value } }));
        rpToast('Тип захода сохранён', 'ok');
        renderStatsSoon();
      } catch (err) {
        rpToast(`Не удалось сохранить тип захода: ${err && err.message ? err.message : err}`, 'error');
      }
      return;
    }
    if (t.dataset && t.dataset.set === 'prefs.tone') {
      P().tone = t.value;
      saveSettingsSoon();
      return;
    }
    if (t.dataset && t.dataset.key === 'remember') {
      st.keys.remember = t.checked;
      rpSaveKeys(st.keys);
    }
  });

  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;
    const val = btn.dataset.val;

    if (act === 'settings') { openSettings(els.settings.hidden); return; }
    if (act === 'clear-keys') {
      st.keys.orKey = '';
      st.keys.gmKey = '';
      rpSaveKeys(st.keys);
      fillSettings();
      rpToast('Ключи стёрты', 'ok');
      return;
    }
    if (act === 'lang') { st.lang = val; st.variant = 0; renderSegs(); return; }
    if (act === 'kind') { P().kind = val; st.variant = 0; saveSettingsSoon(); renderSegs(); updateCount(); return; }
    if (act === 'engine') { P().engine = val; saveSettingsSoon(); renderSegs(); return; }
    if (act === 'generate') { generate(); return; }
    if (act === 'variant') { st.variant += 1; generate(); return; }
    if (act === 'cancel') { if (st.abort) st.abort.abort(); return; }
    if (act === 'copy') {
      const text = els.out.value.trim();
      if (!text) { rpToast('Нечего копировать', 'warn'); return; }
      rpToast((await copyText(text)) ? 'Скопировано' : 'Не удалось скопировать', 'ok');
      return;
    }
    if (act === 'save') { saveCurrent(false); return; }
    if (act === 'sent') {
      const text = els.out.value.trim();
      if (!text) { rpToast('Сначала сгенерируйте или введите текст', 'warn'); return; }
      await copyText(text);
      saveCurrent(true);
      return;
    }

    const li = btn.closest('[data-rid]');
    if (!li) return;
    const rid = li.dataset.rid;
    const rec = rpReplies(st.deal).find((r) => r.id === rid);
    if (!rec) return;
    try {
      if (act === 'h-open') {
        st.lang = rec.lang;
        P().kind = rec.kind;
        renderSegs();
        setText(rec.text, rec.engine);
        st.recordId = rec.id;
        els.out.scrollIntoView({ block: 'nearest' });
      } else if (act === 'h-sent') {
        const now = new Date().toISOString();
        await patchReply(rid, {
          sentAt: now,
          followUpAt: rec.kind !== 'followup' ? new Date(Date.now() + RP_FOLLOWUP_DAYS * RP_DAY).toISOString() : ''
        });
      } else if (act === 'h-replied') {
        await patchReply(rid, { outcome: 'replied' });
        rpToast('Отмечено: клиент ответил', 'ok');
      } else if (act === 'h-silent') {
        await patchReply(rid, { outcome: 'no_reply' });
      } else if (act === 'h-follow') {
        st.lang = rec.lang;
        P().kind = 'followup';
        st.variant = 0;
        renderSegs();
        updateCount();
        generate();
      } else if (act === 'h-del') {
        await writeReplies(rpReplies(st.deal).filter((r) => r.id !== rid));
      }
    } catch (err) {
      rpToast(`Ошибка: ${err && err.message ? err.message : err}`, 'error');
    }
  });

  /* ----- хранилище ----- */

  async function reloadActive() {
    try {
      const id = rpStorage.getActiveLeadId();
      const deal = id ? await Promise.resolve(rpStorage.getDeal(id)) : null;
      if (destroyed) return;
      loadDeal(deal || null);
    } catch (_) { /* noop */ }
  }

  unsubDeals = rpStorage.on('deals', async (detail) => {
    if (destroyed) return;
    const op = detail && detail.op;
    const id = detail && detail.id;
    refreshListSoon();
    renderStatsSoon();
    if ((op === 'delete' && id === st.id) || op === 'import' || op === 'reset') {
      reloadActive();
      return;
    }
    if (op === 'update' && id && id === st.id) {
      try {
        const deal = await Promise.resolve(rpStorage.getDeal(id));
        if (destroyed || !deal || deal.id !== st.id) return;
        st.deal = deal;
        syncDealSelect();
        syncEntrySelect();
        renderMeta();
        renderHistory();
      } catch (_) { /* noop */ }
    }
  });

  /* ----- инициализация ----- */

  fillSettings();
  renderSegs();
  updateCount();
  applyView();
  refreshList();
  renderStats();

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
      if (deal) loadDeal(deal);
      else if (id) {
        Promise.resolve(rpStorage.getDeal(id))
          .then((d) => { if (!destroyed) loadDeal(d || null); })
          .catch(() => {});
      } else loadDeal(null);
    },
    destroy() {
      destroyed = true;
      if (st.abort) { try { st.abort.abort(); } catch (_) { /* noop */ } }
      try { if (typeof unsubDeals === 'function') unsubDeals(); } catch (_) { /* noop */ }
      clearTimeout(listTimer);
      clearTimeout(statsTimer);
      clearTimeout(setTimer);
      rpWrite(RP_SETTINGS_KEY, st.settings);
      root.remove();
    }
  };
}

export function register(wm) {
  wm.registerWindow('replies', {
    title: 'Отклики',
    minW: 380,
    minH: 320,
    defaultW: 600,
    defaultH: 700,
    mount: rpMount
  });
}

export default register;
