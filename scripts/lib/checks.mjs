// The automatic check of a set sent for the community gallery. It never publishes anything: it writes a report for the
// moderator and the author. Every check gives { level: 'ok' | 'warn' | 'fail' | 'wait', code, items? }.
//   checkSubmission(form, ctx) → { verdict, checks, set (cleaned, as it would be published) }
//   ctx: { author: { login, created_at }, recentByAuthor (the author's submissions in the 24 hours before this one), published: [sets],
//          lists: { blocked: [hosts], shorteners: [hosts] }, probe(url) → 'ok' | 'broken' | 'unknown', urlhaus(hosts) → [listed hosts], now }
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('./sharelink.js');
import { licenseOf } from './issue.mjs';

export const LIMITS = { minLinks: 3, maxLinks: 300, title: 80, desc: 500, accountDays: 7, perDay: 3, brokenShare: 0.2 };

// Sites of Meta (recognised as extremist in Russia; Instagram and Facebook are blocked there): kept, but shown with a note
export const META_HOSTS = ['instagram.com', 'facebook.com', 'fb.com', 'threads.net', 'threads.com', 'whatsapp.com', 'messenger.com'];
// Services for getting round blocks: advertising them is fined in Russia since 1.09.2025, so a moderator decides each one
const VPN_HOST = /vpn|proxy|v2ray|shadowsocks|psiphon|wireguard|xray|vless/i;   // inside a site name: fastvpn.example
const VPN_WORDS = /(^|[^a-z])(vpn|proxy|прокси|впн|обход\w* блокиров|tor ?browser|shadowsocks|v2ray|xray|vless|wireguard|outline ?vpn|psiphon|lantern)([^a-z]|$)/i;

const hostOf = u => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
const inList = (host, list) => list.some(h => host === h || host.endsWith('.' + h));
const norm = u => { try { const p = new URL(u); p.hash = ''; return (p.hostname.replace(/^www\./, '') + p.pathname.replace(/\/+$/, '') + p.search).toLowerCase(); } catch (e) { return u; } };

