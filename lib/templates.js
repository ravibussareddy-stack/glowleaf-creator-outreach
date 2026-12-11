// Every email subject starts with the invite ID, e.g. "[INV-001] ...".
// Tone: polite and neutral. No promises: no future follow-ups, timelines,
// future work or outcomes. Only state the offer, the facts, and what reply we need.
const fmt = (n) => Number(n).toLocaleString('en-IN');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function niceDate(v) {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(v || '');
}
export const firstName = (s) => (s.name || '').trim().split(/\s+/)[0] || 'there';
// Sign-off: the manager can put their own name on the emails (MAIL_SIGNER_NAME).
export function signOff() {
  const who = (process.env.MAIL_SIGNER_NAME || '').trim();
  return `\n\nKind regards,\n${who ? `${who}\nGlowleaf Partnerships` : 'Glowleaf Partnerships'}`;
}
// Small, deterministic variety so consecutive emails don't open the same way.
const pick = (s, kind, list) => {
  const key = `${s.invite_id}:${kind}:${s.counter_rounds ?? 0}:${s.clarify_count ?? 0}`;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return list[h % list.length];
};

export const threadSubject = (s) => `[${s.invite_id}] Collaboration invitation: ${s.campaign}`;

// Kinds that answer a creator's message (these can be written by Gemini, see lib/compose.js).
export const REPLY_KINDS = new Set(['budget_hold', 'counter', 'counter_final', 'agree_ask', 'restate', 'clarify', 'confirm', 'polite_no', 'thanks_decline', 'closed', 'holding']);

/**
 * opts.lead     counter-offer sentence chosen by the playbook (with {fee}/{deliverables})
 * opts.evidence one factual sentence from research that supports the fee (or '')
 * opts.body     a reply already written (and checked) by lib/compose.js; replaces the template text
 */
