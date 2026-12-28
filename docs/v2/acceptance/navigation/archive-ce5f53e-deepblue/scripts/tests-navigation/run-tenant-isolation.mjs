// 后端租户域账单/账户隔离回归（用于 atorber/tf-v2-nav-backend 修复合并后的最终 main）。
// 仅在隔离临时种子库执行；通过真实 /api/v2 写一笔 bp-2026-01 账单后验证 guosen/cmb 隔离。
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const BASE = process.env.TF_BASE || 'http://localhost:18082';
const SEC = process.env.TF_JWT_DEV_SECRET || 'token-factory-local-dev-secret-2026';
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-tenant-isolation.json';
const b64u = (s) => Buffer.from(s).toString('base64url');
const mint = (c) => {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64u(JSON.stringify({ iat: now, exp: now + 3600, ...c }));
  return h + '.' + p + '.' + createHmac('sha256', SEC).update(h + '.' + p).digest('base64url');
};
const TOK = {
  finance: mint({ sub: 'usr-finance', usr: 'usr-finance', name: '财务', role: 'finance', avatar: '财' }),
  guosen: mint({ sub: 'usr-ent-gx', usr: 'guosen', name: '张明远', role: 'enterprise_admin', tid: 't-gx', tname: '国信证券', avatar: '张' }),
  cmb: mint({ sub: 'usr-ent-cmb', usr: 'cmb', name: '李思涵', role: 'enterprise_admin', tid: 't-cmb', tname: '招商银行', avatar: '李' }),
  tf: mint({ sub: 'usr-tenant-finance', usr: 'usr-tenant-finance', name: '企业财务', role: 'tenant_finance', avatar: '企' }),
};
async function call(tok, method, path, body, idem) {
  const headers = { 'Content-Type': 'application/json' };
  if (tok) headers.Authorization = 'Bearer ' + tok;
  if (idem) headers['Idempotency-Key'] = idem;
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { status: r.status, body: j, text };
}
const checks = [];
const ok = (id, pass, detail) => { checks.push({ id, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`); };

async function main() {
  const before = await call(TOK.guosen, 'GET', '/api/v2/bills?limit=50');
  ok('ISO-1 guosen-bills-200', before.status === 200, `status=${before.status}`);

  const close = await call(TOK.finance, 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: 'QA 租户隔离回归' }, 'navqa-iso-close-1');
  const bill = close.body?.bill || close.body;
  ok('ISO-2 finance-close-bp-2026-01-200', close.status === 200 && !!bill?.id, `status=${close.status} bill=${bill?.id || ''} trace=${close.body?.traceId || ''}`);

  const fList = await call(TOK.finance, 'GET', '/api/v2/bills?limit=50');
  const fIds = (fList.body?.items || []).map(b => b.id);
  ok('ISO-3 finance-list-contains', fList.status === 200 && fIds.includes(bill?.id), `status=${fList.status} count=${fIds.length}`);

  const gList = await call(TOK.guosen, 'GET', '/api/v2/bills?limit=50');
  const gItems = gList.body?.items || [];
  ok('ISO-4 guosen-list-own-tenant', gList.status === 200 && gItems.some(b => b.id === bill?.id) && gItems.every(b => b.tenantId !== 't-cmb'),
    `status=${gList.status} count=${gItems.length} ids=${gItems.map(b => b.id).join(",")}`);

  const cList = await call(TOK.cmb, 'GET', '/api/v2/bills?limit=50');
  const cItems = cList.body?.items || [];
  ok('ISO-5 cmb-list-excludes-gx-bill', cList.status === 200 && !cItems.some(b => b.id === bill?.id),
    `status=${cList.status} count=${cItems.length}`);

  const gDetail = await call(TOK.guosen, 'GET', `/api/v2/bills/${bill?.id}`);
  ok('ISO-6 guosen-detail-200', gDetail.status === 200, `status=${gDetail.status}`);

  const cDetail = await call(TOK.cmb, 'GET', `/api/v2/bills/${bill?.id}`);
  ok('ISO-7 cmb-detail-403', cDetail.status === 403, `status=${cDetail.status} trace=${cDetail.body?.traceId || ''}`);

  const tfList = await call(TOK.tf, 'GET', '/api/v2/bills?limit=50');
  const tfIds = (tfList.body?.items || []).map(b => b.id);
  ok('ISO-8 factory-tf-list-contains', tfList.status === 200 && tfIds.includes(bill?.id), `status=${tfList.status} count=${tfIds.length}`);

  const gClose = await call(TOK.guosen, 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: '越权关账' }, 'navqa-iso-close-gx-1');
  ok('ISO-9 guosen-close-403', gClose.status === 403, `status=${gClose.status} trace=${gClose.body?.traceId || ''}`);

  const gAccounts = await call(TOK.guosen, 'GET', '/api/v2/accounts?limit=50');
  const gAccts = gAccounts.body?.items || [];
  const gTenants = [...new Set(gAccts.map(a => a.tenantId || ''))];
  ok('ISO-10 guosen-accounts-tenant-only', gAccounts.status === 200 && gTenants.every(t => t === 't-gx'), `status=${gAccounts.status} tenants=${JSON.stringify(gTenants)} count=${gAccts.length}`);

  const gOtherAcct = await call(TOK.guosen, 'GET', '/api/v2/accounts/acct-open-ch/ledger');
  ok('ISO-11 guosen-cross-tenant-ledger-403', gOtherAcct.status === 403, `status=${gOtherAcct.status} trace=${gOtherAcct.body?.traceId || ''}`);

  const gUsage = await call(TOK.guosen, 'GET', '/api/v2/usage?limit=20');
  ok('ISO-12 guosen-usage-200', gUsage.status === 200, `status=${gUsage.status} count=${(gUsage.body?.items || []).length}`);

  const summary = { total: checks.length, passed: checks.filter(x => x.pass).length, failed: checks.filter(x => !x.pass).length };
  writeFileSync(OUT, JSON.stringify({ base: BASE, generatedAt: new Date().toISOString(), checks, summary, billId: bill?.id }, null, 2));
  console.log('TENANT-ISOLATION SUMMARY', JSON.stringify(summary));
  process.exit(summary.failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });