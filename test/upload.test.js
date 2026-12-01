import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import handler from '../api/upload.js';
import { extractWorkbook } from '../lib/upload-input.js';
import { bccFor, sendMail } from '../lib/mail.js';
import { readLog } from '../lib/store.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES } from './helpers.js';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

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
function multipart(fileBuf, field = 'file') {
  const boundary = '----glowleafTestBoundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="roster.xlsx"\r\nContent-Type: ${XLSX_TYPE}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, fileBuf, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

let wb;
beforeEach(() => {
  freshDataDir();
  delete process.env.MAIL_BCC;
  wb = makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) });
});

test('accepts multipart/form-data upload (any file field name)', async () => {
  for (const field of ['file', 'roster']) {
    freshDataDir();
    const { body, headers } = multipart(wb, field);
    const res = fakeRes();
    await handler(fakeReq('POST', body, headers), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.sent, 1);
    assert.equal(res.body.invitations[0].line, 'INV-001 | OFFERED | -');
  }
});

test('accepts a raw .xlsx body', async () => {
  const res = fakeRes();
  await handler(fakeReq('POST', wb, { 'content-type': XLSX_TYPE }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
});

test('accepts JSON with base64 (also data: URLs)', async () => {
  const res = fakeRes();
  const body = JSON.stringify({ file_base64: `data:${XLSX_TYPE};base64,${wb.toString('base64')}` });
  await handler(fakeReq('POST', body, { 'content-type': 'application/json' }), res);
  assert.equal(res.statusCode, 200);
});

test('falls back to req.body when the platform already read the stream', async () => {
  const req = fakeReq('POST', null, { 'content-type': 'application/json' });
  req.body = { file_base64: wb.toString('base64') };
  const out = await extractWorkbook(req);
  assert.ok(out.buffer?.length > 0);
});

test('bad inputs give clear 4xx errors, never a crash', async () => {
  const cases = [
    [fakeReq('POST', null, {}), 400, /No file received/],
    [fakeReq('POST', '{oops', { 'content-type': 'application/json' }), 400, /not valid JSON/],
    [fakeReq('POST', JSON.stringify({ hello: 1 }), { 'content-type': 'application/json' }), 400, /file_base64/],
    [fakeReq('POST', Buffer.from('not excel'), { 'content-type': 'application/octet-stream' }), 422, /Creators/],
    [fakeReq('POST', multipart(Buffer.alloc(0)).body, multipart(Buffer.alloc(0)).headers), 400, /No file found/],
    [fakeReq('PUT', null, {}), 405, /POST/],
  ];
  for (const [req, code, msg] of cases) {
    const res = fakeRes();
    await handler(req, res);
    assert.equal(res.statusCode, code, JSON.stringify(res.body));
    assert.equal(res.body.ok, false);
    assert.match(res.body.errors.join(' '), msg);
  }
});

test('GET returns usage help', async () => {
  const res = fakeRes();
  await handler(fakeReq('GET', null, {}), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body.usage, /multipart/);
});

test('MAIL_BCC copies every email, except to someone already on To', async () => {
  process.env.MAIL_BCC = 'tutor@example.com, ta@example.com';
  assert.deepEqual(bccFor('creator@example.com'), ['tutor@example.com', 'ta@example.com']);
  assert.deepEqual(bccFor('Tutor@example.com'), ['ta@example.com']);
  await sendMail({ to: 'creator@example.com', subject: '[INV-001] Test', text: 'hi' });
  const [logged] = await readLog('outbox_dryrun.jsonl');
  assert.deepEqual(logged.bcc, ['tutor@example.com', 'ta@example.com']);
});

test('Gmail settings tolerate quotes and the spaces Google shows in app passwords', async () => {
  const { gmailCredentials } = await import('../lib/mail.js');
  assert.deepEqual(gmailCredentials({ GMAIL_USER: ' "Me@Gmail.com" ', GMAIL_APP_PASSWORD: '"abcd efgh ijkl mnop"\n' }), { user: 'me@gmail.com', pass: 'abcdefghijklmnop' });
  assert.equal(gmailCredentials({ GMAIL_USER: 'me@gmail.com' }), null);
});
