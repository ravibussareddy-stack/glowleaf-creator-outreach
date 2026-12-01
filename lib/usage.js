// Gemini API usage and cost.
// Every Gemini call reports its token counts here (from the response's usageMetadata).
// Counts collect in memory during a request and are merged into the shared state
// ("usage" row) by the engine before it saves, so the dashboard can show API cost.
//
// Prices are list-price ESTIMATES in USD and can be set per deployment:
//   GEMINI_PRICE_INPUT_PER_M  (default 0.30)   per 1M input tokens
//   GEMINI_PRICE_OUTPUT_PER_M (default 2.50)   per 1M output tokens (incl. thinking tokens)
//   GEMINI_PRICE_GROUNDED_PER_K (default 35)   per 1,000 Google-Search-grounded requests
//   USD_INR (default 85)
// Check them against your Google AI Studio billing page; free-tier usage costs nothing.
let pending = {};

export function trackGemini(kind, meta, { grounded = false } = {}) {
  const p = (pending[kind] ??= { calls: 0, input: 0, output: 0, grounded: 0 });
  p.calls++;
  p.input += Number(meta?.promptTokenCount) || 0;
  p.output += (Number(meta?.candidatesTokenCount) || 0) + (Number(meta?.thoughtsTokenCount) || 0);
  if (grounded) p.grounded++;
}

let pendingEmails = 0;
/** Count an email the system sent (Gmail SMTP: free, but part of processing volume). */
export function trackEmail() { pendingEmails++; }

/** Merge counts gathered since the last flush into st.usage. */
export function flushUsage(st) {
  const kinds = Object.entries(pending);
  const emails = pendingEmails;
  pending = {};
  pendingEmails = 0;
  if (!kinds.length && !emails) return;
  st.usage ??= { since: new Date().toISOString(), by_kind: {} };
  st.usage.emails = (st.usage.emails ?? 0) + emails;
  for (const [kind, p] of kinds) {
    const u = (st.usage.by_kind[kind] ??= { calls: 0, input: 0, output: 0, grounded: 0 });
    for (const k of Object.keys(p)) u[k] += p[k];
  }
}

export function usageCost(usage, env = process.env) {
  const inP = Number(env.GEMINI_PRICE_INPUT_PER_M ?? 0.3);
  const outP = Number(env.GEMINI_PRICE_OUTPUT_PER_M ?? 2.5);
  const gP = Number(env.GEMINI_PRICE_GROUNDED_PER_K ?? 35);
  const fx = Number(env.USD_INR ?? 85);
  const by = usage?.by_kind ?? {};
  const rows = Object.entries(by).map(([kind, u]) => {
    const usd = (u.input / 1e6) * inP + (u.output / 1e6) * outP + (u.grounded / 1000) * gP;
    return { kind, ...u, usd: Math.round(usd * 10000) / 10000 };
  });
  const usd = rows.reduce((a, r) => a + r.usd, 0);
  // Fixed hosting/processing cost per month, if any (Vercel, Neon and Gmail are free at this volume).
  const infraInr = Number(env.INFRA_MONTHLY_INR ?? 0) || 0;
  return {
    infra_monthly_inr: infraInr,
    emails: usage?.emails ?? 0,
    total_inr: Math.round(usd * fx) + infraInr,
    since: usage?.since ?? null,
    calls: rows.reduce((a, r) => a + r.calls, 0),
    tokens: rows.reduce((a, r) => a + r.input + r.output, 0),
    usd: Math.round(usd * 100) / 100,
    inr: Math.round(usd * fx),
    by_kind: rows,
    estimate: true,
  };
}
