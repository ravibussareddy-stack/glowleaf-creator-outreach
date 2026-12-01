// Rate research from the uploaded roster itself.
//
// Each invitation's deliverables ("1 Reel and 2 Stories") are turned into
// "content units" using fixed weights (a reel = 1 unit, a story = 0.3, ...).
// The average price per unit across the upload (or across the creator's niche,
// when the niche has at least 2 creators) gives a benchmark fee for each
// invitation's scope. Comparing that benchmark with the creator's standard
// (minimum) fee tells us how much room there is, and it anchors the counter-offers.

export const UNIT_WEIGHTS = { reel: 1, video: 1, short: 0.8, post: 0.6, carousel: 0.6, story: 0.3 };
const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const KINDS = [
  [/^reel/, 'reel'],
  [/^stor/, 'story'],
  [/^video/, 'video'],
  [/^short/, 'short'],
  [/^carousel/, 'carousel'],
  [/^post/, 'post'],
];

export function parseDeliverables(text) {
  const counts = {};
  const re = /\b(\d+|a|an|one|two|three|four|five|six)\s+(?:instagram\s+|ig\s+|static\s+|youtube\s+)?(reels?|stor(?:y|ies)|videos?|shorts?|carousels?|posts?)\b/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORDS[m[1].toLowerCase()];
    const kind = KINDS.find(([r]) => r.test(m[2].toLowerCase()))[1];
    counts[kind] = (counts[kind] || 0) + n;
  }
  return counts;
}

export function contentUnits(counts) {
  const u = Object.entries(counts).reduce((sum, [k, n]) => sum + n * UNIT_WEIGHTS[k], 0);
  return u > 0 ? u : 1; // unparseable scope counts as one unit
}

const round = (n) => Math.round(n);

export function buildResearch(invites) {
  const rows = invites.map((i) => {
    const counts = parseDeliverables(i.deliverables);
    return { id: i.invite_id, niche: (i.niche || '').trim().toLowerCase(), fee: i.standard_fee, counts, units: contentUnits(counts) };
  });
  const rate = (list) => list.reduce((a, r) => a + r.fee, 0) / list.reduce((a, r) => a + r.units, 0);

  const rosterRate = rate(rows);
  const nicheRates = {};
  for (const niche of new Set(rows.map((r) => r.niche))) {
    const list = rows.filter((r) => r.niche === niche);
    if (niche && list.length >= 2) nicheRates[niche] = rate(list);
  }

  const byInvite = {};
  for (const r of rows) {
    const basis = nicheRates[r.niche] ? 'niche' : 'roster';
    const peers = basis === 'niche' ? rows.filter((x) => x.niche === r.niche).length : rows.length;
    const unitRate = nicheRates[r.niche] ?? rosterRate;
    const benchmark = round(unitRate * r.units);
    byInvite[r.id] = {
      deliverables: r.counts,
      content_units: r.units,
      unit_rate: round(unitRate),
      basis,
      peers, // how many invitations the average is based on
      benchmark_fee: benchmark,
      standard_fee: r.fee,
      standard_vs_benchmark: r.fee - benchmark, // > 0: creator's minimum is already above the benchmark
    };
  }

  return {
    byInvite,
    summary: {
      invitations: rows.length,
      unit_rate: round(rosterRate),
      per_reel: round(rosterRate * UNIT_WEIGHTS.reel),
      per_post: round(rosterRate * UNIT_WEIGHTS.post),
      per_story: round(rosterRate * UNIT_WEIGHTS.story),
      niche_unit_rates: Object.fromEntries(Object.entries(nicheRates).map(([k, v]) => [k, round(v)])),
      weights: UNIT_WEIGHTS,
    },
  };
}
