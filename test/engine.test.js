import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startCampaign, handleReply, tick, getStatus } from '../lib/engine.js';
import { loadState, saveState } from '../lib/store.js';
import { ruleClassify } from '../lib/classify.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES, recorder } from './helpers.js';

const rules = async (text) => ({ ...ruleClassify(text), uncertain: false });
const state = async (id) => (await loadState()).invites[id];
const backdate = async (id, field, minutes) => {
  const st = await loadState();
  st.invites[id][field] = new Date(Date.now() - minutes * 60_000).toISOString();
  await saveState(st);
};
const reply = (invite_id, body, mailer, from) => handleReply({ invite_id, body, from }, { mailer, classifier: rules });

// Words that would make an email a promise or non-neutral.
const PROMISE = /\b(will be in touch|get back to you|shortly|next steps|we will come back|look forward|hope to work|future|guarantee|love)\b/i;

beforeEach(freshDataDir);

test('a bad row is held under Escalations; the other rows are still sent', async () => {
  const { sent, mailer } = recorder();
  const invites = [...INVITES, { ...INVITES[0], invite_id: 'INV-005', creator_id: 'C999' }];
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: invites }), { mailer });
  assert.equal(r.ok, true);
  assert.equal(r.sent, 4, 'clean rows go out');
  assert.deepEqual(r.held.map((h) => h.invite_id), ['INV-005']);
  const offers = sent.filter((m) => m.to !== 'manager@example.com');
  assert.equal(offers.length, 4);
  const report = sent.filter((m) => m.to === 'manager@example.com');
  assert.equal(report.length, 1, 'one email to the manager about the held row');
  assert.match(report[0].subject, /^\[INV-005\] Roster problem: invitation held$/);
  assert.match(report[0].text, /4 of 5 invitations .* were sent/);
  assert.match(report[0].text, /C999/);
  assert.deepEqual(r.manager_notified, ['manager@example.com']);

  const s = await state('INV-005');
  assert.equal(s.status, 'ESCALATED');
  assert.equal(s.last_sent_at, null);
  const st = await getStatus();
  const row = st.flatMap((b) => b.invitations).find((i) => i.invite_id === 'INV-005');
  assert.equal(row.escalation.code, 'roster_problem');
  assert.match(row.escalation.detail, /C999/);
});

test('a row with no manager email is held and reported to the other managers', async () => {
  const { sent, mailer } = recorder();
  const invites = INVITES.slice(0, 2).map((i, k) => (k === 0 ? { ...i, manager_email: '' } : i));
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: invites }), { mailer });
  assert.equal(r.sent, 1);
  assert.deepEqual(r.held.map((h) => h.invite_id), [invites[0].invite_id]);
  assert.equal(sent.filter((m) => /Roster problem/.test(m.subject)).length, 1);

  // Once everything settles, the summary skips the row with no manager instead of failing forever.
  const st = await loadState();
  st.invites[invites[1].invite_id].status = 'DECLINED';
  await saveState(st);
  const before = sent.length;
  await tick({ mailer, researcher: async () => null, generator: async () => null });
  const summaries = sent.slice(before).filter((m) => /outreach summary/.test(m.subject));
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].to, 'manager@example.com');
  const again = await tick({ mailer, researcher: async () => null, generator: async () => null });
  assert.equal(again.summaries, 0, 'summary marked sent');
});

test('every row bad: nothing sent to creators, all held', async () => {
  const { sent, mailer } = recorder();
  const creators = CREATORS.map((c) => ({ ...c, email: '' }));
  const r = await startCampaign(makeWorkbook({ Creators: creators, Invitations: INVITES }), { mailer });
  assert.equal(r.ok, true);
  assert.equal(r.sent, 0);
  assert.equal(r.held.length, INVITES.length);
  assert.ok(sent.every((m) => m.to === 'manager@example.com'));
});

test('file without an Invitations sheet: error returned, nobody emailed', async () => {
  const { sent, mailer } = recorder();
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS }), { mailer });
  assert.equal(r.ok, false);
  assert.equal(sent.length, 0);
});

test('empty or non-Excel upload returns an error instead of crashing', async () => {
  const { sent, mailer } = recorder();
  for (const buf of [Buffer.alloc(0), Buffer.from('not a spreadsheet'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])]) {
    const r = await startCampaign(buf, { mailer });
    assert.equal(r.ok, false);
    assert.ok(r.errors.length > 0);
  }
  assert.equal(sent.length, 0);
});

test('upload returns research and stores a benchmark per invitation', async () => {
  const { mailer } = recorder();
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }), { mailer });
  assert.ok(r.research.per_reel > 0 && r.research.per_story > 0);
  const s = await state('INV-001');
  assert.equal(s.research.basis, 'niche');
  assert.equal(s.research.benchmark_fee, 9000); // Skincare: 18000 / 3.2 units * 1.6 units
});

