import { launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';
const BASE = process.env.TF_BASE || 'http://127.0.0.1:18392';
const browser = launch({ port: 9462 });
let cdp;
try {
  await sleep(900);
  for (let i = 0; i < 20 && !cdp; i++) { try { cdp = await newTab(9462); } catch { await sleep(300); } }
  await cdp.enable();
  await cdp.navigate(`${BASE}/overview`);
  await sleep(800);
  const res = await cdp.eval('window.__v4SelfCheck()');
  console.log(`SELF_CHECK ${res.passed}/${res.total} failed=${res.failed}`);
  for (const r of res.results.filter((x) => !x.pass)) console.log('FAILED:', r.name, '::', r.detail);
  if (res.failed) process.exitCode = 1;
} finally { if (browser?.proc) browser.proc.kill('SIGKILL'); }
