// Tests of the submission check, the publishing and the gallery, without the network and without GitHub:
// the API, the page probe and git are replaced by fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { parseForm, licenseOf } from '../scripts/lib/issue.mjs';
import { checkSubmission, report, LABEL } from '../scripts/lib/checks.mjs';
import { buildGallery, readSets, topicId } from '../scripts/lib/gallery.mjs';
import { isPrivateIp, makeProbe } from '../scripts/lib/probe.mjs';
import { checkIssue, setIdOf, readList } from '../scripts/check.mjs';
import { moderate } from '../scripts/moderate.mjs';
const S = createRequire(import.meta.url)('../scripts/lib/sharelink.js');

const NOW = Date.parse('2026-12-20T10:00:00Z');
const tabs = n => Array.from({ length: n }, (_, i) => ({ url: `https://site${i}.example/page`, title: `Страница ${i}`, group: i % 2 ? 'g2' : 'g1' }));
const SET = (list = tabs(6)) => ({ papkaTabSet: 1, title: 'Для учёбы', groups: [{ id: 'g1', title: 'Курсы', color: 'blue' }, { id: 'g2', title: 'Словари', color: 'green' }], tabs: list });
const link = async set => (await S.encode(set, { base: 'https://gamer-se.github.io/papka/community/s/' })).url;

function body(f) {
  return [
    '### Ссылка на набор', '', f.link, '',
    '### Название', '', f.title ?? 'Для учёбы', '',
    '### Кому и зачем пригодится', '', f.desc ?? 'Студентам первого курса: словари и курсы.', '',
    '### Тема', '', f.topic ?? 'Учёба и курсы', '',
    '### Лицензия набора', '', f.license ?? 'CC BY 4.0 — с указанием автора', '',
    '### Правила', '', ...(f.rules ?? ['X', 'X', 'X', 'X']).map((m, i) => `- [${m === 'X' ? 'X' : ' '}] Пункт ${i + 1}`)
  ].join('\n');
}
const ctx = extra => ({ author: { login: 'reader', created_at: '2025-01-01T00:00:00Z' }, recentByAuthor: 0, published: [], lists: { blocked: [], shorteners: ['bit.ly', 'clck.ru'] }, now: NOW, ...extra });
const codes = r => r.checks.map(c => c.code);

test('the form is read: fields, empty answers, ticked boxes, licence', async () => {
  const f = parseForm(body({ link: 'https://gamer-se.github.io/papka/community/s/#v1.abc', rules: ['X', ' ', 'X', 'X'] }).replace('Для учёбы', '_No response_'));
  assert.equal(f.link, 'https://gamer-se.github.io/papka/community/s/#v1.abc');
  assert.equal(f.title, '');
  assert.deepEqual(f.rules, { ticked: 3, total: 4 });
  assert.equal(licenseOf(f.license), 'CC-BY-4.0');
  assert.equal(licenseOf('CC0 — без условий'), 'CC0-1.0');
  assert.equal(licenseOf('что-то'), null);
  assert.equal(topicId('Учёба и курсы'), 'learn');
  assert.equal(topicId('Непонятно'), 'other');
  // a link wrapped in `code`, <angle brackets> or words is still read
  for (const v of ['` https://gamer-se.github.io/papka/community/s/#v1.abc `', '<https://gamer-se.github.io/papka/community/s/#v1.abc>', 'вот: https://gamer-se.github.io/papka/community/s/#v1.abc спасибо'])
    assert.equal(parseForm(body({ link: v })).link, 'https://gamer-se.github.io/papka/community/s/#v1.abc');
});

test('a clean set passes, and the report says so', async () => {
  const r = await checkSubmission(parseForm(body({ link: await link(SET()) })), ctx());
  assert.equal(r.verdict, 'ok', JSON.stringify(r.checks));
  assert.equal(r.set.tabs.length, 6);
  assert.equal(LABEL[r.verdict], 'проверка пройдена');
  assert.match(report(r), /Проверка пройдена/);
  assert.match(report(r), /Замечаний нет/);
});

