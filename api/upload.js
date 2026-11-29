// POST /api/upload  — start outreach for a roster (no password, by design).
// Accepts multipart/form-data, a raw .xlsx body, or JSON {"file_base64": "..."}.
// GET /api/upload   — returns usage help.
import { startCampaign } from '../lib/engine.js';
import { hasSharedStorage } from '../lib/store.js';
import { extractWorkbook, USAGE } from '../lib/upload-input.js';

export const maxDuration = 60;

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, usage: USAGE, template_columns: {
      Creators: ['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee'],
      Invitations: ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'],
    } });
  }
  if (req.method !== 'POST') return res.status(405).json({ ok: false, errors: ['Use POST to upload a roster.'] });
  if (process.env.VERCEL && !hasSharedStorage()) {
    // Without shared storage we would email creators but lose track of them. Refuse instead.
    return res.status(500).json({ ok: false, errors: ['Storage is not configured: connect a Neon Postgres database (DATABASE_URL). Nothing was sent.'] });
  }
  try {
    const input = await extractWorkbook(req);
    if (input.error) return res.status(400).json({ ok: false, sent: 0, errors: [input.error] });
    const out = await startCampaign(input.buffer);
    return res.status(out.ok ? 200 : 422).json(out);
  } catch (e) {
    return res.status(500).json({ ok: false, sent: 0, errors: [`Unexpected error: ${e.message}. Nothing further was sent.`] });
  }
}
