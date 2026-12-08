// Reads creator replies straight from the Gmail inbox over IMAP, using the same
// GMAIL_USER + GMAIL_APP_PASSWORD that sends the emails. Runs on every /api/tick.
//
// - Looks at recent INBOX messages whose subject carries an [INV-...] tag.
// - Skips our own messages (e.g. summaries when the manager address is the same Gmail).
// - Remembers processed Message-IDs in the app's state, so a reply is handled once,
//   and never changes the mailbox (no read/unread flags touched).
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { handleReply } from './engine.js';
import { loadState, saveState } from './store.js';

const LOOKBACK_DAYS = 14;

// A person doesn't answer within seconds. Each reply waits a few minutes before it is
// handled (REPLY_DELAY_MIN..REPLY_DELAY_MAX minutes, picked per message so it varies, e.g. 3 and 9).
// Default 0 = answer on the next tick (currently off for testing).
export function replyDelayMinutes(messageId, env = process.env) {
  const lo = Math.max(0, Number(env.REPLY_DELAY_MIN ?? 0));
  const hi = Math.max(lo, Number(env.REPLY_DELAY_MAX ?? 0));
  let h = 0;
  for (const ch of String(messageId)) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return lo + (h % (hi - lo + 1));
}
const INVITE_RE = /\[(INV-[^\]\s]+)\]/;

/** Keep only the new text of a reply, not the quoted thread below it. */
export function stripQuoted(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const t = line.trim();
    // Gmail often wraps "On Tue, 1 Dec 2026 at 2:28 PM Name <\nemail> wrote:" over 2-3 lines.
    const header = /^On\s.+/.test(t) && lines.slice(i, i + 3).some((l) => /\bwrote:\s*$/.test(l.trim()));
    if (header || /^-{2,}\s*Original Message/i.test(t) || /^From:\s/.test(t) || /^_{5,}$/.test(t)) break;
    if (t.startsWith('>')) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

function gmailClient() {
  return new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
    logger: false,
  });
}

/**
 * @param opts.client  an ImapFlow-compatible client (tests inject a fake)
 * @param opts.handle  reply handler (defaults to the engine's handleReply)
 */
export async function processInbox({ client, handle = handleReply } = {}) {
  const user = (process.env.GMAIL_USER || '').toLowerCase();
  if (!client && (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD)) {
    return { ok: true, skipped: 'no Gmail credentials', processed: 0, results: [] };
  }
  const imap = client ?? gmailClient();
  const results = [];
  await imap.connect();
  const lock = await imap.getMailboxLock('INBOX');
  try {
    const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
    let uids;
    try {
      uids = await imap.search({ gmraw: `subject:INV newer_than:${LOOKBACK_DAYS}d` }, { uid: true });
    } catch {
      uids = await imap.search({ since }, { uid: true }); // non-Gmail servers
    }

    // Headers only, in one round trip; read the state once. Already-handled messages are
    // skipped without downloading them or reloading the state (this kept the check slow).
    const done = (await loadState()).inbox_processed ?? {};
    const fresh = [];
    if (uids?.length) {
      for await (const m of imap.fetch(uids, { envelope: true }, { uid: true })) {
        const invite_id = (m.envelope?.subject || '').match(INVITE_RE)?.[1];
        if (!invite_id) continue;
        const messageId = m.envelope?.messageId || `uid-${m.uid}`;
        if (!done[messageId]) fresh.push({ uid: m.uid, invite_id, messageId, envelope: m.envelope });
      }
    }

    for (const { uid, invite_id, messageId, envelope } of fresh) {
      const sentAt = envelope?.date ? new Date(envelope.date).getTime() : null;
      const wait = replyDelayMinutes(messageId);
      if (sentAt && Date.now() - sentAt < wait * 60_000) {
        results.push({ invite_id, waiting: `${wait} min human-like delay` }); // not marked: handled on a later tick
        continue;
      }
      const msg = await imap.fetchOne(uid, { envelope: true, source: true }, { uid: true });
      if (!msg) continue;

      const mail = await simpleParser(msg.source);
      const from = (mail.from?.value?.[0]?.address || '').toLowerCase();
      let outcome;
      if (!from || from === user) {
        outcome = { skipped: 'own message' };
      } else {
        const body = stripQuoted(mail.text || '');
        if (!body) {
          outcome = { skipped: 'empty reply' };
        } else {
          try {
            const r = await handle({ invite_id, from, body, message_id: envelope?.messageId });
            outcome = r.ok ? { status: r.status, ignored: !!r.ignored } : { rejected: r.error };
          } catch (e) {
            results.push({ invite_id, from, error: e.message }); // not marked: retried next tick
            continue;
          }
        }
      }

      // Re-load: handleReply saved its own changes to state.
      const latest = await loadState();
      latest.inbox_processed ??= {};
      latest.inbox_processed[messageId] = new Date().toISOString();
      // Forget entries older than the lookback window.
      for (const [id, at] of Object.entries(latest.inbox_processed)) {
        if (Date.parse(at) < since.getTime() - 86_400_000) delete latest.inbox_processed[id];
      }
      await saveState(latest);
      results.push({ invite_id, from, ...outcome });
    }
  } finally {
    lock.release();
    await imap.logout().catch(() => {});
  }
  return { ok: true, processed: results.length, results };
}