test('rules, licence, title, description and advertising are required', async () => {
  const f = parseForm(body({ link: await link(SET()), rules: ['X', ' ', ' ', 'X'], license: '', title: 'x'.repeat(81), desc: 'Промокод на скидку 50%' }));
  const r = await checkSubmission(f, ctx());
  assert.equal(r.verdict, 'fail');
  for (const c of ['rules', 'license', 'title', 'ads-text']) assert.ok(codes(r).includes(c), c);
});

test('personal data, shorteners, blocked sites fail; tracking tags and repeats are cleaned', async () => {
  const list = [
    ...tabs(4),
    { url: 'https://docs.google.com/document/d/abc/edit?usp=sharing', title: 'Мой документ' },
    { url: 'https://bit.ly/3xyz', title: 'Короткая' },
    { url: 'https://casino.example/', title: 'Казино' },
    { url: 'https://site1.example/page?utm_source=tg', title: 'Повтор с меткой' }
  ];
  const r = await checkSubmission(parseForm(body({ link: await link(SET(list)) })), ctx({ lists: { blocked: ['casino.example'], shorteners: ['bit.ly'] } }));
  assert.equal(r.verdict, 'fail');
  for (const c of ['personal', 'shorteners', 'blocked', 'tracking', 'dupes']) assert.ok(codes(r).includes(c), c);
  assert.ok(!r.set.tabs.some(t => /utm_/.test(t.url)));
  assert.equal(r.set.tabs.filter(t => t.url === 'https://site1.example/page').length, 1);
});

test('a new account and too many submissions a day wait; a broken link fails with its reason', async () => {
  const r = await checkSubmission(parseForm(body({ link: await link(SET()) })), ctx({ author: { created_at: '2026-12-18T10:00:00Z' }, recentByAuthor: 3 }));
  assert.equal(r.verdict, 'wait');
  assert.deepEqual(codes(r), ['new-account', 'per-day']);
  const cut = (await link(SET())).slice(0, -12);
  const b = await checkSubmission(parseForm(body({ link: cut })), ctx());
  assert.equal(b.verdict, 'fail');
  assert.match(codes(b)[0], /^link-/);
  assert.match(report(b), /повреждена|распаковать/);
});

test('services for getting round blocks and Meta sites are flagged for the moderator', async () => {
  const list = [...tabs(4), { url: 'https://fastvpn.example/download', title: 'Быстрый доступ' }, { url: 'https://tools.example/', title: 'Прокси для браузера' },
    { url: 'https://www.instagram.com/someone', title: 'Профиль' }, { url: 'https://news.example/', title: 'Новости о провайдерах' }];
  const r = await checkSubmission(parseForm(body({ link: await link(SET(list)) })), ctx());
  assert.equal(r.verdict, 'warn');
  assert.deepEqual(r.checks.find(c => c.code === 'vpn').items, ['https://fastvpn.example/download', 'https://tools.example/']);
  assert.deepEqual(r.checks.find(c => c.code === 'meta').items, ['https://www.instagram.com/someone']);
});

test('size limits and broken pages: a few broken links warn, many fail', async () => {
  const small = await checkSubmission(parseForm(body({ link: await link(SET(tabs(2))) })), ctx());
  assert.ok(codes(small).includes('size'));
  const probeSome = n => async url => (Number(url.match(/site(\d+)/)[1]) < n ? 'broken' : 'ok');
  const few = await checkSubmission(parseForm(body({ link: await link(SET(tabs(10))) })), ctx({ probe: probeSome(1) }));
  assert.equal(few.checks.find(c => c.code === 'broken').level, 'warn');
  const many = await checkSubmission(parseForm(body({ link: await link(SET(tabs(10))) })), ctx({ probe: probeSome(5) }));
  assert.equal(many.checks.find(c => c.code === 'broken').level, 'fail');
});

test('malware hosts fail; a copy of a published set warns, but not the set itself', async () => {
  const l = await link(SET());
  const bad = await checkSubmission(parseForm(body({ link: l })), ctx({ urlhaus: async hosts => hosts.filter(h => h === 'site3.example') }));
  assert.deepEqual(bad.checks.find(c => c.code === 'malware').items, ['site3.example']);
  const published = [{ id: 's4', tabs: tabs(6) }];
  const copy = await checkSubmission(parseForm(body({ link: l })), ctx({ published }));
  assert.deepEqual(copy.checks.find(c => c.code === 'copy').items, ['s4']);
  const self = await checkSubmission(parseForm(body({ link: l })), ctx({ published, selfId: 's4' }));
  assert.ok(!codes(self).includes('copy'));
});

