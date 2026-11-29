// Sends email through Gmail SMTP using a Google app password.
// With no credentials set, it runs in dry-run mode: nothing is sent, and the
// message is written to outbox_dryrun.jsonl in the data directory.
import nodemailer from 'nodemailer';
import { appendLog } from './store.js';

let transport = null;

export async function sendMail({ to, subject, text }) {
  if (!to) throw new Error('sendMail: missing recipient');
  if (!/^\[INV-[^\]]+\]/.test(subject)) throw new Error(`sendMail: subject must start with [INV-...]: "${subject}"`);

  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    await appendLog('outbox_dryrun.jsonl', { to, subject, text });
    return { dryRun: true };
  }
  transport ??= nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
  });
  const info = await transport.sendMail({
    from: `${process.env.MAIL_FROM_NAME || 'Glowleaf Partnerships'} <${user}>`,
    to,
    subject,
    text,
  });
  return { messageId: info.messageId };
}