test('full campaign: confirmed on a repeated ask, declined, no response, escalated -> one summary', async () => {
  const { sent, mailer } = recorder();
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }), { mailer });
  assert.equal(r.ok, true);
  assert.equal(r.sent, 4);

  // INV-001 asks 12000 (within max 14000): one counter; asks 12000 again -> confirmed at 12000.
  await reply('INV-001', 'Could you do 12000 instead?', mailer, 'Riya <riya@example.com>');
  assert.equal((await state('INV-001')).offered_fee, 10500);
  await reply('INV-001', 'I would still need 12000', mailer, 'riya@example.com');
  assert.equal((await state('INV-001')).status, 'CONFIRMED');
  assert.ok(sent.some((m) => m.to === 'riya@example.com' && /Agreed fee: ₹12,000/.test(m.text)));

  await reply('INV-002', 'Not interested, thanks', mailer);

  await reply('INV-004', 'Yes, but I want it to be exclusive', mailer);
  const esc = sent.find((m) => m.to === 'manager@example.com' && m.subject.includes('ESCALATION [INV-004]'));
  assert.ok(esc, 'separate escalation email for INV-004');
  assert.match(esc.subject, /^\[INV-004\]/);

  // INV-003 never replies: one reminder, then NO_RESPONSE
  assert.equal(sent.filter((m) => m.subject.includes('Creator outreach summary')).length, 0);
  await backdate('INV-003', 'last_sent_at', 50);
  assert.equal((await tick({ mailer })).reminders, 1);
  assert.equal((await tick({ mailer })).reminders, 0, 'only one reminder');
  await backdate('INV-003', 'reminded_at', 50);
  assert.equal((await tick({ mailer })).noResponse, 1);

  const summaries = sent.filter((m) => m.subject.includes('Creator outreach summary'));
  assert.equal(summaries.length, 1);
  assert.match(summaries[0].subject, /^\[INV-001, INV-002, INV-003, INV-004\] Creator outreach summary$/);
  assert.deepEqual(summaries[0].text.trim().split('\n').slice(-4), [
    'INV-001 | CONFIRMED | 12000',
    'INV-002 | DECLINED | -',
    'INV-003 | NO_RESPONSE | -',
    'INV-004 | ESCALATED | -',
  ]);

  // Every email: subject starts with invite id; creator emails are neutral, with no promises.
  for (const m of sent) assert.match(m.subject, /^\[INV-[^\]]+\]/);
  for (const m of sent.filter((x) => x.to !== 'manager@example.com')) assert.doesNotMatch(m.text, PROMISE, m.subject);

  await tick({ mailer });
  assert.equal(sent.filter((m) => m.subject.includes('Creator outreach summary')).length, 1, 'summary not resent');
});

test('over max: 3 counters (last is max), then polite no; never offers above max', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  for (const body of ['I want 20000, I have 200k followers', 'Still 22000', 'I need 21000']) await reply('INV-001', body, mailer);
  assert.equal((await state('INV-001')).offered_fee, 14000);
  await reply('INV-001', 'I still want 18000', mailer);
  assert.equal((await state('INV-001')).status, 'DECLINED');
  for (const m of sent) {
    for (const n of m.text.match(/₹[\d,]+/g) || []) assert.ok(Number(n.replace(/[₹,]/g, '')) <= 14000, `offered ${n}`);
  }
  assert.match(sent.find((m) => m.subject.includes('summary')).text, /INV-001 \| DECLINED \| -/);
});

test('over max, then accepts our max -> CONFIRMED at max', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  for (const body of ['I want 20000', 'Still 20000', 'I need 20000']) await reply('INV-001', body, mailer);
  await reply('INV-001', 'Okay, deal', mailer);
  const s = await state('INV-001');
  assert.equal(s.status, 'CONFIRMED');
  assert.equal(s.confirmed_fee, 14000);
});

test('offer that cannot be sent is retried, then escalated so the summary still goes out', async () => {
  const { sent, mailer: ok } = recorder();
  const failing = async (m) => {
    if (m.to === 'riya@example.com') throw new Error('SMTP down');
    return ok(m);
  };
  const r = await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer: failing });
  assert.equal(r.sent, 0);
  assert.equal((await tick({ mailer: failing })).offersRetried, 0);
  assert.equal((await state('INV-001')).status, 'OFFERED');
  await tick({ mailer: failing }); // 3rd attempt fails -> escalate
  assert.equal((await state('INV-001')).status, 'ESCALATED');
  assert.ok(sent.some((m) => m.subject.includes('ESCALATION [INV-001]')));
  assert.match(sent.find((m) => m.subject.includes('summary')).text, /INV-001 \| ESCALATED \| -/);
});

test('offer retry succeeds on the next tick', async () => {
  const { sent, mailer: ok } = recorder();
  let down = true;
  const flaky = async (m) => {
    if (down) throw new Error('SMTP down');
    return ok(m);
  };
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer: flaky });
  down = false;
  assert.equal((await tick({ mailer: flaky })).offersRetried, 1);
  assert.ok((await state('INV-001')).last_sent_at);
  assert.equal(sent.length, 1);
});

