import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';

export function freshDataDir() {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'glowleaf-test-'));
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  for (const k of Object.keys(process.env)) if (/^GEMINI_API_KEY\d*$/.test(k)) delete process.env[k];
  delete process.env.DATABASE_URL; // unit tests always use local files, never a real database
  delete process.env.POSTGRES_URL;
  process.env.REMINDER_AFTER_MINUTES = '45';
  process.env.NO_RESPONSE_AFTER_MINUTES = '45';
  process.env.REPLY_DELAY_MIN = '0'; // tests answer immediately
  process.env.REPLY_DELAY_MAX = '0';
  delete process.env.MAIL_SIGNER_NAME;
}

export function makeWorkbook(sheets) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

export const CREATORS = [
  { creator_id: 'C001', name: 'Riya Kapoor', email: 'riya@example.com', niche: 'Skincare', standard_fee: 10000, max_fee: 14000 },
  { creator_id: 'C002', name: 'Aarav Shah', email: 'aarav@example.com', niche: 'Skincare', standard_fee: 8000, max_fee: 9000 },
  { creator_id: 'C003', name: 'Meera Iyer', email: 'meera@example.com', niche: 'Beauty', standard_fee: 12000, max_fee: 15000 },
  { creator_id: 'C004', name: 'Kabir Rao', email: 'kabir@example.com', niche: 'Wellness', standard_fee: 9000, max_fee: 11000 },
];

const inv = (id, cid) => ({
  invite_id: id,
  creator_id: cid,
  campaign: 'Glow Serum Launch',
  deliverables: '1 Reel and 2 Stories',
  post_deadline: '2026-12-15',
  manager_email: 'manager@example.com',
});
export const INVITES = [inv('INV-001', 'C001'), inv('INV-002', 'C002'), inv('INV-003', 'C003'), inv('INV-004', 'C004')];

export function recorder() {
  const sent = [];
  return { sent, mailer: async (m) => { sent.push(m); return { dryRun: true }; } };
}
