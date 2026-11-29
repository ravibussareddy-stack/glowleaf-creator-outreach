// GET /api/tick   header: Authorization: Bearer <CRON_SECRET>
// Vercel Cron sends this header automatically when CRON_SECRET is set.
import { tick } from '../lib/engine.js';
import { deny } from '../lib/auth.js';

export default async function handler(req, res) {
  if (deny(req, res, 'CRON_SECRET', 'authorization')) return;
  try {
    return res.status(200).json(await tick());
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
