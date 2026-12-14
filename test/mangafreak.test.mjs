// MangaFreak against pages saved from ww3.mangafreak.me (test/fixtures/mangafreak).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { loadPlugin } from './fakeHost.mjs';

const BUNDLE = new URL('../plugins/mangafreak/mangafreak.js', import.meta.url).pathname;
const fixture = (name) => readFileSync(new URL(`./fixtures/mangafreak/${name}.html`, import.meta.url), 'utf8');

/** The live site is ww3; mangafreak.me redirects there (the fake reports the final URL). */
function site({ live = 'ww3', prefs = {}, extra } = {}) {
  return loadPlugin(BUNDLE, {
    prefs,
    routes(url) {
      if (url.hostname === 'mangafreak.me') return { url: `https://${live}.mangafreak.me/`, body: '<html></html>' };
      const r = extra && extra(url);
      if (r) return r;
      if (url.hostname !== `${live}.mangafreak.me`) return undefined;
      const p = decodeURIComponent(url.pathname);
      if (p === '/Genre/All/1') return { body: fixture('Genre_All_1') };
      if (p === '/Genre/All/150') return { body: fixture('Genre_All_150') };
      if (p === '/Latest_Releases') return { body: fixture('Latest_Releases') };
      if (p === '/Manga/Zipang') return { body: fixture('Manga_Zipang') };
      if (p === '/Read1_Zipang_284') return { body: fixture('Read1_Zipang_284') };
      if (p === '/Find/naruto') return { body: fixture('Find_naruto') };
      if (p.startsWith('/Find/naruto/Genre/')) return { body: fixture('Find_naruto_filtered') };
      return undefined;
    },
  });
}

test('finds the live subdomain through the mangafreak.me redirect, once', async () => {
  const { plugin, requests } = site();
  const src = plugin.createSource('en');
  const popular = await src.getPopular(1);
  await src.getLatest(1);
  assert.equal(requests.filter((r) => new URL(r.url).hostname === 'mangafreak.me').length, 1);
  assert.ok(requests.slice(1).every((r) => r.url.startsWith('https://ww3.mangafreak.me/')));
  assert.equal(requests[1].headers.Referer, 'https://ww3.mangafreak.me/');
  assert.equal(popular.items.length, 14); // 15 cards, one an empty placeholder
  assert.equal(popular.hasNextPage, true);
  for (const m of popular.items) {
    assert.match(m.url, /^\/Manga\/[^/]+$/);
    assert.ok(m.title.length > 0);
  }
});

test('the site setting pins a subdomain without asking mangafreak.me', async () => {
  for (const pref of ['ww3', 'ww3.mangafreak.me', 'https://ww3.mangafreak.me/Genre/All/1']) {
    const { plugin, requests } = site({ prefs: { site: pref } });
    await plugin.createSource('en').getPopular(1);
    assert.deepEqual(requests.map((r) => r.url), ['https://ww3.mangafreak.me/Genre/All/1'], pref);
  }
});

test('a subdomain that stops answering is found again', async () => {
  const moves = ['ww2', 'ww3']; // the redirect points at ww2, then the site moves to ww3
  const { plugin, requests } = loadPlugin(BUNDLE, {
    routes(url) {
      if (url.hostname === 'mangafreak.me') return { url: `https://${moves.shift()}.mangafreak.me/`, body: '' };
      if (url.hostname === 'ww2.mangafreak.me') return { status: 522, body: 'gone' };
      if (url.hostname === 'ww3.mangafreak.me' && url.pathname === '/Genre/All/1') return { body: fixture('Genre_All_1') };
      return undefined;
    },
  });
  const res = await plugin.createSource('en').getPopular(1);
  assert.ok(res.items.length > 0);
  assert.deepEqual(
    requests.map((r) => r.url),
    ['https://mangafreak.me/', 'https://ww2.mangafreak.me/Genre/All/1', 'https://mangafreak.me/', 'https://ww3.mangafreak.me/Genre/All/1'],
  );
});

test('a pinned subdomain is not second-guessed', async () => {
  const { plugin, requests } = loadPlugin(BUNDLE, {
    prefs: { site: 'ww2' },
    routes: () => ({ status: 522, body: 'gone' }),
  });
  await assert.rejects(plugin.createSource('en').getPopular(1), /522/);
  assert.deepEqual(requests.map((r) => r.url), ['https://ww2.mangafreak.me/Genre/All/1']);
});

