// Master budget: a ceiling on the total agreed creator fees.
//
// Set on the dashboard (or POST /api/settings). When agreeing another deal would take
// the committed total past it, the system stops:
//   - no new offers go out (an upload is refused, nothing sent),
//   - no counter-offer, agreement or confirmation is sent; the invitation is escalated
//     to the manager and the creator gets a neutral holding reply,
//   - reminders pause (the invitation still moves to NO_RESPONSE on schedule).
// Real and test uploads are budgeted separately (test spend never eats the real budget).
// Demo data is ignored.
const COMMIT_KINDS = new Set(['confirm', 'agree_ask', 'counter', 'counter_final']);

export const masterBudget = (st) => {
  const v = Number(st.settings?.master_budget);
  return Number.isFinite(v) && v > 0 ? v : null;
};

export const poolOf = (st, s) => (st.batches[s.batch]?.test ? 'test' : 'real');

/** Agreed fees already committed in a pool ('real' or 'test'). */
export function committed(st, pool) {
  let sum = 0;
  for (const s of Object.values(st.invites)) {
    if (s.demo || s.status !== 'CONFIRMED') continue;
    if (poolOf(st, s) === pool) sum += Number(s.confirmed_fee) || 0;
  }
  return sum;
}

export function budgetStatus(st) {
  const budget = masterBudget(st);
  const make = (pool) => {
    const c = committed(st, pool);
    return { committed: c, remaining: budget == null ? null : Math.max(0, budget - c), used: budget ? Math.round((c / budget) * 1000) / 1000 : null, reached: budget != null && c >= budget };
  };
  return { master_budget: budget, real: make('real'), test: make('test') };
}

/** True when nothing more can be committed in this invitation's pool. */
export function poolReached(st, s) {
  const b = masterBudget(st);
  return b != null && !s.demo && committed(st, poolOf(st, s)) >= b;
}

/**
 * Check a negotiation decision against the master budget. If sending it would commit
 * (or offer) more than what is left, hold instead: escalate to the manager, neutral reply.
 */
export function applyMasterBudget(st, s, d) {
  const budget = masterBudget(st);
  if (budget == null || s.demo || !COMMIT_KINDS.has(d.send)) return d;
  const fee = d.send === 'confirm' ? d.fee : d.offered_fee;
  const already = committed(st, poolOf(st, s));
  if (already + fee <= budget) return d;
  const fmt = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
  return {
    ...d,
    status: 'ESCALATED',
    fee: null,
    offered_fee: s.offered_fee ?? d.offered_fee,
    counter_rounds: s.counter_rounds ?? 0,
    final_agreed: !!s.final_agreed,
    send: 'budget_hold',
    escalate: true,
    budget_hold: true,
    note: `master budget: ${fmt(already)} of ${fmt(budget)} already agreed; ${d.send === 'confirm' ? 'confirming' : 'offering'} ${fmt(fee)} would exceed it (decision held: ${d.note})`,
  };
}
