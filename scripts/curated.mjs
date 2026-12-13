// Sets the moderators add themselves, without a submission (for example the starter sets of the gallery).
//   node scripts/curated.mjs <spec.json> --author <GitHub login> [--by "<name shown on the set>"] [--dry]
// spec.json is a list of { key, title, desc, topic, license?, groups: [[folder title, color, [[url, link title], …]], …] }.
// Each set goes through the same checks as a submission (without opening the pages: run the «Ссылки» workflow for that)
// and is written to sets/a<number>.json. A set whose key is already there keeps its id and is rewritten.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { checkSubmission, describe } from './lib/checks.mjs';
import { readSets, saveSet, TOPICS } from './lib/gallery.mjs';
import { readList } from './check.mjs';
import { SHARE_BASE } from './lib/config.mjs';
const S = createRequire(import.meta.url)('./lib/sharelink.js');

const LICENSES = { 'CC-BY-4.0': 'CC BY 4.0', 'CC0-1.0': 'CC0 1.0' };

export function toTabSet(entry) {
  const groups = [], tabs = [];
  entry.groups.forEach(([title, color, links], i) => {
    const id = 'g' + (i + 1);
    groups.push({ id, title, color });
    for (const [url, name] of links) tabs.push({ url: /^https?:\/\//.test(url) ? url : 'https://' + url, title: name, group: id });
  });
  return { title: entry.title, groups, tabs };
}

export async function buildCurated(spec, { root, author, by = '', now = new Date() }) {
  if (!/^[A-Za-z0-9-]{1,39}$/.test(author || '')) throw new Error('--author: a GitHub login');
  const published = readSets(join(root, 'sets'));
  const byKey = new Map(published.filter(s => s.key).map(s => [s.key, s.id]));
  let next = Math.max(0, ...published.filter(s => /^a\d+$/.test(s.id)).map(s => Number(s.id.slice(1)))) + 1;
  const lists = { blocked: readList(root, 'blocked-hosts.txt'), shorteners: readList(root, 'shorteners.txt') };
  const files = [], problems = [];
  for (const entry of spec) {
    if (!TOPICS[entry.topic]) { problems.push(`${entry.key}: unknown topic ${entry.topic}`); continue; }
    const license = entry.license || 'CC-BY-4.0';
    const id = byKey.get(entry.key) || 'a' + next++;
    const share = (await S.encode(toTabSet(entry), { base: SHARE_BASE, clean: true })).fragment;
    const result = await checkSubmission(
      { rules: { ticked: 1, total: 1 }, license: LICENSES[license], title: entry.title, desc: entry.desc, link: SHARE_BASE + '#' + share },
      { published: published.filter(p => p.id !== id), selfId: id, lists, now: now.getTime() });
    if (result.verdict === 'fail' || result.checks.some(c => c.level === 'warn' && c.code !== 'meta')) problems.push(`${entry.key}: ` + describe(result).map(c => `${c.level} ${c.code} ${c.items.join(", ")}`).join("; "));
    if (result.verdict === 'fail') continue;
    const old = published.find(p => p.id === id);
    files.push({
      papkaTabSet: 1, saved: now.toISOString(), source: 'papka-community', id, key: entry.key, issue: null,
      title: result.set.title, desc: String(entry.desc).trim(), topic: entry.topic, license,
      author, ...(by ? { by } : {}), submitted: old ? old.submitted : now.toISOString(), published: old ? old.published : now.toISOString(),
      groups: result.set.groups.map(g => ({ id: g.id, title: g.title, color: g.color })),
      tabs: result.set.tabs.map(t => ({ url: t.url, title: t.title || '', ...(t.group ? { group: t.group } : {}) })),
      share: (await S.encode(result.set, { base: SHARE_BASE, clean: true })).fragment
    });
  }
  return { files, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const specPath = args[0];
  if (!specPath || !existsSync(specPath)) { console.error('usage: node scripts/curated.mjs <spec.json> --author <login> [--by "<name>"] [--dry]'); process.exit(2); }
  const root = process.cwd();
  const { files, problems } = await buildCurated(JSON.parse(readFileSync(specPath, 'utf8')), { root, author: opt('--author'), by: opt('--by') || '' });
  for (const p of problems) console.log('! ' + p);
  for (const f of files) {
    console.log(`${f.id}  ${String(f.tabs.length).padStart(3)}  ${f.title}`);
    if (!args.includes('--dry')) saveSet(root, f);
  }
  process.exit(problems.length ? 1 : 0);
}
