# rnyomi plugin API (host API 1.0.0)

Copied from the rnyomi app spec (`docs/spec/04-plugin-system.md`, sections 2 to 6). `PLG-NN` are requirement IDs in that spec. The app is the reference; if they disagree, the app wins.

## 2. Bundle contract

The bundle is evaluated as a **script** that assigns to the global `plugin`:

```ts
// Illustrative typings, published to plugin authors as `@rnyomi/plugin-types`.
declare const host: HostApi;                 // §4

globalThis.plugin = {
  meta(): PluginMeta,
  createSource(key: string): Source,          // called once per source key per context
};

interface PluginMeta {
  id: string;                  // must equal the index id
  version: string;
  apiVersion: string;
  sources: { key: string; name: string; lang: string; baseUrl?: string; supportsLatest: boolean }[];
}

interface Source {
  getPopular(page: number): Promise<PagedResult<MangaRef>>;
  getLatest?(page: number): Promise<PagedResult<MangaRef>>;     // required iff supportsLatest
  search(query: string, page: number, filters: FilterValue[]): Promise<PagedResult<MangaRef>>;
  getFilters?(): Filter[];                                        // sync, pure
  getMangaDetails(manga: MangaKey): Promise<MangaDetails>;
  getChapters(manga: MangaKey): Promise<ChapterInfo[]>;          // newest first
  getPages(chapter: ChapterKey): Promise<PageInfo[]>;
  getImageRequest?(page: PageInfo): Promise<HttpRequest>;         // default: GET page.imageUrl with source headers
  getHeaders?(): Record<string, string>;                          // default headers for this source
  getPreferences?(): PreferenceDef[];
  resolveUrl?(url: string): Promise<{ type: "manga"; manga: MangaKey } | { type: "chapter"; manga: MangaKey; chapter: ChapterKey } | null>;
  getWebUrl?(manga: MangaKey): string;                            // "open in browser"
}
```

### 2.1 Data transfer objects
All values crossing the boundary MUST be JSON-serialisable. The host validates every return value against these shapes.

```ts
interface PagedResult<T> { items: T[]; hasNextPage: boolean }

interface MangaKey { url: string }                  // opaque, unique within the source, ≤ 2048 chars

interface MangaRef extends MangaKey {
  title: string;                                     // required, non-empty
  coverUrl?: string;                                 // absolute http(s)
}

interface MangaDetails {
  title?: string;  author?: string;  artist?: string;
  description?: string;
  genres?: string[];
  status?: "unknown" | "ongoing" | "completed" | "hiatus" | "cancelled" | "licensed";
  coverUrl?: string;
}

interface ChapterKey { url: string }

interface ChapterInfo extends ChapterKey {
  name: string;
  number?: number;          // e.g. 12.5
  volume?: number;
  scanlator?: string;
  uploadDate?: number;      // epoch ms
}

interface PageInfo {
  index: number;            // 0-based, contiguous
  imageUrl?: string;        // absolute; if absent, host calls resolvePage
  pageUrl?: string;         // HTML page that contains the image (lazy sources)
  headers?: Record<string, string>;
  transform?: ImageTransform;  // §4.6
}
```

Optional on `Source`:
```ts
resolvePage?(page: PageInfo): Promise<{ imageUrl: string; headers?: Record<string,string>; transform?: ImageTransform }>;
```

- **PLG-09** The host MUST validate DTOs. On a `PagedResult`, invalid items (for example a missing `title`) are dropped and logged, and the rest are shown. An invalid top-level shape raises `PARSE`. Strings are trimmed. `url` values longer than 2048 chars are rejected.
- **PLG-10** `MangaDetails` fields are merged into the stored series. Missing or `undefined` fields keep their current stored values. An empty string or empty array clears the field.
- **PLG-11** A `ChapterInfo[]` with duplicate `url`s keeps only the first occurrence. Order defines `sourceOrder` (DAT-06).

### 2.2 Filters
```ts
type Filter =
  | { type: "header";    name: string }
  | { type: "separator" }
  | { type: "text";      key: string; name: string; placeholder?: string }
  | { type: "checkbox";  key: string; name: string; default?: boolean }
  | { type: "tristate";  key: string; name: string; default?: "ignore" | "include" | "exclude" }
  | { type: "select";    key: string; name: string; options: { value: string; label: string }[]; default?: string }
  | { type: "sort";      key: string; name: string; options: { value: string; label: string }[]; default?: { value: string; ascending: boolean } }
  | { type: "group";     key: string; name: string; children: Filter[] };   // children: checkbox | tristate only

type FilterValue = { key: string; value: string | boolean | "ignore" | "include" | "exclude" | { value: string; ascending: boolean } | FilterValue[] };
```
- **PLG-12** The host renders filters in a bottom sheet in the declared order, with *Reset* and *Apply*. It sends **all** filter values, including defaults, to `search`, and only sends filters that have a `key`. Applying filters with an empty query is valid.

