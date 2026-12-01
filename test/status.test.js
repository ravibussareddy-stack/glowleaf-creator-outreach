import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, { _resetCache } from '../api/status.js';
import { startCampaign } from '../lib/engine.js';
import { freshDataDir, makeWorkbook, CREATORS, INVITES, recorder } from './helpers.js';

const call = async (url = '/api/status') => {
  const res = { headers: {}, statusCode: 0, body: null };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  await handler({ method: 'GET', url, query: Object.fromEntries(new URL(url, 'http://x').searchParams) }, res);
  return res;
};

beforeEach(() => { freshDataDir(); _resetCache(); });

test('status is cached briefly (instance + CDN headers); ?fresh=1 bypasses', async () => {
  const a = await call();
  assert.equal(a.body.kpis.invitations, 0);
  assert.match(a.headers['cache-control'], /s-maxage=15, stale-while-revalidate=120/);
  await startCampaign(makeWorkbook({ Creators: CREATORS.slice(0, 2), Invitations: INVITES.slice(0, 2) }), { mailer: recorder().mailer });
  const b = await call();
  assert.equal(b.headers['x-cache'], 'instance');
  assert.equal(b.body.kpis.invitations, 0, 'served from the short cache');
  const c = await call('/api/status?fresh=1');
  assert.equal(c.headers['cache-control'], 'no-store');
  assert.equal(c.body.kpis.invitations, 2);
  assert.equal(c.body.kpis.funnel.reached, 2);
  assert.ok(c.body.api_cost && c.body.generated_at);
});
