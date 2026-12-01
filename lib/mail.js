// Sends email through Gmail SMTP using a Google app password.
// With no credentials set, it runs in dry-run mode: nothing is sent, and the
// message is written to the outbox_dryrun log instead.
// MAIL_BCC (comma-separated) receives a blind copy of every email the system sends.
import nodemailer from 'nodemailer';
import { appendLog } from './store.js';

let transport = null;
let transportKey = null;

// Values pasted into a dashboard often pick up quotes or spaces. Google shows app
// passwords as "abcd efgh ijkl mnop"; the spaces are not part of the password.
const unquote = (v) => String(v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
export function gmailCredentials(env = process.env) {
  const user = unquote(env.GMAIL_USER).toLowerCase();
  const pass = unquote(env.GMAIL_APP_PASSWORD).replace(/\s+/g, '');
  return user && pass ? { user, pass } : null;
}

/** Log in to Gmail without sending anything. Returns { ok, user_hint, error? }. */
export async function verifyGmail() {
  const creds = gmailCredentials();
  if (!creds) return { ok: false, error: 'GMAIL_USER and GMAIL_APP_PASSWORD are not both set.' };
  const [name, domain] = creds.user.split('@');
  const user_hint = `${name.slice(0, 3)}…@${domain}`;
  const t = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: creds });
  try {
    await t.verify();
    return { ok: true, user_hint, password_length: creds.pass.length };
  } catch (e) {
    return { ok: false, user_hint, password_length: creds.pass.length, error: String(e.message).split('\n')[0] };
  } finally {
    t.close();
  }
}

export function bccFor(to) {
  const recipients = String(to).toLowerCase().split(',').map((s) => s.trim());
  return (process.env.MAIL_BCC || '')
    .split(',')
    .map((s) => s.trim())
    .filter((b) => b && !recipients.includes(b.toLowerCase()));
}

// inReplyTo / references thread the message under earlier ones in Gmail.
export async function sendMail({ to, subject, text, inReplyTo, references, messageId }) {
  if (!to) throw new Error('sendMail: missing recipient');
  if (!/^\[[^\]]+\]/.test(subject)) throw new Error(`sendMail: subject must start with [INV-...]: "${subject}"`);
  const bcc = bccFor(to);

  const creds = gmailCredentials();
  if (!creds) {
    await appendLog('outbox_dryrun.jsonl', { to, bcc, subject, text, inReplyTo, references });
    return { dryRun: true, bcc, messageId: messageId ?? `<dryrun.${Date.now()}.${Math.random().toString(36).slice(2)}@glowleaf.local>` };
  }
  const { user } = creds;
  if (!transport || transportKey !== `${creds.user}:${creds.pass}`) {
    transport = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: creds });
    transportKey = `${creds.user}:${creds.pass}`;
  }
  const info = await transport.sendMail({
    from: `${process.env.MAIL_FROM_NAME || 'Glowleaf Partnerships'} <${user}>`,
    to,
    bcc: bcc.length ? bcc : undefined,
    subject,
    text,
    ...(messageId ? { messageId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references?.length ? { references } : {}),
  });
  return { messageId: info.messageId, bcc };
}
