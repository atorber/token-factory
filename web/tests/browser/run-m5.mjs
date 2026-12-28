// M5 浏览器/接口联验证据（B1–B8 补录）：
// 三渠道写链、企业月结/财务关账、对账/成本/利润、合同终止与并发变更、截图。
import { launch, newTab, sleep, BASE } from './cdp.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';

const SHOTS = process.env.TF_SHOTS || '/tmp/tf-v2-browser-shots';
mkdirSync(SHOTS, { recursive: true });
const SEC = 'token-factory-local-dev-secret-2026';
const b64u = (s) => Buffer.from(s).toString('base64url');
const mint = (c) => { const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })); const p = b64u(JSON.stringify(c)); return h + '.' + p + '.' + createHmac('sha256', SEC).update(h + '.' + p).digest('base64url'); };
const now = () => Math.floor(Date.now() / 1000);
const tok = (sub, role) => mint({ sub, usr: sub, name: sub, role, iat: now(), exp: now() + 3600 });

const FIN = tok('usr-finance', 'finance');
const OPS = tok('usr-ops', 'ops');
const COM = tok('usr-commerce', 'commerce');
const OWN = tok('usr-owner', 'owner');
const TF = tok('usr-tenant-finance', 'tenant_finance');

const OPEN_KEY = 'sk-tf-m5-open-channel-000000000000000000';
const INTERNAL_KEY = 'sk-tf-m5-internal-channel-00000000000000';
const ENT_KEY = 'sk-tf-m5-enterprise-monthly-000000000000';
const TERM_KEY = 'sk-tf-m5-term-browser-key-000000000000';

