import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDeliverables, contentUnits, buildResearch } from '../lib/research.js';

test('parses deliverables into counts', () => {
  assert.deepEqual(parseDeliverables('1 Reel and 2 Stories'), { reel: 1, story: 2 });
  assert.deepEqual(parseDeliverables('one reel, three stories and a static post'), { reel: 1, story: 3, post: 1 });
  assert.deepEqual(parseDeliverables('something vague'), {});
});

test('content units use weights; unparseable scope counts as 1', () => {
  assert.equal(contentUnits({ reel: 1, story: 2 }), 1.6);
  assert.equal(contentUnits({}), 1);
});

test('benchmark per invitation from roster / niche averages', () => {
  const invites = [
    { invite_id: 'A', niche: 'Skincare', standard_fee: 10000, deliverables: '1 Reel and 2 Stories' },
    { invite_id: 'B', niche: 'Skincare', standard_fee: 6000, deliverables: '1 Reel and 2 Stories' },
    { invite_id: 'C', niche: 'Fitness', standard_fee: 16000, deliverables: '2 Reels' },
  ];
  const r = buildResearch(invites);
  // Skincare niche: 16000 / 3.2 units = 5000 per unit -> 1.6 units = 8000
  assert.equal(r.byInvite.A.basis, 'niche');
  assert.equal(r.byInvite.A.benchmark_fee, 8000);
  assert.equal(r.byInvite.A.standard_vs_benchmark, 2000);
  // Fitness has one creator -> falls back to roster: 32000 / 5.2 units
  assert.equal(r.byInvite.C.basis, 'roster');
  assert.equal(r.summary.unit_rate, Math.round(32000 / 5.2));
  assert.equal(r.summary.per_story, Math.round((32000 / 5.2) * 0.3));
});
