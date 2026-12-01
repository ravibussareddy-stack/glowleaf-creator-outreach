// Negotiation improvement loop.
//
// The FEE is always decided by fixed rules (lib/negotiate.js). This module only
// chooses the WORDING of a counter-offer, and learns which wording works:
//
//   1. Every counter-offer uses one phrase "variant". The variant and the
//      situation (round, gap to the ask, offer vs research benchmark, niche,
//      whether research evidence was quoted) are recorded.
//   2. The creator's next move is the outcome: accepted / countered again /
//      lost (declined or escalated) / no reply.
//   3. Variants are picked by Thompson sampling: each has a Beta(1+wins, 1+losses)
//      belief about its acceptance rate, so good variants are used more while
//      new ones still get tried.
//   4. Every so often (from /api/tick) the loop analyses the factors, retires
//      variants that clearly under-perform, and asks Gemini to write new
//      candidate phrases from what worked. Each candidate must pass checkPhrase()
//      (polite, neutral, no promises, no invented numbers) before it can be used.

import { trackGemini } from './usage.js';
import { geminiKeys } from './classify.js';
import { BANNED_TONE } from './tone.js';

export const BUILTIN_VARIANTS = [
  { id: 'direct', text: 'Thank you for your reply. We are able to offer {fee} for {deliverables}.' },
  { id: 'appreciation', text: 'Thank you for sharing your fee. We appreciate the work involved in {deliverables}, and we are able to offer {fee}.' },
  { id: 'research', text: 'Thank you for your reply. We have reviewed comparable fees for this scope, and we are able to offer {fee} for {deliverables}.' },
  { id: 'scope', text: 'Thank you for your reply. For the scope of this campaign ({deliverables}), we are able to offer {fee}.' },
];
export const MAX_ACTIVE = 6;
const MIN_ACTIVE = 2;
const MAX_EVENTS = 400;
const IMPROVE_EVERY_RESOLVED = 6;
const IMPROVE_MIN_HOURS = 12;

// Polite, neutral, no promises, no numbers of its own (shared tone rule in lib/tone.js).
export function checkPhrase(text) {
  const t = String(text || '').trim();
  const problems = [];
  if (!t.includes('{fee}')) problems.push('must contain {fee}');
  if ((t.match(/\{fee\}/g) || []).length > 1) problems.push('{fee} only once');
  if (/\{(?!fee\}|deliverables\})[^}]*\}/.test(t)) problems.push('unknown placeholder');
  if (t.length < 30 || t.length > 260) problems.push('length 30-260 characters');
  if (/\d/.test(t)) problems.push('no numbers of its own');
  if (/[!₹$]|https?:|@/.test(t)) problems.push('no exclamation marks, currency symbols, links or emails');
  if (BANNED_TONE.test(t)) problems.push(`banned word: ${t.match(BANNED_TONE)[0]}`);
  if (!/^thank you/i.test(t)) problems.push('must start with "Thank you"');
  return { ok: problems.length === 0, problems };
}

export function emptyPlaybook() {
  return {
    variants: BUILTIN_VARIANTS.map((v) => ({ ...v, source: 'builtin', active: true, created_at: null })),
    stats: {},
    events: [],
    resolved_since_improve: 0,
    improved_at: null,
    history: [],
  };
}

export function normalisePlaybook(pb) {
  if (!pb || !Array.isArray(pb.variants)) return emptyPlaybook();
  pb.stats ??= {};
  pb.events ??= [];
  pb.history ??= [];
  pb.resolved_since_improve ??= 0;
  return pb;
}

const statOf = (pb, id) => (pb.stats[id] ??= { sent: 0, accepted: 0, countered: 0, lost: 0, no_reply: 0 });
const resolvedOf = (st) => st.accepted + st.countered + st.lost + st.no_reply;

