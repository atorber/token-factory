// 字段/租户边界 API 复验（在隔离临时种子上运行；通过真实 /api/v2 授权创建受限 grant）。
// 验证：字段白名单外的字段被裁剪且不能显式请求；跨租户声明 403；ops 角色租户隔离。
import { createHmac } from 'node:crypto';

const BASE = process.env.TF_BASE || 'http://localhost:18082';
const SEC = process.env.TF_JWT_DEV_SECRET || 'token-factory-local-dev-secret-2026';
const b64u = (s) => Buffer.from(s).toString('base64url');
const mint = (c) => {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...c }));
  return h + '.' + p + '.' + createHmac('sha256', SEC).update(h + '.' + p).digest('base64url');
};
const ADMIN = mint({ sub: 'usr-ops-1', usr: 'admin', name: '王芳', role: 'platform_admin', avatar: '王' });
const LIMITED = mint({ sub: 'usr-qa-field', usr: 'usr-qa-field', name: '受限字段验证', role: 'ops_operator', tid: 't-gx', tname: '国信证券', avatar: '限' });

async function call(tok, method, path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { status: r.status, body: j, text };
}

const out = [];
const ok = (id, pass, detail) => { out.push({ id, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`); };

async function main() {
  let r = await call(ADMIN, 'POST', '/api/v2/members', { subject: 'usr-qa-field', department: 'dept-default', enabled: true, reason: 'QA 字段边界验证入组' }, { 'Idempotency-Key': 'navqa-field-member-1' });
  ok('FIELD-API-0 member', r.status === 201 || r.status === 200, `status=${r.status}`);
  r = await call(ADMIN, 'POST', '/api/v2/role-grants', {
    subject: 'usr-qa-field', department: 'dept-default', role: 'ops', action: 'request.read',
    scope: { factoryId: 'factory-default', tenantId: 't-gx', projectId: '', resourceId: '' },
    fields: ['id', 'tenantId', 'status'], effect: 'allow', reason: 'QA 字段白名单验证',
  }, { 'Idempotency-Key': 'navqa-field-grant-1' });
  ok('FIELD-API-1 grant', r.status === 201 || r.status === 200, `status=${r.status} ${r.text.slice(0, 160)}`);

  const list = await call(LIMITED, 'GET', '/api/v1/production/requests?tenantId=t-gx');
  const items = list.body?.requests || [];
  ok('FIELD-API-2 list-own-tenant-200', list.status === 200 && items.length > 0, `status=${list.status} rows=${items.length}`);
  const keys = new Set();
  for (const it of items) Object.keys(it).forEach(k => keys.add(k));
  const onlyAllowed = [...keys].every(k => ['id', 'tenantId', 'status'].includes(k));
  const noCmb = !JSON.stringify(items).includes('t-cmb') && items.every(i => i.tenantId === 't-gx');
  ok('FIELD-API-3 whitelist-fields-only', onlyAllowed, '返回字段=' + JSON.stringify([...keys]) + ' (允许 id,tenantId,status)');
  ok('FIELD-API-4 tenant-isolated', noCmb, '仅含 t-gx，无 t-cmb');
  const cross = await call(LIMITED, 'GET', '/api/v1/production/requests?tenantId=t-cmb');
  ok('FIELD-API-5 cross-tenant-403', cross.status === 403, `status=${cross.status}`);
  const badField = await call(LIMITED, 'GET', '/api/v1/production/requests?tenantId=t-gx&fields=model,modelName');
  ok('FIELD-API-6 disallowed-field-403', badField.status === 403, `status=${badField.status} ${badField.text.slice(0, 100)}`);
  const goodField = await call(LIMITED, 'GET', '/api/v1/production/requests?tenantId=t-gx&fields=id,status');
  const gkeys = new Set();
  for (const it of (goodField.body?.requests || [])) Object.keys(it).forEach(k => gkeys.add(k));
  ok('FIELD-API-7 requested-subset-200', goodField.status === 200 && [...gkeys].every(k => ['id', 'status'].includes(k)), `status=${goodField.status} fields=${JSON.stringify([...gkeys])}`);

  // 敏感字段脱敏/不泄露（无 keyHash/prompt 等）
  const raw = list.text;
  ok('FIELD-API-8 no-sensitive', !/sk-tf-|prompt|password/i.test(raw), '响应无明文 Key/提示词/口令');
  const okAll = out.every(x => x.pass);
  const fs = await import('node:fs');
  fs.writeFileSync(process.env.TF_OUT || '/tmp/tf-v2-navqa-field-results.json', JSON.stringify({ base: BASE, checks: out, summary: { total: out.length, passed: out.filter(x => x.pass).length, failed: out.filter(x => !x.pass).length } }, null, 2));
  console.log(`FIELD SUMMARY passed=${out.filter(x => x.pass).length}/${out.length}`);
  process.exit(okAll ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });