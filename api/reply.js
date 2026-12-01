// POST /api/reply   header: x-webhook-secret
// body: { "subject": "Re: [INV-001] Collaboration offer...", "from": "riya@example.com", "body": "Yes, happy to!" }
// Point your inbound-mail forwarder (e.g. a Google Apps Script on the Gmail inbox) at this endpoint.
import { handleReply } from '../lib/engine.js';
import { deny } from '../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Use POST' });
  if (deny(req, res, 'REPLY_WEBHOOK_SECRET', 'x-webhook-secret')) return;
  const { subject = '', from = '', body = '' } = req.body || {};
  const invite_id = req.body?.invite_id || String(subject).match(/\[(INV-[^\]]+)\]/)?.[1];
  if (!invite_id) return res.status(400).json({ ok: false, error: 'No [INV-...] found in the subject.' });
  if (!String(body).trim()) return res.status(400).json({ ok: false, error: 'Empty reply body.' });
  try {
    const out = await handleReply({ invite_id, from, body, message_id: req.body?.message_id });
    return res.status(out.ok ? 200 : 404).json(out);
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
