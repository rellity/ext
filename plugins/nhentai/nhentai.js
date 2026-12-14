/* global host */
// rnyomi plugin for nhentai.net (host API 1.0.0). Adult content: marked NSFW, so it only
// shows when Settings → Browse → Show NSFW sources is on.
//
// Uses the site's REST API v2 (https://nhentai.net/api/v2/docs). Anonymous limits are tight
// (15 listings and 20 galleries a minute per IP), so galleries are cached for the source's
// lifetime, 429s are waited out, and an optional API key (Key auth) raises the limits.
"use strict";

const BASE = "https://nhentai.net";
const API = BASE + "/api/v2";
const VERSION = "1.1.0";
const EXT = { j: "jpg", p: "png", g: "gif", w: "webp" };
const LANGS = [
  { value: "", label: "Any" },
  { value: "english", label: "English" },
  { value: "japanese", label: "Japanese" },
  { value: "chinese", label: "Chinese" },
];
const SORTS = [
  { value: "popular", label: "Popular: all time" },
  { value: "popular-month", label: "Popular: month" },
  { value: "popular-week", label: "Popular: week" },
  { value: "popular-today", label: "Popular: today" },
  { value: "date", label: "Recent" },
];
const PER_PAGE = 25;
const MAX_429_WAITS = 4;

