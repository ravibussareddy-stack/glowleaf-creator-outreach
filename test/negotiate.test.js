import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../lib/negotiate.js';

const S = { standard_fee: 10000, max_fee: 14000, offered_fee: 10000, max_offer_used: false, clarify_count: 0 };
const C = (o) => ({ intent: 'unclear', amount: null, topic: null, optout: false, uncertain: false, ...o });

test('plain yes confirms at the standard fee', () => {
  const d = decide(S, C({ intent: 'accept' }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 10000);
});

test('yes to a specific fee within max confirms at that fee', () => {
  const d = decide(S, C({ intent: 'accept', amount: 12000 }));
  assert.equal(d.status, 'CONFIRMED');
  assert.equal(d.fee, 12000);
});

test('ask within max: we agree, but wait for an explicit yes', () => {
  const d = decide(S, C({ intent: 'counter', amount: 12000 }));
  assert.equal(d.status, 'NEGOTIATING');
  assert.equal(d.offered_fee, 12000);
  assert.equal(d.send, 'offer_counter');
  const d2 = decide({ ...S, offered_fee: 12000 }, C({ intent: 'accept' }));
  assert.equal(d2.status, 'CONFIRMED');
  assert.equal(d2.fee, 12000);
});

test('ask above max: come back once with the max, then polite no', () => {
  const d = decide(S, C({ intent: 'counter', amount: 20000 }));
  assert.equal(d.status, 'NEGOTIATING');
  assert.equal(d.offered_fee, 14000);
  assert.equal(d.send, 'offer_max');
  const d2 = decide({ ...S, offered_fee: 14000, max_offer_used: true }, C({ intent: 'counter', amount: 16000 }));
  assert.equal(d2.status, 'DECLINED');
  assert.equal(d2.send, 'polite_no');
});

test('"yes at 20000" above max is never confirmed', () => {
  const d = decide(S, C({ intent: 'accept', amount: 20000 }));
  assert.notEqual(d.status, 'CONFIRMED');
  assert.ok(d.offered_fee <= 14000);
});

test('offered fee never exceeds max even if state is corrupted', () => {
  const d = decide({ ...S, offered_fee: 99999 }, C({ intent: 'accept' }));
  assert.equal(d.fee, 14000);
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
  assert.equal(d.clarify_count, 1);
  const d2 = decide({ ...S, clarify_count: 1 }, C({ intent: 'unclear' }));
  assert.equal(d2.status, 'DECLINED');
});

test('uncertain classification (disagreement) is treated as unclear', () => {
  const d = decide(S, C({ intent: 'accept', uncertain: true }));
  assert.equal(d.status, 'CLARIFYING');
});

test('opt-out declines and sends nothing', () => {
  const d = decide(S, C({ intent: 'decline', optout: true }));
  assert.equal(d.status, 'DECLINED');
  assert.equal(d.send, null);
  assert.equal(d.optout, true);
});

test('decline is declined politely', () => {
  const d = decide(S, C({ intent: 'decline' }));
  assert.equal(d.status, 'DECLINED');
  assert.equal(d.send, 'thanks_decline');
});
