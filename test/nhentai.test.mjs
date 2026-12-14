import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadPlugin } from './fakeHost.mjs';

const BUNDLE = new URL('../plugins/nhentai/nhentai.js', import.meta.url).pathname;

// Shapes from nhentai's API v2 (https://nhentai.net/api/v2/docs).
const gallery = {
  id: 177013,
  media_id: '987560',
  title: { english: '[Artist] Some Title [English]', japanese: 'ある題名', pretty: 'Some Title' },
  cover: { path: 'galleries/987560/cover.webp' },
  thumbnail: { path: 'galleries/987560/thumb.webp' },
  pages: [{ path: 'galleries/987560/1.jpg' }, { path: '/galleries/987560/2.png' }, { path: 'galleries/987560/3.webp' }],
  upload_date: 1476793729,
  tags: [
    { type: 'artist', name: 'someone' },
    { type: 'group', name: 'a circle' },
    { type: 'tag', name: 'full color' },
    { type: 'language', name: 'english' },
  ],
  num_pages: 3,
  num_favorites: 12,
};
const item = (id, english_title) => ({ id, media_id: String(id * 2), english_title, thumbnail: `galleries/${id * 2}/thumb.jpg` });
const listing = (numPages) => ({ result: [item(177013, 'Some Title'), item(228922, 'Other')], num_pages: numPages, per_page: 25 });

function source({ cdn, limited = 0, prefs } = {}) {
  let left = limited;
  const { plugin, requests } = loadPlugin(BUNDLE, {
    prefs,
    routes(url) {
      if (url.host !== 'nhentai.net') return undefined;
      if (left > 0 && url.pathname.startsWith('/api/v2/galleries/')) {
        left--;
        return { status: 429, headers: { 'Retry-After': '0' }, body: '{"detail":"Too many requests"}' };
      }
      if (url.pathname === '/api/v2/cdn') return cdn === undefined ? undefined : { body: cdn };
      if (url.pathname === '/api/v2/galleries/177013') return { body: gallery };
      if (url.pathname === '/api/v2/galleries/1') return { status: 404, body: { detail: 'Not found' } };
      if (url.pathname === '/api/v2/search') return { body: listing(3) };
      if (url.pathname === '/api/v2/galleries') return { body: listing(1) };
      return undefined;
    },
  });
  return { src: plugin.createSource('all'), requests, plugin };
}

const last = (requests, path) => new URL(requests.filter((r) => new URL(r.url).pathname === path).at(-1).url);

test('meta matches the listing', () => {
  const { plugin } = source();
  assert.equal(plugin.meta().id, 'dev.rnyomi.nhentai');
  assert.deepEqual(plugin.meta().sources.map((s) => s.key), ['all']);
});

test('popular, latest and search use API v2', async () => {
  const { src, requests } = source();
  const popular = await src.getPopular(1);
  assert.equal(popular.hasNextPage, true);
  assert.deepEqual(popular.items[0], { url: '/g/177013/', title: 'Some Title', coverUrl: 'https://t.nhentai.net/galleries/354026/thumb.jpg' });
  assert.equal(last(requests, '/api/v2/search').searchParams.get('query'), 'pages:>0');
  assert.equal(last(requests, '/api/v2/search').searchParams.get('sort'), 'popular-week');

  const latest = await src.getLatest(1);
  assert.deepEqual(latest.items.map((i) => i.url), ['/g/177013/', '/g/228922/']);
  assert.equal(latest.hasNextPage, false);

  await src.search('maid', 2, [
    { key: 'sort', value: 'date' },
    { key: 'language', value: 'english' },
    { key: 'tags', value: 'full color, -yaoi' },
  ]);
  const q = last(requests, '/api/v2/search');
  assert.equal(q.searchParams.get('query'), 'maid tag:"full color" -tag:"yaoi" language:"english"');
  assert.equal(q.searchParams.get('sort'), 'date');
  assert.equal(q.searchParams.get('page'), '2');

  const byNumber = await src.search('177013', 1, []);
  assert.deepEqual(byNumber.items, [{ url: '/g/177013/', title: '[Artist] Some Title [English]', coverUrl: 'https://t.nhentai.net/galleries/987560/thumb.webp' }]);
});

test('details, chapter and pages share one gallery request', async () => {
  const { src, requests } = source();
  const details = await src.getMangaDetails({ url: '/g/177013/' });
  assert.equal(details.title, '[Artist] Some Title [English]');
  assert.equal(details.artist, 'someone');
  assert.equal(details.author, 'a circle');
  assert.deepEqual(details.genres, ['full color']);
  assert.equal(details.coverUrl, 'https://t.nhentai.net/galleries/987560/cover.webp');
  assert.match(details.description, /3 pages/);
  const chapters = await src.getChapters({ url: '/g/177013/' });
  assert.equal(chapters[0].uploadDate, 1476793729000);
  const pages = await src.getPages(chapters[0]);
  assert.deepEqual(pages.map((p) => p.imageUrl), [
    'https://i.nhentai.net/galleries/987560/1.jpg',
    'https://i.nhentai.net/galleries/987560/2.png',
    'https://i.nhentai.net/galleries/987560/3.webp',
  ]);
  assert.equal(requests.filter((r) => r.url.includes('/galleries/177013')).length, 1);
  assert.ok(requests.every((r) => !('Authorization' in r.headers)));
});

test('CDN config, API key on API requests, 429s waited out', async () => {
  const { src, requests } = source({
    cdn: { image_servers: ['https://i3.nhentai.net'], thumb_servers: ['https://t2.nhentai.net'] },
    limited: 2,
    prefs: { apiKey: 'secret-key' },
  });
  const pages = await src.getPages({ url: '/g/177013/' });
  assert.equal(pages[0].imageUrl, 'https://i3.nhentai.net/galleries/987560/1.jpg');
  assert.equal((await src.getMangaDetails({ url: '/g/177013/' })).coverUrl, 'https://t2.nhentai.net/galleries/987560/cover.webp');
  assert.equal(requests.filter((r) => r.url.includes('/galleries/177013')).length, 3);
  for (const r of requests) assert.equal(r.headers.Authorization, 'Key secret-key');
  assert.ok(!JSON.stringify(src.getHeaders()).includes('secret-key'));
});

test('a missing gallery is NOT_FOUND', async () => {
  const { src } = source();
  await assert.rejects(src.getMangaDetails({ url: '/g/1/' }), (e) => e.code === 'NOT_FOUND');
});

test('links to galleries resolve', async () => {
  const { src } = source();
  assert.deepEqual(await src.resolveUrl('https://nhentai.net/g/177013/'), { type: 'manga', manga: { url: '/g/177013/' } });
  assert.equal(await src.resolveUrl('https://example.com/g/1/'), null);
});
