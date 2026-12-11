// Why an invitation was escalated, in plain words, plus the email thread kept for the dashboard.
//
// An invitation is escalated (handed to the brand manager; the system neither agrees nor refuses) when:
//   exclusivity   - the creator asks about exclusivity / not working with other brands
//   ad_reuse      - the creator raises paid ads, whitelisting, boosting or usage rights for their content
//   out_of_brief  - the creator asks for anything else the offer does not cover
//   master_budget - agreeing or countering would push total agreed fees past the master budget
//   undeliverable - the opening offer could not be sent after 3 attempts
//   roster_problem - the uploaded row was missing something (creator email, manager email, ...); nothing was sent

export const ESCALATION_REASONS = {
  exclusivity: {
    title: 'Exclusivity',
    explain: 'The creator asked about exclusivity. The brief does not cover it, so only you can agree or refuse.',
  },
  ad_reuse: {
    title: 'Ad usage rights',
    explain: 'The creator raised reuse of their content in paid ads, whitelisting or usage rights. The brief does not cover it.',
  },
  out_of_brief: {
    title: 'Outside the brief',
    explain: 'The creator asked for something the offer does not cover, so the system did not answer it.',
  },
  master_budget: {
    title: 'Master budget',
    explain: 'This deal would take total agreed fees past the master budget, so the system held its decision for you.',
  },
  roster_problem: {
    title: 'Roster problem',
    explain: 'This row of the uploaded roster had a problem, so no offer was sent. The rest of the file went out. Fix the row and upload it again.',
  },
  undeliverable: {
    title: 'Email undeliverable',
    explain: 'The offer email could not be sent after 3 attempts, so the creator was never reached.',
  },
};

/** Reason code for a classified reply that the rules escalated. */
export const codeForTopic = (topic) => (topic === 'exclusivity' || topic === 'ad_reuse' ? topic : 'out_of_brief');

/** The escalation record for an invitation, inferring the code from notes for older data. */
export function escalationFor(s) {
  if (s.status !== 'ESCALATED') return null;
  const notes = (s.notes || []).join(' ');
  const code =
    s.escalation?.code ??
    (/master budget/i.test(notes) ? 'master_budget'
      : /exclusiv/i.test(notes) ? 'exclusivity'
        : /ad reuse|ad_reuse/i.test(notes) ? 'ad_reuse'
          : /could not be sent/i.test(notes) ? 'undeliverable'
            : 'out_of_brief');
  const r = ESCALATION_REASONS[code];
  return {
    code,
    title: r.title,
    explain: r.explain,
    detail: s.escalation?.detail ?? [...(s.notes || [])].reverse().find((n) => /escalat|brief|budget|could not be sent/i.test(n)) ?? null,
    creator_message: s.escalation?.creator_message ?? [...(s.thread || [])].reverse().find((m) => m.dir === 'in')?.text ?? null,
    at: s.escalated_at ?? null,
  };
}

const MAX_THREAD = 30;
const MAX_TEXT = 4000;

/** Add one email to the invitation's thread (dir: 'out' = to the creator, 'in' = from the creator). */
export function addToThread(s, { dir, kind = null, at, subject = null, text, by = null }) {
  const entry = { dir, kind, at, subject, text: String(text ?? '').slice(0, MAX_TEXT), by };
  s.thread = [...(s.thread ?? []), entry].slice(-MAX_THREAD);
}
