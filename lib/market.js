// Market research to support the numbers.
//
// Two sources of evidence:
//   1. Roster research (lib/research.js): average fee per content unit in this upload.
//      Always available.
//   2. Market research (this file): Gemini with Google Search grounding looks up
//      typical Indian creator fees per reel / story / post for each niche, with the
//      web sources it used. Cached per niche for 7 days. Best effort: if Gemini or
//      search is unavailable the system works on roster research alone.
//
// Market numbers are EVIDENCE only. They never change a fee: the counter ladder and
// the approved max (lib/negotiate.js) decide money. They are shown on the dashboard,
// in escalation emails, and quoted to a creator only when our offer is at or above them.
import { trackGemini } from './usage.js';
import { geminiKeys } from './classify.js';

export const MARKET_TTL_DAYS = 7;
const KIND_TO_FORMAT = { reel: 'reel', video: 'reel', short: 'reel', story: 'story', post: 'post', carousel: 'post' };
const fmt = (n) => Number(n).toLocaleString('en-IN');

// The answer may have prose and citations before the JSON: use the last balanced {...} block
// that parses and has fee ranges.
function extractJson(text) {
  const t = String(text);
  for (let start = t.lastIndexOf('{'); start >= 0; start = t.lastIndexOf('{', start - 1)) {
    let depth = 0;
    for (let i = start; i < t.length; i++) {
      if (t[i] === '{') depth++;
      else if (t[i] === '}' && --depth === 0) {
        try {
          const j = JSON.parse(t.slice(start, i + 1));
          if (j && (j.per_reel || j.per_story || j.per_post)) return j;
        } catch { /* not this block */ }
        break;
      }
    }
  }
  throw new Error('no JSON in research answer');
}

const validRange = (r) => {
  const low = Number(r?.low);
  const high = Number(r?.high);
  return Number.isFinite(low) && Number.isFinite(high) && low >= 200 && high >= low && high <= 5_000_000 ? { low: Math.round(low), high: Math.round(high) } : null;
};

/** One grounded search for a niche. Returns { per_reel, per_story, per_post, notes, sources } or throws. */
export async function geminiMarket(niche, { apiKey, fetchImpl = fetch, model } = {}) {
  const mdl = model || process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const prompt = `Use Google Search to find published 2025-2026 rate cards, agency reports or industry articles on what Instagram
creators in India in the "${niche || 'beauty and skincare'}" niche charge. Focus on micro creators (about 10k-100k followers).
Find the typical fee range in Indian rupees for ONE reel, ONE story and ONE static post. Cite your sources.
If sources disagree, give the range most of them support.
End your answer with this JSON on its own (numbers in rupees):
{"per_reel":{"low":0,"high":0},"per_story":{"low":0,"high":0},"per_post":{"low":0,"high":0},"notes":"one sentence on what the sources say"}`;
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  trackGemini('market_research', data.usageMetadata, { grounded: true });
  const cand = data.candidates?.[0];
  const j = extractJson((cand?.content?.parts || []).map((p) => p.text || '').join(''));
  const out = { per_reel: validRange(j.per_reel), per_story: validRange(j.per_story), per_post: validRange(j.per_post), notes: String(j.notes || '').slice(0, 300) };
  if (!out.per_reel && !out.per_story && !out.per_post) throw new Error('research answer had no usable ranges');
  const sources = (cand?.groundingMetadata?.groundingChunks || [])
    .map((c) => c.web)
    .filter((w) => w?.uri)
    .slice(0, 6)
    // Grounding links go through a Google redirect; the title holds the real site name.
    .map((w) => ({ title: String(w.title || w.uri).slice(0, 120), site: String(w.domain || w.title || '').slice(0, 80), uri: w.uri }));
  if (!sources.length) throw new Error('research answer had no web sources');
  return { ...out, sources };
}

async function defaultResearcher(niche) {
  let lastErr = null;
  for (const apiKey of geminiKeys()) {
    try {
      return await geminiMarket(niche, { apiKey });
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return null; // no keys configured
}

const fresh = (entry, now) => entry?.fetched_at && now - Date.parse(entry.fetched_at) < MARKET_TTL_DAYS * 86_400_000;

/**
 * Research niches of active invitations that have no fresh market data.
 * At most `limit` searches per call so a tick stays fast. Failures are remembered
 * for an hour so a broken key doesn't retry every tick.
 */
export async function refreshMarket(st, { researcher = defaultResearcher, limit = 2, now = Date.now(), niches } = {}) {
  st.market ??= {};
  const wanted = niches ?? [...new Set(Object.values(st.invites).map((s) => (s.niche || '').trim().toLowerCase()).filter(Boolean))];
  const due = wanted.filter((n) => !fresh(st.market[n], now) && !(st.market[n]?.failed_at && now - Date.parse(st.market[n].failed_at) < 3_600_000));
  const done = [];
  for (const niche of due.slice(0, limit)) {
    try {
      const r = await researcher(niche);
      if (!r) break; // no keys: skip quietly
      st.market[niche] = { niche, ...r, fetched_at: new Date(now).toISOString() };
      done.push(niche);
    } catch (e) {
      st.market[niche] = { ...(st.market[niche] || {}), niche, error: e.message, failed_at: new Date(now).toISOString() };
    }
  }
  return { researched: done, pending: due.length - done.length };
}

/** Market fee range for one invitation's deliverables, or null. */
export function marketRangeFor(s, market) {
  const m = market?.[(s.niche || '').trim().toLowerCase()];
  const counts = s.research?.deliverables;
  if (!m?.fetched_at || !counts || !Object.keys(counts).length) return null;
  let low = 0;
  let high = 0;
  for (const [kind, n] of Object.entries(counts)) {
    const r = m[`per_${KIND_TO_FORMAT[kind]}`];
    if (!r) return null;
    low += r.low * n;
    high += r.high * n;
  }
  return { low, high, sources: m.sources?.length ?? 0, fetched_at: m.fetched_at };
}

/**
 * One factual sentence that supports the fee in a counter-offer, or none.
 * Only quotes a figure when our offer is at or above it, so it never argues against us
 * or invites a higher ask. Never a promise.
 */
export function evidenceFor(s, fee, market) {
  const bench = s.research?.benchmark_fee;
  const range = marketRangeFor(s, market);
  // Market data is used only when it roughly agrees with the roster (sanity check against bad search results).
  const marketOk = range && bench && range.high >= bench * 0.25 && range.low <= bench * 4;
  const mid = range ? Math.round((range.low + range.high) / 2 / 500) * 500 : null;
  if (marketOk && fee >= mid) {
    return {
      kind: 'market',
      text: `For reference, published rates for ${s.niche ? s.niche.toLowerCase() + ' ' : ''}creators for similar content are around ₹${fmt(mid)}.`,
    };
  }
  // Quote the campaign average only when it really is an average of several creators
  // (with one or two, it is mostly this creator's own fee).
  if (bench && fee >= bench && (s.research?.peers ?? 0) >= 3) {
    return { kind: 'roster', text: `For reference, comparable content in this campaign averages about ₹${fmt(bench)} for this scope.` };
  }
  return { kind: 'none', text: '' };
}