export async function checkSubmission(form, ctx) {
  const checks = [];
  const add = (level, code, items) => checks.push(items && items.length ? { level, code, items } : { level, code });
  const now = ctx.now || Date.now();

  if (!form.rules || form.rules.ticked < form.rules.total || !form.rules.total) add('fail', 'rules');
  if (!licenseOf(form.license)) add('fail', 'license');
  const title = String(form.title || '').trim();
  if (!title || title.length > LIMITS.title) add('fail', 'title');
  const desc = String(form.desc || '').trim();
  if (!desc || desc.length > LIMITS.desc) add('fail', 'desc');
  if (/(промокод|скидк|кэшбэк|cashback|promo ?code|казино|casino|ставк[аи] на спорт|заработ\w* без вложений|crypto ?signals?)/i.test(title + ' ' + desc)) add('fail', 'ads-text');

  // the author
  if (ctx.author && ctx.author.created_at) {
    const days = (now - Date.parse(ctx.author.created_at)) / 864e5;
    const need = ctx.accountDays ?? LIMITS.accountDays;
    if (days < need) add('wait', 'new-account', [String(Math.ceil(need - days))]);
  }
  if ((ctx.recentByAuthor || 0) >= LIMITS.perDay) add('wait', 'per-day');

  // the set itself
  let set;
  try { set = await S.decode(form.link || ''); }
  catch (e) { add('fail', 'link-' + (e.code || 'broken')); return finish(checks, null); }
  const n = set.tabs.length;
  if (n < LIMITS.minLinks || n > LIMITS.maxLinks) add('fail', 'size', [String(n)]);
  if (set.skipped) add('warn', 'skipped', [String(set.skipped)]);

  const personal = [], tracking = [], shorteners = [], blocked = [], vpn = [], meta = [];
  const seen = new Map(); const dupes = [];
  for (const t of set.tabs) {
    const info = S.inspect(t.url);
    if (info.suspicious.length) personal.push(t.url + ' — ' + info.suspicious.join(', '));
    if (info.tracking.length) { tracking.push(t.url); t.url = info.url; t.host = hostOf(t.url); }
    const h = hostOf(t.url);
    if (inList(h, (ctx.lists && ctx.lists.shorteners) || [])) shorteners.push(t.url);
    if (inList(h, (ctx.lists && ctx.lists.blocked) || [])) blocked.push(t.url);
    if (VPN_HOST.test(h) || VPN_WORDS.test(t.title || '')) vpn.push(t.url);
    if (inList(h, META_HOSTS)) meta.push(t.url);
    const k = norm(t.url);
    if (seen.has(k)) dupes.push(t.url); else seen.set(k, t);
  }
  if (personal.length) add('fail', 'personal', personal);
  if (shorteners.length) add('fail', 'shorteners', shorteners);
  if (blocked.length) add('fail', 'blocked', blocked);
  if (vpn.length) add('warn', 'vpn', vpn);
  if (meta.length) add('warn', 'meta', meta);
  if (tracking.length) add('warn', 'tracking', tracking);
  if (dupes.length) add('warn', 'dupes', dupes);
  set.tabs = [...seen.values()];

  if (ctx.urlhaus) {
    try {
      const listed = await ctx.urlhaus([...new Set(set.tabs.map(t => hostOf(t.url)))]);
      if (listed.length) add('fail', 'malware', listed);
    } catch (e) { add('warn', 'urlhaus-off'); }
  }
  if (ctx.probe) {
    const broken = [];
    const queue = set.tabs.slice(); const workers = [];
    for (let w = 0; w < 6; w++) workers.push((async () => { for (let t; (t = queue.shift());) { t.status = await ctx.probe(t.url); if (t.status === 'broken') broken.push(t.url); } })());
    await Promise.all(workers);
    if (broken.length) add(broken.length / Math.max(1, set.tabs.length) > LIMITS.brokenShare ? 'fail' : 'warn', 'broken', broken);
  }
  // the same set published already: 90 % of its addresses are in one published set
  for (const p of ctx.published || []) {
    if (p.id === ctx.selfId) continue;
    const theirs = new Set((p.tabs || []).map(t => norm(t.url)));
    const common = set.tabs.filter(t => theirs.has(norm(t.url))).length;
    if (theirs.size && common / set.tabs.length >= 0.9) { add('warn', 'copy', [p.id]); break; }
  }
  set.title = title || set.title;
  return finish(checks, set);
}

function finish(checks, set) {
  const order = ['fail', 'wait', 'warn', 'ok'];
  const verdict = checks.reduce((v, c) => (order.indexOf(c.level) < order.indexOf(v) ? c.level : v), 'ok');
  return { verdict, checks, set };
}

