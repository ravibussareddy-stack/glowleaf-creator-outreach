import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_VARIANTS, checkPhrase, emptyPlaybook, chooseVariant, recordSent, recordOutcome, analyse, improvePlaybook, retireWeak,
} from '../lib/playbook.js';
import { geminiMarket, refreshMarket, marketRangeFor, evidenceFor } from '../lib/market.js';
import { computeKpis } from '../lib/kpis.js';
import { startCampaign, handleReply, tick, getDashboard } from '../lib/engine.js';
import { loadState } from '../lib/store.js';
import { ruleClassify } from '../lib/classify.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES, recorder } from './helpers.js';

const rules = async (text) => ({ ...ruleClassify(text), uncertain: false });
const reply = (invite_id, body, mailer) => handleReply({ invite_id, body }, { mailer, classifier: rules });
const PROMISE = /\b(will be in touch|get back to you|shortly|next steps|look forward|future|guarantee|love)\b/i;

beforeEach(freshDataDir);

// ---------- wording guard ----------
test('built-in counter phrases pass the wording guard', () => {
  for (const v of BUILTIN_VARIANTS) assert.deepEqual(checkPhrase(v.text), { ok: true, problems: [] }, v.id);
});

test('wording guard rejects promises, invented numbers, hype and missing fee', () => {
  const bad = [
    'Thank you. We will work with you again in future campaigns at {fee}.',
    'Thank you for your reply. We can offer {fee}, which is 20% above market.',
    'Thank you! Amazing content, we offer {fee}.',
    'Thank you for your reply. We are able to offer a revised fee.',
    'We are able to offer {fee} for {deliverables}.',
    'Thank you for your reply. We can offer {fee} if you agree to exclusive rights.',
  ];
  for (const p of bad) assert.equal(checkPhrase(p).ok, false, p);
});

// ---------- learning ----------
test('Thompson sampling favours the wording that gets accepted', () => {
  const pb = emptyPlaybook();
  for (let i = 0; i < 20; i++) {
    recordSent(pb, { variant: 'scope' });
    recordOutcome(pb, { variant: 'scope', round: 1 }, 'accepted');
    recordSent(pb, { variant: 'direct' });
    recordOutcome(pb, { variant: 'direct', round: 1 }, 'countered');
  }
  const picks = {};
  for (let i = 0; i < 400; i++) {
    const id = chooseVariant(pb).id;
    picks[id] = (picks[id] || 0) + 1;
  }
  // Untried wordings still get explored now and then; the proven loser almost never.
  assert.ok((picks.scope || 0) > 250, JSON.stringify(picks));
  assert.ok((picks.direct || 0) < 10, JSON.stringify(picks));
  const a = analyse(pb);
  assert.equal(a.variants[0].id, 'scope');
  assert.equal(a.variants[0].rate, 1);
  assert.match(a.insights[0], /scope/);
});

test('factor analysis groups outcomes by round, gap, benchmark and evidence', () => {
  const pb = emptyPlaybook();
  const ev = (round, gap, vs, evidence, outcome) => recordOutcome(pb, { variant: 'direct', round, gap, vs_benchmark: vs, evidence, niche: 'skincare' }, outcome);
  ev(1, 0.3, 0.9, 'none', 'countered');
  ev(1, 0.3, 0.9, 'none', 'countered');
  ev(2, 0.08, 1.1, 'roster', 'accepted');
  ev(2, 0.05, 1.2, 'roster', 'accepted');
  ev(3, 0.05, 1.0, 'market', 'accepted');
  const f = analyse(pb).factors;
  assert.deepEqual(f.round.find((r) => r.value === 'round 2'), { value: 'round 2', n: 2, accepted: 2, rate: 1 });
  assert.equal(f.gap_to_ask.find((r) => r.value === '>25%').rate, 0);
  assert.equal(f.offer_vs_benchmark.find((r) => r.value === 'above benchmark').rate, 1);
  assert.equal(f.evidence_quoted.find((r) => r.value === 'roster').accepted, 2);
});

test('improvement step: weak wording retired, only safe Gemini phrases added', async () => {
  const pb = emptyPlaybook();
  for (let i = 0; i < 10; i++) {
    recordOutcome(pb, { variant: 'research' }, 'accepted');
    recordOutcome(pb, { variant: 'direct' }, 'lost');
  }
  const generator = async () => ({
    phrases: [
      'Thank you for your reply. Having reviewed comparable fees for {deliverables}, we are able to offer {fee}.',
      'Thank you! We promise future work at {fee}.',
      'Thank you for your reply. We can offer {fee}, about 10% above the average.',
    ],
    reasoning: 'research wording works best',
  });
  const r = await improvePlaybook(pb, { generator });
  assert.equal(r.ran, true);
  assert.deepEqual(r.retired, ['direct']);
  assert.equal(r.added.length, 1);
  assert.equal(r.rejected, 2);
  const added = pb.variants.find((v) => v.id === r.added[0]);
  assert.equal(added.source, 'gemini');
  assert.equal(pb.variants.find((v) => v.id === 'direct').active, false);
  // Not enough new outcomes since: waits.
  assert.equal((await improvePlaybook(pb, { generator })).ran, false);
});

