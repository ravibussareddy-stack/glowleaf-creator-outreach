// Key numbers for the dashboard, computed from invitation state.
import { ACTIVE } from './negotiate.js';

const r1 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 1000) / 1000);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function computeKpis(invites) {
  const all = invites.filter(Boolean);
  const count = (st) => all.filter((s) => s.status === st).length;
  const confirmed = all.filter((s) => s.status === 'CONFIRMED');
  const settled = all.filter((s) => !ACTIVE.has(s.status));
  const reached = all.filter((s) => s.last_sent_at);
  const replied = all.filter((s) => s.last_reply_at);
  const spend = confirmed.reduce((a, s) => a + (s.confirmed_fee || 0), 0);
  const maxForConfirmed = confirmed.reduce((a, s) => a + (s.max_fee || 0), 0);
  const standardForConfirmed = confirmed.reduce((a, s) => a + (s.standard_fee || 0), 0);
  const benchConfirmed = confirmed.filter((s) => s.research?.benchmark_fee);
  const settleMins = settled
    .filter((s) => s.settled_at && s.offer_sent_at)
    .map((s) => (Date.parse(s.settled_at) - Date.parse(s.offer_sent_at)) / 60_000);

  return {
    invitations: all.length,
    status: {
      CONFIRMED: count('CONFIRMED'),
      NEGOTIATING: count('NEGOTIATING'),
      OFFERED: count('OFFERED'),
      CLARIFYING: count('CLARIFYING'),
      ESCALATED: count('ESCALATED'),
      DECLINED: count('DECLINED'),
      NO_RESPONSE: count('NO_RESPONSE'),
    },
    still_chasing: all.length - settled.length,
    settled: settled.length,
    // Share of settled invitations that ended in a deal.
    confirmation_rate: settled.length ? r1(confirmed.length / settled.length) : null,
    // Share of creators we reached who replied at all.
    response_rate: reached.length ? r1(replied.length / reached.length) : null,
    committed_spend: spend,
    approved_max_for_confirmed: maxForConfirmed,
    // Money left unspent against the approved max on confirmed deals.
    savings_vs_max: maxForConfirmed - spend,
    budget_used: maxForConfirmed ? r1(spend / maxForConfirmed) : null,
    // How far above the creators' standard fees the deals closed (0 = at standard).
    premium_over_standard: standardForConfirmed ? r1(spend / standardForConfirmed - 1) : null,
    // Average confirmed fee relative to the research benchmark (1 = at benchmark).
    fee_vs_benchmark: benchConfirmed.length ? r1(avg(benchConfirmed.map((s) => s.confirmed_fee / s.research.benchmark_fee))) : null,
    avg_counters_to_close: confirmed.length ? r1(avg(confirmed.map((s) => s.counter_rounds || 0))) : null,
    reminders_sent: all.filter((s) => s.reminded).length,
    escalations: count('ESCALATED'),
    median_minutes_to_settle: settleMins.length ? Math.round(median(settleMins)) : null,
  };
}
