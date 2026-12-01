import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleClassify, parseAmount, normaliseReply } from '../lib/classify.js';
import { decide } from '../lib/negotiate.js';
import { MESSY } from './fixtures/messy-replies.js';

// The keyword reader is the backup when Gemini is unavailable, and the second opinion
// for the disagreement score. It must read messy, real-world replies correctly.
test('keyword reader handles typos, slang, Hinglish, Indian amounts and vague replies', () => {
  const wrong = [];
  for (const [text, intent, amount, flag] of MESSY) {
    const r = ruleClassify(text);
    // "yes at 15000" is a fee request; the negotiation treats accept-with-a-higher-fee as a counter.
    const gotIntent = r.optout ? 'decline' : r.intent === 'accept' && r.amount ? 'counter' : r.intent;
    const ok = gotIntent === intent && (amount === null ? true : r.amount === amount)
      && (!flag || (flag === 'optout' ? r.optout : r.topic === flag));
    if (!ok) wrong.push(`${JSON.stringify(text)} -> ${gotIntent} ${r.amount ?? ''} ${r.topic ?? ''}${r.optout ? ' optout' : ''} (expected ${intent} ${amount ?? ''} ${flag ?? ''})`);
  }
  assert.deepEqual(wrong, [], `\n${wrong.join('\n')}`);
});

test('amounts in Indian formats', () => {
  for (const [t, v] of [['12k', 12000], ['12.5K', 12500], ['1.2L', 120000], ['1 lakh', 100000], ['₹12,000/-', 12000], ['Rs.12000', 12000],
    ['INR 15000', 15000], ['twelve thousand', 12000], ['twenty five thousand', 25000], ['1,20,000', 120000], ['2 reels and 3 stories', null], ['post by 2026', null]]) {
    assert.equal(parseAmount(t), v, t);
  }
});

test('typos of key words are recognised', () => {
  for (const [t, intent] of [['acepted', 'accept'], ['confrimed', 'accept'], ['not intrestd', 'decline'], ['i will declne', 'decline'], ['is it exclsuive?', 'question']]) {
    assert.equal(ruleClassify(t).intent, intent, t);
  }
});

test('stretched letters and emoji are normalised', () => {
  assert.equal(normaliseReply('Yesssss 👍'), 'yes ok');
  assert.equal(normaliseReply('okkkk'), 'ok');
});

test('a vague or misspelled reply never commits money', () => {
  const S = { standard_fee: 10000, max_fee: 14000, offered_fee: 10000, counter_rounds: 0, clarify_count: 0, research: { benchmark_fee: 9000 } };
  for (const t of ['hmm', 'maybe', 'will check n revert', 'not sure tbh', 'ok let me check and get back to you', 'can u do better?']) {
    const d = decide(S, { ...ruleClassify(t), uncertain: false });
    assert.equal(d.status, 'CLARIFYING', t);
    assert.equal(d.fee, null, t);
  }
});