### 2.3 Preferences
```ts
type PreferenceDef =
  | { type: "switch"; key: string; title: string; summary?: string; default: boolean }
  | { type: "list";   key: string; title: string; options: { value: string; label: string }[]; default: string }
  | { type: "text";   key: string; title: string; default: string; secret?: boolean };
```
- **PLG-13** Preferences appear on the source's settings screen. Values are stored in `source_pref` and read by the plugin through `host.prefs`. When a value changes, the source instance is recreated, so plugins may read prefs in `createSource`.

---

## 3. Sandbox & runtime

- **PLG-14** Each enabled plugin runs in its **own QuickJS runtime/context**. A plugin cannot see host JS globals, React Native modules, the file system, `fetch`/`XMLHttpRequest`, timers other than `host.sleep`, or other plugins. `eval`/`Function` MAY stay available inside the context, because they cannot escape it.
- **PLG-15** Resource limits per context: heap **64 MB**, stack **1 MB**, and **10 s** CPU time per host→plugin call, enforced by an interrupt handler. Wall-clock time per call is **60 s**, including awaited host I/O. Going over a limit aborts the call with `TIMEOUT` or `OUT_OF_MEMORY`. Two consecutive OOMs recreate the context.
- **PLG-16** Calls from the app into a plugin are serialised **per context** (one at a time), run off the UI thread, and are cancellable. Cancellation rejects pending host I/O and abandons the call. Contexts are created lazily, and disposed after 5 minutes idle or under memory pressure.
- Plugin `console.log/warn/error` and `host.log` write to an in-app ring buffer of 1,000 lines per plugin, which can be viewed from the source settings screen (*Show logs*).

---

## 4. Host API (`host.*`)

Every async host function returns a Promise that the host settles on the plugin's job queue.

### 4.1 `host.http`
```ts
interface HttpRequest {
  url: string; method?: "GET"|"POST"|"PUT"|"DELETE"|"HEAD";
  headers?: Record<string,string>;
  body?: string | { form: Record<string,string> } | { json: unknown };
  timeoutMs?: number;            // default 30000, max 60000
  responseType?: "text" | "base64" | "json";  // default text
  followRedirects?: boolean;     // default true
}
interface HttpResponse { url: string; status: number; headers: Record<string,string>; body: any }

host.http.request(req: HttpRequest): Promise<HttpResponse>
```
- **PLG-17** Only `http:` and `https:` are allowed. Requests to loopback, link-local or private IP ranges (RFC 1918, RFC 4193) MUST be refused in release builds.
  - *v1 limitation:* the JavaScript HTTP layer cannot see DNS results. It refuses IP literals in those ranges (IPv4, IPv6 and IPv4-mapped IPv6), plus `localhost`, `*.localhost`, `*.local` and `*.internal`. A public hostname that **resolves** to a private address is not caught. Closing that gap needs the native HTTP layer (planned with the JSI runtime).
  - *v1 limitation:* `followRedirects: false` is passed to the platform `fetch` as `redirect: "manual"`. React Native's Android networking may still follow redirects, so plugins MUST NOT depend on seeing 3xx responses.
- **PLG-18** One cookie jar is shared by all plugins and the in-app WebView, scoped per domain by standard cookie rules. Default `User-Agent` is the system WebView UA unless the plugin sets one. Source `getHeaders()` are merged under per-request headers.
- **PLG-19** Rate limit per source: by default **at most 4 concurrent and 10 per second**. A plugin may request stricter limits in `meta.sources[].rateLimit = { perSecond, concurrent }`. Requests over the limit are queued, not failed.
- **PLG-20** Non-2xx responses are **returned**, not thrown. The plugin decides what to do. Network failures throw `PluginError("NETWORK")`. Response bodies over 20 MB throw `TOO_LARGE`.
- **PLG-21** **Anti-bot challenge.** If a response is a recognised interstitial challenge (status 403/503 together with a known challenge header or body marker), the host throws `CHALLENGE`. The UI then offers *Open in WebView*: an in-app browser loads the URL, the user completes the challenge, cookies go into the shared jar, and the original action is retried.

### 4.2 `host.html`
```ts
host.html.parse(html: string, baseUrl?: string): Doc
interface Doc   { select(css: string): Node[]; selectFirst(css: string): Node | null }
interface Node extends Doc {
  text(): string;               // trimmed, whitespace-collapsed
  ownText(): string;
  html(): string;  outerHtml(): string;
  attr(name: string): string | null;
  absUrl(attr: string): string | null;   // resolves against baseUrl
  parent(): Node | null; children(): Node[];
  next(): Node | null; prev(): Node | null;
  is(css: string): boolean;
}
```
- **PLG-22** Parsing is **synchronous**. The host parses the HTML (an HTML5-tolerant parser plus a CSS-selector engine) and gives the plugin **numeric node handles** wrapped in `Node` objects. Within one call, the same node always has the same handle, so `a.next() === b`-style identity checks work through the wrapper's handle. Handles are released when each source method call returns. A plugin MUST NOT keep `Doc`/`Node` objects between calls. Supported selectors are CSS Level 3 plus `:contains(text)` and `:has(sel)`. The host does not expose a live DOM or run scripts.