test('never retires below two active phrases', () => {
  const pb = emptyPlaybook();
  pb.variants = pb.variants.slice(0, 2);
  for (let i = 0; i < 10; i++) {
    recordOutcome(pb, { variant: pb.variants[0].id }, 'accepted');
    recordOutcome(pb, { variant: pb.variants[1].id }, 'lost');
  }
  assert.deepEqual(retireWeak(pb), []);
});

// ---------- market research ----------
const fakeGemini = (payload, chunks = [{ web: { uri: 'https://example.org/rates', title: 'Rate card 2026' } }]) => async () => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts: [{ text: 'Here: ' + JSON.stringify(payload) }] }, groundingMetadata: { groundingChunks: chunks } }] }),
});

test('grounded market research parses ranges and keeps web sources', async () => {
  const r = await geminiMarket('skincare', {
    apiKey: 'k',
    fetchImpl: fakeGemini({ per_reel: { low: 6000, high: 12000 }, per_story: { low: 1500, high: 3000 }, per_post: { low: 4000, high: 8000 }, notes: 'ok' }),
  });
  assert.deepEqual(r.per_reel, { low: 6000, high: 12000 });
  assert.equal(r.sources[0].uri, 'https://example.org/rates');
});

test('market research without sources or with nonsense numbers is rejected', async () => {
  await assert.rejects(geminiMarket('skincare', { apiKey: 'k', fetchImpl: fakeGemini({ per_reel: { low: 6000, high: 12000 } }, []) }), /sources/);
  await assert.rejects(geminiMarket('skincare', { apiKey: 'k', fetchImpl: fakeGemini({ per_reel: { low: 9000, high: 10 } }) }), /usable/);
});

test('evidence sentence only quotes a figure our offer meets', () => {
  const s = { niche: 'Skincare', research: { benchmark_fee: 9000, peers: 4, deliverables: { reel: 1, story: 2 } } };
  const market = { skincare: { fetched_at: new Date().toISOString(), per_reel: { low: 6000, high: 10000 }, per_story: { low: 1000, high: 2000 }, sources: [{}] } };
  assert.deepEqual(marketRangeFor(s, market), { low: 8000, high: 14000, sources: 1, fetched_at: market.skincare.fetched_at });
  assert.equal(evidenceFor(s, 11000, market).kind, 'market'); // midpoint 11000
  assert.match(evidenceFor(s, 11000, market).text, /₹11,000/);
  assert.equal(evidenceFor(s, 10000, market).kind, 'roster'); // below market midpoint, above roster benchmark
  assert.equal(evidenceFor(s, 8500, market).kind, 'none');
  // From the live test: a one-creator roster's "average" is the creator's own fee, so it is not quoted.
  assert.equal(evidenceFor({ ...s, research: { ...s.research, peers: 1 } }, 10000, {}).kind, 'none');
});

test('refreshMarket caches per niche and backs off after a failure', async () => {
  const st = { invites: { a: { niche: 'Skincare' }, b: { niche: 'Beauty' } } };
  let calls = 0;
  const researcher = async (n) => {
    calls++;
    if (n === 'beauty') throw new Error('quota');
    return { per_reel: { low: 1000, high: 2000 }, sources: [{ uri: 'x' }] };
  };
  const r = await refreshMarket(st, { researcher });
  assert.deepEqual(r.researched, ['skincare']);
  assert.match(st.market.beauty.error, /quota/);
  await refreshMarket(st, { researcher });
  assert.equal(calls, 2, 'fresh niche and recently failed niche are not searched again');
});

// ---------- engine integration ----------
test('counter emails use playbook wording + research evidence, and outcomes feed the loop', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }), { mailer });
  const researcher = async () => ({ per_reel: { low: 7000, high: 9000 }, per_story: { low: 1000, high: 1500 }, per_post: null, sources: [{ uri: 'https://example.org', title: 'x' }] });
  await tick({ mailer, researcher });
  assert.ok((await loadState()).market.skincare.fetched_at);

  await reply('INV-001', 'Could you do 13000?', mailer);
  const counter = sent.filter((m) => m.to === 'riya@example.com').at(-1);
  assert.equal(counter.subject, '[INV-001] Collaboration invitation: Glow Serum Launch');
  assert.match(counter.text, /₹11,000/);
  assert.match(counter.text, /For reference, published rates for skincare creators/);
  assert.doesNotMatch(counter.text, PROMISE);
  let st = await loadState();
  assert.equal(st.invites['INV-001'].pending_counter.round, 1);
  assert.equal(st.invites['INV-001'].last_counter.evidence, 'market');

  await reply('INV-001', 'Yes, works for me', mailer);
  st = await loadState();
  assert.equal(st.invites['INV-001'].status, 'CONFIRMED');
  assert.equal(st.playbook.events.length, 1);
  assert.equal(st.playbook.events[0].outcome, 'accepted');
  assert.equal(st.playbook.events[0].evidence, 'market');

  const dash = await getDashboard();
  assert.equal(dash.playbook.accepted, 1);
  assert.equal(dash.kpis.status.CONFIRMED, 1);
  assert.equal(dash.kpis.committed_spend, 11000);
  assert.equal(dash.market[0].niche, 'skincare');
  assert.ok(dash.batches[0].invitations[0].market_range);
});

