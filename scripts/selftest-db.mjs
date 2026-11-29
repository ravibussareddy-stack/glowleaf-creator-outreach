// Live self-test of storage + engine against the configured database.
// Uses GLOWLEAF_NAMESPACE=selftest so real campaign data is untouched. Sends NO email.
//   node --env-file=.env.local scripts/selftest-db.mjs
process.env.GLOWLEAF_NAMESPACE = 'selftest';
const { startCampaign, handleReply, tick, getStatus } = await import('../lib/engine.js');
const { loadState, saveState, readLog, usingPostgres } = await import('../lib/store.js');
const XLSX = await import('xlsx');

if (!usingPostgres()) throw new Error('DATABASE_URL is not set');
await saveState({ invites: {}, batches: {} }); // fresh self-test namespace

const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
  { creator_id: 'C1', name: 'Test One', email: 'one@example.com', niche: 'Skincare', standard_fee: 10000, max_fee: 14000 },
  { creator_id: 'C2', name: 'Test Two', email: 'two@example.com', niche: 'Skincare', standard_fee: 8000, max_fee: 9000 },
]), 'Creators');
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
  { invite_id: 'INV-T1', creator_id: 'C1', campaign: 'Self test', deliverables: '1 Reel and 2 Stories', post_deadline: '2026-12-15', manager_email: 'manager@example.com' },
  { invite_id: 'INV-T2', creator_id: 'C2', campaign: 'Self test', deliverables: '1 Reel', post_deadline: '2026-12-15', manager_email: 'manager@example.com' },
]), 'Invitations');

const sent = [];
const mailer = async (m) => { sent.push(m); return { dryRun: true }; };
const t0 = Date.now();
const up = await startCampaign(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { mailer });
console.log('upload:', up.ok, 'sent', up.sent, 'research per reel', up.research?.per_reel);
const r1 = await handleReply({ invite_id: 'INV-T1', from: 'one@example.com', body: 'Yes, happy to do it!' }, { mailer });
console.log('INV-T1 reply ->', r1.status, '| classified by', r1.classification?.source);
const r2 = await handleReply({ invite_id: 'INV-T2', body: 'Not interested, thanks' }, { mailer });
console.log('INV-T2 reply ->', r2.status);
console.log('tick:', JSON.stringify(await tick({ mailer })));
const st = await loadState();
console.log('persisted:', Object.values(st.invites).map((s) => `${s.invite_id}=${s.status}`).join(', '));
console.log('status batches:', (await getStatus()).length, '| feedback rows:', (await readLog('feedback.jsonl')).length);
console.log('summary email:', sent.find((m) => m.subject.includes('summary'))?.text.trim().split('\n').slice(-2).join(' / '));
console.log('emails that would have been sent:', sent.length, `| ${Date.now() - t0} ms`);
