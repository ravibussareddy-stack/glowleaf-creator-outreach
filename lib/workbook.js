// Reads and validates the Glowleaf roster workbook.
// A broken file (unreadable, missing sheets or columns) returns errors and NO invitations.
// A problem in one row holds only the invitations it touches ("held", with the reasons);
// every clean invitation is returned in "invites" and still goes out.
import * as XLSX from 'xlsx';

export const CREATOR_COLS = ['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee'];
export const INVITE_COLS = ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

function toNumber(v) {
  if (typeof v === 'number') return v;
  const s = str(v).replace(/[₹,\s]/g, '');
  return s === '' ? NaN : Number(s);
}

function toDateString(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  return str(v);
}

function missingColumns(rows, cols) {
  if (!rows.length) return [];
  const have = Object.keys(rows[0]);
  return cols.filter((c) => !have.includes(c));
}

/** Parse + validate. On failure, also returns the manager emails and invite IDs we could find,
 *  so the manager can be told what is wrong. */
export function parseWorkbook(buffer) {
  const r = parseAndValidate(buffer);
  if (!r.ok) r.contacts = contactsOf(buffer);
  return r;
}

function contactsOf(buffer) {
  try {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheet = wb.Sheets.Invitations;
    if (!sheet) return { managers: [], inviteIds: [] };
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: null });
    const managers = [...new Set(rows.map((r) => str(r.manager_email).toLowerCase()).filter((e) => EMAIL_RE.test(e)))];
    const inviteIds = [...new Set(rows.map((r) => str(r.invite_id)).filter(Boolean))];
    return { managers: managers.slice(0, 5), inviteIds: inviteIds.slice(0, 20) };
  } catch {
    return { managers: [], inviteIds: [] };
  }
}

function parseAndValidate(buffer) {
  if (!buffer || !buffer.length) return { ok: false, errors: ['The uploaded file is empty.'] };
  let wb;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch (e) {
    return { ok: false, errors: [`The file could not be read as an Excel workbook (${e.message}).`] };
  }

  const errors = [];
  if (!wb.Sheets.Creators) errors.push('The workbook has no "Creators" sheet.');
  if (!wb.Sheets.Invitations) errors.push('The workbook has no "Invitations" sheet.');
  if (errors.length) return { ok: false, errors };

  const creatorRows = XLSX.utils.sheet_to_json(wb.Sheets.Creators, { defval: null, raw: true });
  const inviteRows = XLSX.utils.sheet_to_json(wb.Sheets.Invitations, { defval: null, raw: true });

  if (!creatorRows.length) errors.push('The "Creators" sheet has no creator rows.');
  if (!inviteRows.length) errors.push('The "Invitations" sheet has no invitation rows.');
  const mc = missingColumns(creatorRows, CREATOR_COLS);
  const mi = missingColumns(inviteRows, INVITE_COLS);
  if (mc.length) errors.push(`The "Creators" sheet is missing columns: ${mc.join(', ')}.`);
  if (mi.length) errors.push(`The "Invitations" sheet is missing columns: ${mi.join(', ')}.`);
  if (errors.length) return { ok: false, errors };

  // Row problems hold only the invitations they touch; the rest of the file still goes out.
  const notes = []; // problems that cannot be tied to one invitation (e.g. a row with no ID)
  const creators = new Map();
  const dupCreators = new Set();
  creatorRows.forEach((r, i) => {
    const row = i + 2; // header is row 1
    const id = str(r.creator_id);
    if (!id) return notes.push(`Creators row ${row}: creator_id is empty, so that row was ignored.`);
    if (creators.has(id)) return dupCreators.add(id);
    const problems = [];
    const email = str(r.email);
    if (!email) problems.push(`Creator ${id} has no email address.`);
    else if (!EMAIL_RE.test(email)) problems.push(`Creator ${id} has an invalid email address "${email}".`);
    const std = toNumber(r.standard_fee);
    const max = toNumber(r.max_fee);
    if (!Number.isFinite(std) || std <= 0) problems.push(`Creator ${id}: standard_fee must be a positive number.`);
    if (!Number.isFinite(max) || max <= 0) problems.push(`Creator ${id}: max_fee must be a positive number.`);
    else if (Number.isFinite(std) && max < std) problems.push(`Creator ${id}: max_fee (${max}) is below standard_fee (${std}).`);
    creators.set(id, {
      creator_id: id, name: str(r.name), email, niche: str(r.niche),
      standard_fee: Number.isFinite(std) && std > 0 ? std : null,
      max_fee: Number.isFinite(max) && max > 0 ? max : null,
      problems,
    });
  });
  for (const id of dupCreators) creators.get(id).problems.push(`Creator ${id} appears more than once on the Creators sheet.`);

  const invites = [];
  const held = [];
  const seen = new Set();
  inviteRows.forEach((r, i) => {
    const row = i + 2;
    const invId = str(r.invite_id);
    if (!invId) return notes.push(`Invitations row ${row}: invite_id is empty, so that row was ignored.`);
    if (seen.has(invId)) return notes.push(`Invitations row ${row}: ${invId} appears again; only its first row was used.`);
    seen.add(invId);
    const cid = str(r.creator_id);
    const c = creators.get(cid);
    const problems = [];
    if (!c) problems.push(`${invId} is for creator ${cid || '(blank)'}, who is not on the Creators sheet.`);
    else problems.push(...c.problems);
    const mgr = str(r.manager_email);
    if (!mgr) problems.push(`${invId} has no manager email address.`);
    else if (!EMAIL_RE.test(mgr)) problems.push(`${invId} has an invalid manager email "${mgr}".`);
    const campaign = str(r.campaign);
    if (!campaign) problems.push(`${invId} has no campaign name.`);
    const inv = {
      invite_id: invId,
      creator_id: cid,
      name: c?.name ?? '',
      email: c?.email ?? '',
      niche: c?.niche ?? '',
      campaign,
      deliverables: str(r.deliverables),
      post_deadline: toDateString(r.post_deadline),
      manager_email: EMAIL_RE.test(mgr) ? mgr : '',
      standard_fee: c?.standard_fee ?? null,
      max_fee: c?.max_fee ?? null,
    };
    if (problems.length) held.push({ ...inv, problems });
    else invites.push(inv);
  });

  return { ok: true, errors: [], invites, held, notes };
}
