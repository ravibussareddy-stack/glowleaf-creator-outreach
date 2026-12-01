// POST /api/upload  — start outreach for a roster (no password, by design).
// Accepts multipart/form-data, a raw .xlsx body, or JSON {"file_base64": "..."}.
// GET /api/upload   — returns usage help. ?check=gmail tests the Gmail login (sends nothing).
import { startCampaign } from '../lib/engine.js';
import { hasSharedStorage } from '../lib/store.js';
import { extractWorkbook, USAGE } from '../lib/upload-input.js';
import { geminiKeys } from '../lib/classify.js';
import { verifyGmail } from '../lib/mail.js';

export const maxDuration = 60;

// Which settings the server can see (yes/no only, never values).
function configCheck() {
  const e = process.env;
  const gmail = !!(e.GMAIL_USER && e.GMAIL_APP_PASSWORD);
  return {
    email_delivery: gmail ? 'gmail' : 'dry-run: GMAIL_USER and GMAIL_APP_PASSWORD are not both set, so no email is actually sent',
    gmail_user_set: !!e.GMAIL_USER,
    gmail_app_password_set: !!e.GMAIL_APP_PASSWORD,
    gemini_keys: geminiKeys().length,
    database: hasSharedStorage(),
    cron_secret_set: !!e.CRON_SECRET,
    bcc_set: !!e.MAIL_BCC,
  };
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    // GET /api/upload?check=gmail logs in to Gmail (sends nothing) to diagnose email problems.
    if (req.query?.check === 'gmail') return res.status(200).json({ ok: true, gmail_login: await verifyGmail() });
    return res.status(200).json({ ok: true, usage: USAGE, config: configCheck(), template_columns: {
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
    // ?test=1 marks the upload as test data (it can then be hidden on the dashboard).
    const test = /^(1|true|yes)$/i.test(String(req.query?.test ?? new URL(req.url || '/', 'http://x').searchParams.get('test') ?? ''));
    const out = await startCampaign(input.buffer, { test });
    return res.status(out.ok ? 200 : 422).json({ ...out, email_delivery: configCheck().email_delivery });
  } catch (e) {
    return res.status(500).json({ ok: false, sent: 0, errors: [`Unexpected error: ${e.message}. Nothing further was sent.`] });
  }
}
