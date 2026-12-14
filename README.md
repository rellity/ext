# rnyomi plugins

The default plugin repo of rnyomi. Its address, to paste in rnyomi under Browse → Plugins → Add repo:

```
https://raw.githubusercontent.com/rellity/ext/main/index.json
```

rnyomi adds this repo on first run. Plugins here are JavaScript bundles that rnyomi runs in its sandbox; see [docs/plugin-api.md](docs/plugin-api.md) for the API.

The app reads `index.json` and `bundles/` straight from `main`, so whatever is pushed there is live (GitHub's raw cache can take up to about 5 minutes). Apps offer new versions as updates the next time their plugin list refreshes: on opening Browse → Plugins once the refresh interval has passed, or on pull-to-refresh. No app release is needed.

## Plugins

| Plugin | Site | Notes |
|---|---|---|
| [nhentai](plugins/nhentai) | nhentai.net | NSFW: shown only with *Show NSFW sources* on. Uses the site's API v2. Popular, latest, search with sort, language and tag filters, gallery numbers, links. An optional API key (source settings) raises the API's rate limits. |
| [MangaFreak](plugins/mangafreak) | mangafreak.me | Popular, latest, search with genre, type and status filters, links. Follows the site's moving subdomain (ww1, ww2, ...) through the mangafreak.me redirect. |

## Adding or changing a plugin

1. Make or edit `plugins/<name>/`:
   - `plugin.json`: the listing.
     ```json
     {
       "id": "dev.rnyomi.example",
       "name": "Example",
       "version": "1.0.0",
       "apiVersion": "1.0.0",
       "lang": "en",
       "nsfw": false,
       "bundle": "example.js",
       "sources": [{ "key": "en", "name": "Example", "lang": "en" }]
     }
     ```
   - optionally `"icon": "icon.png"` in `plugin.json`, with a square PNG (192×192 works well) next to it. The build lists it as the plugin's `iconUrl`, and the app shows it in Browse.
   - the bundle (`example.js`), which sets `globalThis.plugin = { meta(), createSource(key) }`. `meta()` must report the same `id`, `version` and `apiVersion` as `plugin.json`.
2. Bump `version` in **both** places on every change. Apps only offer an update when the version goes up.
3. Add or update a test in `test/` (`test/fakeHost.mjs` runs a plugin against fixture responses).
4. `npm ci` once, then `npm test && npm run build`, then commit `plugins/`, `index.json` and `bundles/` together and push.

`npm run build` regenerates `index.json` (with each bundle's sha256) and `bundles/<id>-<version>.js`, and removes bundles no longer listed. It refuses a plugin whose `meta()` doesn't match its `plugin.json`. The `check` workflow runs the tests and fails if `index.json` or `bundles/` don't match `plugins/` (forgot `npm run build`).
