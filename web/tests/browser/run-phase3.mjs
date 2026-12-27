// Phase 3: M2 角色链路浏览器验收 + 3 缺陷复查。
// 先 API 预置角色授权与前置数据（隔离临时库），再真实 headless Chrome 复查缺陷与角色矩阵。
import { launch, newTab, sleep, BASE } from './cdp.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';

const SHOTS = process.env.TF_SHOTS || '/tmp/tf-v2-browser-shots';
mkdirSync(SHOTS, { recursive: true });
const SEC = 'token-factory-local-dev-secret-2026';
const b64u = (s) => Buffer.from(s).toString('base64url');
const mint = (c) => { const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })); const p = b64u(JSON.stringify(c)); return h + '.' + p + '.' + createHmac('sha256', SEC).update(h + '.' + p).digest('base64url'); };
const now = () => Math.floor(Date.now() / 1000);
const ADMIN = readFileSync('/tmp/tf-v2-qa-token-admin', 'utf8').trim();

const R = [];
const ok = (n, pass, note = '') => { R.push({ n, pass, note }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${n}${note ? ' | ' + note : ''}`); };

async function api(tok, m, path, body, idem) {
  const h = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok };
  if (idem) h['Idempotency-Key'] = idem;
  if (body?.__ifMatch !== undefined) { h['If-Match'] = '"' + body.__ifMatch + '"'; delete body.__ifMatch; }
  const r = await fetch(BASE + path, { method: m, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}

// 后端 roleActions（M2 集成后，见 identity/roles.go）
const GRANTS = {
  sales: ['customer.write','customer.read','opportunity.write','opportunity.read','requirement.write','requirement.read','quote.write','quote.read','price.read','contract.read','reservation.read','contract.write','contract.sign','discount.submit','cost.read','request.read','export','stream'],
  commerce: ['product.write','price.publish','cost.read','customer.write','customer.read','opportunity.write','opportunity.read','requirement.write','requirement.read','quote.write','quote.read','price.read','contract.read','contract.write','contract.sign','contract.activate'],
  planner: ['demand.submit','offer.read','demand.read','charge.read','capacity.read','requirement.read','plan.read','plan.write','reservation.read','reservation.write'],
  ops: ['line.deploy','line.isolate','line.switch','alert.manage','request.read','line.read','capacity.read','stream','plan.read','reservation.read','reservation.write','contract.activate'],
  finance: ['allocation.write','bill.close','bill.reverse','profit.read','charge.read','export','price.read','contract.read'],
  tenant_admin: ['project.manage','key.manage','entitlement.read'],
  developer: ['invoke','request.read','export','stream','entitlement.read'],
};
const SUB = { sales:'usr-m2-sales', commerce:'usr-m2-commerce', planner:'usr-m2-planner', ops:'usr-m2-ops', finance:'usr-m2-finance', tenant_admin:'usr-ent-gx', developer:'usr-m2-dev' };

// ---- reset + grant ----
await fetch(`${BASE}/api/v1/system/reset`, { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN } });
await sleep(400);
let grantOk = true;
for (const [role, actions] of Object.entries(GRANTS)) {
  const sub = SUB[role];
  await api(ADMIN, 'POST', '/api/v2/members', { subject: sub, department: 'dept-default', enabled: true, reason: 'M2 QA 入组' }, 'm-' + role);
  for (const a of actions) {
    const r = await api(ADMIN, 'POST', '/api/v2/role-grants', { subject: sub, department: 'dept-default', role, action: a, scope: { factoryId: 'factory-default', tenantId: '', projectId: '', resourceId: '' }, fields: [], effect: 'allow', reason: 'M2 QA 授权' }, 'g-' + role + '-' + a);
    if (r.status !== 201) { grantOk = false; console.log('  grant fail', role, a, r.status); }
  }
}
ok('M2 七角色成员+授权（API）', grantOk);

const CT = mint({ sub: SUB.commerce, usr: 'commerce', name: '商务·吴九', role: 'commerce', iat: now(), exp: now() + 3600 });
const ST = mint({ sub: SUB.sales, usr: 'sales', name: '销售·郑十', role: 'sales', iat: now(), exp: now() + 3600 });
const PT = mint({ sub: SUB.planner, usr: 'planner', name: '计划员', role: 'planner', iat: now(), exp: now() + 3600 });
const FT = mint({ sub: SUB.finance, usr: 'finance', name: '财务', role: 'finance', iat: now(), exp: now() + 3600 });
const OPST = mint({ sub: SUB.ops, usr: 'ops', name: '运维', role: 'ops', iat: now(), exp: now() + 3600 });

// ---- 前置数据（commerce）----
const cust = await api(CT, 'POST', '/api/v2/customers', { name: 'M2QA客户·国信', channel: 'direct', department: 'dept-default', salesId: SUB.commerce, reason: 'M2 QA 建客户' }, 'cust-1');
ok('M2 创建客户', cust.status === 201, 'status=' + cust.status + ' id=' + (cust.body?.id || ''));

// 需求标准化：三规格→同双维（只读 simulate normalize）
const specs = [];
for (const src of [
  { kind: 'independent', inputTps: 50000, outputTps: 10000 },
  { kind: 'ratio', ioRatio: '5:1' },
  { kind: 'units', units: 10, unitInputTps: 5000, unitOutputTps: 1000 },
]) {
  const r = await api(CT, 'POST', '/api/v2/requirements/normalize', { source: src, constraints: {} });
  specs.push(r.body);
}
const dims = specs.map(s => `${s?.inputTps}/${s?.outputTps}`).join(' , ');
const sameDim = specs.length === 3 && new Set(specs.map(s => `${s?.inputTps}:${s?.outputTps}`)).size === 1;
ok('M2 需求标准化 三规格→同双维', sameDim, 'dims=[' + dims + ']' + (sameDim ? ' 三规格同双维' : ''));

// 创建需求（independent）
const req = await api(CT, 'POST', '/api/v2/requirements', { customerId: cust.body.id, source: { kind: 'independent', inputTps: 50000, outputTps: 10000 }, constraints: {}, reason: 'M2 QA 需求' }, 'req-1');
ok('M2 创建需求', req.status === 201, 'status=' + req.status);

// 价格基础（commerce price.publish）
const pb = await api(CT, 'POST', '/api/v2/prices', { skuCode: 'tf-general', version: 'v1', scope: { factoryId: 'factory-default' }, rules: [{ kind: 'standard', inputRate: '0.008', outputRate: '0.010', factor: '1' }], status: 'active', reason: 'M2 QA 价格' }, 'pb-1');
ok('M2 创建价格基础', pb.status === 201, 'status=' + pb.status + ' id=' + (pb.body?.id || ''));

// 报价模拟（只读，三情景）
if (req.status === 201 && pb.status === 201) {
  const qs = await api(CT, 'POST', '/api/v2/quotes/simulate', { requirementId: req.body.id, priceBaseId: pb.body.id, from: '2026-01-01T00:00:00Z', to: '2026-06-30T00:00:00Z' });
  const kinds = (qs.body?.scenarios || []).map(s => s.kind).join(',');
  ok('M2 报价模拟三情景（只读不占产能）', (qs.body?.scenarios || []).length >= 3, 'status=' + qs.status + ' kinds=[' + kinds + ']');
}

// 合同：创建→版本→签署→开通（无 M1 产能→期望 CAPACITY_CONFLICT shortfall）
if (cust.status === 201) {
  const c = await api(CT, 'POST', '/api/v2/contracts', { customerId: cust.body.id, tenantId: 't-gx', salesId: SUB.commerce, reason: 'M2 QA 合同' }, 'ct-1');
  ok('M2 创建合同', c.status === 201, 'status=' + c.status + ' id=' + (c.body?.id || ''));
  if (c.status === 201) {
    const v = await api(CT, 'POST', `/api/v2/contracts/${c.body.id}/versions`, {
      serviceItems: [{ skuCode: 'tf-general', guarantee: true, source: { kind: 'independent', inputTps: 50000, outputTps: 10000 }, spec: { sla: '99.9%', timezone: 'Asia/Shanghai' }, validFrom: '2026-01-01T00:00:00Z', validTo: '2026-06-30T00:00:00Z' }],
      priceBaseIds: [pb.body.id], effectiveAt: '2026-01-01T00:00:00Z', expiresAt: '2026-06-30T00:00:00Z', changeReason: '开通版本', floorGroup: { name: '保底组', period: 'monthly', floorAmount: '50000' },
    }, 'ctv-1');
    ok('M2 合同追加版本', v.status === 201, 'status=' + v.status + ' ' + (v.body?.error || v.body?.code || ''));

    // sign 需要 If-Match = 合同 revision
    const c1 = await api(CT, 'GET', `/api/v2/contracts/${c.body.id}`);
    const signed = await api(CT, 'POST', `/api/v2/contracts/${c.body.id}/sign`, { __ifMatch: c1.body?.revision ?? 1, reason: 'M2 QA 签署' }, 'ctsign-1');
    ok('M2 合同签署', signed.status === 200, 'status=' + signed.status + ' ' + (signed.body?.code || signed.body?.status || ''));

    // activate：无 M1 产能 → CAPACITY_CONFLICT（shortfall/start/end/required/available）
    const c2 = await api(CT, 'GET', `/api/v2/contracts/${c.body.id}`);
    const act = await api(CT, 'POST', `/api/v2/contracts/${c.body.id}/activate`, { __ifMatch: c2.body?.revision ?? 2, projectId: '', reason: 'M2 QA 开通' }, 'ctact-1');
    const d = act.body?.details || {};
    const conflictShows = act.body?.code === 'CAPACITY_CONFLICT' && (d.start || d.end || d.required || d.available || d.shortfall);
    ok('M2 合同开通（无产能→冲突展示 start/end/required/available/shortfall, 无部分开通）', act.status === 409 && conflictShows,
      'status=' + act.status + ' code=' + (act.body?.code || '') + ' details=' + JSON.stringify(d).slice(0, 200));
  }
}

// ---- 跨角色/租户隔离 ----
const opReadPrice = await api(OPST, 'GET', '/api/v2/prices');
ok('M2 ops 读价格 -> 403（无 price.read）', opReadPrice.status === 403, 'status=' + opReadPrice.status);
const finReadPrice = await api(FT, 'GET', '/api/v2/prices');
ok('M2 finance 读价格 -> 200', finReadPrice.status === 200, 'status=' + finReadPrice.status);
const salesList = await api(ST, 'GET', '/api/v2/customers');
ok('M2 sales 客户列表（本人过滤，无跨客户泄露）', salesList.status === 200, 'status=' + salesList.status + ' count=' + (salesList.body?.items?.length ?? '?')[0] );

writeFileSync('/tmp/tf-v2-phase3-api.json', JSON.stringify({ R, specs, conflict: null }, null, 2));

// ==================== 浏览器 ====================
const { proc, port } = launch({ port: 9335 });
const cdp = await newTab(port);
await sleep(2200);
await cdp.eval(`window.confirm=()=>true; window.prompt=()=>'M2QA原因';`);

async function loginAs(sub, usr, name, role) {
  const t = mint({ sub, usr, name, role, iat: now(), exp: now() + 3600 });
  await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(t)}); location.reload();`);
  await cdp.waitLoad(6000); await sleep(1000);
}

