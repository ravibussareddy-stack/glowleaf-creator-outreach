import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, counterLadder } from '../lib/negotiate.js';

// Benchmark 9000 is below the standard fee, so the ladder starts from the standard fee.
const S = {
  standard_fee: 10000, max_fee: 14000, offered_fee: 10000,
  counter_rounds: 0, creator_ask: null, final_agreed: false, clarify_count: 0,
  research: { benchmark_fee: 9000 },
};
const C = (o) => ({ intent: 'unclear', amount: null, topic: null, optout: false, uncertain: false, ...o });
const KEYS = ['asks', 'offered_fee', 'counter_rounds', 'creator_ask', 'final_agreed', 'clarify_count', 'status'];
function step(s, c) {
  const d = decide(s, c);
  const next = { ...s };
  for (const k of KEYS) next[k] = d[k];
  return [next, d];
}

test('plain yes confirms at the standard fee', () => {
  const d = decide(S, C({ intent: 'accept' }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 10000);
});

test('ladder: research floor to cap in three steps', () => {
  assert.deepEqual(counterLadder({ standard: 10000, benchmark: 9000, ask: 12000, max: 14000 }), [10500, 11000, 11500]);
  // research says market is above the creator's minimum -> first counter starts at the benchmark
  assert.deepEqual(counterLadder({ standard: 10000, benchmark: 12000, ask: 14000, max: 14000 }), [12000, 13000, 13500]);
  // ask above max -> third counter is the max
  assert.deepEqual(counterLadder({ standard: 10000, benchmark: 9000, ask: 20000, max: 14000 }), [11000, 12000, 14000]);
  // Found in the live mock test: benchmark ABOVE the max must not flatten the ladder to the max.
  assert.deepEqual(counterLadder({ standard: 9000, benchmark: 11667, ask: 20000, max: 11000 }), [10000, 10500, 11000]);
  // ...nor hand the creator their own ask in round 1.
  const l = counterLadder({ standard: 10000, benchmark: 12615, ask: 11500, max: 12500 });
  assert.ok(l[0] < 11500 && l[0] > 10000, String(l));
  assert.ok(l[0] < l[1] && l[1] <= l[2], String(l));
});

test('ask within max, changing each time: 3 counters, then agree to the ask, then confirm on yes', () => {
  let s = S, d;
  const offers = [];
  for (const ask of [13500, 13000, 12800]) {
    [s, d] = step(s, C({ intent: 'counter', amount: ask }));
    assert.equal(d.status, 'NEGOTIATING');
    assert.equal(d.send, 'counter');
    offers.push(d.offered_fee);
  }
  assert.deepEqual(offers, [11000, 11500, 12000]);
  [s, d] = step(s, C({ intent: 'counter', amount: 12600 }));
  assert.equal(d.send, 'agree_ask');
  assert.equal(d.offered_fee, 12600);
  assert.equal(d.status, 'NEGOTIATING', 'still needs an explicit yes');
  [s, d] = step(s, C({ intent: 'accept' }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 12600);
});

test('same fee named twice within the max: confirm it, no more counters', () => {
  let s = S, d;
  [s, d] = step(s, C({ intent: 'counter', amount: 12000 }));
  assert.equal(d.send, 'counter');
  assert.equal(d.offered_fee, 10500);
  [s, d] = step(s, C({ intent: 'counter', amount: 12000 }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 12000);
  assert.equal(d.send, 'confirm');
  assert.equal(d.counter_rounds, 1, 'stopped stretching after one counter');
});

test('same fee twice is also confirmed when it is not consecutive', () => {
  let s = S, d;
  [s, d] = step({ ...S, asks: [] }, C({ intent: 'counter', amount: 13000 }));
  s.asks = d.asks;
  [s, d] = step(s, C({ intent: 'counter', amount: 12500 }));
  s.asks = d.asks;
  [s, d] = step(s, C({ intent: 'counter', amount: 13000 }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 13000);
});

test('same fee twice ABOVE the max is not confirmed', () => {
  let s = S, d;
  [s, d] = step(s, C({ intent: 'counter', amount: 20000 }));
  s.asks = d.asks;
  [s, d] = step(s, C({ intent: 'counter', amount: 20000 }));
  assert.equal(d.status, 'NEGOTIATING');
  assert.ok(d.offered_fee <= 14000);
});

test('"yes, for 12000" when we offered 10000 is an ask, not a confirmation', () => {
  const d = decide(S, C({ intent: 'accept', amount: 12000 }));
  assert.equal(d.status, 'NEGOTIATING');
  assert.equal(d.counter_rounds, 1);
});

test('yes to a counter confirms at that counter', () => {
  let [s] = step(S, C({ intent: 'counter', amount: 12000 }));
  const d = decide(s, C({ intent: 'accept' }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 10500);
});

test('ask above max: 3 counters (last = max), then polite no', () => {
  let s = S, d;
  const sends = [];
  for (let i = 0; i < 3; i++) {
    [s, d] = step(s, C({ intent: 'counter', amount: 20000 }));
    sends.push([d.send, d.offered_fee]);
  }
  assert.deepEqual(sends, [['counter', 11000], ['counter', 12000], ['counter_final', 14000]]);
  [s, d] = step(s, C({ intent: 'counter', amount: 18000 }));
  assert.equal(d.status, 'DECLINED');
  assert.equal(d.send, 'polite_no');
});

test('after agreeing to the ask, asking for more ends it', () => {
  const s = { ...S, counter_rounds: 3, offered_fee: 12000, creator_ask: 12000, final_agreed: true };
  const d = decide(s, C({ intent: 'counter', amount: 13000 }));
  assert.equal(d.status, 'DECLINED');
});

test('creator lowers ask to at or below our offer -> restate, no round used', () => {
  const s = { ...S, offered_fee: 11000, counter_rounds: 1 };
  const d = decide(s, C({ intent: 'counter', amount: 11000 }));
  assert.equal(d.send, 'restate');
  assert.equal(d.counter_rounds, 1);
});

test('offered fee never exceeds max, even with corrupted state', () => {
  const d = decide({ ...S, offered_fee: 99999 }, C({ intent: 'accept' }));
  assert.equal(d.fee, 14000);
  for (const ask of [15000, 50000, 1e9]) {
    let s = S, x;
    for (let i = 0; i < 5; i++) {
      [s, x] = step(s, C({ intent: 'counter', amount: ask }));
      assert.ok(x.offered_fee <= 14000);
    }
  }
});

test('exclusivity / ad reuse escalates without agreeing or refusing', () => {
  for (const topic of ['exclusivity', 'ad_reuse']) {
    const d = decide(S, C({ intent: 'accept', topic }));
    assert.equal(d.status, 'ESCALATED');
    assert.equal(d.escalate, true);
    assert.equal(d.fee, null);
  }
});

test('unclear: ask once, then treat as no', () => {
  const d = decide(S, C({ intent: 'unclear' }));
  assert.equal(d.status, 'CLARIFYING');
  const d2 = decide({ ...S, clarify_count: 1 }, C({ intent: 'unclear' }));
  assert.equal(d2.status, 'DECLINED');
});

test('uncertain classification (disagreement) is treated as unclear', () => {
  assert.equal(decide(S, C({ intent: 'accept', uncertain: true })).status, 'CLARIFYING');
});

test('opt-out declines and sends nothing', () => {
  const d = decide(S, C({ intent: 'decline', optout: true }));
  assert.equal(d.status, 'DECLINED');
  assert.equal(d.send, null);
});

test('decline is declined politely', () => {
  const d = decide(S, C({ intent: 'decline' }));
  assert.equal(d.status, 'DECLINED');
  assert.equal(d.send, 'thanks_decline');
});

test('a lower second ask still moves our counter up (live INV-L03: 25000 then 17000)', () => {
  let s = { standard_fee: 14000, max_fee: 20000, offered_fee: 14000, counter_rounds: 0, asks: [] };
  const first = decide(s, { intent: 'counter', amount: 25000 });
  assert.equal(first.offered_fee, 15500);
  s = { ...s, ...first };
  const second = decide(s, { intent: 'counter', amount: 17000 });
  assert.ok(second.offered_fee > 15500 && second.offered_fee <= 17000, `got ${second.offered_fee}`);
});
