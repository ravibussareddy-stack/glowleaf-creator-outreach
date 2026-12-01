// POST /api/history — import past creator conversations into the feedback repo (no password, like upload).
// Accepts multipart/form-data with one or more files, or JSON:
//   { "files": [ { "name": "chats.csv", "file_base64": "..." }, ... ] }   or   { "name": "...", "file_base64": "..." }
// Formats: .csv .tsv .xlsx .xls .json .txt .eml .mbox
// GET /api/history — usage help.
import Busboy from 'busboy';
import { importHistory } from '../lib/engine.js';
import { hasSharedStorage } from '../lib/store.js';
import { HISTORY_FORMATS, MAX_HISTORY_FILE_BYTES } from '../lib/history.js';

export const maxDuration = 60;

export const HISTORY_USAGE =
  `Send past conversations as multipart/form-data (one or more files) or JSON {"files":[{"name":"chats.csv","file_base64":"..."}]}. ` +
  `Formats: ${HISTORY_FORMATS.map((f) => '.' + f).join(' ')}. Up to ${MAX_HISTORY_FILE_BYTES / 1024 / 1024} MB per file. ` +
  'Tables need a message column (message/text/body) and ideally conversation_id, sender (brand/creator), timestamp, outcome, final_fee.';

async function readRaw(req) {
  const chunks = [];
  try {
    for await (const c of req) chunks.push(Buffer.from(c));
  } catch { /* already consumed */ }
  return Buffer.concat(chunks);
}

function multipartFiles(raw, headers) {
  return new Promise((resolve) => {
    let bb;
    try {
      bb = Busboy({ headers, limits: { fileSize: MAX_HISTORY_FILE_BYTES + 1, files: 20 } });
    } catch {
      return resolve([]);
    }
    const files = [];
    let pending = 0;
    let closed = false;
    const done = () => closed && pending === 0 && resolve(files);
    bb.on('file', (_field, stream, info) => {
      pending++;
      const parts = [];
      stream.on('data', (d) => parts.push(d));
      stream.on('end', () => {
        files.push({ name: info?.filename || 'upload', buffer: Buffer.concat(parts) });
        pending--;
        done();
      });
    });
    bb.on('close', () => { closed = true; done(); });
    bb.on('error', () => resolve(files));
    bb.end(raw);
  });
}

const b64 = (v) => Buffer.from(String(v).replace(/^data:[^,]*,/, ''), 'base64');

export async function extractHistoryFiles(req) {
  const type = String(req.headers?.['content-type'] || '');
  const raw = await readRaw(req);
  if (type.startsWith('multipart/form-data')) {
    const files = (await multipartFiles(raw, req.headers)).filter((f) => f.buffer.length);
    return files.length ? { files } : { error: 'No files found in the form upload.' };
  }
  let body = req.body;
  if (raw.length) {
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return { error: 'Body is not valid JSON. ' + HISTORY_USAGE };
    }
  } else if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return { error: 'Body is not valid JSON.' }; }
  }
  const list = Array.isArray(body?.files) ? body.files : body?.file_base64 ? [body] : null;
  if (!list?.length) return { error: 'No files received. ' + HISTORY_USAGE };
  const files = list.map((f, i) => ({ name: String(f.name || `file-${i + 1}`), buffer: b64(f.file_base64 ?? f.data ?? f.content ?? '') }));
  return { files };
}

export default async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ ok: true, usage: HISTORY_USAGE, formats: HISTORY_FORMATS });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, errors: ['Use POST to import conversation history.'] });
  if (process.env.VERCEL && !hasSharedStorage()) {
    return res.status(500).json({ ok: false, errors: ['Storage is not configured (DATABASE_URL). Nothing was imported.'] });
  }
  try {
    const input = await extractHistoryFiles(req);
    if (input.error) return res.status(400).json({ ok: false, errors: [input.error] });
    const out = await importHistory(input.files);
    return res.status(out.ok ? 200 : 422).json({ ...out, errors: out.files.filter((f) => f.error).map((f) => `${f.name}: ${f.error}`) });
  } catch (e) {
    return res.status(500).json({ ok: false, errors: [`Unexpected error: ${e.message}. Nothing was imported.`] });
  }
}
