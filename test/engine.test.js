import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startCampaign, handleReply, tick, getStatus } from '../lib/engine.js';
import { loadState, saveState } from '../lib/store.js';
import { ruleClassify } from '../lib/classify.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES, recorder } from './helpers.js';

const rules = async (text) => ({ ...ruleClassify(text), uncertain: false });
const backdate = async (id, field, minutes) => {
  const st = await loadState();
  st.invites[id][field] = new Date(Date.now() - minutes * 60_000).toISOString();
  await saveState(st);
};

beforeEach(freshDataDir);

test('bad file: manager told what is wrong, nothing sent to creators', async () => {
  const { sent, mailer } = recorder();
  const invites = [...INVITES, { ...INVITES[0], invite_id: 'INV-005', creator_id: 'C999' }];
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: invites }), { mailer });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /C999/);
  assert.equal(sent.length, 0);
});

test('full campaign: confirmed, declined, no response, escalated -> one summary', async () => {
  const { sent, mailer } = recorder();
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }), { mailer });
  assert.equal(r.ok, true);
  assert.equal(r.sent, 4);
  assert.ok(sent.every((m) => /^\[INV-\d+\]/.test(m.subject)), 'every subject starts with invite id');
  assert.match(sent[0].text, /10,000/);

  // INV-001 asks for 12000 (within max 14000) then says yes -> CONFIRMED at 12000
  await handleReply({ invite_id: 'INV-001', from: 'Riya <riya@example.com>', body: 'Could you do 12000 instead?' }, { mailer, classifier: rules });
  await handleReply({ invite_id: 'INV-001', from: 'riya@example.com', body: 'Yes, works for me' }, { mailer, classifier: rules });

  // INV-002 declines
  await handleReply({ invite_id: 'INV-002', body: 'Not interested, thanks' }, { mailer, classifier: rules });

  // INV-004 asks for exclusivity -> escalation email to manager
  await handleReply({ invite_id: 'INV-004', body: 'Yes, but I want it to be exclusive' }, { mailer, classifier: rules });
  const esc = sent.find((m) => m.to === 'manager@example.com' && m.subject.includes('ESCALATION [INV-004]'));
  assert.ok(esc, 'separate escalation email for INV-004');
  assert.match(esc.subject, /^\[INV-004\]/);

  // INV-003 never replies: reminder, then NO_RESPONSE
  assert.equal(sent.filter((m) => m.subject.includes('Creator outreach summary')).length, 0, 'no summary yet');
  await backdate('INV-003', 'last_sent_at', 50);
  let t = await tick({ mailer });
  assert.equal(t.reminders, 1);
  t = await tick({ mailer });
  assert.equal(t.reminders, 0, 'only one reminder');
  await backdate('INV-003', 'reminded_at', 50);
  t = await tick({ mailer });
  assert.equal(t.noResponse, 1);

  const summaries = sent.filter((m) => m.subject.includes('Creator outreach summary'));
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].to, 'manager@example.com');
  assert.match(summaries[0].subject, /^\[INV-001, INV-002, INV-003, INV-004\] Creator outreach summary$/);
  const lines = summaries[0].text.trim().split('\n').slice(-4);
  assert.deepEqual(lines, [
    'INV-001 | CONFIRMED | 12000',
    'INV-002 | DECLINED | -',
    'INV-003 | NO_RESPONSE | -',
    'INV-004 | ESCALATED | -',
  ]);

  // Later ticks do not resend the summary
  await tick({ mailer });
  assert.equal(sent.filter((m) => m.subject.includes('Creator outreach summary')).length, 1);
});

test('over max: one come-back at max, then polite no; never offers above max', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'I want 20000, I have 200k followers and other brands pay more' }, { mailer, classifier: rules });
  assert.equal((await loadState()).invites['INV-001'].offered_fee, 14000);
  assert.match(sent.at(-1).text, /14,000/);
  await handleReply({ invite_id: 'INV-001', body: 'I still want 18000' }, { mailer, classifier: rules });
  const s = (await loadState()).invites['INV-001'];
  assert.equal(s.status, 'DECLINED');
  for (const m of sent) {
    for (const n of m.text.match(/₹[\d,]+/g) || []) assert.ok(Number(n.replace(/[₹,]/g, '')) <= 14000, `offered ${n}`);
  }
  assert.match(sent.find((m) => m.subject.includes('summary')).text, /INV-001 \| DECLINED \| -/);
});

test('over max then accepts max -> CONFIRMED at max', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'I want 20000' }, { mailer, classifier: rules });
  await handleReply({ invite_id: 'INV-001', body: 'Okay, deal' }, { mailer, classifier: rules });
  const s = (await loadState()).invites['INV-001'];
  assert.equal(s.status, 'CONFIRMED');
  assert.equal(s.confirmed_fee, 14000);
});

test('unclear twice -> declined', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'hmm let me think about it' }, { mailer, classifier: rules });
  assert.equal((await loadState()).invites['INV-001'].status, 'CLARIFYING');
  await handleReply({ invite_id: 'INV-001', body: 'maybe, depends' }, { mailer, classifier: rules });
  assert.equal((await loadState()).invites['INV-001'].status, 'DECLINED');
});

test('opt-out: no reply email, no reminders, ever', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) }), { mailer });
  const before = sent.filter((m) => m.to === 'riya@example.com').length;
  await handleReply({ invite_id: 'INV-001', body: 'Please do not email me again' }, { mailer, classifier: rules });
  await backdate('INV-001', 'last_sent_at', 500);
  await tick({ mailer });
  await handleReply({ invite_id: 'INV-001', body: 'yes actually' }, { mailer, classifier: rules });
  assert.equal(sent.filter((m) => m.to === 'riya@example.com').length, before);
  assert.equal((await loadState()).invites['INV-001'].status, 'DECLINED');
});

test('reply from the wrong address is rejected', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  const r = await handleReply({ invite_id: 'INV-001', from: 'notriya@example.com', body: 'yes' }, { mailer, classifier: rules });
  assert.equal(r.ok, false);
  assert.equal((await loadState()).invites['INV-001'].status, 'OFFERED');
});

test('re-uploading the same invite IDs is rejected', async () => {
  const { mailer } = recorder();
  const wb = makeWorkbook({ Creators: CREATORS, Invitations: INVITES });
  assert.equal((await startCampaign(wb, { mailer })).ok, true);
  const r = await startCampaign(wb, { mailer });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /already used/);
});

test('status shows who is still being chased', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'yes!' }, { mailer, classifier: rules });
  const inv = (await getStatus())[0].invitations;
  assert.deepEqual(inv.map((i) => [i.invite_id, i.still_being_chased]), [['INV-001', false], ['INV-002', true]]);
});
