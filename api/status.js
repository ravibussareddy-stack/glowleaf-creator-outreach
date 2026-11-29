// GET /api/status   header: x-upload-token
import { getStatus } from '../lib/engine.js';
import { deny } from '../lib/auth.js';

export default async function handler(req, res) {
  if (deny(req, res, 'UPLOAD_TOKEN', 'x-upload-token')) return;
  return res.status(200).json({ ok: true, batches: await getStatus() });
}
