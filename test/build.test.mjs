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