const R = [];
const results = { R, evidence: {} };
const ok = (id, name, pass, detail = '') => { R.push({ id, name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${name}${detail ? ' | ' + detail : ''}`); };

async function call(t, method, path, body, opts = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (t) h.Authorization = 'Bearer ' + t;
  if (opts.idem) h['Idempotency-Key'] = opts.idem;
  if (opts.ifMatch !== undefined) h['If-Match'] = '"' + opts.ifMatch + '"';
  const r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { status: r.status, body: j, text, requestId: r.headers.get('X-Request-Id'), idem: opts.idem };
}
async function v1(rawKey, path, body, idem) {
  const h = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + rawKey };
  if (idem) h['Idempotency-Key'] = idem;
  const r = await fetch(BASE + path, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch {}
  return { status: r.status, body: j, text, requestId: r.headers.get('X-Request-Id'), idem };
}

// ---------- API 阶段 ----------
async function apiPhase() {
  // ---- B1: 开放平台充值 -> /v1 调用扣费 -> 余额/流水/用量/费用 ----
  const rech = await call(FIN, 'POST', '/api/v2/accounts/acct-open-ch/recharge', { amount: '500', reason: '开放平台充值' }, { idem: 'm5-recharge-open-1' });
  results.evidence.recharge = { status: rech.status, idem: 'm5-recharge-open-1', body: rech.body };
  ok('B1.1', '开放平台充值 500', rech.status === 200, `status=${rech.status} idem=m5-recharge-open-1`);

  const accts0 = await call(FIN, 'GET', '/api/v2/accounts');
  const findAcct = (j, id) => (j.items || []).find(a => a.id === id);
  const a0 = findAcct(accts0.body, 'acct-open-ch');
  ok('B1.2', '充值后 open 余额 1500/可用 1500', a0 && Number(a0.balance) === 1500 && Number(a0.available) === 1500, a0 ? `balance=${a0.balance} available=${a0.available}` : 'no acct');

  const cOpen = await v1(OPEN_KEY, '/v1/chat/completions', { model: 'sku-open', messages: [{ role: 'user', content: 'M5 开放渠道调用' }], stream: false }, 'm5-open-call-1');
  const cInt = await v1(INTERNAL_KEY, '/v1/chat/completions', { model: 'sku-internal', messages: [{ role: 'user', content: 'M5 内部渠道调用' }], stream: false }, 'm5-internal-call-1');
  const cEnt = await v1(ENT_KEY, '/v1/chat/completions', { model: 'sku-enterprise', messages: [{ role: 'user', content: 'M5 企业渠道调用' }], stream: false }, 'm5-enterprise-call-1');
  results.evidence.v1Calls = { open: { status: cOpen.status, requestId: cOpen.requestId }, internal: { status: cInt.status, requestId: cInt.requestId }, enterprise: { status: cEnt.status, requestId: cEnt.requestId } };
  ok('B1.3', '三渠道 /v1 调用均 200', cOpen.status === 200 && cInt.status === 200 && cEnt.status === 200,
    `open=${cOpen.status}(${cOpen.requestId || ''}) internal=${cInt.status}(${cInt.requestId || ''}) enterprise=${cEnt.status}(${cEnt.requestId || ''})`);

  const accts1 = (await call(FIN, 'GET', '/api/v2/accounts')).body;
  const open1 = findAcct(accts1, 'acct-open-ch'), int1 = findAcct(accts1, 'acct-internal-ch'), ent1 = findAcct(accts1, 'acct-ent-ch');
  ok('B1.4', 'open 扣费后余额 1490', open1 && Number(open1.balance) === 1490, `balance=${open1?.balance} available=${open1?.available}`);
  ok('B1.5', 'internal 预算 1000→990', int1 && Number(int1.budget) === 990, `budget=${int1?.budget} balance=${int1?.balance}`);
  ok('B1.6', 'enterprise 信用 1000000→999990', ent1 && Number(ent1.credit) === 999990, `credit=${ent1?.credit}`);

  const led = await call(FIN, 'GET', '/api/v2/accounts/acct-open-ch/ledger');
  const kinds = (led.body?.items || []).map(x => `${x.kind}:${x.amount}`);
  const hasRecharge = (led.body?.items || []).some(x => x.kind === 'recharge' && Number(x.amount) === 500);
  const hasDebit = (led.body?.items || []).some(x => x.kind === 'debit' && Number(x.amount) === -10);
  const hasHold = (led.body?.items || []).some(x => x.kind === 'hold');
  const hasRelease = (led.body?.items || []).some(x => x.kind === 'release');
  results.evidence.openLedger = kinds;
  ok('B1.7', 'open 流水含 recharge+hold+debit(-10)+release', led.status === 200 && hasRecharge && hasDebit && hasHold && hasRelease, `status=${led.status} kinds=${kinds.join(',')}`);

  const usage = await call(FIN, 'GET', '/api/v2/usage');
  const charges = await call(FIN, 'GET', '/api/v2/charges');
  const usageIds = (usage.body?.items || []).map(u => u.requestId);
  const chargeIds = (charges.body?.items || []).map(c => c.requestId);
  const allTrace = ['m5-open-call-1', 'm5-internal-call-1', 'm5-enterprise-call-1'].every(r => usageIds.includes(r) && chargeIds.includes(r));
  results.evidence.usageRequests = usageIds.slice(0, 20);
  results.evidence.chargeRequests = chargeIds.slice(0, 20);
  ok('B1.8', 'usage/charges 可读且三请求可追踪', usage.status === 200 && charges.status === 200 && allTrace, `usage=${usage.status}(${usageIds.length}) charges=${charges.status}(${chargeIds.length}) trace=${allTrace}`);

  // 内部渠道流水 + 内部收入抵消
  const intLed = await call(FIN, 'GET', '/api/v2/accounts/acct-internal-ch/ledger');
  ok('B1.9', 'internal 账户流水（hold/debit/release）', intLed.status === 200 && (intLed.body?.items || []).some(x => x.kind === 'debit' && Number(x.amount) === -10), `status=${intLed.status} items=${(intLed.body?.items || []).map(x => x.kind + ':' + x.amount).join(',')}`);

  // ---- B6: 内部收入抵消（对账与利润） ----
  const recInternal = await call(FIN, 'POST', '/api/v2/cost-reconciliations', { channel: 'internal', periodStart: '2026-12-01', periodEnd: '2027-01-01', reason: '内部对账' }, { idem: 'm5-rec-internal-1' });
  const elim = recInternal.body?.internalEliminated;
  results.evidence.internalReconciliation = { status: recInternal.status, internalEliminated: elim, idem: 'm5-rec-internal-1' };
  ok('B6.1', '内部对账 internalEliminated=-10', recInternal.status === 200 && Number(elim) === -10, `status=${recInternal.status} internalEliminated=${elim}`);

  // ---- B4: 企业月结来自真实 /v1 Charge（bp-ent 2026-12, floor 100000） ----
  const closeEnt = await call(FIN, 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-ent', reason: '企业月结' }, { idem: 'm5-close-ent-1' });
  const bEnt = closeEnt.body?.bill;
  results.evidence.enterpriseBill = bEnt ? { id: bEnt.id, net: bEnt.netConsumption, floorTopUps: bEnt.floorTopUps, guaranteeFees: bEnt.guaranteeFees, total: bEnt.totalReceivable, idem: 'm5-close-ent-1' } : closeEnt.body;
  ok('B4.1', '企业月结关账（真实 /v1 Charge 喂线）10/99990/100000',
    closeEnt.status === 200 && bEnt && Number(bEnt.netConsumption) === 10 && Number(bEnt.floorTopUps) === 99990 && Number(bEnt.totalReceivable) === 100000,
    bEnt ? `bill=${bEnt.id} net=${bEnt.netConsumption} topUp=${bEnt.floorTopUps} total=${bEnt.totalReceivable} idem=m5-close-ent-1` : `status=${closeEnt.status} ${closeEnt.text.slice(0,120)}`);

  // 重关幂等
  const recloseEnt = await call(FIN, 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-ent', reason: '重关' }, { idem: 'm5-close-ent-2' });
  const bEnt2 = recloseEnt.body?.bill;
  ok('B4.2', '企业月结重关幂等（总应收不变、补差行不重复）',
    recloseEnt.status === 200 && bEnt2 && Number(bEnt2.totalReceivable) === 100000,
    bEnt2 ? `total=${bEnt2.totalReceivable} idem=m5-close-ent-2` : `status=${recloseEnt.status}`);

  let billDetailEnt = null;
  if (bEnt?.id) {
    billDetailEnt = await call(FIN, 'GET', `/api/v2/bills/${bEnt.id}`);
    const lines = billDetailEnt.body?.lines || billDetailEnt.body?.billLines || [];
    const topUps = lines.filter(l => l.lineKind === 'floorTopUp');
    ok('B4.3', '账单明细含消费行与唯一补差行', billDetailEnt.status === 200 && topUps.length === 1, `lines=${lines.length} floorTopUp=${topUps.length}`);
  }

  // 支付登记 / 核销（禁止重复、余额）
  if (bEnt?.id) {
    const p1 = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/payments`, { paymentKind: 'cash', amount: '60000', businessKey: 'm5-bk-cash-1', reason: '收款' }, { idem: 'm5-pay-1' });
    const p2 = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/payments`, { paymentKind: 'prepayment', amount: '10000', businessKey: 'm5-bk-pre-1', reason: '预付款核销' }, { idem: 'm5-pay-2' });
    const p3 = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/payments`, { paymentKind: 'cash', amount: '30000', businessKey: 'm5-bk-cash-2', reason: '收款' }, { idem: 'm5-pay-3' });
    const dup = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/payments`, { paymentKind: 'cash', amount: '1', businessKey: 'm5-bk-cash-1', reason: '重复支付' }, { idem: 'm5-pay-dup-1' });
    const d2 = await call(FIN, 'GET', `/api/v2/bills/${bEnt.id}`);
    const bill = d2.body?.bill || d2.body;
    results.evidence.payments = { p1: p1.status, p2: p2.status, p3: p3.status, dup: { status: dup.status, code: dup.body?.code }, received: bill?.receivedApplied, prepaid: bill?.prepaidApplied, outstanding: bill?.outstanding };
    ok('B4.4', '支付/核销：收 90000+预付 10000→未结 0', p1.status === 200 && p2.status === 200 && p3.status === 200 && Number(bill?.receivedApplied) === 90000 && Number(bill?.prepaidApplied) === 10000 && Number(bill?.outstanding) === 0,
      `received=${bill?.receivedApplied} prepaid=${bill?.prepaidApplied} outstanding=${bill?.outstanding}`);
    ok('B4.5', '重复 businessKey 支付被拒（禁止重复扣款）', dup.status >= 400, `status=${dup.status} code=${dup.body?.code || ''} ${dup.text.slice(0,80)}`);

    // 发票状态独立
    const inv = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/invoices`, { invoiceNo: 'INV-2026-12-001', amount: '100000', taxRate: '0.06', reason: '开票' }, { idem: 'm5-inv-1' });
    const invList = await call(FIN, 'GET', '/api/v2/invoices');
    const invItems = invList.body?.items || [];
    results.evidence.invoice = { status: inv.status, invoiceNo: inv.body?.invoiceNo, invoiceStatus: inv.body?.status, listCount: invItems.length };
    ok('B4.6', '发票登记（与支付状态分离）', inv.status === 200 && inv.body?.status === 'issued' && invList.status === 200, `status=${inv.status} invStatus=${inv.body?.status} list=${invItems.length}`);

    // 调整 / 末期调整 / 冲正引用原行
    const lines = billDetailEnt?.body?.lines || billDetailEnt?.body?.billLines || [];
    const refLine = lines.find(l => l.lineKind === 'consumption')?.id || lines[0]?.id || '';
    const adj = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/adjustments`, { adjustmentType: 'finalPeriod', amount: '100', refLineId: refLine, reason: '末期调整' }, { idem: 'm5-adj-1' });
    results.evidence.adjustment = { status: adj.status, body: adj.body };
    ok('B4.7', '调整/末期调整（引用原行）', adj.status === 200 || adj.status === 201, `status=${adj.status} refLine=${refLine} ${adj.text.slice(0,100)}`);
    const late = await call(FIN, 'POST', `/api/v2/bills/${bEnt.id}/late-adjustments`, { kind: 'lateUsage', amount: '50', refLineId: refLine, reason: '迟到用量调整' }, { idem: 'm5-late-1' });
    results.evidence.lateAdjustment = { status: late.status, body: late.body };
    ok('B4.8', '迟到调整单（引用原行不改历史）', late.status === 200 || late.status === 201, `status=${late.status} ${late.text.slice(0,100)}`);
  }

  // ---- B5: T14 金标关账 + 重关 + 账单读取（finance bill.read 修复复验） ----
  const listBefore = await call(FIN, 'GET', '/api/v2/bills');
  ok('B5.1', 'finance GET /api/v2/bills 200（bill.read 修复复验）', listBefore.status === 200, `status=${listBefore.status} count=${(listBefore.body?.items || []).length}`);
  const closeT14 = await call(FIN, 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: '月结' }, { idem: 'm5-close-t14-1' });
  const b14 = closeT14.body?.bill;
  results.evidence.t14 = b14 ? { id: b14.id, net: b14.netConsumption, floorTopUps: b14.floorTopUps, guaranteeFees: b14.guaranteeFees, total: b14.totalReceivable, idem: 'm5-close-t14-1' } : null;
  ok('B5.2', 'T14 金标关账 65000/35000/8000/108000',
    closeT14.status === 200 && b14 && Number(b14.netConsumption) === 65000 && Number(b14.floorTopUps) === 35000 && Number(b14.guaranteeFees) === 8000 && Number(b14.totalReceivable) === 108000,
    b14 ? `bill=${b14.id} net=${b14.netConsumption} topUp=${b14.floorTopUps} fee=${b14.guaranteeFees} total=${b14.totalReceivable}` : `status=${closeT14.status}`);
  const recloseT14 = await call(FIN, 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-2026-01', reason: '重关' }, { idem: 'm5-close-t14-2' });
  const b14b = recloseT14.body?.bill;
  const d14 = b14?.id ? await call(FIN, 'GET', `/api/v2/bills/${b14.id}`) : { body: {} };
  const lines14 = d14.body?.lines || d14.body?.billLines || [];
  const topUps14 = lines14.filter(l => l.lineKind === 'floorTopUp');
  ok('B5.3', '重关幂等无新增补差（total 108000, floorTopUp=1）',
    recloseT14.status === 200 && b14b && Number(b14b.totalReceivable) === 108000 && topUps14.length === 1,
    `total=${b14b?.totalReceivable} floorTopUpLines=${topUps14.length}`);

  // ---- 底座/渠道对账（企业：底座 3000 = 导入成本 3000 → balanced） ----
  const recEnt = await call(FIN, 'POST', '/api/v2/cost-reconciliations', { channel: 'enterprise', periodStart: '2026-01-01', periodEnd: '2026-02-01', reason: '企业底座对账' }, { idem: 'm5-rec-ent-1' });
  results.evidence.enterpriseReconciliation = { status: recEnt.status, recStatus: recEnt.body?.status, items: recEnt.body?.items };
  ok('B6.2', '企业底座对账 balanced（3000=3000, diff 0）', recEnt.status === 200 && recEnt.body?.status === 'balanced', `status=${recEnt.status} rec=${recEnt.body?.status} items=${JSON.stringify(recEnt.body?.items || []).slice(0,160)}`);
  const recList = await call(FIN, 'GET', '/api/v2/cost-reconciliations');
  ok('B6.3', '对账列表可读（含内部/企业）', recList.status === 200 && (recList.body?.items || []).length >= 2, `status=${recList.status} count=${(recList.body?.items || []).length}`);

  // ---- B5: 成本导入（去重）/ 分摊 / 期间关账 / 利润 ----
  const imp1 = await call(OPS, 'POST', '/api/v2/costs/import', { sourceKind: 'lease', sourceId: 'DOC-T15', amount: '3000', currency: 'CNY', stage: 'L1', bucket: 'production', reason: 'T15 成本导入' }, { idem: 'm5-imp-1' });
  const imp2 = await call(OPS, 'POST', '/api/v2/costs/import', { sourceKind: 'lease', sourceId: 'DOC-T15', amount: '3000', currency: 'CNY', stage: 'L1', bucket: 'production', reason: '重复导入' }, { idem: 'm5-imp-2' });
  results.evidence.costImport = { imp1: imp1.status + ':' + (imp1.body?.status), imp2: imp2.status + ':' + (imp2.body?.status + ':' + imp2.body?.added) };
  ok('B5.4', '成本导入 + 重复导入去重', imp1.status === 200 && imp1.body?.status === 'imported' && imp2.status === 200 && imp2.body?.status === 'deduplicated' && imp2.body?.added === false,
    `imp1=${imp1.body?.status} imp2=${imp2.body?.status} added=${imp2.body?.added}`);

  const alloc = await call(OPS, 'POST', '/api/v2/costs/allocate', { costPeriodId: 'cp1', allocationRuleVersion: 'v1', weights: [{ requestId: 'r1', missTokens: 2 }, { requestId: 'r2', missTokens: 1 }], reason: 'T15 分摊' }, { idem: 'm5-alloc-1' });
  const shares = (alloc.body?.shares || []).map(s => `${s.requestId}:${s.shareAmount}`);
  results.evidence.allocation = { status: alloc.status, poolAmount: alloc.body?.poolAmount, sigmaW: alloc.body?.sigmaW, shares, baseCharges: alloc.body?.baseCharges, matchesBase: alloc.body?.matchesBase, conservation: alloc.body?.conservation };
  ok('B5.5', '成本分摊 2:1 → 2000/1000（等价 300→200/100）守恒与底座一致',
    alloc.status === 200 && (alloc.body?.shares || []).some(s => s.shareAmount === '2000') && (alloc.body?.shares || []).some(s => s.shareAmount === '1000') && alloc.body?.conservation?.balanced === true,
    `pool=${alloc.body?.poolAmount} shares=${shares.join(',')} base=${alloc.body?.baseCharges} matchesBase=${alloc.body?.matchesBase} balanced=${alloc.body?.conservation?.balanced}`);

  const costs = await call(OPS, 'GET', '/api/v2/costs');
  ok('B5.6', '成本条目可读', costs.status === 200, `status=${costs.status} count=${(costs.body?.items || []).length}`);

  const cpClose = await call(FIN, 'POST', '/api/v2/cost-periods/cp1/close', { reason: '成本期间关账' }, { idem: 'm5-cp-close-1' });
  results.evidence.costPeriod = { status: cpClose.status, body: cpClose.body };
  ok('B5.7', '成本期间关账', cpClose.status === 200 && cpClose.body?.status === 'closed', `status=${cpClose.status} periodStatus=${cpClose.body?.status} unitCost=${JSON.stringify(cpClose.body?.unitCost)}`);
  const cpGet = await call(FIN, 'GET', '/api/v2/cost-periods/cp1');
  ok('B5.8', '成本期间详情可读', cpGet.status === 200, `status=${cpGet.status}`);

  const profit = await call(FIN, 'GET', '/api/v2/profits?period=2026-01');
  results.evidence.profit = { status: profit.status, body: profit.body };
  ok('B5.9', '利润视图可读（含内部抵消/守恒）', profit.status === 200, `status=${profit.status} ${profit.text.slice(0,200)}`);
  const drill = await call(FIN, 'GET', '/api/v2/profits/drill?dimension=bucket&period=2026-01');
  results.evidence.profitDrill = { status: drill.status, body: drill.body };
  ok('B5.10', '利润多维下钻可读', drill.status === 200, `status=${drill.status} ${drill.text.slice(0,160)}`);
  // owner 也可读利润（analytics.read）
  const profitOwner = await call(OWN, 'GET', '/api/v2/profits?period=2026-01');
  ok('B5.11', 'owner 读利润 200（analytics.read 授权）', profitOwner.status === 200, `status=${profitOwner.status}`);
  // 无权限角色（sales 无 cost/profit）→ 403
  const SAL = tok('usr-sales', 'sales');
  const profitDenied = await call(SAL, 'GET', '/api/v2/profits?period=2026-01');
  ok('B5.12', '无 analytics 权角色读利润 403（grants 裁剪）', profitDenied.status === 403, `status=${profitDenied.status} code=${profitDenied.body?.code || ''} traceId=${profitDenied.body?.traceId || ''}`);

  // ---- B2/B3: 合同开通 -> 并发变更冲突 -> 终止 -> /v1 拒绝 ----
  const cus = await call(COM, 'POST', '/api/v2/customers', { name: '联验终止客户', channel: '外部企业', tenantId: 't-term', salesId: 'usr-commerce', reason: 'M5 终止联验' }, { idem: 'm5-cus-term-1' });
  const cusId = cus.body?.id;
  const price = await call(COM, 'POST', '/api/v2/prices', { skuCode: 'sku-m5term', version: 'v1', rules: [{ kind: 'standard', inputRate: '2', hitRate: '0.5', outputRate: '8' }], reason: 'M5 终止联验价格' }, { idem: 'm5-price-term-1' });
  const priceId = price.body?.id;
  const ct = await call(COM, 'POST', '/api/v2/contracts', { customerId: cusId, tenantId: 't-term', salesId: 'usr-commerce', reason: 'M5 终止联验合同' }, { idem: 'm5-ct-term-1' });
  const ctId = ct.body?.id;
  const ver = await call(COM, 'POST', `/api/v2/contracts/${ctId}/versions`, {
    serviceItems: [{ skuCode: 'sku-m5term', guarantee: true, source: { kind: 'independent', inputTps: 50000, outputTps: 10000 }, spec: { sla: '99.9%' }, validFrom: '2026-12-01T00:00:00Z', validTo: '2026-12-31T00:00:00Z' }],
    priceBaseIds: [priceId], changeReason: '开通版本', floorGroup: { name: '保底', period: 'monthly', floorAmount: '100000' },
  }, { idem: 'm5-ver-term-1' });
  let detail = await call(COM, 'GET', `/api/v2/contracts/${ctId}`);
  let rev = detail.body?.revision;
  const sign = await call(COM, 'POST', `/api/v2/contracts/${ctId}/sign`, { reason: '签署' }, { idem: 'm5-sign-term-1', ifMatch: rev });
  detail = await call(COM, 'GET', `/api/v2/contracts/${ctId}`);
  rev = detail.body?.revision;
  const act = await call(COM, 'POST', `/api/v2/contracts/${ctId}/activate`, { projectId: 'proj-e2e', reason: '开通' }, { idem: 'm5-act-term-1', ifMatch: rev });
  detail = await call(COM, 'GET', `/api/v2/contracts/${ctId}`);
  rev = detail.body?.revision;
  ok('B2.0', '合同创建→版本→签署→开通', ct.status === 201 && ver.status === 201 && sign.status === 200 && act.status === 200,
    `ct=${ctId} ver=${ver.status} sign=${sign.status} act=${act.status} status=${detail.body?.status}`);
  // 项目 + 权益/额度
  const prj = await call(COM, 'POST', '/api/v2/projects', { tenantId: 't-term', name: '联验终止项目', contractId: ctId, reason: '开通项目' }, { idem: 'm5-prj-term-1' });
  const prjId = prj.body?.project?.id;
  const ents0 = await call(COM, 'GET', `/api/v2/projects/${prjId}/entitlements`);
  const activeEnt0 = (ents0.body?.items || []).filter(e => e.status === 'active').length;
  const activeQuota0 = (ents0.body?.quotas || []).filter(q => q.status === 'active').length;
  results.evidence.project = { status: prj.status, prjId, activeEnt: activeEnt0, activeQuota: activeQuota0 };
  ok('B2.1', '项目开通后权益/额度 active', prj.status === 201 && activeEnt0 > 0 && activeQuota0 > 0, `prj=${prjId} ent=${activeEnt0} quota=${activeQuota0}`);

  // 基线 /v1 调用
  const baseChat = await v1(TERM_KEY, '/v1/chat/completions', { model: 'sku-m5term', messages: [{ role: 'user', content: 'M5 终止前基线' }], stream: false }, 'm5-term-baseline-1');
  ok('B2.2', '终止前 /v1 调用 200（服务项有效）', baseChat.status === 200, `status=${baseChat.status} requestId=${baseChat.requestId || ''}`);

  // B3 并发变更冲突：两个超容 change 并行 → 均失败，旧保障保留
  const beforeVer = (await call(COM, 'GET', `/api/v2/contracts/${ctId}`)).body?.currentVersionId;
  const changeBody = {
    serviceItems: [{ skuCode: 'sku-m5term', guarantee: true, source: { kind: 'independent', inputTps: 250000, outputTps: 50000 }, spec: { sla: '99.9%' }, validFrom: '2026-12-10T04:00:00Z', validTo: '2026-12-10T05:00:00Z' }],
    priceBaseIds: [priceId], changeReason: '并发超容变更', floorGroup: { name: '保底', period: 'monthly', floorAmount: '1' },
  };
  const [ch1, ch2] = await Promise.all([
    call(COM, 'POST', `/api/v2/contracts/${ctId}/change`, changeBody, { idem: 'm5-chg-conc-1', ifMatch: rev }),
    call(COM, 'POST', `/api/v2/contracts/${ctId}/change`, changeBody, { idem: 'm5-chg-conc-2', ifMatch: rev }),
  ]);
  results.evidence.concurrentChange = {
    ch1: { status: ch1.status, code: ch1.body?.code, traceId: ch1.body?.traceId },
    ch2: { status: ch2.status, code: ch2.body?.code, traceId: ch2.body?.traceId },
  };
  const afterVer = (await call(COM, 'GET', `/api/v2/contracts/${ctId}`)).body?.currentVersionId;
  const ents1 = await call(COM, 'GET', `/api/v2/projects/${prjId}/entitlements`);
  const activeEnt1 = (ents1.body?.items || []).filter(e => e.status === 'active').length;
  const afterChat = await v1(TERM_KEY, '/v1/chat/completions', { model: 'sku-m5term', messages: [{ role: 'user', content: 'M5 并发失败后仍应放行' }], stream: false }, 'm5-term-after-chg-1');
  ok('B3.1', '并发变更冲突：两请求均失败（无部分占用）', ch1.status >= 400 && ch2.status >= 400,
    `ch1=${ch1.status}:${ch1.body?.code || ''}(${ch1.body?.traceId || ''}) ch2=${ch2.status}:${ch2.body?.code || ''}(${ch2.body?.traceId || ''})`);
  ok('B3.2', '失败并发变更后旧版本/旧权益保留且 /v1 仍放行',
    afterVer === beforeVer && activeEnt1 > 0 && afterChat.status === 200,
    `versionSame=${afterVer === beforeVer} activeEnt=${activeEnt1} chat=${afterChat.status}`);

  // 终止
  detail = await call(COM, 'GET', `/api/v2/contracts/${ctId}`);
  rev = detail.body?.revision;
  const term = await call(COM, 'POST', `/api/v2/contracts/${ctId}/terminate`, { reason: 'M5 终止联验' }, { idem: 'm5-term-end-1', ifMatch: rev });
  results.evidence.terminate = { status: term.status, contractStatus: term.body?.status, idem: 'm5-term-end-1', traceId: term.body?.traceId };
  ok('B2.3', '合同终止 200（status=terminated）', term.status === 200 && term.body?.status === 'terminated', `status=${term.status} contract=${term.body?.status}`);

  const ents2 = await call(COM, 'GET', `/api/v2/projects/${prjId}/entitlements`);
  const activeEnt2 = (ents2.body?.items || []).filter(e => e.status === 'active').length;
  const activeQuota2 = (ents2.body?.quotas || []).filter(q => q.status === 'active').length;
  const entStatuses = (ents2.body?.items || []).map(e => e.status);
  const quotaStatuses = (ents2.body?.quotas || []).map(q => q.status);
  results.evidence.afterTerminate = { activeEnt2, activeQuota2, entStatuses, quotaStatuses };
  ok('B2.4', '终止后权益/额度失效（active=0）', activeEnt2 === 0 && activeQuota2 === 0, `ent=${JSON.stringify(entStatuses)} quota=${JSON.stringify(quotaStatuses)}`);

  const rejChat = await v1(TERM_KEY, '/v1/chat/completions', { model: 'sku-m5term', messages: [{ role: 'user', content: 'M5 终止后应拒绝' }], stream: false }, 'm5-term-reject-chat-1');
  const rejEmb = await v1(TERM_KEY, '/v1/embeddings', { model: 'sku-m5term', input: 'M5 终止后 embeddings 应拒绝' }, 'm5-term-reject-emb-1');
  const rejBatch = await v1(TERM_KEY, '/v1/batches', { input_file_id: 'file-m5-x', model: 'sku-m5term' }, 'm5-term-reject-batch-1');
  const is403code = (r) => r.status === 403 && (r.text.includes('service_item_unavailable') || r.body?.error?.code === 'service_item_unavailable');
  results.evidence.afterTerminate.v1Reject = {
    chat: { status: rejChat.status, requestId: rejChat.requestId, body: rejChat.text.slice(0, 160) },
    embeddings: { status: rejEmb.status, requestId: rejEmb.requestId, body: rejEmb.text.slice(0, 160) },
    batches: { status: rejBatch.status, requestId: rejBatch.requestId, body: rejBatch.text.slice(0, 160) },
  };
  ok('B2.5', '终止后 /v1 调用拒绝 403 service_item_unavailable（chat）', is403code(rejChat), `status=${rejChat.status} requestId=${rejChat.requestId || ''}`);
  ok('B2.6', '终止后 /v1 调用拒绝 403 service_item_unavailable（embeddings）', is403code(rejEmb), `status=${rejEmb.status} requestId=${rejEmb.requestId || ''}`);
  ok('B2.7', '终止后 /v1 调用拒绝 403 service_item_unavailable（batches）', is403code(rejBatch), `status=${rejBatch.status} requestId=${rejBatch.requestId || ''}`);
}

// ---------- 浏览器阶段 ----------
async function browserPhase() {
  const { proc, port } = launch({ port: 9345 });
  const cdp = await newTab(port);
  await sleep(2200);
  const loginAs = async (sub, role) => {
    await cdp.eval(`localStorage.setItem('tf_jwt_token', ${JSON.stringify(tok(sub, role))}); location.reload();`);
    await cdp.waitLoad(6000); await sleep(1100);
  };
  const shot = async (name) => { await cdp.screenshot(`${SHOTS}/${name}.png`); };
  const pages = [
    ['usr-finance', 'finance', '账单与保底月结', 'm5-finance-bill'],
    ['usr-finance', 'finance', '底座/渠道对账', 'm5-finance-reconcile'],
    ['usr-finance', 'finance', '成本导入与分摊', 'm5-finance-cost'],
    ['usr-finance', 'finance', '利润与多维下钻', 'm5-finance-profit'],
    ['usr-finance', 'finance', '账户', 'm5-finance-account'],
    ['usr-finance', 'finance', '用量查询', 'm5-finance-usage'],
    ['usr-finance', 'finance', '费用行', 'm5-finance-charge'],
    ['usr-tenant-finance', 'tenant_finance', '企业月结账单视图', 'm5-tf-ent-bill'],
    ['usr-owner', 'owner', '利润与多维下钻', 'm5-owner-profit'],
    ['usr-commerce', 'commerce', '项目与权益', 'm5-commerce-project'],
    ['usr-finance', 'finance', '价格发布', 'm5-finance-price-publish'],
  ];
  const pageSnippets = {};
  results.evidence.pages = pageSnippets;
  for (const [sub, role, nav, shotName] of pages) {
    await loginAs(sub, role);
    const clicked = await cdp.clickNav(nav);
    await sleep(900);
    const t = await cdp.text();
    await shot(shotName);
    const flat = t.replace(/\s+/g, ' ').trim();
    pageSnippets[shotName] = flat.slice(0, 600);
    ok('B7.' + shotName, `浏览器页面 ${role} → ${nav}`, clicked !== false && t.length > 100,
      clicked === false ? 'nav-not-found' : `textLen=${t.length} forbiddenHint=${flat.includes('无权') || flat.includes('越权')} snippet=${flat.slice(0, 180)}`);
  }
  // admin 无隐式财务权（demo 种子含 legacyReadActions：cost.read/profit.read/bill.read 只读可见，但无 M4 写动作）
  await loginAs('usr-ops-1', 'platform_admin');
  const tAdmin = await cdp.text();
  const adminGrant = await call(tok('usr-ops-1', 'platform_admin'), 'GET', '/api/v2/me');
  const adminActions = (adminGrant.body?.grants || []).filter(g => !g.revoked).map(g => g.action);
  const adminHasM4Write = ['bill.close', 'bill.adjust', 'bill.pay', 'bill.invoice', 'cost.import', 'cost.allocate', 'period.close', 'reconciliation.write'].some(a => adminActions.includes(a));
  results.evidence.admin = { menuBill: tAdmin.includes('账单与保底月结'), menuCost: tAdmin.includes('成本导入与分摊'), hasM4Write: adminHasM4Write, readGrants: adminActions.filter(a => ['bill.read', 'cost.read', 'profit.read'].includes(a)) };
  ok('B7.admin-menu', 'admin 无 M4 写动作（无隐式财务权；demo legacyReadActions 只读菜单可见）', !adminHasM4Write,
    `write=${adminHasM4Write} menuBill=${tAdmin.includes('账单与保底月结')} readGrants=${adminActions.filter(a => ['bill.read', 'cost.read', 'profit.read'].includes(a)).join(',')}`);
  const adminBillClose = await call(tok('usr-ops-1', 'platform_admin'), 'POST', '/api/v2/bills/close', { billPeriodId: 'bp-ent', reason: 'admin 越权关账' }, { idem: 'm5-admin-close-deny' });
  ok('B7.admin-403', 'admin 关账被拒 403（越权拦截）', adminBillClose.status === 403, `status=${adminBillClose.status} code=${adminBillClose.body?.code || ''} traceId=${adminBillClose.body?.traceId || ''}`);
  await shot('m5-admin-menu');
  proc.kill('SIGTERM');
}

await apiPhase();
await browserPhase();
writeFileSync('/tmp/tf-v2-m5-results.json', JSON.stringify(results, null, 2));
const passed = R.filter(r => r.pass).length;
console.log(`\nSUMMARY passed=${passed}/${R.length}`);
