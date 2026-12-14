/* global host */
// rnyomi plugin for MangaFreak (host API 1.0.0).
//
// MangaFreak moves between subdomains (ww1, ww2, ww3, …). The bare mangafreak.me answers with a
// redirect to the live one, so by default the plugin follows that redirect to find it, and looks
// again if the current one stops answering. The "Site address" setting pins one instead.
// Library entries store paths only (/Manga/…, /Read1_…), so a subdomain change never breaks them.
"use strict";

const VERSION = "1.0.0";
const ROOT = "https://mangafreak.me";
const FALLBACK = "https://ww3.mangafreak.me";

// The site's advanced search genres, in page order: the search URL has one digit per genre
// (0 any, 1 include, 2 exclude), so this order must match the site's.
const GENRES = [
  "Act", "Actions", "Add", "Adult", "Adventure", "Animated", "Comedy", "Demons", "Drama", "Ecchi",
  "Fantasy", "Full Color", "Gender Bender", "Harem", "Historica", "Ancients", "Horror", "Isekai", "Josei", "Life",
  "Lolicon", "Magic", "Manhwa", "Martial Arts", "Mature", "Mecha", "Military", "Mystery", "One Shot", "Psychological",
  "Reincarnation", "Romance", "School", "School Life", "School Of Life", "Sci Fi", "Seinen", "Shotacon", "Shoujo", "Shoujo Ai",
  "Shoujoai", "Shounen", "Shounen Ai", "Shounenai", "Slice Of Life", "Smut", "Sports", "Super Power", "Superhero", "Supernatural",
  "Tragedy", "Vampire", "Villainess", "Web Comic", "Webtoon", "Yaoi", "Yuri",
];
const STATUS = [
  { value: "0", label: "Any" },
  { value: "1", label: "Completed" },
  { value: "2", label: "Ongoing" },
];
const TYPE = [
  { value: "0", label: "Any" },
  { value: "1", label: "Manga" },
  { value: "2", label: "Manhwa" },
];

/** "ww4", "ww4.mangafreak.me", "https://ww4.mangafreak.me/…" → "https://ww4.mangafreak.me"; "" → null. */
function normalizeSite(input) {
  let s = String(input || "").trim().replace(/\/+$/, "");
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = "https://" + (s.includes(".") ? s : `${s}.mangafreak.me`);
  try {
    const u = host.url.parse(s);
    return u.host ? `https://${u.host}` : null;
  } catch {
    return null;
  }
}

function genreCode(filters) {
  const group = filters.find((f) => f.key === "genres");
  const values = group && Array.isArray(group.value) ? group.value : [];
  return GENRES.map((_, i) => {
    const v = values.find((x) => x.key === `g${i}`);
    return v && v.value === "include" ? "1" : v && v.value === "exclude" ? "2" : "0";
  }).join("");
}

/** "Chapter 391e - …" → 391.5 (letters a–i are .1–.9), "Chapter 12.5" → 12.5, none → -1. */
function chapterNumber(name) {
  const m = /(\d+)(\.\d+|[a-i]+\b)?/.exec(name.replace(/^\D*?(?=\d)/, ""));
  if (!m) return -1;
  if (!m[2] || m[2][0] === ".") return parseFloat(m[1] + (m[2] || ""));
  return parseFloat(`${m[1]}.${[...m[2]].map((c) => c.charCodeAt(0) - 96).join("")}`);
}

