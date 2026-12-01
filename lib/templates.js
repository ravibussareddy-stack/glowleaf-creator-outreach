// Every email subject starts with the invite ID, e.g. "[INV-001] ...".
// Tone: polite and neutral. No promises: no future follow-ups, timelines,
// future work or outcomes. Only state the offer, the facts, and what reply we need.
const fmt = (n) => Number(n).toLocaleString('en-IN');
const SIGN = '\n\nKind regards,\nGlowleaf Partnerships';
const ACCEPT_LINE = 'Please reply "yes" if you\'re comfortable with it.';

// opts.lead: the counter-offer sentence chosen by the playbook (with {fee}/{deliverables}).
// opts.evidence: one factual sentence from research that supports the fee (or '').
export const threadSubject = (s) => `[${s.invite_id}] Collaboration invitation: ${s.campaign}`;

export function creatorEmail(kind, s, fee, opts = {}) {
  const hi = `Dear ${(s.name || '').split(' ')[0] || 'Creator'},`;
  const scope = `Scope: ${s.deliverables}\nPost by: ${s.post_deadline}`;
  // One subject for the whole conversation, so Gmail keeps it in a single thread
  // (with the In-Reply-To/References headers set by the engine). The kind of email shows in the body.
  const msg = (_label, body) => ({ to: s.email, subject: threadSubject(s), text: `${hi}\n\n${body}${SIGN}` });
  const camp = s.campaign;
  const ev = opts.evidence ? ` ${opts.evidence}` : '';

  switch (kind) {
    case 'offer':
      return msg(`Collaboration invitation: ${camp}`,
        `We are writing to invite you to take part in the Glowleaf ${camp} campaign.\n\n${scope}\nFee: ₹${fmt(fee)}\n\n` +
        `${ACCEPT_LINE} We also welcome a different fee valuation, if you have one in mind.`);
    case 'reminder':
      return msg(`Following up: ${camp}`,
        `We are following up on our earlier message about the ${camp} campaign.\n\n${scope}\nFee: ₹${fmt(fee)}\n\n${ACCEPT_LINE}`);
    case 'confirm':
      return msg(`Confirmation: ${camp}`,
        `Thank you for your reply. This email confirms the agreed details:\n\nCampaign: ${camp}\n${scope}\nAgreed fee: ₹${fmt(fee)}\n\n` +
        `Please reply to this email if any of these details are incorrect.`);
    case 'counter':
      return msg(`Revised offer: ${camp}`,
        `${(opts.lead || 'Thank you for your reply. We are able to offer {fee} for {deliverables}.').replace('{fee}', `₹${fmt(fee)}`).replace(/\{deliverables\}/g, s.deliverables)}${ev}\n\n${ACCEPT_LINE}`);
    case 'counter_final':
      return msg(`Revised offer: ${camp}`,
        `Thank you for your reply. ₹${fmt(fee)} is the highest fee we are able to offer for ${s.deliverables}.${ev}\n\n${ACCEPT_LINE}`);
    case 'agree_ask':
      return msg(`Revised offer: ${camp}`,
        `Thank you for your patience. We are able to accept your fee of ₹${fmt(fee)} for ${s.deliverables}.\n\n` +
        `Please reply "yes" if you're comfortable confirming at ₹${fmt(fee)}.`);
    case 'restate':
      return msg(`Offer: ${camp}`,
        `Thank you for your reply. The current offer for the ${camp} campaign is ₹${fmt(fee)} for ${s.deliverables}.\n\n${ACCEPT_LINE}`);
    case 'clarify':
      return msg(`Clarification: ${camp}`,
        `Thank you for your reply. To make sure we have understood you correctly, could you please reply "yes" if you're comfortable with ₹${fmt(fee)} ` +
        `for ${s.deliverables}, "no" if not, or share the fee you have in mind?`);
    case 'closed':
      return msg(`Invitation closed: ${camp}`,
        `Thank you for your reply. As we were not able to confirm the details, we are closing this invitation. Thank you for your time.`);
    case 'polite_no':
      return msg(`Invitation closed: ${camp}`,
        `Thank you for your reply. We are not able to meet the requested fee for this scope, so we are not able to proceed with this invitation. ` +
        `Thank you for your time and consideration.`);
    case 'thanks_decline':
      return msg(`Invitation closed: ${camp}`,
        `Thank you for letting us know. We have noted your decision. Thank you for your time.`);
    case 'holding':
      return msg(`Your request: ${camp}`,
        `Thank you for your message. We have noted your request and shared it with our team for review.`);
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