export function creatorEmail(kind, s, fee, opts = {}) {
  const name = firstName(s);
  const hi = `Hi ${name},`;
  const camp = s.campaign;
  const what = s.deliverables;
  const when = niceDate(s.post_deadline);
  const money = `₹${fmt(fee)}`;
  const ev = opts.evidence ? ` ${opts.evidence}` : '';
  // One subject for the whole conversation, so Gmail keeps it in a single thread.
  const msg = (body) => ({ to: s.email, subject: threadSubject(s), text: `${hi}\n\n${body}${signOff()}` });
  const details = `Campaign: ${camp}\nScope: ${what}\nPost by: ${when}\nAgreed fee: ${money}`;

  if (opts.body && REPLY_KINDS.has(kind)) {
    return msg(kind === 'confirm' ? `${opts.body}\n\n${details}\n\nIf anything here looks off, just reply to this email.` : opts.body);
  }

  switch (kind) {
    case 'offer':
      return msg(
        `I'm reaching out from Glowleaf about our ${camp} campaign. We think your content would be a good fit for it.\n\n` +
        `Here's what we have in mind:\n• ${what}\n• Live by ${when}\n• Fee: ${money}\n\n` +
        `If you're comfortable with it, a quick "yes" is all we need. We also welcome a different fee valuation if you have one in mind.`);
    case 'reminder':
      return msg(
        `Just checking in on the ${camp} collaboration below, in case it got buried. ` +
        `The offer is ${money} for ${what}, live by ${when}.\n\nIf you're comfortable with it, simply reply "yes", or share the fee you have in mind.`);
    case 'confirm':
      return msg(`${pick(s, kind, [`Thanks, ${name}. Happy to confirm.`, `Great, thank you ${name}. That's confirmed.`])} Here are the details for your records:\n\n${details}\n\nIf anything here looks off, just reply to this email.`);
    case 'counter': {
      const lead = (opts.lead || 'Thank you for your reply. We are able to offer {fee} for {deliverables}.').replace('{fee}', money).replace(/\{deliverables\}/g, what);
      return msg(`${lead}${ev}\n\n${pick(s, kind, ['If that works for you, just reply "yes".', 'If you\'re comfortable with that, a quick "yes" is all we need.', 'Let us know with a "yes" if that works for you.'])}`);
    }
    case 'counter_final':
      return msg(`Thanks for staying with us on this, ${name}. ${money} is the most we're able to offer for ${what} on this campaign.${ev}\n\nIf you're comfortable with that, a quick "yes" and we're set.`);
    case 'agree_ask':
      return msg(`Thanks for bearing with us, ${name}. We can do ${money} for ${what}.\n\nIf you're comfortable confirming at ${money}, just reply "yes".`);
    case 'restate':
      return msg(`Thanks, ${name}. Just so we're on the same page, the current offer is ${money} for ${what}.\n\nIf that works, a quick "yes" is all we need.`);
    case 'clarify':
      return msg(`Thanks for getting back to us. We want to make sure we've understood you correctly: are you comfortable with ${money} for ${what}, or is there a fee you have in mind? A "yes", a "no" or your number works.`);
    case 'closed':
      return msg(`Thanks for your time, ${name}. As we weren't able to settle the details, we're closing this invitation. We appreciate you considering it.`);
    case 'polite_no':
      return msg(`Thanks for being upfront about your fee, ${name}. We're not able to go beyond our last offer for this scope, so we're not able to move forward on this one. Thank you for your time and for considering it.`);
    case 'thanks_decline':
      return msg(`Thanks for letting us know, ${name}. We appreciate you taking the time to reply.`);
    case 'budget_hold':
      return msg(`Thanks for getting back to us. We're reviewing this on our side before going further, and have passed it to the team.`);
    case 'holding':
      return msg(`Thanks for raising this. We've passed your request on to the team for review.`);
    default:
      throw new Error(`Unknown email kind: ${kind}`);
  }
}

export function managerEscalation(s, reason, replyText) {
  const id = s.invite_id;
  const r = s.research;
  return {
    to: s.manager_email,
    subject: `[${id}] ESCALATION [${id}] - creator request needs your decision`,
    text:
      `${id} needs your decision.\n\n` +
      `Creator: ${s.name} <${s.email}>\nCampaign: ${s.campaign}\nScope: ${s.deliverables}\n` +
      `Current offer: ₹${fmt(s.offered_fee)} (standard ₹${fmt(s.standard_fee)}, approved max ₹${fmt(s.max_fee)})\n` +
      (r ? `Research benchmark for this scope: ₹${fmt(r.benchmark_fee)} (${r.basis} average ₹${fmt(r.unit_rate)} per content unit)\n` : '') +
      (s.market_range ? `Market research for this scope: ₹${fmt(s.market_range.low)}–₹${fmt(s.market_range.high)} (${s.market_range.sources} web sources)\n` : '') +
      `Counter-offers made: ${s.counter_rounds ?? 0}\n\n` +
      `Why: ${reason}\n\nCreator's message:\n---\n${String(replyText).slice(0, 3000)}\n---\n\n` +
      `The system has not agreed to or refused this request. The creator was told only that the request has been shared with the team. ` +
      `This invitation is marked ESCALATED and the system will not contact the creator again about it.`,
  };
}

export function rosterProblemEmail(managerEmail, inviteIds, errors) {
  const tag = inviteIds.length ? `[${inviteIds.join(', ')}]` : '[ROSTER]';
  return {
    to: managerEmail,
    subject: `${tag} Roster problem: nothing was sent to creators`,
    text:
      `The uploaded roster could not be processed, so no emails were sent to any creator.\n\n` +
      `Please fix the following and upload the file again:\n\n${errors.map((e) => `- ${e}`).join('\n')}\n`,
  };
}

/** Some rows of an uploaded roster were held back; the rest went out. */
export function rosterHeldEmail(managerEmail, held, notes, sentCount, total) {
  const ids = held.map((h) => h.invite_id);
  const lines = held.map((h) => `- ${h.invite_id}${h.name ? ` (${h.name})` : ''}: ${h.problems.join(' ')}`);
  return {
    to: managerEmail,
    subject: `[${ids.join(', ')}] Roster problem: ${ids.length === 1 ? 'invitation' : 'invitations'} held`,
    text:
      `${sentCount} of ${total} invitations in the uploaded roster were sent. ` +
      `${ids.length === 1 ? 'This one was' : 'These were'} held, and nothing was sent to ${ids.length === 1 ? 'that creator' : 'those creators'}:\n\n` +
      `${lines.join('\n')}\n` +
      (notes.length ? `\nAlso in the file:\n${notes.map((n) => `- ${n}`).join('\n')}\n` : '') +
      `\n${ids.length === 1 ? 'It is' : 'They are'} listed under Escalations on the dashboard. Fix ${ids.length === 1 ? 'the row' : 'the rows'} and upload ${ids.length === 1 ? 'it' : 'them'} again to send ${ids.length === 1 ? 'the offer' : 'the offers'}.\n`,
  };
}

export function summaryLine(s) {
  return `${s.invite_id} | ${s.status} | ${s.status === 'CONFIRMED' ? s.confirmed_fee : '-'}`;
}

export function summaryEmail(managerEmail, invites) {
  const ids = invites.map((s) => s.invite_id);
  const campaigns = [...new Set(invites.map((s) => s.campaign))].join(', ');
  return {
    to: managerEmail,
    subject: `[${ids.join(', ')}] Creator outreach summary`,
    text: `Creator outreach summary - ${campaigns}\n\n${invites.map(summaryLine).join('\n')}\n`,
  };
}
