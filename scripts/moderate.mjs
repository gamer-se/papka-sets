// Workflow "Модерация": runs when a label is put on an issue.
//   «принято» on a submission → the set is checked again (without opening its pages), written to sets/s<number>.json,
//                                committed, the issue gets «опубликован» and is closed. A set with «нужны правки» is not published.
//   «снять» on a submission or a complaint → sets/s<number>.json is deleted, removed.json gets a line, the issues are closed.
// Only people with write access may do either: a label put by anyone else is taken off again.
// The script commits only sets/ and removed.json; gallery.json is built from sets/ when the site is published.
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseForm, licenseOf } from './lib/issue.mjs';
import { checkSubmission, report, code } from './lib/checks.mjs';
import { github, upsertReport } from './lib/github.mjs';
import { readSets, saveSet, removeSet, setFile, reasonId } from './lib/gallery.mjs';
import { readList, setIdOf } from './check.mjs';
import { SHARE_BASE, GALLERY_URL } from './lib/config.mjs';
const S = createRequire(import.meta.url)('./lib/sharelink.js');

const MODERATORS = ['admin', 'maintain', 'write'];
const names = issue => (issue.labels || []).map(l => (typeof l === 'string' ? l : l.name));

// Applies a change to a fresh copy of main and pushes it; on a race with another run it starts again from the new main
export function gitCommit(root, message, apply, attempts = 4) {
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] }).toString();
  for (let i = 1; i <= attempts; i++) {
    git('fetch', '--quiet', 'origin', 'main');
    git('reset', '--quiet', '--hard', 'origin/main');
    const result = apply();
    if (!result) return null;
    const paths = ['sets', 'removed.json'].filter(p => existsSync(join(root, p)) || git('ls-files', p).trim());
    git('add', '--all', '--', ...paths);
    if (!git('status', '--porcelain', '--', ...paths).trim()) return result;
    git('-c', 'user.name=papka-sets', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '--quiet', '-m', message);
    try { git('push', '--quiet', 'origin', 'HEAD:main'); return result; }
    catch (e) { if (i === attempts) throw e; }
  }
  return null;
}

export async function moderate(event, { gh, root, commit = gitCommit, now = new Date() }) {
  const issue = event.issue, label = event.label && event.label.name, who = event.sender.login;
  if (label !== 'принято' && label !== 'снять') return 'not-ours';
  if (!MODERATORS.includes(await gh.permission(who))) {
    await gh.removeLabel(issue.number, label);
    await gh.comment(issue.number, `Метку «${label}» ставит модератор, поэтому она снята.`);
    return 'not-a-moderator';
  }
  const labels = names(issue);
  if (label === 'принято') {
    if (!labels.includes('заявка')) return 'not-a-submission';
    return publish(issue, { gh, root, commit, now });
  }
  return takeDown(issue, labels.includes('жалоба'), { gh, root, commit, now });
}

async function publish(issue, { gh, root, commit, now }) {
  const form = parseForm(issue.body);
  const id = 's' + issue.number;
  const result = await checkSubmission(form, {
    published: readSets(join(root, 'sets')), selfId: id,
    lists: { blocked: readList(root, 'blocked-hosts.txt'), shorteners: readList(root, 'shorteners.txt') }
  });
  if (result.verdict === 'fail') {
    await upsertReport(gh, issue.number, report(result));
    await gh.removeLabel(issue.number, 'принято');
    await gh.comment(issue.number, 'Не опубликовано: проверка нашла, что исправить (см. отчёт выше). Метка «принято» снята.');
    return 'blocked';
  }
  const share = (await S.encode(result.set, { base: SHARE_BASE, clean: true })).fragment;
  const file = setFile({
    id, issue: issue.number, form: { ...form, licenseId: licenseOf(form.license) }, author: issue.user.login,
    submitted: issue.created_at, published: now.toISOString(), set: result.set, share
  });
  const done = commit(root, `Опубликован набор ${id}`, () => { saveSet(root, file); return true; });
  if (!done) return 'nothing';
  await gh.comment(issue.number, `Набор опубликован: ${GALLERY_URL}#${id} — ссылок ${file.tabs.length}. Галерея обновится через несколько минут. Спасибо!`);
  await gh.addLabels(issue.number, ['опубликован']);
  for (const l of ['принято', 'проверка пройдена', 'нужны правки', 'ждёт срока']) await gh.removeLabel(issue.number, l);
  await gh.close(issue.number, 'completed');
  return 'published';
}

async function takeDown(issue, isComplaint, { gh, root, commit, now }) {
  const form = parseForm(issue.body);
  const id = isComplaint ? setIdOf(form.set) : 's' + issue.number;
  if (!id) { await gh.comment(issue.number, 'В жалобе нет номера набора — снимать нечего.'); return 'no-id'; }
  const entry = { removed: now.toISOString(), reason: isComplaint ? reasonId(form.reason) : 'moderator', ...(isComplaint ? { complaint: issue.number } : {}) };
  const file = commit(root, `Снят набор ${id}`, () => removeSet(root, id, entry));
  if (!file) { await gh.comment(issue.number, `Набора ${id} в галерее нет: возможно, его уже сняли.`); return 'missing'; }
  const setIssue = file.issue;
  await gh.comment(issue.number, `Набор ${id} ${code(file.title)} снят из галереи. Галерея обновится через несколько минут.`);
  if (isComplaint && setIssue && setIssue !== issue.number) {
    await gh.comment(setIssue, `Набор снят из галереи по жалобе #${issue.number}.`);
    await gh.addLabels(setIssue, ['снят']);
    await gh.removeLabel(setIssue, 'опубликован');
  }
  if (!isComplaint) await gh.removeLabel(issue.number, 'опубликован');
  await gh.addLabels(issue.number, ['снят']);
  await gh.removeLabel(issue.number, 'снять');
  await gh.close(issue.number, 'completed');
  return 'removed';
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const gh = github({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY });
  const outcome = await moderate(event, { gh, root: process.cwd() });
  console.log(`#${event.issue.number}: ${outcome}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${['published', 'removed'].includes(outcome)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
