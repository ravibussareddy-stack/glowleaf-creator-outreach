// Live evaluation of the reply reader on messy, real-world replies.
// Runs every case in test/fixtures/messy-replies.js through:
//   - the keyword rules (offline),
//   - Gemini (live, needs GEMINI_API_KEY*),
//   - the combined reader the app uses (Gemini + rules + disagreement score),
// then checks what the negotiation would DO with the combined reading.
// "Safe" = the reply was unclear to the system, so it asked the creator to clarify
// instead of committing money or closing the deal.
// Run: node --env-file=.env.local scripts/eval-classifier.mjs
import { classifyReply } from '../lib/classify.js';
import { decide } from '../lib/negotiate.js';
import { MESSY } from '../test/fixtures/messy-replies.js';

const S = { standard_fee: 10000, max_fee: 14000, offered_fee: 10000, counter_rounds: 0, clarify_count: 0, deliverables: '1 Reel and 2 Stories', research: { benchmark_fee: 9000 } };
const EXPECT_STATUS = { accept: 'CONFIRMED', decline: 'DECLINED', unclear: 'CLARIFYING', question: 'ESCALATED' };
const asIntent = (r) => (r.optout ? 'decline' : r.intent === 'accept' && r.amount && r.amount > S.offered_fee ? 'counter' : r.intent);
const match = (r, intent, amount, flag) => asIntent(r) === intent && (amount == null || r.amount === amount)
  && (!flag || (flag === 'optout' ? r.optout : r.topic === flag));

const score = { rules: 0, gemini: 0, combined: 0, action_right: 0, action_safe: 0, action_wrong: 0, gemini_missing: 0 };
const rows = [];
for (const [text, intent, amount, flag] of MESSY) {
  const c = await classifyReply(text, S);
  const expectStatus = flag === 'optout' ? 'DECLINED' : intent === 'counter' ? (amount ? 'NEGOTIATING' : 'CLARIFYING') : EXPECT_STATUS[intent];
  const d = decide(S, c);
  const rulesOk = match(c.rules, intent, amount, flag);
  const gemOk = c.gemini ? match(c.gemini, intent, amount, flag) : false;
  const combOk = match(c, intent, amount, flag);
  if (!c.gemini) score.gemini_missing++;
  score.rules += rulesOk; score.gemini += gemOk; score.combined += combOk;
  const action = d.status === expectStatus ? 'right' : d.status === 'CLARIFYING' ? 'safe' : 'wrong';
  score[`action_${action}`]++;
  rows.push({ text, expected: `${intent}${amount ? ' ' + amount : ''}${flag ? ' ' + flag : ''}`, rules: `${asIntent(c.rules)}${c.rules.amount ? ' ' + c.rules.amount : ''}`, gemini: c.gemini ? `${asIntent(c.gemini)}${c.gemini.amount ? ' ' + c.gemini.amount : ''} (${c.gemini.confidence})` : `n/a ${c.gemini_error ?? ''}`, disagreement: c.disagreement, action: `${d.status} ${action === 'right' ? '✓' : action === 'safe' ? '~ asked to clarify' : '✗ expected ' + expectStatus}` });
  await new Promise((r) => setTimeout(r, 250));
}
const n = MESSY.length;
const pct = (x) => `${Math.round((x / n) * 100)}%`;
for (const r of rows) if (!r.action.includes('✓')) console.log(`  ${JSON.stringify(r.text).padEnd(42)} expected ${r.expected.padEnd(20)} rules ${r.rules.padEnd(16)} gemini ${r.gemini.padEnd(22)} d=${r.disagreement} -> ${r.action}`);
console.log(`\n${n} messy replies`);
console.log(`Reading accuracy:  rules ${pct(score.rules)} · Gemini ${pct(score.gemini)}${score.gemini_missing ? ` (${score.gemini_missing} Gemini calls failed)` : ''} · combined ${pct(score.combined)}`);
console.log(`What the system DID: right ${score.action_right}/${n} · asked to clarify (safe) ${score.action_safe} · wrong ${score.action_wrong}`);
