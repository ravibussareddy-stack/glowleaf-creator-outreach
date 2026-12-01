// Past conversation history → feedback repo.
//
// Managers can upload earlier creator conversations in whatever form they have:
//   .csv / .tsv / .xlsx / .xls   one row per message (column names are matched loosely)
//   .json                        [{ id, messages:[{from, at, text}], outcome, final_fee }] or a flat message list
//   .txt                         transcripts ("[2026-10-02 10:00] Brand: ..." or WhatsApp "02/10/2026, 10:00 - Name: ...")
//   .eml / .mbox                 exported emails (grouped into threads by subject)
//
// Every file is turned into the same shape: conversations of brand/creator messages
// with an outcome. From each conversation we derive:
//   - reply-signal features (reply time, hour, words, thanks, questions)  → lib/signals.js
//   - counter-offer events (round, gap to the ask, what the creator did next) → playbook factors
//   - brand messages that got a "yes" → examples for Gemini when it writes new wording
// The full text goes to the feedback log (database only, never to the public dashboard).
import * as XLSX from 'xlsx';
import { simpleParser } from 'mailparser';
import { createHash } from 'node:crypto';
import { parseAmount, ruleClassify } from './classify.js';
import { replySignal } from './signals.js';

export const HISTORY_FORMATS = ['csv', 'tsv', 'xlsx', 'xls', 'json', 'txt', 'eml', 'mbox'];
export const MAX_HISTORY_FILE_BYTES = 4 * 1024 * 1024;
const OUTCOMES = ['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED'];
const BRAND_RE = /\b(brand|glowleaf|us|we|our team|manager|agent|outreach|partnerships?|company|me)\b/i;
const CREATOR_RE = /\b(creator|influencer|talent|them|client)\b/i;

const str = (v) => (v == null ? '' : String(v)).trim();
const norm = (k) => str(k).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// ---------- outcome & dates ----------
export function parseOutcome(v) {
  const t = str(v).toUpperCase().replace(/[\s-]+/g, '_');
  if (!t) return null;
  if (/CONFIRM|ACCEPT|AGREED|DEAL|WON|SIGNED|YES/.test(t)) return 'CONFIRMED';
  if (/DECLIN|REJECT|LOST|NO_DEAL|PASS|REFUS/.test(t)) return 'DECLINED';
  if (/NO_?RESP|GHOST|SILENT|NO_REPLY/.test(t)) return 'NO_RESPONSE';
  if (/ESCAL/.test(t)) return 'ESCALATED';
  return OUTCOMES.includes(t) ? t : null;
}

export function parseDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isNaN(+v) ? null : v.toISOString();
  if (typeof v === 'number') {
    // Excel serial date
    if (v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString();
    return null;
  }
  const s = str(v);
  // dd/mm/yyyy[, hh:mm] (WhatsApp / Indian format)
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
  if (m) {
    let [, d, mo, y, h = '0', mi = '0', se = '0', ap] = m;
    y = y.length === 2 ? `20${y}` : y;
    let hh = Number(h);
    if (ap && /p/i.test(ap) && hh < 12) hh += 12;
    if (ap && /a/i.test(ap) && hh === 12) hh = 0;
    // treat as India time
    return new Date(Date.UTC(+y, +mo - 1, +d, hh, +mi, +se) - 330 * 60000).toISOString();
  }
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) || !/\d:\d/.test(s) ? s : `${s.replace(' ', 'T')}+05:30`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function roleOf(sender, brandHints = []) {
  const s = str(sender).toLowerCase();
  if (!s) return null;
  if (brandHints.some((h) => h && s.includes(h))) return 'brand';
  if (/^(brand|glowleaf|us|we|manager|agent|outreach|partnerships?|company)$/.test(s) || /glowleaf/.test(s)) return 'brand';
  if (/^(creator|influencer|talent|them)$/.test(s)) return 'creator';
  if (BRAND_RE.test(s) && !CREATOR_RE.test(s)) return s.split(/\s+/).length <= 2 ? 'brand' : null;
  if (CREATOR_RE.test(s)) return 'creator';
  return null;
}

/** Fill in unknown roles: in a two-party thread, whoever speaks first is the brand (the brand starts outreach). */
function resolveRoles(messages) {
  const unknown = messages.filter((m) => !m.role);
  if (!unknown.length) return messages;
  const known = new Map(messages.filter((m) => m.role).map((m) => [m.sender, m.role]));
  const order = [...new Set(messages.map((m) => m.sender))];
  for (const m of messages) {
    if (m.role) continue;
    if (known.has(m.sender)) m.role = known.get(m.sender);
    else if (messages.some((x) => x.role === 'brand')) m.role = 'creator';
    else m.role = order[0] === m.sender ? 'brand' : 'creator';
    known.set(m.sender, m.role);
  }
  return messages;
}

