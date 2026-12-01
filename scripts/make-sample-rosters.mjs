// Sample rosters to upload on the dashboard.
//   node scripts/make-sample-rosters.mjs                         -> samples/sample-roster-demo.xlsx (example.com addresses; safe, auto-flagged as test)
//   node scripts/make-sample-rosters.mjs --to you@gmail.com --manager you@work.com --out ../my-test.xlsx
//        -> every creator uses YOUR address, so you can reply to the offers yourself
import fs from 'node:fs';
import * as XLSX from 'xlsx';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const to = arg('--to');
const manager = arg('--manager') || 'manager@example.com';
const out = arg('--out') || 'samples/sample-roster-demo.xlsx';

const creators = [
  ['C101', 'Aanya Kapoor', 'Skincare', 12000, 16000],
  ['C102', 'Kabir Mehta', 'Skincare', 9000, 11500],
  ['C103', 'Ishita Rao', 'Beauty', 15000, 19000],
  ['C104', 'Vihaan Shah', 'Beauty', 8000, 10000],
  ['C105', 'Meera Pillai', 'Wellness', 10000, 13000],
  ['C106', 'Arjun Nair', 'Wellness', 7000, 9000],
  ['C107', 'Sara Qureshi', 'Lifestyle', 14000, 18000],
  ['C108', 'Rohan Das', 'Lifestyle', 6000, 8000],
].map(([creator_id, name, niche, standard_fee, max_fee], i) => ({
  creator_id, name,
  email: to ? to : `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
  niche, standard_fee, max_fee,
}));
const scope = ['1 Reel and 2 Stories', '1 Reel', '2 Reels', '1 Reel and 1 Post', '3 Stories', '1 Reel and 2 Stories', '1 Reel and 3 Stories', '1 Post and 2 Stories'];
const prefix = to ? 'INV-S' : 'INV-D';
const invitations = creators.map((c, i) => ({
  invite_id: `${prefix}${String(i + 1).padStart(2, '0')}`, creator_id: c.creator_id,
  campaign: i < 5 ? 'Glow Serum Launch' : 'Sunscreen Summer Drop', deliverables: scope[i],
  post_deadline: i < 5 ? '2026-12-20' : '2027-01-15', manager_email: manager,
}));
const readme = [
  ['Glowleaf roster: how to use'],
  [''],
  ['1. Keep the two sheets named exactly "Creators" and "Invitations", with these column names.'],
  ['2. Creators: one row per creator. standard_fee = opening offer; max_fee = the most you approve (never exceeded).'],
  ['3. Invitations: one row per invitation; creator_id must exist on the Creators sheet; manager_email gets escalations and the summary.'],
  ['4. Upload on the dashboard (Upload & data). A bad file is rejected and nothing is sent.'],
  [to ? `5. Every creator here uses ${to}, so the offers come to you. Tick "Test upload" so it can be hidden later.` : '5. All addresses are @example.com: this file is treated as test data automatically and nobody real is emailed.'],
];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(creators), 'Creators');
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(invitations), 'Invitations');
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(readme), 'How to use');
for (const name of ['Creators', 'Invitations']) wb.Sheets[name]['!cols'] = Object.keys((name === 'Creators' ? creators : invitations)[0]).map((k) => ({ wch: Math.max(14, k.length + 4) }));
wb.Sheets['How to use']['!cols'] = [{ wch: 110 }];
const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
fs.writeFileSync(out, buf);
if (!to) { fs.mkdirSync('public/samples', { recursive: true }); fs.writeFileSync('public/samples/sample-roster-demo.xlsx', buf); } // downloadable from the dashboard
console.log('wrote', out);
