// Reply signals: how creators reply, and whether any of it predicts a deal.
//
// For every reply we keep only derived numbers (never the text): how long the
// creator took to answer our last email, when they replied (India time), how many
// words, whether they asked a question, said thanks, or named a fee.
//
// Analysis is per INVITATION (one row per creator), so a chatty creator does not
// count ten times. Outcome = 1 if the invitation ended CONFIRMED, 0 if DECLINED.
// (Escalated and no-reply invitations have no negotiation outcome and are left out.)
// Correlation is Spearman's rank correlation, which handles skewed values such as
// reply times. Labels: |r| ≥ 0.5 strong, ≥ 0.3 moderate, otherwise weak; with fewer
// than MIN_N invitations nothing is called a finding.

export const MIN_N = 8;
const TZ = 'Asia/Kolkata';

function istParts(iso) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date(iso));
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { hour: Number(get('hour')), weekday: get('weekday') };
}

/** Derived numbers for one reply. */
export function replySignal(s, body, at = new Date().toISOString()) {
  const text = String(body || '');
  const words = (text.match(/[\p{L}\p{N}]+(?:[',.][\p{L}\p{N}]+)*/gu) || []).length;
  const { hour, weekday } = istParts(at);
  const sentAt = s.last_sent_at ? Date.parse(s.last_sent_at) : null;
  return {
    at,
    minutes_to_reply: sentAt ? Math.max(0, Math.round((Date.parse(at) - sentAt) / 60_000)) : null,
    hour_ist: hour,
    weekend: weekday === 'Sat' || weekday === 'Sun',
    words,
    question: text.includes('?'),
    thanks: /\b(thanks|thank you|thx|appreciate)\b/i.test(text),
    names_fee: /(₹|rs\.?|inr)\s*\d|\b\d{1,3}(,\d{2,3})+\b|\b\d{4,6}\b|\b\d+(\.\d+)?\s?k\b/i.test(text),
    round: s.counter_rounds ?? 0,
  };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** One row per settled invitation with replies. */
export function inviteFeatures(s) {
  const r = s.reply_signals ?? [];
  if (!r.length || !['CONFIRMED', 'DECLINED'].includes(s.status)) return null;
  const first = r[0];
  const firstAsk = (s.asks ?? [])[0];
  return {
    invite_id: s.invite_id,
    deal: s.status === 'CONFIRMED' ? 1 : 0,
    first_reply_minutes: first.minutes_to_reply,
    working_hours: first.hour_ist == null ? null : first.hour_ist >= 9 && first.hour_ist < 19 ? 1 : 0,
    first_reply_hour: first.hour_ist,
    weekend: first.weekend == null ? null : first.weekend ? 1 : 0,
    avg_words: mean(r.map((x) => x.words)),
    replies: r.length,
    asked_question: r.some((x) => x.question) ? 1 : 0,
    said_thanks: r.some((x) => x.thanks) ? 1 : 0,
    first_ask_gap: !s.standard_fee ? null : firstAsk ? firstAsk / s.standard_fee - 1 : 0,
    source: s.source ?? 'live',
  };
}

function ranks(xs) {
  const idx = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(xs.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avg = (i + j) / 2 + 1; // ties share the average rank
    for (let k = i; k <= j; k++) out[idx[k][1]] = avg;
    i = j + 1;
  }
  return out;
}

export function pearson(x, y) {
  const n = x.length;
  if (n < 3) return null;
  const mx = mean(x);
  const my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null; // null when one side never varies
}
export const spearman = (x, y) => pearson(ranks(x), ranks(y));

// Two-sided p-value via Fisher's z (normal approximation).
function pValue(r, n) {
  if (r == null || n < 4) return null;
  const z = Math.abs(Math.atanh(Math.max(-0.999999, Math.min(0.999999, r)))) * Math.sqrt(n - 3);
  // erfc approximation (Abramowitz–Stegun 7.1.26)
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2));
  const erfc = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-((z / Math.SQRT2) ** 2));
  return erfc;
}

export function strength(r, n) {
  if (r == null) return 'no variation';
  if (n < MIN_N) return 'too few';
  const a = Math.abs(r);
  return a >= 0.5 ? 'strong' : a >= 0.3 ? 'moderate' : 'weak';
}

export const FEATURES = [
  ['first_reply_minutes', 'Reply speed (minutes)', 'Slower replies'],
  ['working_hours', 'Replied 9am–7pm IST', 'Replying in working hours'],
  ['weekend', 'Replied at the weekend', 'Weekend replies'],
  ['avg_words', 'Words per reply', 'Longer replies'],
  ['replies', 'Number of replies', 'More back-and-forth'],
  ['asked_question', 'Asked a question', 'Asking questions'],
  ['said_thanks', 'Said thanks', 'Saying thanks'],
  ['first_ask_gap', 'First ask above standard', 'A higher first ask'],
];

const bucket = (rows, key, fn) => {
  const m = new Map();
  for (const r of rows) {
    const b = fn(r[key]);
    if (b == null) continue;
    const g = m.get(b) ?? { value: b, n: 0, deals: 0 };
    g.n++;
    g.deals += r.deal;
    m.set(b, g);
  }
  return [...m.values()].map((g) => ({ ...g, deal_rate: Math.round((g.deals / g.n) * 100) / 100 }));
};
const hourBucket = (h) => (h == null ? null : h < 6 ? 'Night' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : h < 22 ? 'Evening' : 'Night');
const speedBucket = (m) => (m == null ? null : m <= 30 ? '≤30 min' : m <= 180 ? '30 min–3 h' : '>3 h');
const lengthBucket = (w) => (w == null ? null : w <= 8 ? 'Short (≤8 words)' : w <= 30 ? 'Medium' : 'Long (>30 words)');

/** Everything the dashboard needs about reply behaviour. */
export function analyseSignals(invites, history = []) {
  const all = [...invites.filter(Boolean), ...history.map((h) => ({ ...h, source: 'history' }))];
  const replies = all.flatMap((s) => s.reply_signals ?? []);
  const rows = all.map(inviteFeatures).filter(Boolean);
  const n = rows.length;
  const deals = rows.map((r) => r.deal);

  const features = FEATURES.map(([key, label, phrase]) => {
    const pairs = rows.filter((r) => r[key] != null);
    const r = spearman(pairs.map((p) => p[key]), pairs.map((p) => p.deal));
    const rr = r == null ? null : Math.round(r * 100) / 100;
    const p = pValue(r, pairs.length);
    return {
      key, label, phrase, n: pairs.length, r: rr,
      p: p == null ? null : Math.round(p * 1000) / 1000,
      strength: strength(r, pairs.length),
      significant: p != null && p < 0.05 && pairs.length >= MIN_N,
      mean_deal: mean(pairs.filter((x) => x.deal).map((x) => x[key])),
      mean_no_deal: mean(pairs.filter((x) => !x.deal).map((x) => x[key])),
    };
  }).sort((a, b) => Math.abs(b.r ?? 0) - Math.abs(a.r ?? 0));

  const top = features.find((f) => f.strength === 'strong' && f.significant) ?? features.find((f) => f.strength === 'strong');
  let headline;
  if (n < MIN_N) headline = `Need ${MIN_N} settled negotiations to test for links (have ${n}).`;
  else if (top) headline = `${top.phrase} → ${top.r > 0 ? 'more' : 'fewer'} deals (r = ${top.r}${top.significant ? ', significant' : ', not yet significant'}).`;
  else headline = `No strong link between reply behaviour and deals (n = ${n}).`;

  return {
    n,
    n_live: rows.filter((r) => r.source === 'live').length,
    n_history: rows.filter((r) => r.source === 'history').length,
    deal_rate: n ? Math.round(mean(deals) * 100) / 100 : null,
    replies: replies.length,
    median_minutes_to_reply: median(replies.map((r) => r.minutes_to_reply).filter((x) => x != null)),
    median_words: median(replies.map((r) => r.words)),
    busiest_window: (() => {
      const b = bucket(replies.map((r) => ({ h: r.hour_ist, deal: 0 })), 'h', hourBucket).sort((a, b2) => b2.n - a.n)[0];
      return b ? b.value : null;
    })(),
    features,
    headline,
    buckets: {
      time_of_day: bucket(rows, 'first_reply_hour', hourBucket),
      reply_speed: bucket(rows, 'first_reply_minutes', speedBucket),
      reply_length: bucket(rows, 'avg_words', lengthBucket),
    },
    min_n: MIN_N,
  };
}