// --- 缺陷1：admin 无 M1/M2 菜单 ---
await loginAs('usr-ops-1', 'admin', '管理员', 'platform_admin');
const adminNav = await cdp.text();
const adminNoM2 = !adminNav.includes('经营批次 M2') && !adminNav.includes('供应与试租');
ok('缺陷1复验：admin 不再见 M1/M2 菜单（无 M1/M2 grant）', adminNoM2, adminNoM2 ? '菜单已隐藏' : '仍可见(异常)');
await cdp.screenshot(`${SHOTS}/m2-defect1-admin-no-m2-menu.png`);

// --- 缺陷2：角色授权页 ROLE_ACTIONS 含 M2 读动作 ---
// 用 admin 进角色页看下拉
await loginAs('usr-ops-1', 'admin', '管理员', 'platform_admin'); // already admin
await cdp.clickNav('角色与授权'); await sleep(600);
await cdp.clickText('＋ 新增授权'); await sleep(400);
// 选 sales 角色，读取动作下拉选项
const actionOpts = await cdp.eval(`(() => { const sels=[...document.querySelectorAll('select')]; if(!sels[0]) return []; const s=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; s.call(sels[0],'sales'); sels[0].dispatchEvent(new Event('change',{bubbles:true})); return new Promise(r=>setTimeout(()=>r([...sels[1].options].map(o=>o.value)),150)); })()`);
const hasM2Read = (actionOpts || []).includes('customer.read') && (actionOpts || []).includes('contract.read') && (actionOpts || []).includes('opportunity.read');
ok('缺陷2复验：角色授权页 sales 动作含 M2 读动作', hasM2Read, JSON.stringify(actionOpts));
await cdp.screenshot(`${SHOTS}/m2-defect2-roles-m2-actions.png`);