function createSource() {
  const language = String(host.prefs.get("language") ?? "");
  const display = String(host.prefs.get("title") ?? "english");
  const apiKey = String(host.prefs.get("apiKey") ?? "").trim();
  const galleries = new Map(); // id → Promise<gallery>
  let cdn = null; // Promise<{ images: string[], thumbs: string[] }>

  /** GET an API path; returns parsed JSON. Waits out 429s (Retry-After, capped by host.sleep). */
  async function api(path, query) {
    const url = host.url.build({ base: API + path, query: query || {} });
    const headers = { Accept: "application/json", Referer: BASE + "/" };
    if (apiKey) headers.Authorization = "Key " + apiKey;
    for (let attempt = 0; ; attempt++) {
      const res = await host.http.request({ url, headers });
      if (res.status === 429 && attempt < MAX_429_WAITS) {
        const after = Number(res.headers["retry-after"]);
        await host.sleep(Math.min(10000, Number.isFinite(after) && after >= 0 ? Math.max(500, after * 1000) : 2000 * (attempt + 1)));
        continue;
      }
      const text = String(res.body ?? "");
      if (res.status === 404) throw new host.PluginError("NOT_FOUND", `${path} not found`);
      if (res.status === 429) throw new host.PluginError("RATE_LIMITED", "nhentai's API limit was hit: wait a minute, or set an API key in the source settings");
      if (res.status === 401 || res.status === 403) throw new host.PluginError("HTTP", `status ${res.status} for ${path}: check the API key in the source settings. ${text.slice(0, 160)}`);
      if (res.status >= 400) throw new host.PluginError("HTTP", `status ${res.status} for ${path}: ${text.slice(0, 160)}`);
      try {
        return JSON.parse(text);
      } catch {
        throw new host.PluginError("PARSE", `${path} (status ${res.status}) did not return JSON: ${text.slice(0, 160)}`);
      }
    }
  }

  /** CDN hosts for media, from /cdn; falls back to i./t.nhentai.net. */
  function servers() {
    if (!cdn) {
      cdn = api("/cdn")
        .then((c) => ({ images: hostsIn(c, /image/i), thumbs: hostsIn(c, /thumb/i) }))
        .catch((e) => {
          host.log("warn", "cdn config unavailable, using defaults", String(e));
          return { images: [], thumbs: [] };
        });
    }
    return cdn.then((c) => ({
      image: c.images[0] || "https://i.nhentai.net",
      thumb: c.thumbs[0] || "https://t.nhentai.net",
    }));
  }

  function gallery(id) {
    let p = galleries.get(id);
    if (!p) {
      p = api(`/galleries/${id}`);
      galleries.set(id, p);
      p.catch(() => galleries.delete(id));
    }
    return p;
  }

  function title(g) {
    const t = g.title || {};
    const en = t.english || g.english_title;
    const ja = t.japanese || g.japanese_title;
    const pretty = t.pretty || g.pretty_title;
    if (display === "japanese") return ja || en || pretty || `#${g.id}`;
    if (display === "pretty") return pretty || en || ja || `#${g.id}`;
    return en || pretty || ja || `#${g.id}`;
  }

  async function listing(body, page) {
    const rows = Array.isArray(body) ? body : body && Array.isArray(body.result) ? body.result : [];
    const { thumb } = await servers();
    const items = rows
      .filter((g) => g && g.id != null)
      .map((g) => {
        const p = thumbPath(g);
        return { url: `/g/${g.id}/`, title: title(g), ...(p ? { coverUrl: media(thumb, p) } : {}) };
      });
    const pages = body && typeof body.num_pages === "number" ? body.num_pages : null;
    const hasNextPage = pages !== null ? page < pages : rows.length >= ((body && body.per_page) || PER_PAGE);
    return { items, hasNextPage };
  }

  /** Search terms: the query, included and excluded tags, the language. */
  function terms(query, filters) {
    const out = [];
    const q = query.trim();
    if (q) out.push(q);
    let lang = language;
    let sort = "";
    for (const f of filters) {
      if (f.key === "language" && typeof f.value === "string") lang = f.value || lang;
      if (f.key === "sort" && typeof f.value === "string") sort = f.value;
      if (f.key === "tags" && typeof f.value === "string") {
        for (const raw of f.value.split(",")) {
          const tag = raw.trim();
          if (!tag) continue;
          const exclude = tag.startsWith("-");
          const name = exclude ? tag.slice(1).trim() : tag;
          if (name) out.push(`${exclude ? "-" : ""}tag:"${name}"`);
        }
      }
    }
    if (lang) out.push(`language:"${lang}"`);
    return { q: out.join(" ") || "pages:>0", sort };
  }

  async function search(q, sort, page) {
    return listing(await api("/search", { query: q, sort: sort || "date", page: String(page) }), page);
  }

  return {
    getHeaders() {
      return { Referer: BASE + "/" };
    },
    async getPopular(page) {
      return search(terms("", []).q, "popular-week", page);
    },
    async getLatest(page) {
      if (language) return search(terms("", []).q, "date", page);
      return listing(await api("/galleries", { page: String(page), per_page: String(PER_PAGE) }), page);
    },
    getFilters() {
      return [
        { type: "select", key: "sort", name: "Sort", options: SORTS, default: "popular" },
        { type: "select", key: "language", name: "Language", options: LANGS, default: "" },
        { type: "text", key: "tags", name: "Tags", placeholder: "e.g. full color, -yaoi" },
      ];
    },
    async search(query, page, filters) {
      // A bare gallery number opens that gallery.
      if (/^#?\d{1,7}$/.test(query.trim())) {
        const g = await gallery(query.trim().replace("#", ""));
        return listing({ result: [g], num_pages: 1 }, 1);
      }
      const t = terms(query, filters);
      return search(t.q, t.sort || "popular", page);
    },
    async getMangaDetails(manga) {
      const g = await gallery(galleryId(manga.url));
      const { thumb } = await servers();
      const artists = tagNames(g, "artist");
      const groups = tagNames(g, "group");
      const ja = (g.title && g.title.japanese) || g.japanese_title;
      const lines = [
        ja && display !== "japanese" ? ja : null,
        `#${g.id} · ${g.num_pages ?? pagesOf(g).length} pages${g.num_favorites ? ` · ${g.num_favorites} favourites` : ""}`,
        tagNames(g, "parody").length ? `Parodies: ${tagNames(g, "parody").join(", ")}` : null,
        tagNames(g, "character").length ? `Characters: ${tagNames(g, "character").join(", ")}` : null,
        tagNames(g, "language").length ? `Languages: ${tagNames(g, "language").join(", ")}` : null,
        tagNames(g, "category").length ? `Category: ${tagNames(g, "category").join(", ")}` : null,
      ].filter(Boolean);
      const cover = coverPath(g);
      return {
        title: title(g),
        artist: artists.join(", ") || undefined,
        author: (groups.length ? groups : artists).join(", ") || undefined,
        description: lines.join("\n"),
        genres: tagNames(g, "tag"),
        status: "completed",
        ...(cover ? { coverUrl: media(thumb, cover) } : {}),
      };
    },
    async getChapters(manga) {
      const g = await gallery(galleryId(manga.url));
      return [
        {
          url: `/g/${g.id}/`,
          name: "Chapter",
          number: 1,
          ...(g.scanlator ? { scanlator: g.scanlator } : {}),
          ...(g.upload_date ? { uploadDate: g.upload_date * 1000 } : {}),
        },
      ];
    },
    async getPages(chapter) {
      const g = await gallery(galleryId(chapter.url));
      const { image } = await servers();
      const pages = pagesOf(g);
      if (!pages.length) throw new host.PluginError("PARSE", `gallery ${g.id} lists no pages`);
      return pages.map((p, index) => ({ index, imageUrl: media(image, p) }));
    },
    getPreferences() {
      return [
        { type: "list", key: "language", title: "Language for Popular and Latest", options: LANGS, default: "" },
        {
          type: "list",
          key: "title",
          title: "Title shown",
          options: [
            { value: "english", label: "English" },
            { value: "japanese", label: "Japanese" },
            { value: "pretty", label: "Short" },
          ],
          default: "english",
        },
        { type: "text", key: "apiKey", title: "API key (optional; from nhentai account settings, raises rate limits)", default: "", secret: true },
      ];
    },
    async resolveUrl(url) {
      const u = host.url.parse(url);
      if (!/(^|\.)nhentai\.net$/.test(u.host)) return null;
      const m = /^\/g\/(\d+)/.exec(u.path);
      return m ? { type: "manga", manga: { url: `/g/${m[1]}/` } } : null;
    },
    getWebUrl(manga) {
      return BASE + manga.url;
    },
  };
}

