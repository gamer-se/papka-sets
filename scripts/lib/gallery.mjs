// Files of the gallery.
//   sets/<id>.json  — one published set. It is also a papkaTabSet, so Papka New Tab imports the file as it is.
//   gallery.json    — what the gallery page loads: every set with its links, newest first. Built by scripts/build-site.mjs
//                     when the site is published, never committed: two moderators at once then never edit the same file.
//   removed.json    — the log of sets taken down: id, title, date, reason (never the complaint's text or its author).
// Ids: s<issue number> for a set that came as a submission, a<number> for a set the moderators added themselves
// (scripts/curated.mjs); the two never collide.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Topic ids are the same as the sections of the author's set; the names are those of the form's dropdown
export const TOPICS = {
  ai: 'ИИ-сервисы', learn: 'Учёба и курсы', career: 'Работа и карьера', security: 'Безопасность', finance: 'Финансы и учёт',
  design: 'Дизайн', dev: 'Разработка', media: 'Видео и звук', text: 'Тексты и редактура', osint: 'Поиск и проверка',
  travel: 'Путешествия', home: 'Дом и быт', other: 'Другое'
};
export const topicId = name => Object.keys(TOPICS).find(k => TOPICS[k] === String(name || '').trim()) || 'other';
export const REASONS = {
  'Вредный или мошеннический сайт': 'malware', 'Личные данные': 'personal', 'Нарушает закон': 'law', 'Реклама или спам': 'ads',
  'Нарушены мои права': 'rights', 'Ссылка не работает': 'broken', 'Другое': 'other'
};
export const reasonId = name => REASONS[String(name || '').trim()] || 'other';

const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };

export function setFile({ id, issue, form, author, submitted, published, set, share }) {
  return {
    papkaTabSet: 1, saved: published, source: 'papka-community', id, issue,
    title: set.title, desc: String(form.desc || '').trim(), topic: topicId(form.topic), license: form.licenseId,
    author, submitted, published,
    groups: set.groups.map(g => ({ id: g.id, title: g.title, color: g.color, ...(g.parent ? { parent: g.parent } : {}) })),
    tabs: set.tabs.map(t => ({ url: t.url, title: t.title || '', ...(t.group ? { group: t.group } : {}) })),
    share
  };
}

export function readSets(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => /^[as]\d+\.json$/.test(f)).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

export function buildGallery(sets, now = new Date()) {
  const topics = {};
  // newest first; sets published at the same moment keep their number order (a1, a2 … a10)
  const out = sets.slice().sort((a, b) => String(b.published).localeCompare(String(a.published)) || String(a.id).localeCompare(String(b.id), 'en', { numeric: true })).map(s => {
    topics[s.topic] = (topics[s.topic] || 0) + 1;
    const freq = {};
    for (const t of s.tabs) { const h = hostOf(t.url); if (h) freq[h] = (freq[h] || 0) + 1; }
    const gIndex = new Map(s.groups.map((g, i) => [g.id, i]));
    return {
      id: s.id, title: s.title, desc: s.desc, topic: s.topic, license: s.license, author: s.author, ...(s.by ? { by: s.by } : {}), published: s.published,
      count: s.tabs.length,
      folders: s.groups.map(g => (gIndex.has(g.parent) ? [g.title, g.color, gIndex.get(g.parent)] : [g.title, g.color])),
      hosts: Object.entries(freq).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(e => e[0]),
      items: s.tabs.map(t => (gIndex.has(t.group) ? [t.title, t.url, gIndex.get(t.group)] : [t.title, t.url])),
      share: s.share
    };
  });
  return { papkaGallery: 1, built: now.toISOString(), count: out.length, topics, sets: out };
}

export function saveSet(root, file) {
  mkdirSync(join(root, 'sets'), { recursive: true });
  writeFileSync(join(root, 'sets', file.id + '.json'), JSON.stringify(file, null, 1) + '\n');
}

export function removeSet(root, id, entry) {
  const path = join(root, 'sets', id + '.json');
  if (!existsSync(path)) return null;
  const file = JSON.parse(readFileSync(path, 'utf8'));
  rmSync(path);
  const logPath = join(root, 'removed.json');
  const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : [];
  log.push({ id, title: file.title, published: file.published, ...entry });
  writeFileSync(logPath, JSON.stringify(log, null, 1) + '\n');
  return file;
}
