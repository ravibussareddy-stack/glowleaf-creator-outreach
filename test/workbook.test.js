import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkbook } from '../lib/workbook.js';
import { makeWorkbook, CREATORS, INVITES } from './helpers.js';

test('valid workbook parses and merges creator data into invitations', () => {
  const r = parseWorkbook(makeWorkbook({ Creators: CREATORS, Invitations: INVITES }));
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.invites.length, 4);
  assert.equal(r.invites[0].email, 'riya@example.com');
  assert.equal(r.invites[0].standard_fee, 10000);
  assert.equal(r.invites[0].max_fee, 14000);
});

test('missing sheet is reported', () => {
  const r = parseWorkbook(makeWorkbook({ Creators: CREATORS }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /Invitations/);
});

test('invitation for a creator not on the list is held, the rest still parse', () => {
  const r = parseWorkbook(makeWorkbook({ Creators: CREATORS, Invitations: [...INVITES, { ...INVITES[0], invite_id: 'INV-009', creator_id: 'C999' }] }));
  assert.equal(r.ok, true, 'one bad row does not reject the file');
  assert.equal(r.invites.length, 4);
  assert.deepEqual(r.held.map((h) => h.invite_id), ['INV-009']);
  assert.match(r.held[0].problems.join(' '), /INV-009.*C999/);
});

test('creator with no email is reported', () => {
  const creators = CREATORS.map((c) => (c.creator_id === 'C002' ? { ...c, email: '' } : c));
  const r = parseWorkbook(makeWorkbook({ Creators: creators, Invitations: INVITES }));
  assert.equal(r.ok, true);
  const h = r.held.find((x) => x.creator_id === 'C002');
  assert.match(h.problems.join(' '), /C002 has no email/);
  assert.ok(!r.invites.some((i) => i.creator_id === 'C002'));
});

test('invitation with no manager email is reported', () => {
  const invites = INVITES.map((i) => (i.invite_id === 'INV-003' ? { ...i, manager_email: '' } : i));
  const r = parseWorkbook(makeWorkbook({ Creators: CREATORS, Invitations: invites }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.held.map((x) => x.invite_id), ['INV-003']);
  assert.match(r.held[0].problems.join(' '), /INV-003 has no manager email/);
  assert.equal(r.invites.length, 3);
});

test('max fee below standard fee is reported', () => {
  const creators = CREATORS.map((c) => (c.creator_id === 'C001' ? { ...c, max_fee: 5000 } : c));
  const r = parseWorkbook(makeWorkbook({ Creators: creators, Invitations: INVITES }));
  assert.equal(r.ok, true);
  assert.match(r.held.flatMap((x) => x.problems).join(' '), /C001: max_fee/);
});

test('garbage file is reported, not thrown', () => {
  const r = parseWorkbook(Buffer.from('this is not excel'));
  assert.equal(r.ok, false);
});