// Gamma(k,1) for integer-ish k via Marsaglia–Tsang; Beta from two Gammas.
function gamma(k, rng) {
  if (k < 1) return gamma(k + 1, rng) * Math.pow(rng(), 1 / k);
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do {
      const u1 = rng() || 1e-12;
      const u2 = rng();
      x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng() || 1e-12;
    if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
const betaSample = (a, b, rng) => {
  const x = gamma(a, rng);
  return x / (x + gamma(b, rng));
};

/** Pick a counter-offer phrase (Thompson sampling over active variants). */
export function chooseVariant(pb, rng = Math.random) {
  const active = pb.variants.filter((v) => v.active);
  let best = active[0];
  let bestScore = -1;
  for (const v of active) {
    const s = statOf(pb, v.id);
    const score = betaSample(1 + s.accepted, 1 + s.countered + s.lost + s.no_reply, rng);
    if (score > bestScore) [best, bestScore] = [v, score];
  }
  return best;
}

export function renderPhrase(text, { fee, deliverables }) {
  return text.replace('{fee}', fee).replace(/\{deliverables\}/g, deliverables);
}

const bucketGap = (g) => (g == null ? 'n/a' : g <= 0.1 ? '≤10%' : g <= 0.25 ? '10–25%' : '>25%');
const bucketBench = (r) => (r == null ? 'n/a' : r < 0.97 ? 'below benchmark' : r <= 1.03 ? 'at benchmark' : 'above benchmark');

/** The situation a counter-offer is sent in. */
export function counterFactors(s, { variant, fee, kind, evidence }) {
  const ask = s.creator_ask;
  const bench = s.research?.benchmark_fee;
  return {
    variant,
    kind,
    round: s.counter_rounds,
    offer: fee,
    ask,
    gap: ask ? Math.round(((ask - fee) / ask) * 1000) / 1000 : null,
    vs_benchmark: bench ? Math.round((fee / bench) * 1000) / 1000 : null,
    niche: (s.niche || '').toLowerCase() || 'n/a',
    evidence: evidence || 'none',
    sent_at: new Date().toISOString(),
  };
}

export function recordSent(pb, factors) {
  statOf(pb, factors.variant).sent++;
}

/** Close the pending counter on an invitation with the creator's next move. */
export function recordOutcome(pb, pending, outcome, extra = {}) {
  if (!pending) return null;
  const st = statOf(pb, pending.variant);
  st[outcome] = (st[outcome] ?? 0) + 1;
  const ev = { ...pending, outcome, resolved_at: new Date().toISOString(), ...extra };
  pb.events.push(ev);
  if (pb.events.length > MAX_EVENTS) pb.events.splice(0, pb.events.length - MAX_EVENTS);
  pb.resolved_since_improve++;
  return ev;
}

/** Map a decision on the reply after a counter to an outcome (null = keep waiting). */
export function outcomeFor(status) {
  if (status === 'CONFIRMED') return 'accepted';
  if (status === 'NEGOTIATING') return 'countered';
  if (status === 'CLARIFYING') return null;
  return 'lost';
}

function rateTable(events, key, label) {
  const groups = new Map();
  for (const e of events) {
    const k = label(e[key], e);
    const g = groups.get(k) ?? { value: k, n: 0, accepted: 0 };
    g.n++;
    if (e.outcome === 'accepted') g.accepted++;
    groups.set(k, g);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, rate: g.n ? Math.round((g.accepted / g.n) * 1000) / 1000 : 0 }))
    .sort((a, b) => b.n - a.n);
}

/** What the loop has learned so far (for the dashboard and for Gemini). */
export function analyse(pb) {
  // Factor tables also use counter-offers from imported past conversations.
  const events = [...pb.events, ...(pb.history_events ?? [])];
  const variants = pb.variants.map((v) => {
    const s = statOf(pb, v.id);
    const n = resolvedOf(s);
    return {
      id: v.id,
      text: v.text,
      source: v.source,
      active: v.active,
      sent: s.sent,
      resolved: n,
      accepted: s.accepted,
      rate: n ? Math.round((s.accepted / n) * 1000) / 1000 : null,
      expected: Math.round(((1 + s.accepted) / (2 + n)) * 1000) / 1000, // Beta posterior mean
    };
  }).sort((a, b) => b.expected - a.expected);

  const factors = {
    round: rateTable(events, 'round', (v) => `round ${v}`),
    gap_to_ask: rateTable(events, 'gap', bucketGap),
    offer_vs_benchmark: rateTable(events, 'vs_benchmark', bucketBench),
    evidence_quoted: rateTable(events, 'evidence', (v) => v),
    niche: rateTable(events, 'niche', (v) => v),
  };

  const insights = [];
  const tried = variants.filter((v) => v.resolved >= 3);
  if (tried.length) insights.push(`Best wording so far: "${tried[0].id}" — ${Math.round(tried[0].rate * 100)}% of ${tried[0].resolved} counters accepted.`);
  for (const [name, rows] of Object.entries(factors)) {
    const solid = rows.filter((r) => r.n >= 3);
    if (solid.length >= 2) {
      const top = solid.reduce((a, b) => (b.rate > a.rate ? b : a));
      insights.push(`${name.replace(/_/g, ' ')}: highest acceptance when ${top.value} (${Math.round(top.rate * 100)}%, n=${top.n}).`);
    }
  }
  if (!pb.events.length && !events.length) insights.push('No counter-offers resolved yet: every wording starts equal and is tried in turn.');

  return {
    resolved: pb.events.length,
    accepted: pb.events.filter((e) => e.outcome === 'accepted').length,
    history_counters: (pb.history_events ?? []).length,
    history_examples: (pb.history_examples ?? []).length,
    variants,
    factors,
    insights,
    improved_at: pb.improved_at,
    history: pb.history.slice(-10),
  };
}