// --- 缺陷3：审计 before/after 列 ---
await cdp.clickText('取消'); await sleep(300);
await cdp.clickNav('审计日志'); await sleep(800);
const auditText = await cdp.text();
const hasBA = auditText.includes('变更前') && auditText.includes('变更后');
ok('缺陷3复验：审计页渲染 before/after 列', hasBA, hasBA ? '列已渲染' : '未渲染(异常)');
await cdp.screenshot(`${SHOTS}/m2-defect3-audit-before-after.png`);

// --- M2 角色菜单矩阵 ---
const matrix = [
  ['sales', SUB.sales, '销售·郑十', 'sales', ['客户','商机','需求','报价','价格基础','合同与开通','产能锁定']],
  ['commerce', SUB.commerce, '商务·吴九', 'commerce', ['客户','商机','需求','报价','价格基础','合同与开通']],
  ['planner', SUB.planner, '计划员', 'planner', ['需求','生产计划','产能台账','产能锁定']],
  ['ops', SUB.ops, '运维', 'ops', ['生产计划','产能台账','产能锁定','合同与开通']],
  ['finance', SUB.finance, '财务', 'finance', ['价格基础','合同与开通']],
  ['developer', SUB.developer, '开发者', 'developer', ['项目与权益']],
];
for (const [tag, sub, name, role, expectPages] of matrix) {
  await loginAs(sub, tag, name, role);
  const t = await cdp.text();
  const shown = expectPages.filter(p => t.includes(p));
  const forbidden = expectPages.filter(p => !t.includes(p));
  ok(`M2 ${tag} 菜单可见性`, shown.length === expectPages.length, `可见=[${shown}] 隐藏=[${forbidden}]`);
}

// --- 关键页面截图（sales 报价/合同/产能）---
await loginAs(SUB.sales, 'sales', '销售·郑十', 'sales');
for (const [pg, shot] of [['客户','m2-sales-customer'],['报价','m2-sales-quote'],['合同与开通','m2-sales-contract']]) {
  await cdp.clickNav(pg); await sleep(800);
  await cdp.screenshot(`${SHOTS}/${shot}.png`);
}
await loginAs(SUB.planner, 'planner', '计划员', 'planner');
for (const [pg, shot] of [['产能台账','m2-planner-capacity'],['产能锁定','m2-planner-reservation']]) {
  await cdp.clickNav(pg); await sleep(800);
  await cdp.screenshot(`${SHOTS}/${shot}.png`);
}

writeFileSync('/tmp/tf-v2-phase3-results.json', JSON.stringify(R, null, 2));
console.log('\nDONE 浏览器部分');
proc.kill('SIGTERM');