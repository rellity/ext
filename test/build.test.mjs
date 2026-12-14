import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { buildRepo } from '../tools/build.mjs';

test('every plugin builds into a valid index with matching hashes', () => {
  const { index, files } = buildRepo();
  assert.equal(index.formatVersion, 1);
  assert.ok(index.plugins.length > 0);
  for (const p of index.plugins) {
    assert.match(p.bundleUrl, /^bundles\/[a-z0-9.-]+-\d+\.\d+\.\d+\.js$/);
    assert.equal(createHash('sha256').update(files[p.bundleUrl], 'utf8').digest('hex'), p.sha256);
    assert.ok(!('bundle' in p));
  }
});

test('a plugin icon is listed by its path and is a PNG', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { index } = buildRepo();
  const withIcon = index.plugins.filter((p) => p.iconUrl);
  assert.ok(withIcon.length > 0);
  for (const p of withIcon) {
    assert.match(p.iconUrl, /^plugins\/[a-z0-9-]+\/[a-z0-9-]+\.png$/);
    assert.ok(existsSync(p.iconUrl));
    assert.equal(readFileSync(p.iconUrl).subarray(1, 4).toString('latin1'), 'PNG');
    assert.ok(!('icon' in p));
  }
});
