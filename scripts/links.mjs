// Workflow "Ссылки" (run by hand): do the links open? Checks either the addresses given when the run is started
// (input "urls", separated by spaces or new lines) or, without them, every link of every published set.
// It only reads: the report goes to the run log and its summary, nothing is committed or labelled.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeProbe } from './lib/probe.mjs';
import { readSets } from './lib/gallery.mjs';

export async function checkLinks(urls, probe, workers = 8) {
  const queue = [...new Set(urls)], out = [];
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let u; (u = queue.shift());) out.push({ url: u, status: await probe(u) });
  }));
  const order = { broken: 0, unknown: 1, ok: 2 };
  return out.sort((a, b) => order[a.status] - order[b.status] || a.url.localeCompare(b.url));
}

export function summary(rows) {
  const n = s => rows.filter(r => r.status === s).length;
  const lines = [`Проверено ссылок: ${rows.length}. Открываются: ${n('ok')}, не открываются: ${n('broken')}, не ответили роботу: ${n('unknown')}.`, ''];
  for (const s of ['broken', 'unknown']) {
    const list = rows.filter(r => r.status === s);
    if (!list.length) continue;
    lines.push(s === 'broken' ? '### Не открываются' : '### Не ответили роботу (могут открываться у человека)', '');
    for (const r of list) lines.push('- ' + r.url.replace(/[`<>]/g, ''));
    lines.push('');
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const given = String(process.env.LINKS || '').split(/\s+/).filter(u => /^https?:\/\/\S+$/i.test(u));
  const urls = given.length ? given : readSets(join(process.cwd(), 'sets')).flatMap(s => s.tabs.map(t => t.url));
  const rows = await checkLinks(urls, makeProbe());
  for (const r of rows) console.log(r.status.padEnd(8) + r.url);
  const text = summary(rows);
  console.log('\n' + text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
}