// Texts of the report, in Russian: the form is Russian too
const TEXT = {
  rules: 'Отмечены не все пункты правил.',
  license: 'Не выбрана лицензия набора.',
  title: `Название пустое или длиннее ${LIMITS.title} знаков.`,
  desc: `Описание пустое или длиннее ${LIMITS.desc} знаков.`,
  'ads-text': 'В названии или описании похоже на рекламу: промокоды, скидки, ставки, заработок.',
  'new-account': 'Аккаунт совсем новый. Заявку посмотрим, когда пройдёт срок ожидания; осталось дней: ',
  'per-day': 'Больше трёх заявок за сутки от одного автора. Остальные посмотрим завтра.',
  'link-empty': 'В заявке нет ссылки на набор.',
  'link-broken': 'Ссылка на набор повреждена — скорее всего, её обрезали. Сделайте её заново и вставьте целиком.',
  'link-too-big': 'В ссылке слишком много адресов (больше 2 000).',
  'link-newer': 'Ссылку сделала более новая версия Papka, чем знает проверка. Модератор посмотрит вручную.',
  'link-browser': 'Проверка не смогла распаковать ссылку.',
  size: `В наборе должно быть от ${LIMITS.minLinks} до ${LIMITS.maxLinks} ссылок, сейчас: `,
  skipped: 'Адреса, которые не ведут на веб-страницы, пропущены: ',
  personal: 'Похоже на личные данные или закрытые документы — уберите эти ссылки:',
  shorteners: 'Сокращённые ссылки не принимаем: замените их полными адресами.',
  blocked: 'Эти сайты в галерее не публикуем (список в lists/blocked-hosts.txt):',
  malware: 'Эти сайты есть в базе URLhaus как распространяющие вредоносные программы:',
  'urlhaus-off': 'Проверка по базе URLhaus сейчас не сработала — модератор проверит вручную.',
  vpn: 'Похоже на сервисы обхода блокировок. Реклама таких сервисов в России наказуема с 1 сентября 2025 года — решает модератор:',
  meta: 'Сайты Meta (Instagram, Facebook и др.): Meta признана в России экстремистской, Instagram и Facebook там заблокированы. Если набор опубликуют, у этих ссылок будет пометка:',
  tracking: 'Из этих адресов при публикации уберутся рекламные метки (utm и др.):',
  dupes: 'Повторы — при публикации останется одна ссылка:',
  broken: 'Эти адреса сейчас не открываются:',
  copy: 'Почти такой же набор уже опубликован: '
};
const ICON = { fail: '❌', wait: '⏳', warn: '⚠️', ok: '✅' };
const VERDICT = {
  fail: '**Нужны правки.** Исправьте отмеченное и отредактируйте заявку — проверка запустится снова.',
  wait: '**Подождём.** Заявку посмотрим позже, ничего делать не нужно.',
  warn: '**Проверка пройдена с замечаниями.** Дальше заявку смотрит модератор.',
  ok: '**Проверка пройдена.** Дальше заявку смотрит модератор.'
};
export const LABEL = { fail: 'нужны правки', wait: 'ждёт срока', warn: 'проверка пройдена', ok: 'проверка пройдена' };

// The checks as lines for a page: { level, code, text, items } (items cut to 50); the server of variant 5 shows them
export const INLINE = ['new-account', 'size', 'skipped', 'copy'];
export function describe(result) {
  return result.checks.map(c => ({ level: c.level, code: c.code, text: TEXT[c.code] || c.code, items: (c.items || []).slice(0, 50).map(String), inline: INLINE.includes(c.code) }));
}

// Text from the submission goes into the comment only as code: no mentions, links or markup of someone else's making
export const code = v => '`' + String(v).replace(/[`\r\n]/g, ' ').slice(0, 200) + '`';

export function report(result) {
  const lines = ['## Автоматическая проверка', '', VERDICT[result.verdict], ''];
  if (result.set) lines.push(`Набор ${code(result.set.title)}: ссылок ${result.set.tabs.length}, папок ${result.set.groups.length}.`, '');
  for (const c of result.checks) {
    const head = TEXT[c.code] || c.code;
    const inline = INLINE.includes(c.code);
    lines.push(`- ${ICON[c.level]} ${head}${inline && c.items ? c.items.map(i => (c.code === 'copy' ? i : String(Number(i) || 0))).join(', ') : ''}`);
    if (!inline && c.items) for (const it of c.items.slice(0, 20)) lines.push('  - ' + code(it));
    if (!inline && c.items && c.items.length > 20) lines.push(`  - …и ещё ${c.items.length - 20}`);
  }
  if (!result.checks.length) lines.push('- ✅ Замечаний нет.');
  lines.push('', '<sub>Проверка ищет личные данные, сокращённые и закрытые ссылки, рекламные метки, повторы, неработающие адреса и сайты из списков. Решение о публикации принимает человек.</sub>');
  return lines.join('\n');
}
