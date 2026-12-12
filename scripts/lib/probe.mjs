// Does a page open? probe(url) → 'ok' | 'broken' | 'unknown'.
// It never sends cookies or tokens, follows at most 5 redirects by hand and refuses any address that resolves to a
// private, loopback or link-local network: the check runs on a GitHub machine and must not reach anything inside it.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export function isPrivateIp(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const s = ip.toLowerCase();
  if (s === '::' || s === '::1') return true;
  const v4 = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return isPrivateIp(v4[1]);
  return /^(f[cd]|fe[89ab]|ff)/.test(s);
}

export function makeProbe({ fetchImpl = fetch, resolve = h => lookup(h, { all: true }), timeout = 8000 } = {}) {
  async function safeHost(host) {
    const bare = host.replace(/^\[|\]$/g, '');
    if (isIP(bare)) return !isPrivateIp(bare);
    try { const all = await resolve(bare); return all.length > 0 && all.every(a => !isPrivateIp(a.address)); }
    catch (e) { return null; }   // the name does not resolve
  }
  async function once(url, method) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      return await fetchImpl(url, { method, redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (compatible; papka-sets-check)', accept: 'text/html,*/*' } });
    } finally { clearTimeout(timer); }
  }
  return async function probe(url) {
    let current = url;
    for (let hop = 0; hop <= 5; hop++) {
      let p; try { p = new URL(current); } catch (e) { return 'broken'; }
      if (p.protocol !== 'http:' && p.protocol !== 'https:') return 'unknown';
      const safe = await safeHost(p.hostname);
      if (safe === null) return 'broken';
      if (!safe) return 'unknown';
      let res;
      try {
        res = await once(current, 'HEAD');
        if ([403, 405, 501].includes(res.status)) res = await once(current, 'GET');
      } catch (e) {
        if (e.name === 'AbortError') return 'unknown';
        const code = e.cause && e.cause.code;
        return ['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT'].includes(code) ? 'broken' : 'unknown';
      }
      if (res.body && res.body.cancel) res.body.cancel().catch(() => {});
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { current = new URL(res.headers.get('location'), current).toString(); continue; }
      if (res.status < 400) return 'ok';
      if (res.status === 404 || res.status === 410) return 'broken';
      return 'unknown';   // 401, 403, 429, 5xx: the site answers, but not to a robot
    }
    return 'unknown';
  };
}
