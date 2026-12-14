#!/usr/bin/env node
// Builds the rnyomi plugin repo from plugins/*/plugin.json into the repo root, which apps read
// at https://raw.githubusercontent.com/rellity/ext/main/index.json:
//   index.json                     repo index (formatVersion 1) with each bundle's sha256
//   bundles/<id>-<version>.js      the bundles, named per version so caches never serve a stale one
// A plugin's optional "icon" (a PNG next to its plugin.json) is listed as iconUrl, served from plugins/.
// Fails on anything the app would reject, so a broken plugin is never published.
// `--check` changes nothing and fails if index.json or bundles/ are out of date (used by CI).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLES = 'bundles';
const SEMVER = /^\d+\.\d+\.\d+$/;
const ID = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;
const MAX_BUNDLE = 5 * 1024 * 1024;

export function buildRepo() {
  const plugins = [];
  const files = {};
  const dirs = readdirSync(join(root, 'plugins'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const dir of dirs) {
    const fail = (msg) => { throw new Error(`plugins/${dir}: ${msg}`); };
    const m = JSON.parse(readFileSync(join(root, 'plugins', dir, 'plugin.json'), 'utf8'));
    for (const k of ['id', 'name', 'version', 'apiVersion', 'lang', 'bundle']) if (typeof m[k] !== 'string' || !m[k]) fail(`plugin.json needs "${k}"`);
    if (!ID.test(m.id)) fail(`id "${m.id}" must be reverse-DNS, e.g. dev.rnyomi.example`);
    if (!SEMVER.test(m.version) || !SEMVER.test(m.apiVersion)) fail('version and apiVersion must be x.y.z');
    if (typeof m.nsfw !== 'boolean') fail('plugin.json needs "nsfw": true|false');
    if (!Array.isArray(m.sources) || !m.sources.length) fail('plugin.json needs at least one source');
    if (plugins.some((p) => p.id === m.id)) fail(`duplicate id ${m.id}`);
    const bundle = readFileSync(join(root, 'plugins', dir, m.bundle), 'utf8');
    if (Buffer.byteLength(bundle) > MAX_BUNDLE) fail('bundle is over 5 MB');
    // The bundle must evaluate and its meta() must agree with plugin.json.
    const ctx = { host: {} };
    ctx.globalThis = ctx;
    vm.runInNewContext(bundle, ctx, { filename: `${dir}/${m.bundle}` });
    if (!ctx.plugin || typeof ctx.plugin.meta !== 'function') fail('bundle does not set globalThis.plugin');
    const meta = ctx.plugin.meta();
    if (meta.id !== m.id || meta.version !== m.version || meta.apiVersion !== m.apiVersion) {
      fail(`meta() says ${meta.id}@${meta.version} (api ${meta.apiVersion}); plugin.json says ${m.id}@${m.version} (api ${m.apiVersion})`);
    }
    const keys = new Set(meta.sources.map((s) => s.key));
    for (const s of m.sources) if (!keys.has(s.key)) fail(`source "${s.key}" is not in meta().sources`);
    // Optional icon: a square PNG next to plugin.json, listed by its path in this repo.
    let iconUrl;
    if (m.icon !== undefined) {
      if (typeof m.icon !== 'string' || !m.icon.endsWith('.png')) fail('"icon" must name a .png file');
      const iconPath = join(root, 'plugins', dir, m.icon);
      if (!existsSync(iconPath)) fail(`icon ${m.icon} is missing`);
      const head = readFileSync(iconPath).subarray(0, 8);
      if (!head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) fail(`icon ${m.icon} is not a PNG`);
      iconUrl = `plugins/${dir}/${m.icon}`;
    }
    const file = `${BUNDLES}/${m.id}-${m.version}.js`;
    files[file] = bundle;
    const { bundle: _bundle, icon: _icon, ...listing } = m;
    plugins.push({ ...listing, bundleUrl: file, ...(iconUrl ? { iconUrl } : {}), sha256: createHash('sha256').update(bundle, 'utf8').digest('hex') });
  }
  return { index: { formatVersion: 1, name: 'rnyomi', plugins }, files };
}

/** Files the build owns: index.json and everything in bundles/. */
export function outputs() {
  const { index, files } = buildRepo();
  return { ...files, 'index.json': JSON.stringify(index, null, 2) + '\n' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const want = outputs();
  const dir = join(root, BUNDLES);
  const have = existsSync(dir) ? readdirSync(dir).map((f) => `${BUNDLES}/${f}`) : [];
  if (process.argv.includes('--check')) {
    const stale = [
      ...Object.entries(want).filter(([f, text]) => !existsSync(join(root, f)) || readFileSync(join(root, f), 'utf8') !== text).map(([f]) => f),
      ...have.filter((f) => !(f in want)),
    ];
    if (stale.length) {
      console.error(`out of date: ${stale.join(', ')}\nrun: npm run build, then commit index.json and bundles/`);
      process.exit(1);
    }
    console.log('index.json and bundles/ are up to date');
  } else {
    for (const f of have) if (!(f in want)) rmSync(join(root, f));
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of Object.entries(want)) writeFileSync(join(root, f), text);
    console.log(`index.json: ${JSON.parse(want['index.json']).plugins.map((p) => `${p.id}@${p.version}`).join(', ')}`);
  }
}
