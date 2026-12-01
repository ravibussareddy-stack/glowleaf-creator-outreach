import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { startCampaign, handleReply, tick, getDashboard } from '../lib/engine.js';
import { loadState, saveState } from '../lib/store.js';
import { ruleClassify } from '../lib/classify.js';
import settings from '../api/settings.js';
import { freshDataDir, makeWorkbook, recorder } from './helpers.js';

const rules = async (t) => ({ ...ruleClassify(t), uncertain: false });
const creators = [1, 2, 3].map((n) => ({ creator_id: `R${n}`, name: `Real Creator${n}`, email: `real${n}@gmail.com`, niche: 'Skincare', standard_fee: 10000, max_fee: 14000 }));
const invites = [1, 2, 3].map((n) => ({ invite_id: `INV-B${n}`, creator_id: `R${n}`, campaign: 'Budget Test', deliverables: '1 Reel', post_deadline: '2026-12-30', manager_email: 'm@brand.in' }));
const setBudget = async (v) => { const st = await loadState(); st.settings = { master_budget: v }; await saveState(st); };
const reply = (id, body, mailer) => handleReply({ invite_id: id, body }, { mailer, classifier: rules, composer: async () => ({ body: null, source: 'template' }) });

beforeEach(freshDataDir);

test('a "yes" that would pass the master budget is held and escalated, not confirmed', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: creators, Invitations: invites }), { mailer });
  await setBudget(25000);
  await reply('INV-B1', 'Yes, happy to', mailer);
  await reply('INV-B2', 'Yes, works for me', mailer); // 10,000 + 10,000 = 20,000 ≤ 25,000
  await reply('INV-B3', 'Yes please', mailer); // would make 30,000 > 25,000
  const st = await loadState();
  assert.equal(st.invites['INV-B1'].status, 'CONFIRMED');
  assert.equal(st.invites['INV-B2'].status, 'CONFIRMED');
  assert.equal(st.invites['INV-B3'].status, 'ESCALATED');
  assert.equal(st.invites['INV-B3'].confirmed_fee, null);
  assert.match(st.invites['INV-B3'].notes.at(-1), /master budget: ₹20,000 of ₹25,000/);
  const toCreator = sent.filter((m) => m.to === 'real3@gmail.com').at(-1);
  assert.match(toCreator.text, /reviewing this on our side/);
  assert.doesNotMatch(toCreator.text, /confirm|₹|budget/i);
  assert.ok(sent.some((m) => m.to === 'm@brand.in' && /ESCALATION \[INV-B3\]/.test(m.subject) && /master budget/.test(m.text)));
});

test('a counter-offer that would pass the budget is held too', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: creators.slice(0, 2), Invitations: invites.slice(0, 2) }), { mailer });
  await setBudget(20000);
  await reply('INV-B1', 'Yes', mailer); // 10,000 committed
  await reply('INV-B2', 'Could you do 13000?', mailer); // counter ≥ 10,500 would pass 20,000
  assert.equal((await loadState()).invites['INV-B2'].status, 'ESCALATED');
});

test('once the budget is reached: uploads are refused and reminders stop', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: creators, Invitations: invites }), { mailer });
  await setBudget(10000);
  await reply('INV-B1', 'Yes', mailer); // budget now fully used
  const before = sent.length;
  const st = await loadState();
  st.invites['INV-B2'].last_sent_at = new Date(Date.now() - 60 * 60_000).toISOString();
  await saveState(st);
  await tick({ mailer, researcher: async () => null, generator: async () => null });
  assert.equal(sent.length, before, 'no reminder sent');
  assert.equal((await loadState()).invites['INV-B2'].reminded, true);
  const again = await startCampaign(makeWorkbook({ Creators: creators, Invitations: invites.map((i) => ({ ...i, invite_id: i.invite_id + 'X' })) }), { mailer });
  assert.equal(again.ok, false);
  assert.equal(again.budget_reached, true);
  assert.match(again.errors[0], /Master budget reached: ₹10,000 of ₹10,000/);
  const d = await getDashboard();
  assert.equal(d.budget.real.reached, true);
  assert.equal(d.settings.master_budget, 10000);
});

test('test uploads have their own budget pool', async () => {
  const { mailer } = recorder();
  await setBudget(10000);
  await startCampaign(makeWorkbook({ Creators: creators.slice(0, 1), Invitations: invites.slice(0, 1) }), { mailer, test: true });
  await reply('INV-B1', 'Yes', mailer);
  const d = await getDashboard();
  assert.equal(d.budget.test.committed, 10000);
  assert.equal(d.budget.real.committed, 0);
  assert.equal(d.budget.real.reached, false);
});

test('settings API sets, validates and clears the master budget', async () => {
  const call = async (method, body) => {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method = method; req.headers = { 'content-type': 'application/json' };
    const res = { statusCode: 0, body: null };
    res.status = (c) => ((res.statusCode = c), res); res.json = (b) => ((res.body = b), res);
    await settings(req, res);
    return res;
  };
  assert.equal((await call('POST', { master_budget: 500000 })).body.settings.master_budget, 500000);
  assert.equal((await call('POST', { master_budget: -5 })).statusCode, 400);
  assert.equal((await call('POST', { master_budget: null })).body.settings.master_budget, null);
  assert.equal((await call('GET')).statusCode, 200);
});