test('text from the submission goes into the report only as code', async () => {
  const set = SET(); set.title = '@everyone [click](https://evil.example) `x`';
  const r = await checkSubmission(parseForm(body({ link: await link(set), title: '' })), ctx());
  const text = report(r);
  assert.ok(!/(^|[^`])@everyone/.test(text.replace(/`[^`]*`/g, '')), text);
});

test('private and link-local addresses are never opened', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.20.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2a00:1450:4010::64']) assert.ok(!isPrivateIp(ip), ip);
  let fetched = 0;
  const probe = makeProbe({ fetchImpl: async () => { fetched++; return new Response(null, { status: 200 }); }, resolve: async h => [{ address: h === 'inside.example' ? '10.0.0.7' : '93.184.216.34' }] });
  assert.equal(await probe('http://inside.example/'), 'unknown');
  assert.equal(await probe('http://169.254.169.254/latest/meta-data'), 'unknown');
  assert.equal(fetched, 0);
  assert.equal(await probe('https://outside.example/'), 'ok');
  // a redirect into the inside network stops there
  const hop = makeProbe({ fetchImpl: async url => (url.includes('outside') ? new Response(null, { status: 302, headers: { location: 'http://inside.example/admin' } }) : new Response(null, { status: 200 })), resolve: async h => [{ address: h === 'inside.example' ? '10.0.0.7' : '93.184.216.34' }] });
  assert.equal(await hop('https://outside.example/'), 'unknown');
  const gone = makeProbe({ fetchImpl: async () => new Response(null, { status: 404 }), resolve: async () => [{ address: '93.184.216.34' }] });
  assert.equal(await gone('https://outside.example/old'), 'broken');
  const noName = makeProbe({ resolve: async () => { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); } });
  assert.equal(await noName('https://no-such-name.example/'), 'broken');
});

// A fake GitHub: remembers comments, labels and closed issues
function fakeGh({ permission = 'write', sameDay = [] } = {}) {
  const log = { comments: [], labels: {}, removed: [], closed: [] };
  const gh = {
    log,
    user: async login => ({ login, created_at: '2024-03-01T00:00:00Z' }),
    issuesBy: async () => sameDay,
    permission: async () => permission,
    comments: async () => [],
    comment: async (n, b) => log.comments.push([n, b]),
    editComment: async () => {},
    addLabels: async (n, l) => { log.labels[n] = [...(log.labels[n] || []), ...l]; },
    removeLabel: async (n, l) => log.removed.push([n, l]),
    close: async n => log.closed.push(n)
  };
  return gh;
}
function repoDir() {
  const root = mkdtempSync(join(tmpdir(), 'papka-sets-'));
  mkdirSync(join(root, 'lists')); mkdirSync(join(root, 'sets'));
  writeFileSync(join(root, 'lists', 'shorteners.txt'), '# comment\nbit.ly\nwww.clck.ru  # with www\n');
  return root;
}
const noGit = (root, message, apply) => apply();

test('the issue check writes one report and the status label', async () => {
  const root = repoDir();
  assert.deepEqual(readList(root, 'shorteners.txt'), ['bit.ly', 'clck.ru']);
  const gh = fakeGh();
  const issue = { number: 7, state: 'open', labels: [{ name: 'заявка' }], user: { login: 'reader' }, created_at: '2026-12-20T09:00:00Z', body: body({ link: await link(SET()) }) };
  assert.equal(await checkIssue(issue, { gh, root, now: NOW }), 'ok');
  assert.deepEqual(gh.log.labels[7], ['проверка пройдена']);
  assert.equal(gh.log.comments.length, 1);
  assert.match(gh.log.comments[0][1], /^<!-- papka-sets-check -->/);
  const busy = fakeGh({ sameDay: [1, 2, 3].map(n => ({ number: n, created_at: '2026-12-20T08:00:00Z' })) });
  assert.equal(await checkIssue(issue, { gh: busy, root, now: NOW }), 'wait');
});

