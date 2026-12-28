// 企业控制台补充探测：guosen 企业账户/用量入口卡片跳转 + 无 tid 企业角色逐页可达性。
// 用法：TF_BASE=http://localhost:18082 node web/tests/navigation/probe-enterprise.mjs
import { launch, newPage, setToken, sleep, waitAppReady, clearDiagnostics, diagnosticsOf, pageInfo } from './lib.mjs';
import { ROLES } from './roles.mjs';
import { writeFileSync } from 'node:fs';

const BASE = process.env.TF_BASE || 'http://localhost:18082';
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-enterprise-probe.json';

async function main() {
  const { proc, port } = launch({ port: 9441 });
  const cdp = await newPage(port, BASE);
  const out = { base: BASE, generatedAt: new Date().toISOString() };
  const visit = async (rk, path) => {
    const role = ROLES.find(r => r.key === rk);
    await setToken(cdp, role);
    await sleep(160); await clearDiagnostics(cdp);
    await cdp.navigate(BASE + path);
    await waitAppReady(cdp, 5000); await sleep(450);
    const info = await pageInfo(cdp); const diag = diagnosticsOf(cdp);
    return { pathname: info.pathname, crumb: info.crumb, textLen: info.textLen, warn: info.warnAlerts.slice(0, 1), http: diag.httpErrors, exc: diag.exceptions, body: info.mainText.slice(0, 120).replace(/\n/g, ' ') };
  };
  try {
    out.guosen_account_usage = await visit('guosen', '/console/account-usage');
    const cards = await cdp.eval(`(() => { const btns=[...document.querySelectorAll('main button.card, .content button.card')]; return { count: btns.length, labels: btns.map(b => (b.innerText || '').split('\\n').map(s=>s.trim()).filter(Boolean).slice(-1)[0]) }; })()`);
    out.guosen_cards = cards;
    if (cards.count) {
      await cdp.eval(`document.querySelector('main button.card, .content button.card').click()`);
      await sleep(450);
      const after = await pageInfo(cdp);
      out.guosen_card_click = { pathname: after.pathname, crumb: after.crumb, denied: after.mainText.includes('当前权限无法访问'), body: after.mainText.slice(0, 120).replace(/\n/g, ' ') };
    }
    for (const rk of ['developer', 'tenant_admin', 'tenant_finance']) {
      out[rk] = {};
      for (const p of ['/console/market', '/console/orders', '/console/keys', '/console/usage', '/console/account-usage', '/console/bills', '/console/monthly-bills']) {
        out[rk][p] = await visit(rk, p);
      }
    }
    writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log('wrote', OUT);
  } finally {
    cdp.ws.close(); proc.kill();
  }
}
main().catch(e => { console.error(e); process.exit(1); });