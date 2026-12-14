#!/usr/bin/env node
// Builds the rnyomi plugin repo from plugins/*/plugin.json into dist/:
//   dist/index.json            repo index (formatVersion 1) with each bundle's sha256
//   dist/<id>-<version>.js     the bundles, named per version so caches never serve a stale one
// Fails on anything the app would reject, so a broken plugin never gets published.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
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
    const file = `${m.id}-${m.version}.js`;
    files[file] = bundle;
    const { bundle: _bundle, ...listing } = m;
    plugins.push({ ...listing, bundleUrl: file, sha256: createHash('sha256').update(bundle, 'utf8').digest('hex') });
  }
  return { index: { formatVersion: 1, name: 'rnyomi', plugins }, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { index, files } = buildRepo();
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(out, name), text);
  writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  writeFileSync(join(out, '.nojekyll'), '');
  console.log(`dist/: ${index.plugins.map((p) => `${p.id}@${p.version}`).join(', ')}`);
}
