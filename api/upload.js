// POST /api/upload   header: x-upload-token   body: { "file_base64": "<xlsx as base64>" }
import { startCampaign } from '../lib/engine.js';
import { deny } from '../lib/auth.js';
import { usingRedis } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Use POST' });
  if (deny(req, res, 'UPLOAD_TOKEN', 'x-upload-token')) return;
  if (process.env.VERCEL && !usingRedis()) {
    // Without shared storage we would email creators but lose track of them. Refuse instead.
    return res.status(500).json({ ok: false, errors: ['Storage is not configured: add a Redis / Vercel KV store (KV_REST_API_URL, KV_REST_API_TOKEN). Nothing was sent.'] });
  }
  const b64 = req.body?.file_base64;
  if (!b64) return res.status(400).json({ ok: false, errors: ['No file received.'] });
  try {
    const out = await startCampaign(Buffer.from(b64, 'base64'));
    return res.status(out.ok ? 200 : 422).json(out);
  } catch (e) {
    return res.status(500).json({ ok: false, errors: [e.message] });
  }
}
