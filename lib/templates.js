// Every email subject starts with the invite ID, e.g. "[INV-001] ...".
const fmt = (n) => Number(n).toLocaleString('en-IN');
const SIGN = '\n\nThanks,\nGlowleaf Partnerships';

export function creatorEmail(kind, s, fee) {
  const id = s.invite_id;
  const hi = `Hi ${(s.name || '').split(' ')[0] || 'there'},`;
  const subject = (t) => `[${id}] ${t}`;
  const brief = `Deliverables: ${s.deliverables}\nPost by: ${s.post_deadline}`;
  const msg = (t, body) => ({ to: s.email, subject: subject(t), text: `${hi}\n\n${body}${SIGN}` });

  switch (kind) {
    case 'offer':
      return msg(`Collaboration offer: ${s.campaign}`,
        `We would love you to create content for our ${s.campaign}.\n\n${brief}\nFee: ₹${fmt(fee)}\n\n` +
        `If this works for you, just reply "yes" to confirm. If you would like a different fee, reply with the exact amount and we will come back to you.`);
    case 'reminder':
      return msg(`Reminder: ${s.campaign}`,
        `Just following up on our offer for ${s.campaign}.\n\n${brief}\nFee: ₹${fmt(fee)}\n\nReply "yes" to confirm, or let us know what would work for you.`);
    case 'confirm':
      return msg(`Confirmed: ${s.campaign}`,
        `Great, you're confirmed for ${s.campaign}.\n\n${brief}\nAgreed fee: ₹${fmt(fee)}\n\nWe'll be in touch with next steps.`);
    case 'offer_counter':
      return msg(`Updated offer: ${s.campaign}`,
        `Thanks for your reply. We can agree to ₹${fmt(fee)} for ${s.campaign}.\n\nPlease reply "yes" to confirm at ₹${fmt(fee)}.`);
    case 'offer_max':
      return msg(`Our best offer: ${s.campaign}`,
        `Thanks for your reply. The most we are able to offer for this collaboration is ₹${fmt(fee)}.\n\nIf that works for you, please reply "yes" to confirm at ₹${fmt(fee)}.`);
    case 'restate':
      return msg(`Offer: ${s.campaign}`,
        `Thanks for your reply. Our offer for ${s.campaign} is ₹${fmt(fee)}.\n\nPlease reply "yes" to confirm at ₹${fmt(fee)}.`);
    case 'clarify':
      return msg(`Quick check: ${s.campaign}`,
        `Thanks for getting back to us. We want to be sure we understood you.\n\n` +
        `Could you reply "yes" to accept ₹${fmt(fee)} for ${s.deliverables}, "no" to decline, or tell us the exact fee you have in mind?`);
    case 'closed':
      return msg(`Closing our offer: ${s.campaign}`,
        `Thanks for your reply. As we couldn't confirm the details, we're closing this offer for now. We appreciate your time and hope to work together in future.`);
    case 'polite_no':
      return msg(`${s.campaign}`,
        `Thank you for your reply. Unfortunately we can't go above our offer of ₹${fmt(fee)} for this collaboration, so we won't be able to proceed this time. We really appreciate your time and hope to work together in future.`);
    case 'thanks_decline':
      return msg(`${s.campaign}`,
        `Thanks for letting us know. We understand, and we hope to work together in future.`);
    case 'holding':
      return msg(`${s.campaign}`,
        `Thanks for your message. Our brand manager will get back to you on this shortly.`);
    default:
      throw new Error(`Unknown email kind: ${kind}`);
  }
}

export function managerEscalation(s, reason, replyText) {
  const id = s.invite_id;
  return {
    to: s.manager_email,
    subject: `[${id}] ESCALATION [${id}] - creator request needs your decision`,
    text:
      `${id} needs your decision.\n\n` +
      `Creator: ${s.name} <${s.email}>\nCampaign: ${s.campaign}\nDeliverables: ${s.deliverables}\n` +
      `Current offer: ₹${fmt(s.offered_fee)} (standard ₹${fmt(s.standard_fee)}, approved max ₹${fmt(s.max_fee)})\n\n` +
      `Why: ${reason}\n\nCreator's message:\n---\n${String(replyText).slice(0, 3000)}\n---\n\n` +
      `The system has NOT agreed to or refused this request. The creator was told you will get back to them. ` +
      `This invitation is marked ESCALATED and the system will not contact the creator again about it.`,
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
