import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleClassify, parseAmount, classifyReply, disagreementScore, geminiKeys } from '../lib/classify.js';

test('amount parsing', () => {
  assert.equal(parseAmount('can you do 12k?'), 12000);
  assert.equal(parseAmount('my rate is ₹15,000'), 15000);
  assert.equal(parseAmount('Rs. 9000 please'), 9000);
  assert.equal(parseAmount('happy to do 2 reels'), null);
});

test('rule classifier basics', () => {
  assert.equal(ruleClassify('Yes, happy to do it!').intent, 'accept');
  assert.equal(ruleClassify('I would need 15000 for this').intent, 'counter');
  assert.equal(ruleClassify('Not interested, thanks').intent, 'decline');
  assert.equal(ruleClassify('Yes but only if it is exclusive').topic, 'exclusivity');
  assert.equal(ruleClassify('Sure, can you also run it as ads?').topic, 'ad_reuse');
  assert.equal(ruleClassify('Please stop emailing me').optout, true);
  assert.equal(ruleClassify('hmm let me think').intent, 'unclear');
  // wants more but names no figure -> 'counter' without an amount; the negotiation asks for the figure
  assert.deepEqual([ruleClassify('Yes, but the fee is too low').intent, ruleClassify('Yes, but the fee is too low').amount], ['counter', null]);
});

const fakeGemini = (obj) => async () => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }),
});

test('Gemini and rules agree -> not uncertain', async () => {
  const c = await classifyReply('Yes, happy to!', { offered_fee: 10000 }, {
    apiKey: 'k', fetchImpl: fakeGemini({ intent: 'accept', amount: null, topic: null, optout: false, confidence: 0.95 }),
  });
  assert.equal(c.intent, 'accept');
  assert.equal(c.uncertain, false);
  assert.equal(c.disagreement, 0);
});

test('Gemini and rules disagree -> uncertain (ask to clarify)', async () => {
  const c = await classifyReply('Yes, happy to!', { offered_fee: 10000 }, {
    apiKey: 'k', fetchImpl: fakeGemini({ intent: 'decline', amount: null, topic: null, optout: false, confidence: 0.9 }),
  });
  assert.equal(c.uncertain, true);
  assert.ok(c.disagreement >= 0.5);
});

test('rules catch exclusivity even if Gemini misses it', async () => {
  const c = await classifyReply('Yes! Exclusive for 3 months though.', { offered_fee: 10000 }, {
    apiKey: 'k', fetchImpl: fakeGemini({ intent: 'accept', amount: null, topic: null, optout: false, confidence: 0.9 }),
  });
  assert.equal(c.topic, 'exclusivity');
});

test('Gemini failure falls back to rules', async () => {
  const c = await classifyReply('Yes, happy to!', { offered_fee: 10000 }, {
    apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.equal(c.source, 'rules');
  assert.equal(c.intent, 'accept');
  assert.match(c.gemini_error, /503/);
});

test('collects GEMINI_API_KEY and numbered keys in order', () => {
  assert.deepEqual(geminiKeys({ GEMINI_API_KEY2: 'b', GEMINI_API_KEY1: 'a', GEMINI_API_KEY10: 'c', OTHER: 'x' }), ['a', 'b', 'c']);
  assert.deepEqual(geminiKeys({ GEMINI_API_KEY: 'main', GEMINI_API_KEY1: ' ', GEMINI_API_KEY2: 'b' }), ['main', 'b']);
});

test('disagreement score components', () => {
  assert.equal(disagreementScore({ intent: 'accept', amount: null }, { intent: 'accept', amount: null, confidence: 0.9 }), 0);
  assert.equal(disagreementScore({ intent: 'counter', amount: 12000 }, { intent: 'counter', amount: 15000, confidence: 0.9 }), 0.5);
  assert.equal(disagreementScore({ intent: 'unclear', amount: null }, { intent: 'accept', amount: null, confidence: 0.4 }), 0.5);
});

test('disagreement compares meaning: "yes at 13500" equals "asks 13500" when we offered 10000', async () => {
  const { disagreementScore } = await import('../lib/classify.js');
  const rules = { intent: 'accept', amount: 13500 };
  const gem = { intent: 'counter', amount: 13500, confidence: 0.95 };
  assert.equal(disagreementScore(rules, gem, 10000), 0);
  assert.equal(disagreementScore({ intent: 'accept', amount: null }, { intent: 'decline', amount: null, confidence: 0.9 }, 10000), 0.5);
});
