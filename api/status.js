// GET /api/status   (no password, by design)
// Returns KPIs, every upload with its invitations, the learning loop, research and API cost.
//
// Cached so the dashboard loads fast:
//   - in this function instance for 10 s (repeat requests skip the database),
//   - at Vercel's edge for 15 s, then served stale for up to 2 min while it refreshes.
// Add ?fresh=1 to bypass both (the dashboard does this right after an upload or import).
import { getDashboard } from '../lib/engine.js';

const TTL_MS = 10_000;
const cache = new Map(); // view -> { at, body }

export default async function handler(req, res) {
  const q = (k) => String(req.query?.[k] ?? new URL(req.url || '/', 'http://x').searchParams.get(k) ?? '');
  const fresh = /^(1|true)$/.test(q('fresh'));
  // ?exclude_test=1 leaves out uploads marked as test data.
  const excludeTest = /^(1|true)$/.test(q('exclude_test'));
  const view = excludeTest ? 'real' : 'all';
  const cached = cache.get(view);
  try {
    if (!fresh && cached && Date.now() - cached.at < TTL_MS) {
      res.setHeader?.('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=120');
      res.setHeader?.('X-Cache', 'instance');
      return res.status(200).json(cached.body);
    }
    const body = { ok: true, ...(await getDashboard({ excludeTest })) };
    cache.set(view, { at: Date.now(), body });
    res.setHeader?.('Cache-Control', fresh ? 'no-store' : 'public, s-maxage=15, stale-while-revalidate=120');
    return res.status(200).json(body);
  } catch (e) {
    return res.status(500).json({ ok: false, errors: [`Could not load status: ${e.message}`] });
  }
}

/** For tests: forget the instance cache. */
export const _resetCache = () => cache.clear();
