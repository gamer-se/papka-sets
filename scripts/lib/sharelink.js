// Copy of community/core/sharelink.js (796320e). Do not edit here: run community/_src/sync-vendor.sh
// A set of links carried inside a web address: the community page of Papka, variant 6 ("a set in a link, no server").
// Everything after # stays in the browser: the server that serves the page never receives it.
//
// Address:  <base>#v1.<data>   data = base64url( deflate-raw( JSON ) ), JSON = compact form below
//           <base>#v0.<data>   data = base64url( JSON ) — only where the browser has no CompressionStream
// Compact form: { v: 1, t: title, d: saved (ISO), g: [[id, title, color, parent?], ...], l: [[url, title?, group index?], ...] }
//   a link title equal to its host is left out; group index -1 or absent = a link outside groups.
//
//   encode(set, opts) → Promise<{ url, fragment, length, count, groups, skipped: [{ url, reason }], cleaned, suspicious: [{ index, url, reasons }] }>
//       set: a papkaTabSet { papkaTabSet: 1, title, saved, groups: [{ id, title, color, parent? }], tabs: [{ url, title, group }] }
//       opts: { base, clean (remove tracking parameters), maxLinks }
//   decode(addressOrFragment) → Promise<papkaTabSet & { skipped }>  — throws ShareError with .code on a broken or oversized link
//   inspect(url) → { url (cleaned), tracking: [names removed], suspicious: [reasons] }
//   limits — the numbers decode holds to
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Core = root.Core || {}).sharelink = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // The address of the receiving page. Papka's own domain is not chosen yet (papka.app turned out to be taken, 12.12.2026):
  // until it is, the page lives under the owner's GitHub account. Change it here, in one place, when the domain opens.
  const BASE = 'https://gamer-se.github.io/papka/community/s/';
  const limits = {
    links: 2000,          // links in one set
    groups: 200,          // groups in one set
    fragment: 600000,     // characters after #
    unpacked: 1048576,    // bytes of JSON after unpacking (1 MB): a small link cannot unpack into gigabytes
    url: 2048,            // characters in one address
    title: 300            // characters in one title
  };
  const COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  // Tracking parameters: they say where a click came from and nothing about the page itself
  const TRACKING = /^(utm_[a-z0-9_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|yclid|ysclid|msclkid|mc_cid|mc_eid|_openstat|igshid|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|rb_clickid|s_cid|twclid|ttclid|li_fat_id|wickedid|_ga|_gl)$/i;
  // Parameters that may give access to someone's account or document
  const SECRET = /^(token|access_token|id_token|refresh_token|auth|authuser|key|apikey|api_key|sig|signature|sid|session|sessionid|session_id|password|pass|pwd|secret|code|otp|ticket|invite|share_key|resourcekey|usp)$/i;
  const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[::1\]|\[f[cd][0-9a-f]*:.*\])$|\.(local|internal|lan|home|corp|localdomain)$/i;
  const MAIL_HOSTS = /^(mail\.(google|yandex|ru)\.com?|e\.mail\.ru|mail\.yandex\.ru|outlook\.(live|office)\.com|mail\.proton\.me)$/i;
  const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  const PHONE = /(?:\+|%2B)?\d[\d\-%20]{9,}\d/;

  class ShareError extends Error { constructor(code, message) { super(message || code); this.code = code; } }

  const str = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  function webUrl(u) {
    if (typeof u !== 'string' || !u || u.length > limits.url) return null;
    let p; try { p = new URL(u); } catch (e) { return null; }
    return p.protocol === 'http:' || p.protocol === 'https:' ? p : null;
  }
  const hostOf = u => { const p = webUrl(u); return p ? p.hostname.replace(/^www\./, '') : ''; };

  function inspect(url) {
    const p = webUrl(url);
    if (!p) return { url: null, tracking: [], suspicious: ['scheme'] };
    const tracking = [], suspicious = [];
    for (const name of [...p.searchParams.keys()]) {
      if (TRACKING.test(name)) { tracking.push(name); p.searchParams.delete(name); }
      else if (SECRET.test(name)) suspicious.push('param:' + name.toLowerCase());
    }
    if (p.username || p.password) suspicious.push('login');
    if (PRIVATE_HOST.test(p.hostname)) suspicious.push('private-host');
    if (MAIL_HOSTS.test(p.hostname)) suspicious.push('mail');
    if (/^docs\.google\.com$|^drive\.google\.com$|^disk\.yandex\.(ru|com)$|^yadi\.sk$|^cloud\.mail\.ru$|^1drv\.ms$|^dropbox\.com$|^www\.dropbox\.com$/i.test(p.hostname) && /\/(d|s|i|file|folders|edit|view|public)\b/.test(p.pathname)) suspicious.push('shared-file');
    const rest = decodeSafe(p.pathname + p.search + p.hash);
    if (EMAIL.test(rest)) suspicious.push('email');
    else if (PHONE.test(rest.replace(/[?&][a-z_]*id=\d+/gi, ''))) suspicious.push('phone');
    let out = p.toString();
    if (!p.search && /\?$/.test(out)) out = out.slice(0, -1);
    return { url: out, tracking, suspicious: [...new Set(suspicious)] };
  }
  function decodeSafe(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  // base64url without padding, for bytes
  function toB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64(s) {
    if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new ShareError('broken');
    const b = s.replace(/-/g, '+').replace(/_/g, '/');
    let bin; try { bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4)); } catch (e) { throw new ShareError('broken'); }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const canPack = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
  async function pack(bytes) {
    const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  // Unpacks no more than `max` bytes: a crafted link cannot make the page unpack a huge text
  async function unpack(bytes, max) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = []; let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) { try { await reader.cancel(); } catch (e) { /* the stream is closed anyway */ } throw new ShareError('too-big'); }
        parts.push(value);
      }
    } catch (e) { if (e instanceof ShareError) throw e; throw new ShareError('broken'); }
    const out = new Uint8Array(size); let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  async function encode(set, opts) {
    opts = opts || {};
    const max = Math.min(opts.maxLinks || limits.links, limits.links);
    const skipped = [], suspicious = [];
    let cleaned = 0;
    const groups = (Array.isArray(set && set.groups) ? set.groups : []).slice(0, limits.groups);
    const gIndex = new Map(groups.map((g, i) => [String(g.id), i]));
    const g = groups.map(x => {
      const row = [String(x.id).slice(0, 40), str(x.title, limits.title), COLORS.includes(x.color) ? x.color : 'grey'];
      if (x.parent != null && gIndex.has(String(x.parent))) row.push(String(x.parent).slice(0, 40));
      return row;
    });
    const l = [];
    for (const t of Array.isArray(set && set.tabs) ? set.tabs : []) {
      if (!t || typeof t.url !== 'string') continue;
      if (l.length >= max) { skipped.push({ url: t.url, reason: 'limit' }); continue; }
      const info = inspect(t.url);
      if (!info.url) { skipped.push({ url: t.url, reason: 'scheme' }); continue; }
      let url = t.url;
      if (opts.clean && info.tracking.length) { url = info.url; cleaned++; }
      if (url.length > limits.url) { skipped.push({ url: t.url, reason: 'long' }); continue; }
      if (info.suspicious.length) suspicious.push({ index: l.length, url, reasons: info.suspicious });
      const title = str(t.title, limits.title);
      const row = [url];
      const gi = t.group == null ? -1 : gIndex.has(String(t.group)) ? gIndex.get(String(t.group)) : -1;
      if (title && title !== hostOf(url)) row.push(title); else if (gi >= 0) row.push('');
      if (gi >= 0) row.push(gi);
      l.push(row);
    }
    const body = { v: 1, t: str(set && set.title, limits.title), l };
    if (g.length) body.g = g;
    const saved = set && set.saved ? new Date(set.saved) : null;
    if (saved && !isNaN(saved)) body.d = saved.toISOString().slice(0, 10);
    const json = new TextEncoder().encode(JSON.stringify(body));
    const fragment = canPack() ? 'v1.' + toB64(await pack(json)) : 'v0.' + toB64(json);
    const url = (opts.base || BASE).replace(/#.*$/, '') + '#' + fragment;
    return { url, fragment, length: url.length, count: l.length, groups: g.length, skipped, cleaned, suspicious };
  }

  async function decode(input) {
    const s = String(input == null ? '' : input);
    const fragment = s.includes('#') ? s.slice(s.indexOf('#') + 1) : s;
    const m = /^v([01])\.([A-Za-z0-9_-]+)$/.exec(fragment.trim());
    if (!m) throw new ShareError(fragment.trim() ? 'broken' : 'empty');
    if (m[2].length > limits.fragment) throw new ShareError('too-big');
    let bytes = fromB64(m[2]);
    if (m[1] === '1') {
      if (!canPack()) throw new ShareError('browser');
      bytes = await unpack(bytes, limits.unpacked);
    } else if (bytes.length > limits.unpacked) throw new ShareError('too-big');
    let body;
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch (e) { throw new ShareError('broken'); }
    if (!body || body.v !== 1 || !Array.isArray(body.l)) throw new ShareError(body && body.v > 1 ? 'newer' : 'broken');
    if (body.l.length > limits.links) throw new ShareError('too-big');
    const rawGroups = Array.isArray(body.g) ? body.g.slice(0, limits.groups) : [];
    const ids = new Set();
    const groups = [];
    for (const r of rawGroups) {
      if (!Array.isArray(r)) continue;
      let id = str(r[0], 40) || 'g' + (groups.length + 1);
      while (ids.has(id)) id += '_';
      ids.add(id);
      const grp = { id, title: str(r[1], limits.title), color: COLORS.includes(r[2]) ? r[2] : 'grey' };
      groups.push(grp);
      grp._parent = r[3];
    }
    for (const grp of groups) {
      if (grp._parent != null && ids.has(String(grp._parent)) && String(grp._parent) !== grp.id) grp.parent = String(grp._parent);
      delete grp._parent;
    }
    const tabs = []; let skipped = 0;
    for (const r of body.l) {
      const url = Array.isArray(r) ? r[0] : null;
      const p = webUrl(url);
      if (!p) { skipped++; continue; }
      const gi = Array.isArray(r) && Number.isInteger(r[2]) && r[2] >= 0 && r[2] < groups.length ? r[2] : -1;
      const host = p.hostname.replace(/^www\./, '');
      tabs.push({ url, host, title: str(r[1], limits.title) || host, group: gi >= 0 ? groups[gi].id : null });
    }
    const d = typeof body.d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(body.d) ? new Date(body.d) : null;
    return { papkaTabSet: 1, saved: (d && !isNaN(d) ? d : new Date()).toISOString(), title: str(body.t, limits.title), source: 'papka-share', groups, tabs, skipped };
  }

  return { encode, decode, inspect, limits, COLORS, ShareError, hostOf, BASE };
});