function conversation(id, messages, extra = {}) {
  const msgs = resolveRoles(messages.filter((m) => str(m.text)))
    .map((m, i) => ({ ...m, i }))
    .sort((a, b) => (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : a.i - b.i))
    .map(({ i, ...m }) => m);
  return { id: str(id) || 'conversation', messages: msgs, ...extra };
}

// ---------- tabular (csv / xlsx / json rows) ----------
const COLS = {
  id: ['conversation_id', 'thread_id', 'thread', 'conversation', 'invite_id', 'creator_id', 'creator', 'creator_name', 'name', 'id'],
  sender: ['sender', 'from', 'role', 'speaker', 'author', 'direction', 'who'],
  at: ['timestamp', 'date', 'datetime', 'time', 'sent_at', 'at', 'created_at'],
  text: ['message', 'text', 'body', 'content', 'reply', 'msg'],
  outcome: ['outcome', 'status', 'result', 'final_status'],
  final_fee: ['final_fee', 'agreed_fee', 'confirmed_fee', 'fee_agreed', 'deal_fee'],
  standard_fee: ['standard_fee', 'min_fee', 'base_fee', 'opening_offer'],
  max_fee: ['max_fee', 'budget', 'max_budget'],
  niche: ['niche', 'category'],
};
const pick = (row, keys) => {
  for (const k of keys) if (row[k] != null && str(row[k]) !== '') return row[k];
  return null;
};

export function fromRows(rows) {
  const normRows = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [norm(k), v])));
  if (!normRows.length) throw new Error('no rows');
  if (!normRows.some((r) => pick(r, COLS.text))) throw new Error(`no message column (expected one of: ${COLS.text.join(', ')})`);
  const groups = new Map();
  for (const r of normRows) {
    const id = str(pick(r, COLS.id)) || 'conversation';
    if (!groups.has(id)) groups.set(id, { rows: [], meta: {} });
    const g = groups.get(id);
    g.rows.push(r);
    for (const k of ['outcome', 'final_fee', 'standard_fee', 'max_fee', 'niche']) {
      const v = pick(r, COLS[k]);
      if (v != null) g.meta[k] = v;
    }
  }
  return [...groups].map(([id, g]) =>
    conversation(id, g.rows.map((r) => {
      const sender = str(pick(r, COLS.sender));
      return { sender, role: roleOf(sender), at: parseDate(pick(r, COLS.at)), text: str(pick(r, COLS.text)) };
    }), {
      outcome: parseOutcome(g.meta.outcome),
      final_fee: Number(g.meta.final_fee) || null,
      standard_fee: Number(g.meta.standard_fee) || null,
      max_fee: Number(g.meta.max_fee) || null,
      niche: str(g.meta.niche) || null,
    }));
}

function fromJson(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : data.conversations ?? data.threads ?? data.messages ?? [data];
  if (list.length && Array.isArray(list[0]?.messages)) {
    return list.map((c, n) => {
      const sub = fromRows(c.messages.map((m) => ({ ...m, conversation_id: c.id ?? c.conversation_id ?? c.creator ?? `json-${n + 1}` })))[0];
      return {
        ...sub,
        outcome: parseOutcome(c.outcome ?? c.status) ?? sub.outcome,
        final_fee: Number(c.final_fee ?? c.agreed_fee) || null,
        standard_fee: Number(c.standard_fee) || null,
        max_fee: Number(c.max_fee) || null,
        niche: str(c.niche) || null,
      };
    });
  }
  return fromRows(list);
}

// ---------- plain-text transcripts ----------
const LINE_RES = [
  // [2026-10-02 10:00] Brand: text
  /^\[([^\]]+)\]\s*([^:]{1,60}):\s?(.*)$/,
  // 02/10/2026, 10:00 - Name: text   (WhatsApp)
  /^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)\s*[-–]\s*([^:]{1,60}):\s?(.*)$/i,
  // 2026-10-02 10:00 Brand: text
  /^(\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(?::\d{2})?)\s+([^:]{1,60}):\s?(.*)$/,
  // Brand: text
  /^()([A-Za-z][^:]{0,40}):\s?(.*)$/,
];

