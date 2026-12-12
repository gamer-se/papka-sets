// A small client of the GitHub REST API for the workflows of this repository. The token is the workflow's own
// GITHUB_TOKEN; it goes only to api.github.com, never to the addresses inside a set.
const API = 'https://api.github.com';

export function github({ token, repo, fetchImpl = fetch }) {
  async function call(method, path, body) {
    const res = await fetchImpl(API + path, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'papka-sets-check',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error'
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) { const e = new Error(`GitHub ${method} ${path}: ${res.status} ${(data && data.message) || ''}`); e.status = res.status; throw e; }
    return data;
  }
  const r = '/repos/' + repo;
  const enc = encodeURIComponent;
  return {
    call,
    user: login => call('GET', '/users/' + enc(login)),
    permission: login => call('GET', `${r}/collaborators/${enc(login)}/permission`).then(d => d.permission).catch(e => (e.status === 404 ? 'none' : Promise.reject(e))),
    issuesBy: (login, label, since) => call('GET', `${r}/issues?creator=${enc(login)}&labels=${enc(label)}&state=all&since=${enc(since)}&per_page=100`),
    comments: n => call('GET', `${r}/issues/${n}/comments?per_page=100`),
    comment: (n, body) => call('POST', `${r}/issues/${n}/comments`, { body }),
    editComment: (id, body) => call('PATCH', `${r}/issues/comments/${id}`, { body }),
    addLabels: (n, labels) => call('POST', `${r}/issues/${n}/labels`, { labels }),
    removeLabel: (n, label) => call('DELETE', `${r}/issues/${n}/labels/${enc(label)}`).catch(e => (e.status === 404 ? null : Promise.reject(e))),
    close: (n, reason = 'completed') => call('PATCH', `${r}/issues/${n}`, { state: 'closed', state_reason: reason }),
    labels: () => call('GET', `${r}/labels?per_page=100`),
    createLabel: (name, color, description) => call('POST', `${r}/labels`, { name, color, description }).catch(e => (e.status === 422 ? null : Promise.reject(e)))
  };
}

// Labels of the repository: the forms add «заявка» and «жалоба», the check adds the next three, the moderator the rest
export const LABELS = [
  ['заявка', '2563eb', 'Набор предложен в галерею'],
  ['жалоба', 'b91c1c', 'Жалоба на опубликованный набор'],
  ['нужны правки', 'f59e0b', 'Автоматическая проверка нашла, что исправить'],
  ['ждёт срока', '94a3b8', 'Заявку посмотрят позже: новый аккаунт или много заявок за сутки'],
  ['проверка пройдена', '16a34a', 'Автоматическая проверка пройдена, решает модератор'],
  ['принято', '0d9488', 'Модератор: опубликовать набор'],
  ['опубликован', '0f766e', 'Набор есть в галерее'],
  ['снять', '7c3aed', 'Модератор: убрать набор из галереи'],
  ['снят', '6b7280', 'Набор убран из галереи']
];

export async function ensureLabels(gh) {
  const have = new Set((await gh.labels()).map(l => l.name));
  for (const [name, color, description] of LABELS) if (!have.has(name)) await gh.createLabel(name, color, description);
}

// One report comment per issue: the next run edits it instead of writing a new one
export const MARK = '<!-- papka-sets-check -->';
export async function upsertReport(gh, n, body) {
  const mine = (await gh.comments(n)).find(c => c.user && c.user.type === 'Bot' && String(c.body || '').startsWith(MARK));
  return mine ? gh.editComment(mine.id, MARK + '\n' + body) : gh.comment(n, MARK + '\n' + body);
}
