// Generates sample rosters in samples/ (valid + one per kind of invalid file).
//   node scripts/make-samples.mjs
import fs from 'node:fs';
import * as XLSX from 'xlsx';

const creators = [
  { creator_id: 'C001', name: 'Riya Kapoor', email: 'riya.kapoor@example.com', niche: 'Skincare', standard_fee: 10000, max_fee: 14000 },
  { creator_id: 'C002', name: 'Aarav Shah', email: 'aarav.shah@example.com', niche: 'Skincare', standard_fee: 8000, max_fee: 9000 },
  { creator_id: 'C003', name: 'Meera Iyer', email: 'meera.iyer@example.com', niche: 'Beauty', standard_fee: 12000, max_fee: 15000 },
  { creator_id: 'C004', name: 'Kabir Rao', email: 'kabir.rao@example.com', niche: 'Wellness', standard_fee: 9000, max_fee: 11000 },
];
const inv = (id, cid, deliverables) => ({ invite_id: id, creator_id: cid, campaign: 'Glow Serum Launch', deliverables, post_deadline: '2026-12-15', manager_email: 'manager@example.com' });
const invites = [inv('INV-001', 'C001', '1 Reel and 2 Stories'), inv('INV-002', 'C002', '1 Reel'), inv('INV-003', 'C003', '2 Reels and 3 Stories'), inv('INV-004', 'C004', '1 Reel and 1 Story')];

function write(file, sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
  fs.writeFileSync(`samples/${file}`, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  console.log('wrote samples/' + file);
}

write('valid-roster.xlsx', { Creators: creators, Invitations: invites });
write('invalid-missing-invitations-sheet.xlsx', { Creators: creators });
write('invalid-unknown-creator.xlsx', { Creators: creators, Invitations: [...invites, inv('INV-005', 'C999', '1 Reel')] });
write('invalid-creator-no-email.xlsx', { Creators: creators.map((c) => (c.creator_id === 'C002' ? { ...c, email: '' } : c)), Invitations: invites });
write('invalid-no-manager-email.xlsx', { Creators: creators, Invitations: invites.map((i) => (i.invite_id === 'INV-003' ? { ...i, manager_email: '' } : i)) });