export function fromTranscript(text) {
  const blocks = [];
  let cur = null;
  const start = (title) => { cur = { title: title || `transcript-${blocks.length + 1}`, lines: [], outcome: null, final_fee: null, niche: null }; blocks.push(cur); };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const header = line.match(/^(?:={3,}|-{3,}|#+)\s*(?:conversation|thread|chat)?\s*:?\s*(.*?)\s*(?:={3,}|-{3,})?$/i);
    if (header && (/^(={3,}|-{3,}|#)/.test(line))) { start(header[1]); continue; }
    if (!cur) start();
    const oc = line.match(/^outcome\s*:\s*([A-Za-z_ -]+?)\s*(?:[@:at]*\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?\s*k?))?$/i);
    if (oc) { cur.outcome = parseOutcome(oc[1]); cur.final_fee = oc[2] ? parseAmount(oc[2]) : null; continue; }
    const ni = line.match(/^niche\s*:\s*(.+)$/i);
    if (ni) { cur.niche = ni[1].trim(); continue; }
    if (!line) continue;
    const re = LINE_RES.find((r) => r.test(line));
    if (re) {
      const [, ts, who, msg] = line.match(re);
      cur.lines.push({ sender: who.trim(), role: roleOf(who), at: parseDate(ts), text: msg });
    } else if (cur.lines.length) {
      cur.lines.at(-1).text += ` ${line}`; // continuation of the previous message
    }
  }
  const out = blocks.filter((b) => b.lines.length).map((b) => conversation(b.title, b.lines, { outcome: b.outcome, final_fee: b.final_fee, niche: b.niche }));
  if (!out.length) throw new Error('no "Name: message" lines found');
  return out;
}

// ---------- email ----------
const threadKey = (subject) => str(subject).replace(/^((re|fw|fwd|aw)\s*:\s*)+/i, '').replace(/\s+/g, ' ').toLowerCase() || 'email';
const stripQuoted = (t) => String(t || '').split(/\r?\n(?:On .+wrote:|-{2,}\s*Original Message|From: .+)\r?\n/)[0].split(/\r?\n/).filter((l) => !l.startsWith('>')).join('\n').trim();

async function parseEmails(buffers, brandHints) {
  const mails = [];
  for (const b of buffers) {
    const m = await simpleParser(b);
    mails.push({
      key: m.subject?.match(/\[(INV-[^\]]+)\]/)?.[1] ?? threadKey(m.subject),
      subject: m.subject,
      sender: (m.from?.value?.[0]?.address || m.from?.text || '').toLowerCase(),
      at: m.date ? m.date.toISOString() : null,
      text: stripQuoted(m.text),
    });
  }
  const isBrand = (addr) => brandHints.some((h) => h && addr.includes(h)) || /glowleaf/.test(addr);
  const groups = new Map();
  for (const m of mails) {
    if (!groups.has(m.key)) groups.set(m.key, []);
    groups.get(m.key).push({ sender: m.sender, role: null, at: m.at, text: m.text, reply: /^(re|aw)\s*:/i.test(m.subject || '') });
  }
  return [...groups].map(([k, msgs]) => {
    // Our own address marks the brand side; everyone else in the thread is the creator.
    if (msgs.some((m) => isBrand(m.sender))) for (const m of msgs) m.role = isBrand(m.sender) ? 'brand' : 'creator';
    // A lone reply ("Re: ...") with no brand message is the creator answering us.
    else if (new Set(msgs.map((m) => m.sender)).size === 1 && msgs[0].reply) for (const m of msgs) m.role = 'creator';
    return conversation(k, msgs.map(({ reply, ...m }) => m));
  });
}

export function splitMbox(text) {
  return String(text).split(/^From .*$/m).map((s) => s.replace(/^\r?\n/, '')).filter((s) => s.trim()).map((s) => Buffer.from(s.replace(/^>From /gm, 'From ')));
}

// ---------- entry point ----------
export function formatOf(name, buf) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (HISTORY_FORMATS.includes(ext)) return ext;
  const head = buf.subarray(0, 64).toString('utf8');
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'xlsx';
  if (/^\s*[[{]/.test(head)) return 'json';
  if (/^From .+\d{4}/.test(head)) return 'mbox';
  if (/^(Received|From|Return-Path|Message-ID|MIME-Version|Subject):/im.test(head)) return 'eml';
  return 'txt';
}

/** Parse one uploaded file into conversations. Throws with a readable message if it can't. */
export async function parseHistoryFile(name, buf, { brandHints = [] } = {}) {
  if (!buf?.length) throw new Error('empty file');
  if (buf.length > MAX_HISTORY_FILE_BYTES) throw new Error(`file is larger than ${MAX_HISTORY_FILE_BYTES / 1024 / 1024} MB`);
  const format = formatOf(name, buf);
  let convs;
  if (format === 'xlsx' || format === 'xls') {
    const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
    convs = wb.SheetNames.flatMap((s) => {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[s], { defval: '' });
      try { return fromRows(rows); } catch { return []; }
    });
    if (!convs.length) throw new Error('no sheet with a message column');
  } else if (format === 'csv' || format === 'tsv') {
    const wb = XLSX.read(buf.toString('utf8'), { type: 'string', raw: true, FS: format === 'tsv' ? '\t' : ',' });
    convs = fromRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' }));
  } else if (format === 'json') {
    convs = fromJson(buf.toString('utf8'));
  } else if (format === 'eml') {
    convs = await parseEmails([buf], brandHints);
  } else if (format === 'mbox') {
    convs = await parseEmails(splitMbox(buf.toString('utf8')), brandHints);
  } else {
    convs = fromTranscript(buf.toString('utf8'));
  }
  return { format, conversations: convs.filter((c) => c.messages.length) };
}

// ---------- what we learn from a conversation ----------
/** Outcome given in the file, or read from the last creator message. */
export function inferOutcome(c) {
  if (c.outcome) return { outcome: c.outcome, inferred: false };
  const lastCreator = [...c.messages].reverse().find((m) => m.role === 'creator');
  if (!lastCreator) return { outcome: 'NO_RESPONSE', inferred: true };
  const r = ruleClassify(lastCreator.text);
  if (r.optout || r.intent === 'decline') return { outcome: 'DECLINED', inferred: true };
  if (r.intent === 'accept') return { outcome: 'CONFIRMED', inferred: true };
  const lastBrand = [...c.messages].reverse().find((m) => m.role === 'brand');
  if (lastBrand && /\bconfirm(s|ed)?\b.*\b(agreed|details|fee)\b/i.test(lastBrand.text)) return { outcome: 'CONFIRMED', inferred: true };
  return { outcome: null, inferred: true };
}

/** Reply signals in the same shape lib/signals.js stores for live replies. */
export function historySignals(c) {
  const out = [];
  let lastBrand = null;
  for (const m of c.messages) {
    if (m.role === 'brand') { lastBrand = m; continue; }
    if (!lastBrand) continue;
    const sig = replySignal({ last_sent_at: lastBrand.at, counter_rounds: 0 }, m.text, m.at ?? lastBrand.at ?? new Date().toISOString());
    if (!m.at) { sig.minutes_to_reply = null; sig.hour_ist = null; sig.weekend = null; }
    out.push(sig);
  }
  return out;
}

/** Counter-offers the brand made, and what the creator did next. */
export function historyCounterEvents(c) {
  const events = [];
  let ask = null;
  let round = 0;
  for (let i = 0; i < c.messages.length; i++) {
    const m = c.messages[i];
    const amount = parseAmount(m.text);
    if (m.role === 'creator') {
      if (amount) ask = amount;
      continue;
    }
    if (!amount || !ask || amount >= ask) continue; // only a brand offer below a standing ask is a counter
    round++;
    const next = c.messages.slice(i + 1).find((x) => x.role === 'creator');
    let outcome = 'no_reply';
    if (next) {
      const r = ruleClassify(next.text);
      outcome = r.intent === 'accept' && !(r.amount && r.amount > amount) ? 'accepted'
        : r.intent === 'counter' || (r.amount && r.amount > amount) ? 'countered'
          : r.intent === 'decline' || r.optout ? 'lost' : 'countered';
    }
    events.push({
      variant: 'history', kind: 'counter', round, offer: amount, ask,
      gap: Math.round(((ask - amount) / ask) * 1000) / 1000,
      vs_benchmark: null, niche: (c.niche || 'n/a').toLowerCase(), evidence: 'none', outcome,
      // wording that got a yes (numbers replaced) → example for the learning loop
      phrase: outcome === 'accepted' ? m.text.replace(/(₹|rs\.?|inr)?\s?\d[\d,]*(\.\d+)?\s?k?/gi, '{fee}').slice(0, 300) : null,
    });
  }
  return events;
}

export function conversationHash(c) {
  return createHash('sha1').update(JSON.stringify(c.messages.map((m) => [m.role, m.at, m.text]))).digest('hex').slice(0, 16);
}

/** The compact, text-free record kept for analysis. */
export function summariseConversation(c, file) {
  const { outcome, inferred } = inferOutcome(c);
  return {
    hash: conversationHash(c),
    id: c.id,
    file,
    status: outcome,
    outcome_inferred: inferred,
    confirmed_fee: outcome === 'CONFIRMED' ? c.final_fee ?? null : null,
    standard_fee: c.standard_fee ?? null,
    max_fee: c.max_fee ?? null,
    niche: c.niche ?? null,
    messages: c.messages.length,
    asks: c.messages.filter((m) => m.role === 'creator').map((m) => parseAmount(m.text)).filter(Boolean),
    reply_signals: historySignals(c),
    counter_events: historyCounterEvents(c),
  };
}