test('publishing: only a moderator, a failing set stays out, a good one becomes sets/s<n>.json and a gallery card', async () => {
  const root = repoDir();
  const issue = { number: 12, labels: [{ name: 'заявка' }, { name: 'проверка пройдена' }], user: { login: 'reader' }, created_at: '2026-12-19T09:00:00Z', body: body({ link: await link(SET()) }) };
  const ev = (who = 'artur') => ({ issue, label: { name: 'принято' }, sender: { login: who } });

  const outsider = fakeGh({ permission: 'read' });
  assert.equal(await moderate(ev('stranger'), { gh: outsider, root, commit: noGit }), 'not-a-moderator');
  assert.deepEqual(outsider.log.removed, [[12, 'принято']]);
  assert.ok(!existsSync(join(root, 'sets', 's12.json')));

  const badIssue = { ...issue, number: 13, body: body({ link: await link(SET([...tabs(3), { url: 'https://bit.ly/x', title: 'x' }])) }) };
  const gh0 = fakeGh();
  assert.equal(await moderate({ issue: badIssue, label: { name: 'принято' }, sender: { login: 'artur' } }, { gh: gh0, root, commit: noGit }), 'blocked');
  assert.ok(!existsSync(join(root, 'sets', 's13.json')));

  const gh = fakeGh();
  assert.equal(await moderate(ev(), { gh, root, commit: noGit, now: new Date(NOW) }), 'published');
  const file = JSON.parse(readFileSync(join(root, 'sets', 's12.json'), 'utf8'));
  assert.equal(file.papkaTabSet, 1);
  assert.equal(file.topic, 'learn');
  assert.equal(file.license, 'CC-BY-4.0');
  assert.equal(file.author, 'reader');
  assert.equal(file.tabs.length, 6);
  const back = await S.decode('#' + file.share);
  assert.equal(back.tabs.length, 6);
  assert.deepEqual(gh.log.labels[12], ['опубликован']);
  assert.deepEqual(gh.log.closed, [12]);

  const g = buildGallery(readSets(join(root, 'sets')), new Date(NOW));
  assert.equal(g.count, 1);
  assert.equal(g.sets[0].id, 's12');
  assert.deepEqual(g.sets[0].folders, [['Курсы', 'blue'], ['Словари', 'green']]);
  assert.equal(g.sets[0].items.length, 6);
  assert.equal(g.topics.learn, 1);
});

test('a complaint is answered, and «снять» on it takes the set down and logs only the reason', async () => {
  const root = repoDir();
  const pub = { number: 21, labels: [{ name: 'заявка' }], user: { login: 'reader' }, created_at: '2026-12-19T09:00:00Z', body: body({ link: await link(SET()) }) };
  await moderate({ issue: pub, label: { name: 'принято' }, sender: { login: 'artur' } }, { gh: fakeGh(), root, commit: noGit });
  assert.equal(setIdOf('S21'), 's21'); assert.equal(setIdOf('#21'), 's21'); assert.equal(setIdOf('набор'), null);

  const complaint = { number: 30, state: 'open', labels: [{ name: 'жалоба' }], user: { login: 'someone' }, body: '### Номер набора\n\ns21\n\n### Что не так\n\nЛичные данные\n\n### Подробнее\n\nТам мой телефон' };
  const gh1 = fakeGh();
  assert.equal(await checkIssue(complaint, { gh: gh1, root }), 'complaint');
  assert.match(gh1.log.comments[0][1], /s21/);

  const gh2 = fakeGh();
  assert.equal(await moderate({ issue: complaint, label: { name: 'снять' }, sender: { login: 'artur' } }, { gh: gh2, root, commit: noGit, now: new Date(NOW) }), 'removed');
  assert.ok(!existsSync(join(root, 'sets', 's21.json')));
  const log = JSON.parse(readFileSync(join(root, 'removed.json'), 'utf8'));
  assert.deepEqual(Object.keys(log[0]).sort(), ['complaint', 'id', 'published', 'reason', 'removed', 'title']);
  assert.equal(log[0].reason, 'personal');
  assert.ok(!JSON.stringify(log).includes('телефон'));
  assert.deepEqual(gh2.log.labels[21], ['снят']);
  assert.deepEqual(gh2.log.closed, [30]);
  assert.equal(await moderate({ issue: complaint, label: { name: 'снять' }, sender: { login: 'artur' } }, { gh: fakeGh(), root, commit: noGit }), 'missing');
});