test('the last popular page has no next page', async () => {
  const { plugin } = site();
  const res = await plugin.createSource('en').getPopular(150);
  assert.ok(res.items.length > 0);
  assert.equal(res.hasNextPage, false);
});

test('latest uses full covers instead of the small thumbnails', async () => {
  const { plugin } = site();
  const res = await plugin.createSource('en').getLatest(1);
  assert.ok(res.items.length > 0);
  const covered = res.items.filter((m) => m.coverUrl);
  assert.ok(covered.length > 0);
  for (const m of covered) assert.match(m.coverUrl, /\/manga_images\/[^/]+\.jpg$/);
  assert.equal(res.hasNextPage, true);
});

test('search by title, then with filters', async () => {
  const { plugin, requests } = site();
  const src = plugin.createSource('en');
  const plain = await src.search('naruto', 1, []);
  assert.equal(requests.at(-1).url, 'https://ww3.mangafreak.me/Find/naruto');
  assert.ok(plain.items.some((m) => m.url === '/Manga/Naruto'), JSON.stringify(plain.items.slice(0, 3)));

  const filters = [
    { key: 'genres', value: [{ key: 'g4', value: 'include' }, { key: 'g56', value: 'exclude' }] },
    { key: 'status', value: '1' },
    { key: 'type', value: '0' },
  ];
  const filtered = await src.search('naruto', 2, filters);
  const expected = '0'.repeat(4) + '1' + '0'.repeat(51) + '2';
  assert.equal(expected.length, 57);
  assert.equal(requests.at(-1).url, `https://ww3.mangafreak.me/Find/naruto/Genre/${expected}/Status/1/Type/0?page=2`);
  assert.ok(filtered.items.length > 0);
});

test('an empty search browses by filters only', async () => {
  const { plugin, requests } = site({ extra: (u) => (u.pathname.startsWith('/Genre/0') ? { body: fixture('Find_naruto_filtered') } : undefined) });
  await plugin.createSource('en').search('  ', 1, []);
  assert.equal(requests.at(-1).url, `https://ww3.mangafreak.me/Genre/${'0'.repeat(57)}/Status/0/Type/0`);
});

test('filters list every genre the search URL encodes', () => {
  const { plugin } = site();
  const [genres, status, type] = plugin.createSource('en').getFilters();
  assert.equal(genres.children.length, 57);
  assert.deepEqual(genres.children.slice(0, 2), [
    { type: 'tristate', key: 'g0', name: 'Act' },
    { type: 'tristate', key: 'g1', name: 'Actions' },
  ]);
  assert.equal(status.key, 'status');
  assert.equal(type.key, 'type');
});

test('details and chapters of a series', async () => {
  const { plugin } = site();
  const src = plugin.createSource('en');
  const d = await src.getMangaDetails({ url: '/Manga/Zipang', title: '' });
  assert.equal(d.title, 'Zipang');
  assert.ok(['ongoing', 'completed'].includes(d.status));
  assert.ok(d.author);
  assert.ok(d.genres.length > 0);
  assert.ok(d.description.length > 20);
  assert.match(d.coverUrl, /^https:\/\//);

  const chapters = await src.getChapters({ url: '/Manga/Zipang' });
  assert.equal(chapters.length, 284);
  assert.equal(chapters[0].name, 'Chapter 284');
  assert.equal(chapters[0].number, 284);
  assert.equal(chapters[0].url, '/Read1_Zipang_284');
  assert.equal(chapters.at(-1).number, 1);
  assert.equal(typeof chapters[0].uploadDate, 'number');
});

test('pages of a chapter', async () => {
  const { plugin } = site();
  const pages = await plugin.createSource('en').getPages({ url: '/Read1_Zipang_284' });
  assert.ok(pages.length > 5);
  assert.deepEqual(pages[0], { index: 0, imageUrl: 'https://images.mangafreak.me/mangas/zipang/zipang_284/zipang_284_1.jpg' });
});

test('links open the series or chapter on any subdomain', async () => {
  const { plugin } = site();
  const src = plugin.createSource('en');
  assert.deepEqual(await src.resolveUrl('https://ww7.mangafreak.me/Manga/Zipang'), { type: 'manga', manga: { url: '/Manga/Zipang' } });
  assert.deepEqual(await src.resolveUrl('https://ww3.mangafreak.me/Read1_Black_Clover_391e'), {
    type: 'chapter',
    manga: { url: '/Manga/Black_Clover' },
    chapter: { url: '/Read1_Black_Clover_391e' },
  });
  assert.equal(await src.resolveUrl('https://example.com/Manga/Zipang'), null);
});
