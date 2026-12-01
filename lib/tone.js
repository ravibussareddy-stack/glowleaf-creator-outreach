// One tone rule for every email a creator receives: polite, neutral, no promises.
// Used by the templates (checked before sending) and by the learning loop
// (every AI-written phrase must pass before it can be used).

// Promises / commitments about the future, hype, pressure, and topics the brief keeps for the manager.
export const BANNED_TONE = /\b(will|we'll|i'll|you'll|shall|promise\w*|guarantee\w*|future|soon|shortly|look(ing)? forward|get back to you|be in touch|next time|long[- ]term|ongoing|exclusive\w*|ads?|amazing|awesome|love|excited|best|urgent\w*|deadline is|last chance|only today|limited time|hurry|asap|unfortunately)\b/i;

// `roster` = values copied from the uploaded file (campaign, deliverables, names...).
// They are the manager's words, not ours, so they are left out of the check.
export function toneProblems(text, roster = []) {
  let t = String(text || '');
  for (const v of roster.filter(Boolean).map(String).sort((a, b) => b.length - a.length)) t = t.split(v).join(' ');
  const problems = [];
  const m = t.match(BANNED_TONE);
  if (m) problems.push(`not neutral / a promise: "${m[0]}"`);
  if (/!/.test(t)) problems.push('exclamation mark');
  if (!/\b(thank you|thanks|please|kind regards)\b/i.test(t)) problems.push('no courtesy phrase');
  return problems;
}
