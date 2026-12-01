import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { parseHistoryFile, parseOutcome, parseDate, summariseConversation, formatOf } from '../lib/history.js';
import { importHistory, getDashboard } from '../lib/engine.js';
import { loadState, readLog } from '../lib/store.js';
import handler from '../api/history.js';
import { freshDataDir } from './helpers.js';

const SAMPLES = new URL('../samples/history/', import.meta.url);
const sample = (f) => ({ name: f, buffer: fs.readFileSync(new URL(f, SAMPLES)) });
const ALL = ['conversations.csv', 'conversations.xlsx', 'conversations.json', 'transcripts.txt', 'reply.eml', 'mailbox.mbox'];

beforeEach(freshDataDir);

test('every sample format parses into brand/creator conversations', async () => {
  const expect = {
    'conversations.csv': ['csv', 3], 'conversations.xlsx': ['xlsx', 2], 'conversations.json': ['json', 2],
    'transcripts.txt': ['txt', 2], 'reply.eml': ['eml', 1], 'mailbox.mbox': ['mbox', 1],
  };
  for (const f of ALL) {
    const { format, conversations } = await parseHistoryFile(f, sample(f).buffer, { brandHints: ['glowleaf'] });
    assert.equal(format, expect[f][0], f);
    assert.equal(conversations.length, expect[f][1], f);
    for (const c of conversations) assert.ok(c.messages.every((m) => m.role === 'brand' || m.role === 'creator'), f);
  }
});

test('counter-offers, outcomes and reply timing are extracted', async () => {
  const { conversations } = await parseHistoryFile('mailbox.mbox', sample('mailbox.mbox').buffer, { brandHints: ['glowleaf'] });
  const s = summariseConversation(conversations[0], 'mailbox.mbox');
  assert.deepEqual(conversations[0].messages.map((m) => m.role), ['brand', 'creator', 'brand', 'creator']);
  assert.equal(s.status, 'CONFIRMED');
  assert.equal(s.outcome_inferred, true);
  assert.deepEqual(s.counter_events.map((e) => [e.offer, e.ask, e.outcome]), [[11000, 13000, 'accepted']]);
  assert.deepEqual(s.reply_signals.map((r) => r.minutes_to_reply), [180, 240]);
  assert.match(s.counter_events[0].phrase, /\{fee\}/);
  assert.doesNotMatch(s.counter_events[0].phrase, /11,000/);
});

test('a lone emailed reply is the creator, not the brand', async () => {
  const { conversations } = await parseHistoryFile('reply.eml', sample('reply.eml').buffer, { brandHints: [] });
  assert.equal(conversations[0].messages[0].role, 'creator');
  assert.doesNotMatch(conversations[0].messages[0].text, /We would like to offer/, 'quoted text removed');
});

test('outcome words and date formats', () => {
  assert.equal(parseOutcome('Deal won'), 'CONFIRMED');
  assert.equal(parseOutcome('rejected'), 'DECLINED');
  assert.equal(parseOutcome('ghosted'), 'NO_RESPONSE');
  assert.equal(parseOutcome(''), null);
  assert.equal(parseDate('17/09/2026, 9:00 pm'), '2026-09-17T15:30:00.000Z'); // 9pm IST
  assert.equal(parseDate('2026-09-16 10:00'), '2026-09-16T04:30:00.000Z'); // no zone → IST
  assert.equal(parseDate('2026-09-12T04:30:00Z'), '2026-09-12T04:30:00.000Z');
  assert.equal(parseDate('not a date'), null);
});

test('format is detected from content when the extension is unknown', () => {
  assert.equal(formatOf('export', Buffer.from('[{"messages":[]}]')), 'json');
  assert.equal(formatOf('x.dat', Buffer.from('From a@b.com Sat Sep 19 10:00:00 2026\n')), 'mbox');
  assert.equal(formatOf('x', Buffer.from('Subject: hi\nFrom: a@b.com\n')), 'eml');
});

test('import feeds the signal analysis and the learning loop; duplicates are ignored', async () => {
  const r = await importHistory(ALL.map(sample));
  assert.equal(r.ok, true);
  assert.equal(r.added, 11);
  assert.ok(r.files.every((f) => !f.error), JSON.stringify(r.files));
  const again = await importHistory([sample('conversations.csv')]);
  assert.equal(again.added, 0);
  assert.equal(again.files[0].duplicates, 3);

  const st = await loadState();
  assert.equal(st.history.conversations.length, 11);
  assert.equal(st.playbook.history_events.length, 7);
  assert.ok(st.playbook.history_examples.length >= 4);

  const d = await getDashboard();
  assert.equal(d.history.conversations, 11);
  assert.equal(d.signals.n_history, 10, 'confirmed + declined conversations count as outcomes');
  assert.equal(d.signals.n, 10);
  assert.ok(d.playbook.factors.round.length > 0, 'history counters appear in factor tables');
  // Public dashboard never carries message text.
  assert.doesNotMatch(JSON.stringify(d), /Could you do 12000|not interested/i);
  // ...but the feedback log keeps it for review.
  const log = await readLog('history.jsonl');
  assert.equal(log.length, 11);
  assert.ok(log.some((e) => e.messages.some((m) => /Could you do 12000/.test(m.text))));
});

test('a bad file is reported without blocking the good ones', async () => {
  const r = await importHistory([{ name: 'empty.csv', buffer: Buffer.from('a,b\n1,2\n') }, sample('transcripts.txt')]);
  assert.equal(r.ok, true);
  assert.match(r.files[0].error, /message column/);
  assert.equal(r.files[1].added, 2);
});

// ---------- API ----------
function fakeReq(method, body, headers = {}) {
  const req = Readable.from(body == null ? [] : [body]);
  req.method = method;
  req.headers = headers;
  return req;
}
function fakeRes() {
  const res = { statusCode: 0, body: null };
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  return res;
}

test('API: JSON with several files', async () => {
  const body = JSON.stringify({ files: ['conversations.json', 'reply.eml'].map((f) => ({ name: f, file_base64: sample(f).buffer.toString('base64') })) });
  const res = fakeRes();
  await handler(fakeReq('POST', body, { 'content-type': 'application/json' }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.added, 3);
});

test('API: multipart with several files keeps their names', async () => {
  const boundary = '----h';
  const part = (f) => Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    sample(f).buffer, Buffer.from('\r\n'),
  ]);
  const body = Buffer.concat([part('conversations.csv'), part('mailbox.mbox'), Buffer.from(`--${boundary}--\r\n`)]);
  const res = fakeRes();
  await handler(fakeReq('POST', body, { 'content-type': `multipart/form-data; boundary=${boundary}` }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.files.map((f) => [f.name, f.format, f.added]), [['conversations.csv', 'csv', 3], ['mailbox.mbox', 'mbox', 1]]);
});

test('API: clear errors for no files / bad JSON / wrong method', async () => {
  for (const [req, code] of [
    [fakeReq('POST', '{oops', { 'content-type': 'application/json' }), 400],
    [fakeReq('POST', JSON.stringify({}), { 'content-type': 'application/json' }), 400],
    [fakeReq('PUT', null, {}), 405],
  ]) {
    const res = fakeRes();
    await handler(req, res);
    assert.equal(res.statusCode, code);
    assert.equal(res.body.ok, false);
  }
});
