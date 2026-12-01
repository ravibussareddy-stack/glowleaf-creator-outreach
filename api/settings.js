// GET  /api/settings              -> { master_budget }
// POST /api/settings {master_budget: 500000 | null}   (no password, like the rest of the dashboard)
import { loadState, saveState } from '../lib/store.js';
import { budgetStatus } from '../lib/budget.js';

export default async function handler(req, res) {
  const st = await loadState();
  if (req.method === 'GET') return res.status(200).json({ ok: true, settings: st.settings ?? {}, budget: budgetStatus(st) });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, errors: ['Use GET or POST.'] });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ ok: false, errors: ['Body is not valid JSON.'] }); } }
  if (!body || typeof body !== 'object') {
    const chunks = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return res.status(400).json({ ok: false, errors: ['Body is not valid JSON.'] }); }
  }
  if (!('master_budget' in body)) return res.status(400).json({ ok: false, errors: ['Send {"master_budget": <rupees>} or null to remove it.'] });
  const v = body.master_budget;
  if (v !== null && !(Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 1e10)) {
    return res.status(400).json({ ok: false, errors: ['master_budget must be a positive amount in rupees, or null.'] });
  }
  st.settings = { ...(st.settings ?? {}), master_budget: v === null ? null : Math.round(Number(v)), updated_at: new Date().toISOString() };
  await saveState(st);
  return res.status(200).json({ ok: true, settings: st.settings, budget: budgetStatus(st) });
}