test('tick with improve=1 runs a learning step using the generator', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  const generator = async () => ({ phrases: ['Thank you for your message. Considering the scope of {deliverables}, we are able to offer {fee}.'], reasoning: 'r' });
  const r = await tick({ mailer, generator, researcher: async () => null, improve: true });
  assert.equal(r.learning.ran, true);
  assert.equal(r.learning.added.length, 1);
  assert.equal((await loadState()).playbook.variants.length, 5);
});

// ---------- KPIs ----------
test('KPIs: rates, spend, savings vs max and premium over standard', () => {
  const t0 = '2026-12-01T10:00:00Z';
  const k = computeKpis([
    { status: 'CONFIRMED', confirmed_fee: 12000, standard_fee: 10000, max_fee: 14000, counter_rounds: 1, research: { benchmark_fee: 10000 }, last_sent_at: t0, last_reply_at: t0, offer_sent_at: t0, settled_at: '2026-12-01T10:30:00Z' },
    { status: 'DECLINED', standard_fee: 8000, max_fee: 9000, last_sent_at: t0, last_reply_at: t0, offer_sent_at: t0, settled_at: '2026-12-01T11:30:00Z' },
    { status: 'NO_RESPONSE', standard_fee: 9000, max_fee: 9000, last_sent_at: t0, reminded: true },
    { status: 'NEGOTIATING', standard_fee: 9000, max_fee: 9000, last_sent_at: t0, last_reply_at: t0 },
  ]);
  assert.equal(k.invitations, 4);
  assert.equal(k.settled, 3);
  assert.equal(k.still_chasing, 1);
  assert.equal(k.confirmation_rate, 0.333);
  assert.equal(k.response_rate, 0.75);
  assert.equal(k.committed_spend, 12000);
  assert.equal(k.savings_vs_max, 2000);
  assert.equal(k.budget_used, 0.857);
  assert.equal(k.premium_over_standard, 0.2);
  assert.equal(k.fee_vs_benchmark, 1.2);
  assert.equal(k.median_minutes_to_settle, 60);
  assert.equal(k.reminders_sent, 1);
});

test('KPIs: wins/losses, budget used, per-email funnel and disagreement', () => {
  const t0 = '2026-12-01T10:00:00Z';
  const k = computeKpis([
    { status: 'CONFIRMED', confirmed_fee: 10000, standard_fee: 10000, max_fee: 14000, counter_rounds: 0, offer_sent_at: t0, disagreements: [0] },
    { status: 'CONFIRMED', confirmed_fee: 12000, standard_fee: 10000, max_fee: 14000, counter_rounds: 1, offer_sent_at: t0, disagreements: [0, 0.5] },
    { status: 'CONFIRMED', confirmed_fee: 13000, standard_fee: 10000, max_fee: 14000, counter_rounds: 3, offer_sent_at: t0 },
    { status: 'DECLINED', standard_fee: 8000, max_fee: 9000, offer_sent_at: t0, disagreements: [1] },
    { status: 'NO_RESPONSE', standard_fee: 9000, max_fee: 9000, offer_sent_at: t0 },
    { status: 'ESCALATED', standard_fee: 9000, max_fee: 10000, offer_sent_at: t0 },
    { status: 'NEGOTIATING', standard_fee: 9000, max_fee: 10000, offer_sent_at: t0 },
  ]);
  assert.equal(k.wins, 3);
  assert.equal(k.losses, 2);
  assert.equal(k.win_rate, 0.6);
  assert.equal(k.total_budget, 80000);
  assert.equal(k.budget_utilised, 0.438);
  assert.deepEqual(k.funnel.converted.map((c) => c.n), [1, 1, 0, 1]);
  assert.equal(k.funnel.reached, 7);
  assert.equal(k.funnel.rejected, 2);
  assert.equal(k.funnel.escalated, 1);
  assert.equal(k.funnel.in_progress, 1);
  assert.deepEqual(k.disagreement, { replies: 4, average: 0.375, uncertain_share: 0.5 });
});

test('API cost estimate from tracked Gemini usage', async () => {
  const { trackGemini, flushUsage, usageCost } = await import('../lib/usage.js');
  const st = {};
  trackGemini('classify', { promptTokenCount: 1_000_000, candidatesTokenCount: 100_000 });
  trackGemini('market_research', { promptTokenCount: 0, candidatesTokenCount: 0 }, { grounded: true });
  flushUsage(st);
  const c = usageCost(st.usage, { GEMINI_PRICE_INPUT_PER_M: '0.3', GEMINI_PRICE_OUTPUT_PER_M: '2.5', GEMINI_PRICE_GROUNDED_PER_K: '35', USD_INR: '85' });
  assert.equal(c.calls, 2);
  assert.equal(c.usd, 0.59); // 0.30 + 0.25 + 0.035
  assert.equal(c.inr, 50);
});
