// URLhaus (abuse.ch): a public database of sites that spread malware. Its API asks for a free Auth-Key
// (urlhaus.abuse.ch/api). Without the secret URLHAUS_AUTH_KEY the check simply skips this step.
// Host query: POST https://urlhaus-api.abuse.ch/v1/host/ with host=<name>; query_status "ok" lists urls with url_status.
// Check the answer's shape again when the key is first set up: abuse.ch is moving to a new API.
export function makeUrlhaus({ key, fetchImpl = fetch, concurrency = 4 } = {}) {
  if (!key) return null;
  async function listed(host) {
    const res = await fetchImpl('https://urlhaus-api.abuse.ch/v1/host/', {
      method: 'POST',
      headers: { 'Auth-Key': key, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ host }).toString()
    });
    if (!res.ok) throw new Error('URLhaus ' + res.status);
    const data = await res.json();
    if (data.query_status === 'no_results') return false;
    if (data.query_status !== 'ok') throw new Error('URLhaus ' + data.query_status);
    return (data.urls || []).some(u => u.url_status === 'online');
  }
  return async function urlhaus(hosts) {
    const queue = hosts.slice(), out = [];
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (let h; (h = queue.shift());) if (await listed(h)) out.push(h);
    }));
    return out.sort();
  };
}
