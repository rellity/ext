# rnyomi plugins

The default plugin repo of [rnyomi](https://github.com/rellity/rnyomi), published at

```
https://rellity.github.io/ext/index.json
```

rnyomi adds this repo on first run (Browse → Plugins). Plugins here are JavaScript bundles that rnyomi runs in its sandbox; see [docs/plugin-api.md](docs/plugin-api.md) for the API.

A push to `main` tests the plugins, builds the repo and publishes it to GitHub Pages. Apps pick up new versions the next time their plugin list refreshes (on opening Browse → Plugins once the refresh interval has passed, or on pull-to-refresh), and offer them as updates. No app release is needed.

## Plugins

| Plugin | Site | Notes |
|---|---|---|
| [nhentai](plugins/nhentai) | nhentai.net | NSFW: shown only with *Show NSFW sources* on. Uses the site's API v2. Popular, latest, search with sort, language and tag filters, gallery numbers, links. An optional API key (source settings) raises the API's rate limits. |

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
   - the bundle (`example.js`), which sets `globalThis.plugin = { meta(), createSource(key) }`. `meta()` must report the same `id`, `version` and `apiVersion` as `plugin.json`.
2. Bump `version` in **both** places on every change. Apps only offer an update when the version goes up.
3. Add or update a test in `test/` (`test/fakeHost.mjs` runs a plugin against fixture responses).
4. `npm test && npm run build`, then push.

`npm run build` writes `dist/index.json` (with each bundle's sha256) and `dist/<id>-<version>.js`. It refuses a plugin whose `meta()` doesn't match its `plugin.json`, so a mismatched plugin never gets published.

## Setup (once)

Settings → Pages → Build and deployment → Source: **GitHub Actions**. The repo must be public, or Pages must be available on your plan.
