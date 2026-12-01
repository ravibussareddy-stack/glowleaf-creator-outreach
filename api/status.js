// GET /api/status   (no password, by design)
// Returns KPIs, every upload with its invitations, the negotiation learning loop and research.
import { getDashboard } from '../lib/engine.js';

export default async function handler(req, res) {
  try {
    return res.status(200).json({ ok: true, ...(await getDashboard()) });
  } catch (e) {
    return res.status(500).json({ ok: false, errors: [`Could not load status: ${e.message}`] });
  }
}
