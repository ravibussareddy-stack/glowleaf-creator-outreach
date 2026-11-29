// The negotiation rules from the brief, as one pure function.
// No AI decides money here: the AI only labels the reply; these rules decide what to do.

export const ACTIVE = new Set(['OFFERED', 'NEGOTIATING', 'CLARIFYING']);
export const TERMINAL = new Set(['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED']);

/**
 * @param s invitation state: { standard_fee, max_fee, offered_fee, max_offer_used, clarify_count }
 * @param c classified reply: { intent: accept|counter|decline|question|unclear, amount, topic, optout, uncertain }
 * @returns decision: { status, offered_fee, max_offer_used, clarify_count, fee, send, escalate, optout, note }
 */
export function decide(s, c) {
  const max = s.max_fee;
  // Hard guard: whatever happened before, we never offer above the approved maximum.
  const offered = Math.min(s.offered_fee ?? s.standard_fee, max);
  const base = {
    status: null,
    offered_fee: offered,
    max_offer_used: !!s.max_offer_used,
    clarify_count: s.clarify_count ?? 0,
    fee: null,
    send: null,
    escalate: false,
    optout: false,
    note: '',
  };

  // "A creator who asks not to be emailed again is not emailed again."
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
  // "Yes, at 20000" when 20000 is above the max is not something we can accept: treat as a counter.
  if (intent === 'accept' && amount !== null && amount > max) intent = 'counter';

  // Unclear (or flagged uncertain by the disagreement check): ask once, then treat as no.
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
    if (amount > max) {
      if (!base.max_offer_used) {
        return {
          ...base,
          status: 'NEGOTIATING',
          offered_fee: max,
          max_offer_used: true,
          send: 'offer_max',
          note: `creator asked ${amount}, above the approved max; came back once with ${max}`,
        };
      }
      return { ...base, status: 'DECLINED', send: 'polite_no', note: `creator still asked ${amount}, above the approved max; polite no` };
    }
    if (amount > offered) {
      return { ...base, status: 'NEGOTIATING', offered_fee: amount, send: 'offer_counter', note: `creator asked ${amount}; within max, waiting for an explicit yes` };
    }
    return { ...base, status: 'NEGOTIATING', send: 'restate', note: `creator mentioned ${amount}; restated current offer of ${offered}` };
  }

  // Unknown label: be safe and treat as unclear.
  if (base.clarify_count < 1) {
    return { ...base, status: 'CLARIFYING', clarify_count: base.clarify_count + 1, send: 'clarify', note: `unrecognised intent "${intent}"` };
  }
  return { ...base, status: 'DECLINED', send: 'closed', note: `unrecognised intent "${intent}" after clarification` };
}
