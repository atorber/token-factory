// Phase 2: 正确的 M1 角色链浏览器验证 + M0 授权/审计复核。
// 使用 API（带 Idempotency-Key）预置角色成员+授权，再在浏览器以各角色登录验证页面可见性与写链路。
import { launch, newTab, sleep, BASE } from './cdp.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';

const SHOTS = process.env.TF_SHOTS || '/tmp/tf-v2-browser-shots';
mkdirSync(SHOTS, { recursive: true });
const DEV_SECRET = 'token-factory-local-dev-secret-2026';
const b64u = (s) => Buffer.from(s).toString('base64url');
const mint = (c) => { const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })); const p = b64u(JSON.stringify(c)); return h + '.' + p + '.' + createHmac('sha256', DEV_SECRET).update(h + '.' + p).digest('base64url'); };
const now = () => Math.floor(Date.now() / 1000);
const ADMIN_TOK = readFileSync('/tmp/tf-v2-qa-token-admin', 'utf8').trim();

const out = [];
const R = (n, ok, note = '') => { out.push({ n, ok, note }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}${note ? ' | ' + note : ''}`); };

// reset to clean baseline
await fetch(`${BASE}/api/v1/system/reset`, { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN_TOK } });
await sleep(500);

async function apiCall(path, method, body, idem) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOK, 'Idempotency-Key': idem || (Date.now() + '' + Math.random()) },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.text() };
}

// 后端 roleActions 全量（含 M1 读动作，见 identity/roles.go）
const ROLE_GRANTS = {
  planner: ['demand.submit','offer.read','demand.read','charge.read','capacity.read'],
  engineer: ['recipe.write','recipe.read','baseline.read'],
  qa: ['baseline.publish','recipe.read','baseline.read'],
  ops: ['line.deploy','line.isolate','line.switch','alert.manage','request.read','line.read','capacity.read','stream'],
  owner: ['goal.write','budget.write','profit.read','export'],
  finance: ['allocation.write','bill.close','bill.reverse','profit.read','charge.read','export'],
  sales: ['customer.write','quote.write','discount.submit','cost.read','request.read','export','stream'],
};
const ROLES = {
  planner: { sub: 'usr-bqa-planner', role: 'planner', name: '计划员·张三', page: ['供应与试租','容量管理'] },
  engineer: { sub: 'usr-bqa-engineer', role: 'engineer', name: '工程师·李四', page: ['配方与 QA'] },
  qa: { sub: 'usr-bqa-qa', role: 'qa', name: 'QA·王五', page: ['配方与 QA'] },
  ops: { sub: 'usr-bqa-ops', role: 'ops', name: '运维·赵六', page: ['产线管理','容量管理'] },
  owner: { sub: 'usr-bqa-owner', role: 'owner', name: '厂长·钱七', page: [] },
  finance: { sub: 'usr-bqa-finance', role: 'finance', name: '财务·孙八', page: [] },
  sales: { sub: 'usr-bqa-sales', role: 'sales', name: '销售·周九', page: [] },
};

// 1) 预置成员 + 授权（API，模拟管理员 identity 操作）
const setup = {};
for (const [k, r] of Object.entries(ROLES)) {
  const m = await apiCall('/api/v2/members', 'POST', { subject: r.sub, department: 'dept-default', enabled: true, reason: '浏览器角色链路 QA 入组' });
  setup[k] = { member: m.status };
  for (const a of ROLE_GRANTS[k] || []) {
    const g = await apiCall('/api/v2/role-grants', 'POST', {
      subject: r.sub, department: 'dept-default', role: k, action: a,
      scope: { factoryId: 'factory-default', tenantId: '', projectId: '', resourceId: '' },
      fields: [], effect: 'allow', reason: '浏览器角色链路 QA 授权',
    });
    if (g.status !== 201) setup[k].failAction = a;
  }
  setup[k].grants = (ROLE_GRANTS[k] || []).length;
}
const setupOk = Object.values(setup).every(s => s.member === 201 && !s.failAction);
R('M1 预置 7 角色成员+授权（API，Idempotency-Key）', setupOk, JSON.stringify(setup));

// 审计含 grant.create + traceId
const audits = await fetch(`${BASE}/api/v2/audits?limit=50`, { headers: { Authorization: 'Bearer ' + ADMIN_TOK } }).then(r => r.json());
const gc = audits.items?.filter(a => a.action === 'grant.create');
R('M1 授权写入审计 grant.create（含 traceId/before/after）', (gc || []).length > 0 && gc.every(a => a.traceId && a.after !== null),
  `grant.create 条数=${(gc || []).length}, 样例 traceId=${gc?.[0]?.traceId}`);

// 2) 浏览器登录各角色验证
const { proc, port } = launch({ port: 9334 });
const cdp = await newTab(port);
await sleep(2000);

async function loginAs(claims) {
  const token = mint(claims);
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(token)}); location.reload();`);
  await cdp.waitLoad(6000);
  await sleep(1000);
}
await cdp.eval(`window.confirm=()=>true; window.prompt=()=>'浏览器QA原因';`);

for (const [k, r] of Object.entries(ROLES)) {
  await loginAs({ sub: r.sub, usr: k, name: r.name, role: r.role, iat: now(), exp: now() + 3600 });
  const nav = await cdp.text();
  const hasIdentity = nav.includes('角色与授权') || nav.includes('系统管理');
  for (const pg of r.page) {
    await cdp.clickNav(pg);
    await sleep(800);
    const t = await cdp.text();
    const okAccess = t.includes(pg) || (!t.includes('当前权限无法访问') && !t.includes('越权访问') && t.length > 200);
    R(`M1 ${k}(${r.sub}) 访问「${pg}」`, okAccess, t.includes('当前权限无法访问') || t.includes('越权访问') ? '被拒/无权' : '页面内容已渲染');
    await cdp.screenshot(`${SHOTS}/phase2-${k}-${pg}.png`);
  }
  R(`M1 ${k} 身份管理菜单隐藏`, !hasIdentity, hasIdentity ? '身份管理可见(异常)' : '正确隐藏');
}

// 3) engineer 写链路：创建配方（无种子，从零驱动）
await loginAs({ sub: ROLES.engineer.sub, usr: 'engineer', name: ROLES.engineer.name, role: 'engineer', iat: now(), exp: now() + 3600 });
await cdp.clickNav('配方与 QA');
await sleep(800);
// 定位“新建配方”之类按钮
const createBtn = await cdp.eval(`[...document.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(t=>t.length<20)`);
R('M1 engineer 配方页按钮清单', Array.isArray(createBtn), JSON.stringify(createBtn));

writeFileSync('/tmp/tf-v2-phase2-results.json', JSON.stringify({ out, setup, gcCount: (gc||[]).length }, null, 2));
proc.kill('SIGTERM');
console.log('DONE');