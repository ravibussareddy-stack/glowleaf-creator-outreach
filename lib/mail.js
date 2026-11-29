// Sends email through Gmail SMTP using a Google app password.
// With no credentials set, it runs in dry-run mode: nothing is sent, and the
// message is written to the outbox_dryrun log instead.
// MAIL_BCC (comma-separated) receives a blind copy of every email the system sends.
import nodemailer from 'nodemailer';
import { appendLog } from './store.js';

let transport = null;

export function bccFor(to) {
  const recipients = String(to).toLowerCase().split(',').map((s) => s.trim());
  return (process.env.MAIL_BCC || '')
    .split(',')
    .map((s) => s.trim())
    .filter((b) => b && !recipients.includes(b.toLowerCase()));
}

export async function sendMail({ to, subject, text }) {
  if (!to) throw new Error('sendMail: missing recipient');
  if (!/^\[[^\]]+\]/.test(subject)) throw new Error(`sendMail: subject must start with [INV-...]: "${subject}"`);
  const bcc = bccFor(to);

  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    await appendLog('outbox_dryrun.jsonl', { to, bcc, subject, text });
    return { dryRun: true, bcc };
  }
  transport ??= nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    pool: true,
    auth: { user, pass },
  });
  const info = await transport.sendMail({
    from: `${process.env.MAIL_FROM_NAME || 'Glowleaf Partnerships'} <${user}>`,
    to,
    bcc: bcc.length ? bcc : undefined,
    subject,
    text,
  });
  return { messageId: info.messageId, bcc };
}
