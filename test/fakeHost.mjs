// A small stand-in for rnyomi's plugin host API (docs: rnyomi docs/spec/04-plugin-system.md §4),
// enough to run a plugin's source methods in node against fixture responses. The real host runs
// plugins in QuickJS with rate limits and cookies; HTML is parsed with the same libraries it uses.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { is as matches, selectAll, selectOne } from 'css-select';
import { isTag, isText } from 'domhandler';
import { getAttributeValue, getInnerHTML, getOuterHTML, getParent, textContent } from 'domutils';
import { parseDocument } from 'htmlparser2';

export class PluginError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.code = code;
  }
}

/**
 * Loads plugins/<dir>/<bundle> with a fake host.
 * routes: (url: URL, req) => { status?, headers?, body } | undefined (404).
 */
export function loadPlugin(path, { routes, prefs = {} }) {
  const requests = [];
  const host = {
    PluginError,
    http: {
      async request(req) {
        const url = new URL(req.url);
        requests.push({ url: url.href, headers: { ...(req.headers ?? {}) } });
        const r = routes(url, req) ?? { status: 404, body: 'not found' };
        const headers = Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
        const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? '');
        if (req.responseType === 'json') {
          try {
            return { url: r.url ?? url.href, status: r.status ?? 200, headers, body: JSON.parse(text) };
          } catch {
            throw new PluginError('PARSE', `response from ${url.href} is not JSON`);
          }
        }
        return { url: r.url ?? url.href, status: r.status ?? 200, headers, body: text };
      },
    },
    url: {
      build({ base, path, query }) {
        const u = new URL(path ?? '', base);
        for (const [k, v] of Object.entries(query ?? {})) for (const val of [].concat(v)) if (val !== '' && val !== undefined) u.searchParams.append(k, val);
        return u.href;
      },
      parse(s) {
        const u = new URL(s);
        return { scheme: u.protocol.replace(':', ''), host: u.hostname, path: u.pathname, query: Object.fromEntries(u.searchParams), fragment: u.hash.slice(1) };
      },
      resolve: (base, rel) => new URL(rel, base).href,
    },
    prefs: { get: (k) => prefs[k] },
    log: () => undefined,
    sleep: async () => undefined,
    html: {
      parse: (html, base) => wrap(parseDocument(String(html), { decodeEntities: true, lowerCaseAttributeNames: true }), base ?? undefined),
    },
  };
  const ctx = { host, console };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(path, 'utf8'), ctx, { filename: path });
  // Like the real host, values cross the sandbox boundary as plain data.
  const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const bridge = (obj) =>
    new Proxy(obj, {
      get(target, key) {
        const v = target[key];
        if (typeof v !== 'function') return v;
        return (...args) => {
          const r = v.apply(target, plain(args));
          return r && typeof r.then === 'function' ? r.then(plain) : plain(r);
        };
      },
    });
  const plugin = {
    meta: () => plain(ctx.plugin.meta()),
    createSource: (key) => bridge(ctx.plugin.createSource(key)),
  };
  return { plugin, requests };
}

// Mirrors the host's html API (rnyomi src/data/plugins/host/html.ts and runtime/prelude.ts).
const collapse = (s) => s.replace(/\s+/g, ' ').trim();
const tagOrNull = (n, base) => (n && isTag(n) ? wrap(n, base) : null);
const kids = (n) => ('children' in n ? n.children : []);

function wrap(n, base) {
  const sibling = (dir) => {
    let cur = n;
    do cur = dir === 'next' ? cur.next : cur.prev;
    while (cur && !isTag(cur));
    return cur ? wrap(cur, base) : null;
  };
  const attr = (name) => (isTag(n) ? (getAttributeValue(n, String(name).toLowerCase()) ?? null) : null);
  return {
    select: (css) => selectAll(css, n).map((m) => wrap(m, base)),
    selectFirst: (css) => tagOrNull(selectOne(css, n), base),
    is: (css) => isTag(n) && matches(n, css),
    text: () => collapse(textContent(n)),
    ownText: () => collapse(kids(n).filter(isText).map((t) => t.data).join(' ')),
    html: () => getInnerHTML(n, { decodeEntities: false }),
    outerHtml: () => getOuterHTML(n, { decodeEntities: false }),
    attr,
    absUrl(name) {
      const v = attr(name);
      if (v === null || v.trim() === '') return null;
      try {
        return new URL(v.trim(), base).toString();
      } catch {
        return null;
      }
    },
    parent: () => tagOrNull(getParent(n), base),
    children: () => kids(n).filter(isTag).map((k) => wrap(k, base)),
    next: () => sibling('next'),
    prev: () => sibling('prev'),
  };
}
