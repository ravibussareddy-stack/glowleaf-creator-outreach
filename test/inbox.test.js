import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { processInbox, stripQuoted } from '../lib/inbox.js';
import { startCampaign } from '../lib/engine.js';
import { loadState } from '../lib/store.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES, recorder } from './helpers.js';

function fakeImap(messages) {
  return {
    connect: async () => {},
    logout: async () => {},
    getMailboxLock: async () => ({ release() {} }),
    search: async () => messages.map((m) => m.uid),
    fetched: 0, // full downloads, to check handled messages are not downloaded again
    async *fetch(uids) {
      for (const uid of uids) {
        const m = messages.find((x) => x.uid === uid);
        if (m) yield { uid, envelope: { subject: m.subject, messageId: m.messageId } };
      }
    },
    async fetchOne(uid) {
      this.fetched++;
      const m = messages.find((x) => x.uid === uid);
      const source =
        `From: ${m.from}\r\nTo: glowleaf@example.com\r\nSubject: ${m.subject}\r\nMessage-ID: ${m.messageId}\r\n` +
        `Content-Type: text/plain; charset=utf-8\r\n\r\n${m.text.replace(/\n/g, '\r\n')}\r\n`;
      return { envelope: { subject: m.subject, messageId: m.messageId }, source: Buffer.from(source) };
    },
  };
}

beforeEach(async () => {
  freshDataDir();
  process.env.GMAIL_USER = 'glowleaf@example.com'; // our own address (no password: mail stays in dry-run)
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) }), { mailer });
});

test('stripQuoted keeps only the new reply text', () => {
  const t = 'Yes, happy to!\n\nOn Mon, 1 Dec 2026, Glowleaf <g@example.com> wrote:\n> We are writing to invite you\n> Fee: 10000';
  assert.equal(stripQuoted(t), 'Yes, happy to!');
  assert.equal(stripQuoted('12000 please\n> quoted line'), '12000 please');
});

test('creator reply in the inbox is negotiated, and handled only once', async () => {
  const msgs = [{
    uid: 1, messageId: '<a1@mail>', from: 'Riya Kapoor <riya@example.com>',
    subject: 'Re: [INV-001] Collaboration invitation: Glow Serum Launch',
    text: 'Yes, happy to do it!\n\nOn Mon, Glowleaf wrote:\n> Fee: 10000',
  }];
  const r = await processInbox({ client: fakeImap(msgs) });
  assert.equal(r.processed, 1);
  assert.equal(r.results[0].status, 'CONFIRMED');
  assert.equal((await loadState()).invites['INV-001'].confirmed_fee, 10000);

  const client = fakeImap(msgs);
  const again = await processInbox({ client });
  assert.equal(again.processed, 0, 'same message is not processed twice');
  assert.equal(client.fetched, 0, 'a handled message is not downloaded again');
});

test('own messages, untagged mail and strangers are not acted on', async () => {
  const msgs = [
    { uid: 1, messageId: '<own@mail>', from: 'glowleaf@example.com', subject: '[INV-001] ESCALATION [INV-001] - creator request', text: 'needs your decision' },
    { uid: 4, messageId: '<sum@mail>', from: 'glowleaf@example.com', subject: '[INV-001, INV-002] Creator outreach summary', text: 'INV-001 | ...' },
    { uid: 2, messageId: '<news@mail>', from: 'news@example.com', subject: 'Weekly newsletter', text: 'hello' },
    { uid: 3, messageId: '<x@mail>', from: 'stranger@example.com', subject: 'Re: [INV-002] Collaboration invitation', text: 'yes' },
  ];
  const r = await processInbox({ client: fakeImap(msgs) });
  assert.deepEqual(r.results.map((x) => x.skipped || x.rejected || x.status), ['own message', 'Sender does not match the creator on INV-002.']);
  const st = await loadState();
  assert.equal(st.invites['INV-001'].status, 'OFFERED');
  assert.equal(st.invites['INV-002'].status, 'OFFERED');
});

test('a handler crash leaves the message for the next tick', async () => {
  const msgs = [{ uid: 1, messageId: '<c@mail>', from: 'riya@example.com', subject: 'Re: [INV-001] x', text: 'yes' }];
  const r = await processInbox({ client: fakeImap(msgs), handle: async () => { throw new Error('boom'); } });
  assert.equal(r.results[0].error, 'boom');
  const r2 = await processInbox({ client: fakeImap(msgs) });
  assert.equal(r2.results[0].status, 'CONFIRMED');
});

test('no Gmail credentials: skipped cleanly', async () => {
  delete process.env.GMAIL_USER;
  const r = await processInbox();
  assert.equal(r.skipped, 'no Gmail credentials');
});

test('Gmail reply header wrapped over two lines is removed', async () => {
  const { stripQuoted } = await import('../lib/inbox.js');
  const body = 'I would like 28000 in fees\n\nOn Tue, Dec 1, 2026 at 2:28 PM Glowleaf Partnerships <\nbdsravitejareddy09@gmail.com> wrote:\n> Dear Ravi,';
  assert.equal(stripQuoted(body), 'I would like 28000 in fees');
});