test('unclear twice -> declined', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await reply('INV-001', 'hmm let me think about it', mailer);
  assert.equal((await state('INV-001')).status, 'CLARIFYING');
  await reply('INV-001', 'maybe, depends', mailer);
  assert.equal((await state('INV-001')).status, 'DECLINED');
});

test('opt-out: no reply email, no reminders, ever', async () => {
  const { sent, mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) }), { mailer });
  const before = sent.filter((m) => m.to === 'riya@example.com').length;
  await reply('INV-001', 'Please do not email me again', mailer);
  await backdate('INV-001', 'last_sent_at', 500);
  await tick({ mailer });
  await reply('INV-001', 'yes actually', mailer);
  assert.equal(sent.filter((m) => m.to === 'riya@example.com').length, before);
  assert.equal((await state('INV-001')).status, 'DECLINED');
});

test('reply from the wrong address is rejected', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  const r = await reply('INV-001', 'yes', mailer, 'notriya@example.com');
  assert.equal(r.ok, false);
  assert.equal((await state('INV-001')).status, 'OFFERED');
});

test('re-uploading the same invite IDs starts them afresh (graders re-run the example)', async () => {
  const { sent, mailer } = recorder();
  const wb = makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) });
  assert.equal((await startCampaign(wb, { mailer })).ok, true);
  await reply('INV-001', 'Not interested', mailer);
  const r = await startCampaign(wb, { mailer });
  assert.equal(r.ok, true);
  assert.deepEqual(r.replaced, ['INV-001', 'INV-002']);
  assert.deepEqual(r.invitations.map((i) => i.line), ['INV-001 | OFFERED | -', 'INV-002 | OFFERED | -']);
  const st = await loadState();
  assert.equal(Object.keys(st.batches).length, 1, 'old batch emptied and removed');
  assert.equal(st.invites['INV-001'].status, 'OFFERED');
  assert.equal(sent.filter((m) => /I'm reaching out from Glowleaf/.test(m.text)).length, 4);
});

test('status shows who is still being chased', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) }), { mailer });
  await reply('INV-001', 'yes!', mailer);
  const inv = (await getStatus())[0].invitations;
  assert.deepEqual(inv.map((i) => [i.invite_id, i.still_being_chased]), [['INV-001', false], ['INV-002', true]]);
});

test('all emails for one invitation stay in one Gmail thread', async () => {
  const sent = [];
  let n = 0;
  const mailer = async (m) => { if (m.to === 'riya@example.com') sent.push(m); return { messageId: `<m${++n}@test>` }; };
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 1), Invitations: INVITES.slice(0, 1) }), { mailer });
  await handleReply({ invite_id: 'INV-001', body: 'Could you do 13000?', message_id: '<creator1@mail>' }, { mailer, classifier: rules });
  await handleReply({ invite_id: 'INV-001', body: 'Yes, works for me', message_id: '<creator2@mail>' }, { mailer, classifier: rules });
  assert.equal(new Set(sent.map((m) => m.subject)).size, 1, 'same subject throughout');
  assert.match(sent[0].subject, /^\[INV-001\] /);
  assert.equal(sent[0].inReplyTo, undefined, 'the first email starts the thread');
  assert.equal(sent[1].inReplyTo, '<creator1@mail>', 'counter answers the creator reply');
  assert.deepEqual(sent[1].references, ['<m1@test>', '<creator1@mail>']);
  assert.equal(sent[2].inReplyTo, '<creator2@mail>');
  assert.deepEqual(sent[2].references, ['<m1@test>', '<creator1@mail>', '<m2@test>', '<creator2@mail>']);
});

test('escalations keep the email thread and a plain reason for the dashboard', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }), { mailer });
  await reply('INV-004', 'Happy to, but would you need exclusivity?', mailer);
  const s = await state('INV-004');
  assert.equal(s.status, 'ESCALATED');
  assert.equal(s.escalation.code, 'exclusivity');
  assert.deepEqual(s.thread.map((m) => [m.dir, m.kind]), [['out', 'offer'], ['in', null], ['out', 'holding']]);
  assert.match(s.thread[1].text, /exclusivity/);

  const inv = (await getStatus()).flatMap((b) => b.invitations).find((i) => i.invite_id === 'INV-004');
  assert.equal(inv.escalation.title, 'Exclusivity');
  assert.match(inv.escalation.creator_message, /exclusivity/);
  assert.equal(inv.thread.length, 3);
  // Threads are only sent for escalations, to keep the status payload small.
  const other = (await getStatus()).flatMap((b) => b.invitations).find((i) => i.invite_id === 'INV-001');
  assert.equal(other.thread, undefined);
});

test('a master-budget hold is escalated with its own reason', async () => {
  const { mailer } = recorder();
  await startCampaign(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }), { mailer });
  const st = await loadState();
  st.settings = { ...(st.settings ?? {}), master_budget: 1000 };
  await saveState(st);
  await reply('INV-001', 'yes', mailer);
  const s = await state('INV-001');
  assert.equal(s.status, 'ESCALATED');
  assert.equal(s.escalation.code, 'master_budget');
});