/** Retire variants that are clearly worse than the best one. Returns ids retired. */
export function retireWeak(pb) {
  const a = analyse(pb).variants.filter((v) => v.active);
  if (a.length <= MIN_ACTIVE) return [];
  const best = a[0];
  const retired = [];
  for (const v of a.slice(1).reverse()) {
    if (a.length - retired.length <= MIN_ACTIVE) break;
    // Enough evidence and well below the best.
    if (v.resolved >= 8 && best.resolved >= 8 && v.expected < best.expected - 0.15) {
      pb.variants.find((x) => x.id === v.id).active = false;
      retired.push(v.id);
    }
  }
  return retired;
}

/** Ask Gemini for new phrasings, based on what has worked. Returns candidate strings. */
export async function geminiPhrases(analysis, { apiKey, fetchImpl = fetch, model } = {}) {
  const mdl = model || process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const prompt = `You improve the wording of counter-offer emails a skincare brand sends to Instagram creators in India.
The fee is decided elsewhere; you only write ONE opening sentence (or two short ones) that contains the placeholder {fee}
and may contain {deliverables}. Rules: start with "Thank you"; polite and neutral; no promises or commitments about the
future (never use "will"); no numbers, currency symbols or exclamation marks; do not mention exclusivity, ads, deadlines or urgency;
30-260 characters.

Results so far (acceptance = creator said yes to that counter-offer):
${JSON.stringify({ variants: analysis.variants.slice(0, 6).map(({ id, text, resolved, rate }) => ({ id, text, resolved, rate })), factors: analysis.factors, insights: analysis.insights })}
${analysis.examples?.length ? `Past brand messages (from imported conversation history) that the creator said yes to — learn from their tone, do not copy names or numbers:\n${analysis.examples.map((e) => `- ${e}`).join('\n')}` : ''}

Write 2 NEW phrasings that keep what the best-performing wording does and try one clear improvement each.
Return ONLY JSON: {"phrases": ["...", "..."], "reasoning": "one sentence"}`;
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.7 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  trackGemini('phrases', data.usageMetadata);
  const out = JSON.parse((data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join(''));
  return { phrases: Array.isArray(out.phrases) ? out.phrases.map(String) : [], reasoning: String(out.reasoning || '') };
}

async function defaultGenerator(analysis) {
  let lastErr = null;
  for (const apiKey of geminiKeys()) {
    try {
      return await geminiPhrases(analysis, { apiKey });
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return null; // no keys: nothing to generate
}

/**
 * One improvement step. Runs when enough new outcomes have come in (or force).
 * Retires weak variants and adds up to 2 Gemini phrasings that pass checkPhrase().
 */
export async function improvePlaybook(pb, { generator = defaultGenerator, force = false, now = Date.now() } = {}) {
  const hoursSince = pb.improved_at ? (now - Date.parse(pb.improved_at)) / 3_600_000 : Infinity;
  if (!force && (pb.resolved_since_improve < IMPROVE_EVERY_RESOLVED || hoursSince < IMPROVE_MIN_HOURS)) {
    return { ran: false, reason: `waiting for ${IMPROVE_EVERY_RESOLVED} resolved counter-offers (have ${pb.resolved_since_improve})` };
  }
  const retired = retireWeak(pb);
  const analysis = { ...analyse(pb), examples: (pb.history_examples ?? []).slice(-8) };
  const added = [];
  const rejected = [];
  let reasoning = '';
  try {
    const gen = await generator(analysis);
    reasoning = gen?.reasoning || '';
    const existing = new Set(pb.variants.map((v) => v.text.toLowerCase()));
    for (const p of gen?.phrases ?? []) {
      const text = p.trim();
      const check = checkPhrase(text);
      if (!check.ok || existing.has(text.toLowerCase())) {
        rejected.push({ text, problems: check.ok ? ['duplicate'] : check.problems });
        continue;
      }
      if (pb.variants.filter((v) => v.active).length >= MAX_ACTIVE) break;
      const id = `ai-${new Date(now).toISOString().slice(0, 10)}-${pb.variants.length + 1}`;
      pb.variants.push({ id, text, source: 'gemini', active: true, created_at: new Date(now).toISOString() });
      existing.add(text.toLowerCase());
      added.push(id);
    }
  } catch (e) {
    rejected.push({ text: null, problems: [`generator failed: ${e.message}`] });
  }
  pb.improved_at = new Date(now).toISOString();
  pb.resolved_since_improve = 0;
  const entry = { at: pb.improved_at, retired, added, rejected: rejected.length, reasoning };
  pb.history.push(entry);
  if (pb.history.length > 50) pb.history.shift();
  return { ran: true, ...entry, rejected_detail: rejected };
}
