import crypto from 'node:crypto';

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Returns null when allowed, or sends an error response and returns true. */
export function deny(req, res, envName, headerName) {
  const expected = process.env[envName];
  if (!expected) {
    res.status(500).json({ ok: false, error: `${envName} is not configured on the server.` });
    return true;
  }
  let got = req.headers[headerName];
  if (headerName === 'authorization') got = String(got || '').replace(/^Bearer\s+/i, '');
  if (!safeEqual(got, expected)) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return true;
  }
  return null;
}
