// The negotiation rules, as one pure function.
// No AI decides money here: the AI only labels the reply; these rules decide what to do.
//
// Fee rules:
//   - Open at the creator's standard fee.
//   - When a creator asks for more, make up to 3 counter-offers, stepping from the
//     research benchmark toward their ask (never above the approved max).
//     If the ask is above the max, the 3rd counter is the max itself.
//   - A "yes" to any offer confirms at that offer.
//   - If the creator names the same fee a second time and it is within the max,
//     confirm at that fee straight away instead of stretching the negotiation.
//   - After 3 counters with no yes: ask within max -> agree to the ask (creator still
//     has to reply yes to that fee); ask above max -> polite no.

export const ACTIVE = new Set(['OFFERED', 'NEGOTIATING', 'CLARIFYING']);
export const TERMINAL = new Set(['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED']);
export const MAX_COUNTER_ROUNDS = 3;
const STEP = 500; // round counter-offers to the nearest ₹500 (₹100 when the gap is small)

const roundTo = (n, step = STEP) => Math.round(n / step) * step;

/**
 * Three counter-offers between the research-based floor and the cap.
 * cap = min(ask, max). Research can lift the starting point above the standard fee,
 * but never past halfway to the cap, so there is always room to step up and the
 * max only appears in round 3 (for an over-max ask).
 */
export function counterLadder({ standard, benchmark, ask, max }) {
  const cap = Math.min(ask, max);
  const span = Math.max(0, cap - standard);
  const lift = Math.min(Math.max((benchmark ?? standard) - standard, 0), span * 0.5);
  const floor = standard + lift;
  // If research says the creator is already at/above market, start with a small step.
  const points = lift > 0 ? [0, 0.5, 0.75] : [0.25, 0.5, 0.75];
  const step = span >= 2000 ? STEP : 100; // ₹500 steps would collapse a small gap
  const ladder = points.map((p) => roundTo(floor + (cap - floor) * p, step));
  if (ask > max) ladder[2] = max; // last counter for an over-max ask is our maximum
  // Never above the cap; never below standard; each step at least as high as the last.
  const out = ladder.map((x) => Math.min(cap, Math.max(standard, x)));
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1]);
  return out;
}

/**
 * @param s invitation state: { standard_fee, max_fee, offered_fee, counter_rounds, creator_ask,
 *          final_agreed, clarify_count, research: { benchmark_fee } }
 * @param c classified reply: { intent: accept|counter|decline|question|unclear, amount, topic, optout, uncertain }
 */
export function decide(s, c) {
  const max = s.max_fee;
  // Hard guard: whatever happened before, we never offer above the approved maximum.
  const offered = Math.min(s.offered_fee ?? s.standard_fee, max);
  const rounds = s.counter_rounds ?? 0;
  const base = {
    status: null,
    offered_fee: offered,
    counter_rounds: rounds,
    creator_ask: s.creator_ask ?? null,
    final_agreed: !!s.final_agreed,
    clarify_count: s.clarify_count ?? 0,
    asks: [...(s.asks ?? (s.creator_ask != null ? [s.creator_ask] : []))],
    fee: null,
    send: null,
    escalate: false,
    optout: false,
    note: '',
  };

  if (c.optout) return { ...base, status: 'DECLINED', optout: true, note: 'creator asked not to be emailed again' };

  // Exclusivity / ad reuse / anything outside the brief: neither agree nor refuse; manager decides.
  if (c.topic || c.intent === 'question') {
    return {
      ...base,
      status: 'ESCALATED',
      escalate: true,
      send: 'holding',
      note: `creator raised ${c.topic ? c.topic.replace('_', ' ') : 'a request'} that the brief does not cover`,
    };
  }

  let intent = c.intent;
  const amount = Number.isFinite(c.amount) && c.amount > 0 ? c.amount : null;
  // "Yes, for 12000" when we offered less is an ask, not a yes to our offer.
  if (intent === 'accept' && amount !== null && amount > offered) intent = 'counter';

  if (c.uncertain || intent === 'unclear' || (intent === 'counter' && amount === null)) {
    if (base.clarify_count < 1) {
      return { ...base, status: 'CLARIFYING', clarify_count: base.clarify_count + 1, send: 'clarify', note: 'reply unclear; asked once for clarification' };
    }
    return { ...base, status: 'DECLINED', send: 'closed', note: 'reply still unclear after one clarification; treated as no' };
  }

  if (intent === 'decline') return { ...base, status: 'DECLINED', send: 'thanks_decline', note: 'creator declined' };

  // A deal exists only when the creator clearly says yes to a specific fee.
  if (intent === 'accept') {
    const fee = amount ?? offered;
    return { ...base, status: 'CONFIRMED', fee, send: 'confirm', note: `creator said yes to ${fee}` };
  }

  if (intent === 'counter') {
    const ask = amount;
    const asks = [...base.asks, ask];
    // Same number twice, within budget: take it. No more counters.
    if (base.asks.includes(ask) && ask <= max) {
      return { ...base, asks, status: 'CONFIRMED', creator_ask: ask, fee: ask, send: 'confirm', note: `creator asked ${ask} twice (within max ${max}); confirmed at ${ask}` };
    }
    base.asks = asks;
    if (ask <= offered) {
      return { ...base, status: 'NEGOTIATING', send: 'restate', note: `creator mentioned ${ask}, not above current offer ${offered}; restated offer` };
    }

    // We already agreed to their earlier ask; asking for even more now ends it.
    if (base.final_agreed) {
      return { ...base, status: 'DECLINED', creator_ask: ask, send: 'polite_no', note: `after we agreed to ${offered}, creator asked ${ask}; polite no` };
    }

    if (rounds < MAX_COUNTER_ROUNDS) {
      const ladder = counterLadder({ standard: s.standard_fee, benchmark: s.research?.benchmark_fee, ask, max });
      let fee = Math.min(max, Math.max(offered, ladder[rounds]));
      // A lower new ask shrinks the ladder, so its step can land at or below what we
      // already offered. A counter must always move: go halfway from our offer to the cap.
      const cap = Math.min(ask, max);
      if (fee <= offered && offered < cap) {
        const gap = cap - offered;
        const step = gap >= 2000 ? STEP : 100;
        fee = Math.min(cap, Math.max(offered + step, roundTo(offered + gap * 0.5, step)));
      }
      const isFinalMax = ask > max && fee === max;
      return {
        ...base,
        status: 'NEGOTIATING',
        offered_fee: fee,
        counter_rounds: rounds + 1,
        creator_ask: ask,
        send: isFinalMax ? 'counter_final' : 'counter',
        note: `counter ${rounds + 1}/${MAX_COUNTER_ROUNDS}: creator asked ${ask}, we offered ${fee}`,
      };
    }

    if (ask <= max) {
      return {
        ...base,
        status: 'NEGOTIATING',
        offered_fee: ask,
        creator_ask: ask,
        final_agreed: true,
        send: 'agree_ask',
        note: `after ${MAX_COUNTER_ROUNDS} counters creator still asks ${ask} (within max ${max}); agreed, awaiting yes`,
      };
    }
    return { ...base, status: 'DECLINED', creator_ask: ask, send: 'polite_no', note: `after ${MAX_COUNTER_ROUNDS} counters creator still asks ${ask}, above max ${max}; polite no` };
  }

  if (base.clarify_count < 1) {
    return { ...base, status: 'CLARIFYING', clarify_count: base.clarify_count + 1, send: 'clarify', note: `unrecognised intent "${intent}"` };
  }
  return { ...base, status: 'DECLINED', send: 'closed', note: `unrecognised intent "${intent}" after clarification` };
}