test('links: report lists broken first, then the ones a robot could not open', async () => {
  const { checkLinks, summary } = await import('../scripts/links.mjs');
  const status = { 'https://a.example/': 'ok', 'https://b.example/': 'broken', 'https://c.example/': 'unknown' };
  const rows = await checkLinks(['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://a.example/'], async u => status[u], 2);
  assert.deepEqual(rows.map(r => r.status), ['broken', 'unknown', 'ok']);
  const text = summary(rows);
  assert.match(text, /Проверено ссылок: 3\. Открываются: 1, не открываются: 1, не ответили роботу: 1\./);
  assert.ok(text.indexOf('b.example') < text.indexOf('c.example'));
});

test('curated sets: a-ids, same key keeps its id, checks run, by is shown in the gallery', async () => {
  const { buildCurated, toTabSet } = await import('../scripts/curated.mjs');
  const { setIdOf } = await import('../scripts/check.mjs');
  const root = mkdtempSync(join(tmpdir(), 'curated-'));
  const spec = [
    { key: 'one', title: 'Первый', desc: 'Описание', topic: 'dev', groups: [['Справочники', 'blue', [['devhints.io', 'Devhints'], ['https://regex101.com/', 'regex101'], ['stackoverflow.com', 'Stack Overflow']]]] },
    { key: 'two', title: 'Второй', desc: 'Описание', topic: 'nope', groups: [] },
    { key: 'bad', title: 'Плохой', desc: 'Описание', topic: 'other', groups: [['Г', 'red', [['bit.ly/x', 'a'], ['bit.ly/y', 'b'], ['bit.ly/z', 'c']]]] }
  ];
  mkdirSync(join(root, 'lists'), { recursive: true });
  writeFileSync(join(root, 'lists', 'shorteners.txt'), 'bit.ly\n');
  assert.equal(toTabSet(spec[0]).tabs[0].url, 'https://devhints.io');
  const first = await buildCurated(spec, { root, author: 'gamer-se', by: 'Papka' });
  assert.deepEqual(first.files.map(f => f.id), ['a1']);
  assert.equal(first.problems.length, 2);
  const f = first.files[0];
  assert.equal(f.tabs.length, 3); assert.equal(f.groups[0].title, 'Справочники'); assert.equal(f.by, 'Papka'); assert.equal(f.issue, null);
  mkdirSync(join(root, 'sets')); writeFileSync(join(root, 'sets', 'a1.json'), JSON.stringify(f));
  const again = await buildCurated([spec[0], { ...spec[0], key: 'three', title: 'Третий' }], { root, author: 'gamer-se' });
  assert.deepEqual(again.files.map(x => x.id), ['a1', 'a2']);
  assert.equal(again.files[0].published, f.published);
  assert.equal(readSets(join(root, 'sets')).length, 1);
  const g = buildGallery([f]);
  assert.equal(g.sets[0].by, 'Papka'); assert.equal(g.sets[0].id, 'a1');
  assert.equal(setIdOf('a7'), 'a7'); assert.equal(setIdOf('#12'), 's12'); assert.equal(setIdOf('S3'), 's3'); assert.equal(setIdOf('b3'), null);
  await assert.rejects(buildCurated(spec, { root, author: 'bad login' }));
});

test('gallery: sets published together keep number order', () => {
  const at = '2026-12-13T15:00:00.000Z';
  const mk = id => ({ id, title: id, desc: '', topic: 'other', license: 'CC-BY-4.0', author: 'x', published: at, groups: [], tabs: [], share: '' });
  assert.deepEqual(buildGallery([mk('a10'), mk('a2'), mk('a1')]).sets.map(s => s.id), ['a1', 'a2', 'a10']);
});
