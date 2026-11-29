// Gets the roster .xlsx out of an upload request, whatever form it arrives in:
//   1. multipart/form-data   (any file field, e.g. curl -F "file=@roster.xlsx")
//   2. raw body              (Content-Type: application/vnd.openxmlformats-... or application/octet-stream)
//   3. JSON                  ({"file_base64": "..."}; also accepts "file", "data", "content", data: URLs)
import Busboy from 'busboy';

export const USAGE =
  'Send the roster .xlsx (sheets "Creators" and "Invitations") as multipart/form-data with a file field ' +
  '(e.g. curl -F "file=@roster.xlsx" <url>/api/upload), as the raw request body, or as JSON {"file_base64": "<base64>"}.';

async function readRaw(req) {
  const chunks = [];
  try {
    for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : Buffer.from(c));
  } catch {
    /* stream already consumed by the platform; fall back to req.body */
  }
  return Buffer.concat(chunks);
}

function fromMultipart(raw, headers) {
  return new Promise((resolve) => {
    let bb;
    try {
      bb = Busboy({ headers, limits: { fileSize: 10 * 1024 * 1024 } });
    } catch {
      return resolve(null);
    }
    let file = null;
    let pending = 0;
    let closed = false;
    const done = () => closed && pending === 0 && resolve(file);
    bb.on('file', (_name, stream) => {
      pending++;
      const parts = [];
      stream.on('data', (d) => parts.push(d));
      stream.on('end', () => {
        if (!file && parts.length) file = Buffer.concat(parts);
        pending--;
        done();
      });
    });
    bb.on('field', (name, val) => {
      if (!file && /base64|file/i.test(name) && val) file = Buffer.from(String(val).replace(/^data:[^,]*,/, ''), 'base64');
    });
    bb.on('close', () => {
      closed = true;
      done();
    });
    bb.on('error', () => resolve(null));
    bb.end(raw);
  });
}

/** @returns {Promise<{buffer?: Buffer, error?: string}>} */
export async function extractWorkbook(req) {
  const ct = String(req.headers?.['content-type'] || '').toLowerCase();
  let raw = await readRaw(req);
  if (!raw.length && req.body != null) {
    raw = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  }
  if (!raw.length) return { error: `No file received. ${USAGE}` };

  if (ct.includes('multipart/form-data')) {
    const f = await fromMultipart(raw, req.headers);
    return f?.length ? { buffer: f } : { error: `No file found in the multipart upload. ${USAGE}` };
  }
  if (ct.includes('application/json') || ct.includes('text/plain')) {
    let j;
    try {
      j = JSON.parse(raw.toString('utf8'));
    } catch {
      return ct.includes('json') ? { error: `The request body is not valid JSON. ${USAGE}` } : { buffer: raw };
    }
    const b64 = j?.file_base64 ?? j?.file ?? j?.data ?? j?.content;
    if (typeof b64 !== 'string' || !b64.trim()) return { error: `JSON body needs a "file_base64" field. ${USAGE}` };
    return { buffer: Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64') };
  }
  return { buffer: raw };
}
