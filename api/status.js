// GET /api/status   (no password, by design)
import { getStatus } from '../lib/engine.js';

export default async function handler(req, res) {
  return res.status(200).json({ ok: true, batches: await getStatus() });
}