function galleryId(url) {
  const m = /\/g\/(\d+)/.exec(url) || /^(\d+)$/.exec(url);
  if (!m) throw new host.PluginError("NOT_FOUND", `not a gallery: ${url}`);
  return m[1];
}

function tagNames(g, type) {
  return (g.tags || []).filter((t) => t && t.type === type).map((t) => t.name);
}

/** A list item's or gallery's thumbnail path (v2 path, v1 images.thumbnail, or a guess). */
function thumbPath(g) {
  const t = g.thumbnail;
  if (t && typeof t === "object" && t.path) return t.path;
  if (typeof t === "string" && t) return t;
  const v1 = g.images && g.images.thumbnail;
  if (v1 && g.media_id) return `galleries/${g.media_id}/thumb.${EXT[v1.t] || "jpg"}`;
  return g.media_id ? `galleries/${g.media_id}/thumb.jpg` : null;
}

function coverPath(g) {
  const c = g.cover;
  if (c && typeof c === "object" && c.path) return c.path;
  if (typeof c === "string" && c) return c;
  const v1 = g.images && g.images.cover;
  if (v1 && g.media_id) return `galleries/${g.media_id}/cover.${EXT[v1.t] || "jpg"}`;
  return thumbPath(g);
}

/** Page image paths: v2 pages[].path, else v1 images.pages[] with media_id. */
function pagesOf(g) {
  if (Array.isArray(g.pages) && g.pages.length) {
    return g.pages.map((p) => (typeof p === "string" ? p : p && (p.path || p.url))).filter(Boolean);
  }
  const v1 = g.images && Array.isArray(g.images.pages) ? g.images.pages : [];
  return v1.map((p, i) => `galleries/${g.media_id}/${i + 1}.${EXT[p.t] || "jpg"}`);
}

/** Absolute media URL from a server ("https://i1.nhentai.net" or "i1.nhentai.net") and a path. */
function media(server, path) {
  if (/^https?:\/\//.test(path)) return path;
  const s = /^https?:\/\//.test(server) ? server : "https://" + server;
  return s.replace(/\/+$/, "") + "/" + String(path).replace(/^\/+/, "");
}

/** Server URLs listed under keys matching `re` anywhere in the CDN config. */
function hostsIn(config, re) {
  const out = [];
  const visit = (v, key) => {
    if (Array.isArray(v)) v.forEach((x) => visit(x, key));
    else if (v && typeof v === "object") Object.keys(v).forEach((k) => visit(v[k], re.test(k) ? k : key));
    else if (typeof v === "string" && re.test(key) && /^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}\/?$/i.test(v)) out.push(v);
  };
  visit(config, "");
  return out;
}

globalThis.plugin = {
  meta() {
    return {
      id: "dev.rnyomi.nhentai",
      version: VERSION,
      apiVersion: "1.0.0",
      sources: [{ key: "all", name: "nhentai", lang: "multi", baseUrl: BASE, supportsLatest: true, rateLimit: { perSecond: 2, concurrent: 2 } }],
    };
  },
  createSource(key) {
    if (key !== "all") throw new host.PluginError("UNSUPPORTED", `unknown source key ${key}`);
    return createSource();
  },
};
