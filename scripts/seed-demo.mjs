// Demo / test data on the dashboard. Nothing here sends email.
//   node --env-file=.env.local scripts/seed-demo.mjs seed          add (or refresh) the demo data
//   node --env-file=.env.local scripts/seed-demo.mjs remove        delete the demo data
//   node --env-file=.env.local scripts/seed-demo.mjs mark-test     mark every existing upload as test data
//   node --env-file=.env.local scripts/seed-demo.mjs unmark-test   clear the test flag on non-demo uploads
import { loadState, saveState } from '../lib/store.js';
import { seedDemo, removeDemo } from '../lib/demo.js';

const cmd = process.argv[2];
const st = await loadState();
if (cmd === 'seed') console.log('seeded', seedDemo(st));
else if (cmd === 'remove') console.log('removed', removeDemo(st), 'demo invitations');
else if (cmd === 'mark-test' || cmd === 'unmark-test') {
  let n = 0;
  for (const b of Object.values(st.batches)) if (!b.demo) { b.test = cmd === 'mark-test'; n++; }
  console.log(cmd, n, 'uploads');
} else {
  console.log('usage: seed | remove | mark-test | unmark-test');
  process.exit(1);
}
await saveState(st);