function parseDate(s) {
  const m = /(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(s || "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : undefined;
}

function createSource() {
  const pinned = normalizeSite(host.prefs.get("site"));
  let site = pinned; // current base URL; null until detected
  let detecting = null;

  /** The live subdomain: the pinned one, else wherever mangafreak.me redirects. */
  function base() {
    if (site) return Promise.resolve(site);
    if (!detecting) {
      detecting = host.http
        .request({ url: ROOT + "/" })
        .then((res) => {
          const found = res.status < 400 && res.url ? normalizeSite(res.url) : null;
          site = found && found !== ROOT ? found : FALLBACK;
          host.log("info", `using ${site}`);
          return site;
        })
        .catch((e) => {
          host.log("warn", "could not reach mangafreak.me to find the current address", String(e));
          site = FALLBACK;
          return site;
        })
        .finally(() => {
          detecting = null;
        });
    }
    return detecting;
  }

  /** GET a site path as a parsed document. In auto mode, a dead subdomain triggers one re-detect. */
  async function page(path, retried) {
    const b = await base();
    let res;
    try {
      res = await host.http.request({ url: b + path, headers: { Referer: b + "/" } });
    } catch (e) {
      if (!pinned && !retried && e && e.code === "NETWORK") {
        site = null;
        return page(path, true);
      }
      throw e;
    }
    if (res.status === 404) throw new host.PluginError("NOT_FOUND", path);
    if (res.status >= 500 && !pinned && !retried) {
      site = null;
      return page(path, true);
    }
    if (res.status >= 400) throw new host.PluginError("HTTP", `status ${res.status} for ${path}`);
    return host.html.parse(String(res.body), res.url || b + path);
  }

  const hasNext = (doc) => doc.selectFirst("a.next_p") !== null;

  function card(el, linkSel, titleSel) {
    const a = el.selectFirst(linkSel);
    const href = a && a.attr("href");
    if (!href) return null;
    const titleEl = (titleSel && el.selectFirst(titleSel)) || a;
    const img = el.selectFirst("img");
    const cover = img && img.absUrl("src");
    const url = host.url.parse(a.absUrl("href") || href).path.replace(/\/+$/, "");
    const title = titleEl.text();
    // The site pads some lists with an empty card (href "/Manga/", no title).
    if (!title || /^\/Manga$/i.test(url)) return null;
    return { url, title, ...(cover ? { coverUrl: cover } : {}) };
  }

  return {
    getHeaders() {
      return { Referer: (site || FALLBACK) + "/" };
    },
    async getPopular(n) {
      const doc = await page(`/Genre/All/${n}`);
      const items = doc.select("div.ranking_item").map((el) => card(el, ".ranking_item_info a, a", "h3")).filter(Boolean);
      return { items, hasNextPage: hasNext(doc) };
    },
    async getLatest(n) {
      const doc = await page(n === 1 ? "/Latest_Releases" : `/Latest_Releases/${n}`);
      const items = doc
        .select("div.latest_releases_item")
        .map((el) => {
          const c = card(el, ".latest_releases_info a, a", "strong");
          if (c && c.coverUrl) {
            // Thumbnails are /mini_images/<slug>/55x85; the full cover is /manga_images/<slug>.jpg.
            c.coverUrl = c.coverUrl.replace(/\/mini_images\/([^/]+)\/.*$/, "/manga_images/$1.jpg");
          }
          return c;
        })
        .filter(Boolean);
      return { items, hasNextPage: hasNext(doc) };
    },
    getFilters() {
      return [
        { type: "group", key: "genres", name: "Genres", children: GENRES.map((g, i) => ({ type: "tristate", key: `g${i}`, name: g })) },
        { type: "select", key: "status", name: "Status", options: STATUS, default: "0" },
        { type: "select", key: "type", name: "Type", options: TYPE, default: "0" },
      ];
    },
    async search(query, n, filters) {
      const q = query.trim();
      const status = String((filters.find((f) => f.key === "status") || {}).value || "0");
      const type = String((filters.find((f) => f.key === "type") || {}).value || "0");
      const genres = genreCode(filters);
      const filtered = /[12]/.test(genres) || status !== "0" || type !== "0";
      let path = q ? `/Find/${encodeURIComponent(q)}` : "";
      if (filtered || !q) path += `/Genre/${genres}/Status/${status}/Type/${type}`;
      if (n > 1) path += `?page=${n}`;
      const doc = await page(path);
      const items = doc
        .select("div.manga_search_item, div.mangaka_search_item")
        .map((el) => card(el, "h3 a, h5 a", null))
        .filter(Boolean);
      return { items, hasNextPage: hasNext(doc) };
    },
    async getMangaDetails(manga) {
      const doc = await page(manga.url);
      const data = doc.selectFirst("div.manga_series_data");
      const lines = data ? data.children().filter((c) => c.is("div")).map((c) => c.text()) : [];
      const field = (label) => {
        const l = lines.find((x) => x.toLowerCase().startsWith(label.toLowerCase() + ":"));
        return l ? l.slice(label.length + 1).trim() : "";
      };
      const statusLine = (lines.find((x) => /^this is .* series$/i.test(x)) || "").toLowerCase();
      const img = doc.selectFirst("div.manga_series_image img");
      const alt = field("Alternative Title");
      const synopsis = doc.select("div.manga_series_description p").map((p) => p.text()).join("\n\n");
      return {
        title: (data && (data.selectFirst("h1") || data.selectFirst("h5"))?.text()) || manga.title,
        author: field("Written By") || undefined,
        artist: field("Illustrated By") || undefined,
        description: [alt ? `Alternative title: ${alt}` : null, synopsis].filter(Boolean).join("\n\n"),
        genres: doc.select("div.series_sub_genre_list a").map((a) => a.text()),
        status: /on-?going/.test(statusLine) ? "ongoing" : /completed/.test(statusLine) ? "completed" : "unknown",
        ...(img && img.absUrl("src") ? { coverUrl: img.absUrl("src") } : {}),
      };
    },
    async getChapters(manga) {
      const doc = await page(manga.url);
      return doc
        .select("div.manga_series_list tr")
        .map((tr) => {
          const a = tr.selectFirst("a.chapter-link") || tr.selectFirst("td a");
          if (!a || !a.attr("href")) return null;
          const name = a.text();
          const date = parseDate((tr.select("td")[1] || { text: () => "" }).text());
          return {
            url: host.url.parse(a.absUrl("href") || a.attr("href")).path,
            name,
            number: chapterNumber(name),
            ...(date !== undefined ? { uploadDate: date } : {}),
          };
        })
        .filter(Boolean)
        .reverse(); // the site lists oldest first
    },
    async getPages(chapter) {
      const doc = await page(chapter.url);
      const pages = doc
        .select("img#gohere")
        .map((img) => img.absUrl("src") || img.absUrl("data-src"))
        .filter(Boolean)
        .map((imageUrl, index) => ({ index, imageUrl }));
      if (!pages.length) throw new host.PluginError("PARSE", `no page images in ${chapter.url}`);
      return pages;
    },
    getPreferences() {
      return [
        {
          type: "text",
          key: "site",
          title: "Site address (blank = find it automatically; or e.g. ww4, ww4.mangafreak.me)",
          default: "",
        },
      ];
    },
    async resolveUrl(url) {
      const u = host.url.parse(url);
      if (!/(^|\.)mangafreak\.me$/i.test(u.host)) return null;
      if (/^\/Manga\/[^/]+/i.test(u.path)) return { type: "manga", manga: { url: u.path.replace(/\/+$/, "") } };
      const ch = /^\/Read\d+_(.+)_[0-9]+[a-z.\d]*$/i.exec(u.path);
      if (ch) return { type: "chapter", manga: { url: `/Manga/${ch[1]}` }, chapter: { url: u.path } };
      return null;
    },
    getWebUrl(manga) {
      return (site || FALLBACK) + manga.url;
    },
  };
}

globalThis.plugin = {
  meta() {
    return {
      id: "dev.rnyomi.mangafreak",
      version: VERSION,
      apiVersion: "1.0.0",
      sources: [{ key: "en", name: "MangaFreak", lang: "en", baseUrl: ROOT, supportsLatest: true }],
    };
  },
  createSource(key) {
    if (key !== "en") throw new host.PluginError("UNSUPPORTED", `unknown source key ${key}`);
    return createSource();
  },
};
