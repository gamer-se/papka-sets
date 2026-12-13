// Workflow "Проверка": runs when a submission or a complaint is opened, edited or reopened, and once a day for
// submissions that wait (a new account, too many submissions in a day). It writes one report comment and sets labels.
// It reads the issue from the event file (GITHUB_EVENT_PATH), never from the workflow text: the body is someone else's text.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseForm } from './lib/issue.mjs';
import { checkSubmission, report, LABEL, code } from './lib/checks.mjs';
import { github, ensureLabels, upsertReport } from './lib/github.mjs';
import { makeProbe } from './lib/probe.mjs';
import { makeUrlhaus } from './lib/urlhaus.mjs';
import { readSets } from './lib/gallery.mjs';
import { GALLERY_URL } from './lib/config.mjs';

const STATUS = ['нужны правки', 'ждёт срока', 'проверка пройдена'];

export function readList(root, name) {
  const p = join(root, 'lists', name);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim().toLowerCase().replace(/^www\./, '')).filter(Boolean);
}

export const setIdOf = v => { const m = String(v || '').trim().match(/^#?([as])?(\d{1,7})$/i); return m ? (m[1] || 's').toLowerCase() + Number(m[2]) : null; };

export async function checkIssue(issue, { gh, root, probe, urlhaus, now = Date.now() }) {
  const labels = (issue.labels || []).map(l => (typeof l === 'string' ? l : l.name));
  if (issue.state && issue.state !== 'open') return 'closed';
  if (labels.includes('опубликован') || labels.includes('снят')) return 'done';
  if (labels.includes('жалоба')) return complaint(issue, { gh, root });
  if (!labels.includes('заявка')) return 'not-ours';

  const form = parseForm(issue.body);
  const login = issue.user.login;
  const author = await gh.user(login);
  const created = Date.parse(issue.created_at);
  const before = (await gh.issuesBy(login, 'заявка', new Date(created - 864e5).toISOString()))
    .filter(i => !i.pull_request && i.number !== issue.number && Date.parse(i.created_at) < created && Date.parse(i.created_at) >= created - 864e5).length;
  const result = await checkSubmission(form, {
    author, recentByAuthor: before, published: readSets(join(root, 'sets')), selfId: 's' + issue.number,
    lists: { blocked: readList(root, 'blocked-hosts.txt'), shorteners: readList(root, 'shorteners.txt') },
    probe, urlhaus, now
  });
  await upsertReport(gh, issue.number, report(result));
  const want = LABEL[result.verdict];
  for (const l of STATUS) if (l !== want && labels.includes(l)) await gh.removeLabel(issue.number, l);
  if (!labels.includes(want)) await gh.addLabels(issue.number, [want]);
  return result.verdict;
}

async function complaint(issue, { gh, root }) {
  const form = parseForm(issue.body);
  const id = setIdOf(form.set);
  const set = id && readSets(join(root, 'sets')).find(s => s.id === id);
  const text = set
    ? `Жалобу получили. Модератор посмотрит набор ${id} ${code(set.title)} (${GALLERY_URL}#${id}). Если набор нарушает правила, его снимут — тогда здесь появится отметка «снят».`
    : `Набора с номером ${code(String(form.set || '').slice(0, 20))} в галерее нет. Номер указан на карточке набора, например s12 — исправьте его в жалобе.`;
  await upsertReport(gh, issue.number, text);
  return set ? 'complaint' : 'complaint-unknown-set';
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const gh = github({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY });
  const ctx = { gh, root: process.cwd(), probe: makeProbe(), urlhaus: makeUrlhaus({ key: process.env.URLHAUS_AUTH_KEY }) || undefined };
  await ensureLabels(gh);
  const issues = event.issue ? [event.issue]
    : await gh.call('GET', `/repos/${process.env.GITHUB_REPOSITORY}/issues?labels=${encodeURIComponent('ждёт срока')}&state=open&per_page=50`);
  for (const issue of issues) console.log(`#${issue.number}: ${await checkIssue(issue, ctx)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
