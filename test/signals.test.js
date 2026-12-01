import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { replySignal, spearman, strength, analyseSignals, inviteFeatures, MIN_N } from '../lib/signals.js';
import { toneProblems } from '../lib/tone.js';
import { creatorEmail } from '../lib/templates.js';
import { BUILTIN_VARIANTS } from '../lib/playbook.js';
import { startCampaign, handleReply, getDashboard } from '../lib/engine.js';
import { loadState, saveState } from '../lib/store.js';
import { ruleClassify } from '../lib/classify.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES, recorder } from './helpers.js';

beforeEach(freshDataDir);

// ---------- reply signals ----------
test('reply signal: minutes since our email, India hour, words, tone markers', () => {
  const s = { last_sent_at: '2026-12-01T04:30:00Z', counter_rounds: 1 }; // 10:00 IST
  const r = replySignal(s, 'Thanks! Could you do ₹12,000 for this?', '2026-12-01T05:15:00Z'); // 10:45 IST
  assert.equal(r.minutes_to_reply, 45);
  assert.equal(r.hour_ist, 10);
  assert.equal(r.weekend, false);
  assert.equal(r.words, 7);
  assert.equal(r.question, true);
  assert.equal(r.thanks, true);
  assert.equal(r.names_fee, true);
  assert.equal(r.round, 1);
  assert.equal(replySignal(s, 'ok', '2026-12-05T10:00:00Z').weekend, true); // Saturday
});

test('replies are stored as numbers only, never the text', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'Could you do 12000? My phone is 98765' }, { mailer, classifier: async (t) => ({ ...ruleClassify(t), uncertain: false }) });
  const sig = (await loadState()).invites['INV-001'].reply_signals;
  assert.equal(sig.length, 1);
  assert.doesNotMatch(JSON.stringify(sig), /phone|98765/);
});

// ---------- statistics ----------
test('spearman: monotonic = 1, reversed = -1, ties handled, constant = null', () => {
  assert.equal(spearman([1, 2, 3, 4], [10, 20, 30, 400]), 1);
  assert.equal(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  assert.ok(Math.abs(spearman([1, 1, 2, 2], [0, 0, 1, 1]) - 1) < 1e-9);
  assert.equal(spearman([1, 2, 3], [1, 1, 1]), null);
});

test('strength labels need enough invitations', () => {
  assert.equal(strength(0.9, MIN_N - 1), 'too few');
  assert.equal(strength(0.6, MIN_N), 'strong');
  assert.equal(strength(-0.35, 20), 'moderate');
  assert.equal(strength(0.1, 20), 'weak');
});

const inv = (deal, minutes, words, i) => ({
  invite_id: `INV-${i}`, status: deal ? 'CONFIRMED' : 'DECLINED', standard_fee: 10000, asks: [],
  reply_signals: [{ minutes_to_reply: minutes, hour_ist: 11, weekend: false, words, question: false, thanks: i % 2 === 0, names_fee: false }],
});

test('finds a strong, significant link when one exists', () => {
  // Fast repliers close; slow repliers decline. Words are noise.
  const invites = [];
  for (let i = 0; i < 12; i++) invites.push(inv(i < 6 ? 1 : 0, i < 6 ? 10 + i : 300 + i, [5, 40, 12, 7, 22, 9][i % 6], i));
  const a = analyseSignals(invites);
  assert.equal(a.n, 12);
  const speed = a.features.find((f) => f.key === 'first_reply_minutes');
  assert.ok(speed.r < -0.8, `r=${speed.r}`);
  assert.equal(speed.strength, 'strong');
  assert.equal(speed.significant, true);
  assert.match(a.headline, /Slower replies → fewer deals/);
  const words = a.features.find((f) => f.key === 'avg_words');
  assert.notEqual(words.strength, 'strong');
  assert.deepEqual(a.buckets.reply_speed.find((b) => b.value === '≤30 min'), { value: '≤30 min', n: 6, deals: 6, deal_rate: 1 });
});

test('with too few negotiations it reports that instead of a finding', () => {
  const a = analyseSignals([inv(1, 10, 5, 1), inv(0, 500, 5, 2), inv(1, 20, 5, 3)]);
  assert.match(a.headline, /Need 8 settled negotiations/);
  assert.ok(a.features.every((f) => f.strength === 'too few' || f.strength === 'no variation'));
});

test('escalated and no-reply invitations are not counted as outcomes', () => {
  assert.equal(inviteFeatures({ ...inv(1, 10, 5, 1), status: 'ESCALATED' }), null);
  assert.equal(inviteFeatures({ status: 'NO_RESPONSE', reply_signals: [] }), null);
});

// ---------- tone ----------
const S = { invite_id: 'INV-001', name: 'Riya Kapoor', email: 'r@example.com', campaign: 'Glow Serum Launch', deliverables: '1 Reel and 2 Stories', post_deadline: '2026-12-15', niche: 'Skincare' };
const KINDS = ['budget_hold', 'offer', 'reminder', 'confirm', 'counter', 'counter_final', 'agree_ask', 'restate', 'clarify', 'closed', 'polite_no', 'thanks_decline', 'holding'];

test('every creator email is polite, neutral and makes no promises', () => {
  for (const kind of KINDS) {
    const m = creatorEmail(kind, S, 11000, { evidence: 'For reference, comparable content in this campaign averages about ₹9,000 for this scope.' });
    assert.deepEqual(toneProblems(m.text, [S.campaign, S.deliverables, S.name, S.post_deadline]), [], kind);
  }
  for (const v of BUILTIN_VARIANTS) {
    assert.deepEqual(toneProblems(creatorEmail('counter', S, 11000, { lead: v.text }).text, [S.deliverables]), [], v.id);
  }
});

test('tone guard catches promises, hype and pressure', () => {
  for (const bad of [
    'Thank you. We will send more campaigns your way.',
    'Thanks! Amazing work.',
    'Please reply ASAP, this is a last chance.',
    'We look forward to a long-term partnership, thank you.',
    'Your fee is noted.',
  ]) assert.ok(toneProblems(bad).length > 0, bad);
});

test('roster text (e.g. a campaign called "Exclusive Ads Week") does not block outreach', async () => {
  const { sent, mailer } = recorder();
  const invites = [{ ...INVITES[0], campaign: 'Exclusive Ads Week!', deliverables: '1 Reel for ads' }];
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: invites }), { mailer });
  assert.equal(r.sent, 1);
  assert.equal(sent.length, 1);
});

test('an email that fails the tone check is not sent', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  const st = await loadState();
  st.playbook = { variants: [{ id: 'bad', text: 'Thank you. We will always offer {fee}.', source: 'gemini', active: true }], stats: {}, events: [], history: [], resolved_since_improve: 0 };
  await saveState(st);
  await handleReply({ invite_id: 'INV-001', body: 'Could you do 13000?' }, { mailer, classifier: async (t) => ({ ...ruleClassify(t), uncertain: false }) });
  assert.equal(sent.length, 1, 'only the original offer');
  assert.match((await loadState()).invites['INV-001'].send_error, /blocked counter/);
});

test('dashboard includes the signals analysis', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'Yes, thank you' }, { mailer, classifier: async (t) => ({ ...ruleClassify(t), uncertain: false }) });
  const d = await getDashboard();
  assert.equal(d.signals.replies, 1);
  assert.equal(d.signals.n, 1);
  assert.equal(d.signals.median_words, 3);
});