### 4.3 `host.json`, `host.url`, `host.encoding`
- `host.url.resolve(base, rel): string`
- `host.url.parse(url)` → `{protocol, host, path, query: Record<string,string[]>, hash}`
- `host.url.build({ base: string, path?: string, query?: Record<string, string | string[]>, hash?: string }): string`. Query values are percent-encoded. Array values repeat the key. Empty strings and empty arrays are omitted.
- `host.encoding.base64Encode/Decode`, `host.encoding.utf8Encode/Decode` (Uint8Array ↔ string), `host.encoding.urlEncode/Decode`.
- `JSON` is the standard built-in.

### 4.4 `host.crypto`
- `md5`, `sha1`, `sha256` (input string|Uint8Array → hex), `hmacSha256(key, data)`, `aesDecrypt({mode:"cbc"|"ctr"|"gcm", key, iv, data, tag?})` → Uint8Array, `randomBytes(n)`.
- **PLG-23** Crypto functions are host-native (not JS polyfills) for performance, and are synchronous for inputs of 1 MB or less.

### 4.5 `host.prefs`, `host.log`, `host.sleep`, `host.env`
- `host.prefs.get(key): unknown` (synchronous, from a snapshot taken when the context loads), `host.prefs.set(key, value): void`.
- `host.log(level, ...args)`.
- `host.sleep(ms)`, capped at 10 000 ms.
- `host.env` → `{ hostVersion, apiVersion, locale, sourceKey }`.

### 4.6 Image transforms
Some sites scramble images. Plugins describe a transform declaratively, and the host applies it natively:
```ts
type ImageTransform =
  | { type: "tiles"; cols: number; rows: number; order: number[] }        // reassemble shuffled tiles
  | { type: "xor"; key: string /* base64 */ }                             // byte-wise XOR of encoded file
  | { type: "aes"; mode: "cbc"|"ctr"; key: string; iv: string };          // decrypt encoded file (base64 key/iv)
```
- For `tiles`, the image is a `cols × rows` grid in row-major order, and output position `i` takes the scrambled tile at index `order[i]`. If `order` has the wrong length, or has repeated or out-of-range entries, it is treated as the identity.
- **PLG-24** Transforms are applied before the image is cached or saved. Downloaded files contain the **descrambled** image.

---

## 5. Errors

Plugins throw `new host.PluginError(code, message?)` (a host-provided `Error` subclass with readonly `code` and `message`) or any `Error`. Errors that are not `PluginError` map to `PLUGIN_ERROR`.

| Code | Meaning | UI behaviour | Auto-retry |
|---|---|---|---|
| `NETWORK` | Connection or DNS failure, offline | "Couldn't reach <source>" + Retry | Downloads: yes |
| `HTTP` | Plugin chose to fail on a status (`message` includes it) | Message + Retry | Downloads: 5xx only |
| `CHALLENGE` | Anti-bot interstitial | "Verification needed" + *Open in WebView* | No |
| `RATE_LIMITED` | Plugin detected throttling | Message; downloads back off | Yes, with backoff |
| `PARSE` | Unexpected markup or shape | "Source returned unexpected data" + *Show logs* | No |
| `NOT_FOUND` | Series or chapter no longer exists | "Not found on source" | No |
| `LOGIN_REQUIRED` | Content needs a site login | Message + *Open in WebView* | No |
| `UNSUPPORTED` | Operation not implemented | Feature hidden or disabled | No |
| `TIMEOUT` / `OUT_OF_MEMORY` | Sandbox limits | Generic failure + *Show logs* | Once |
| `PLUGIN_ERROR` | Uncaught error | Generic failure + *Show logs* | No |

- **PLG-25** Error messages shown to users MUST come from the table above (localised). Plugin-provided `message` text is shown only in *Show logs* and in an expandable "Details" row. It is never shown as the primary text.

---

## 6. Versioning & compatibility
- **PLG-26** The host API follows semver. Additive changes bump the minor version. Removals or behaviour changes bump the major version. The host supports a contiguous range of majors (v1 supports major 1 only). New optional `Source` methods are feature-detected with `typeof source.x === "function"`.
- The typings package `@rnyomi/plugin-types` and a CLI test harness, `rnyomi-plugin-test` (runs a plugin in Node against a QuickJS build with the same host API and records fixtures), are published together with each API version. They are separate repos, outside the scope of this spec.

