// GET /api/tick   header: Authorization: Bearer <CRON_SECRET>
// Called every 15 minutes by cron-job.org (and daily by Vercel Cron as a backup).
// 1. Reads new creator replies from the Gmail inbox and negotiates.
// 2. Sends reminders / marks NO_RESPONSE / retries failed offers.
// 3. Sends the manager summary once every invitation is settled.
// 4. Refreshes market research and runs the negotiation improvement loop.
//    Add ?improve=1 to run an improvement step now instead of waiting for enough outcomes.
import { tick } from '../lib/engine.js';
import { processInbox } from '../lib/inbox.js';
import { deny } from '../lib/auth.js';

export const maxDuration = 60;

export default async function handler(req, res) {
  if (deny(req, res, 'CRON_SECRET', 'authorization')) return;
  const startedAt = Date.now();
  let inbox;
  try {
    inbox = await processInbox();
  } catch (e) {
    inbox = { ok: false, error: e.message }; // still run reminders/summaries if Gmail is unreachable
  }
  try {
    return res.status(200).json({ ...(await tick({ startedAt, improve: /^(1|true)$/.test(String(req.query?.improve ?? '')) })), inbox });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message, inbox });
  }
}
