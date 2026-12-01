import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemo, seedDemo, removeDemo } from '../lib/demo.js';
import { startCampaign, tick, getDashboard, handleReply, looksLikeTestRoster } from '../lib/engine.js';
import { loadState, saveState } from '../lib/store.js';
import { freshDataDir, makeWorkbook, recorder } from './helpers.js';

beforeEach(freshDataDir);

test('demo data covers every outcome and respects the money rules', () => {
  const { invites, batches } = buildDemo(Date.parse('2026-12-01T10:00:00Z'));
  const list = Object.values(invites);
  assert.equal(list.length, 26);
  assert.equal(Object.keys(batches).length, 2);
  for (const st of ['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED', 'NEGOTIATING', 'CLARIFYING', 'OFFERED']) assert.ok(list.some((s) => s.status === st), st);
  for (const s of list) {
    assert.ok(s.offered_fee <= s.max_fee, s.invite_id);
    if (s.confirmed_fee) assert.ok(s.confirmed_fee <= s.max_fee && s.confirmed_fee >= s.standard_fee, s.invite_id);
    assert.match(s.email, /@example\.com$/);
    assert.equal(s.demo, true);
  }
  assert.ok(Object.values(batches).every((b) => b.test && b.demo));
});

test('demo data is never emailed: no reminders, no summaries, no replies', async () => {
  const st = await loadState();
  seedDemo(st);
  for (const s of Object.values(st.invites)) s.last_sent_at = new Date(Date.now() - 600 * 60_000).toISOString();
  await saveState(st);
  const { sent, mailer } = recorder();
  await tick({ mailer, researcher: async () => null, generator: async () => null });
  assert.equal(sent.length, 0);
  const r = await handleReply({ invite_id: 'DEMO-GS-12', body: 'yes' }, { mailer });
  assert.equal(r.ok, false);
  assert.equal(sent.length, 0);
});

test('hide test data: dashboard can exclude test uploads; demo can be removed', async () => {
  const st = await loadState();
  seedDemo(st);
  await saveState(st);
  // a real upload (non-example addresses) is not test data
  const wb = makeWorkbook({
    Creators: [{ creator_id: 'R1', name: 'Real Creator', email: 'real.creator@gmail.com', niche: 'Skincare', standard_fee: 10000, max_fee: 12000 }],
    Invitations: [{ invite_id: 'INV-R1', creator_id: 'R1', campaign: 'Real', deliverables: '1 Reel', post_deadline: '2026-12-30', manager_email: 'm@brand.in' }],
  });
  const up = await startCampaign(wb, { mailer: recorder().mailer });
  assert.equal(up.test, false);
  const all = await getDashboard();
  const real = await getDashboard({ excludeTest: true });
  assert.equal(all.kpis.invitations, 27);
  assert.equal(real.kpis.invitations, 1);
  assert.deepEqual(real.batches.map((b) => b.test), [false]);
  assert.equal(all.test_data.invitations, 26);
  // explicit test flag
  assert.equal((await startCampaign(wb, { mailer: recorder().mailer, test: true })).test, true);
  const st2 = await loadState();
  assert.equal(removeDemo(st2), 26);
});

test('rosters with only placeholder addresses are flagged as test automatically', () => {
  assert.equal(looksLikeTestRoster([{ email: 'a@example.com' }, { email: 'b@shop.test' }]), true);
  assert.equal(looksLikeTestRoster([{ email: 'a@example.com' }, { email: 'b@gmail.com' }]), false);
});
