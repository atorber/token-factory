// V4.0 最终集成端到端验收（Phase 2B2）：06 ops 日常运营主线 + 06 fresh 从零建厂到首笔调用。
// 真实 headless Chrome + 18390 预览；截图写入 qa/v4/screenshots/。
// 运行：TF_BASE=http://127.0.0.1:18390 node qa/v4/acceptance-mainline.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch, newTab, sleep } from '../../web/tests/browser/cdp.mjs';

const BASE = process.env.TF_BASE || 'http://127.0.0.1:18390';
const SHOTS = new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const T0000 = '2026-12-29T00:00:00+08:00';
const T0800 = '2026-12-29T08:00:00+08:00';
const T0900 = '2026-12-29T09:00:00+08:00';
const T1000 = '2026-12-29T10:00:00+08:00';
const T1100 = '2026-12-29T11:00:00+08:00';
const T1800 = '2026-12-29T18:00:00+08:00';

const port = Number(process.env.QA_PORT || 9464);
const browser = launch({ port });
let cdp;
const results = [];
const pass = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 600) });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + String(detail).slice(0, 300) : ''}`);
};
const near = (a, b, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= tol;

async function ev(expr) {
  return cdp.eval(expr);
}
async function go(path) {
  await cdp.navigate(BASE + path);
  await sleep(480);
}
async function click(sel) {
  const ok = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  await sleep(300);
  return ok;
}
async function clickText(sel, text) {
  const ok = await ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => (x.textContent || '').includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`);
  await sleep(280);
  return ok;
}
async function fill(sel, value) {
  const ok = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(180);
  return ok;
}
async function waitFor(expr, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await ev(expr)) return true; } catch { /* ignore */ }
    await sleep(120);
  }
  return false;
}
async function text(sel = 'body') {
  return ev(`(document.querySelector(${JSON.stringify(sel)}) || document.body).innerText`);
}
async function shot(file) {
  await sleep(200);
  await cdp.screenshot(`${SHOTS}${file}`);
}
const stateExpr = (expr) => ev(`(() => { const s = window.__v4.getState(); return ${expr}; })()`);
async function setViewport(width, height, dpr = 1) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: width <= 450 });
  await sleep(250);
}

try {
  await sleep(900);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try { cdp = await newTab(port); } catch { await sleep(300); }
  }
  if (!cdp) throw new Error('CDP 启动失败');
  await cdp.enable();
  await setViewport(1440, 900, 1);
  await cdp.navigate(`${BASE}/overview`);
  await sleep(800);
  await ev(`window.__v4.setRole('admin'); window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops');`);
  await sleep(500);
  await ev(`localStorage.setItem('tf-v3:legacy-sentinel', 'keep-me')`);

  // 0. 自检
  const sc = await ev('window.__v4SelfCheck()');
  pass('__v4SelfCheck() 30/30', !!sc && sc.failed === 0 && sc.passed === 30 && sc.total === 30, `${sc?.passed}/${sc?.total} failed=${sc?.failed}`);

  /* ==================== A. 06 ops 日常运营主线 ==================== */
  // A1. 08:00 基线 P01
  await go('/overview');
  const base08 = await ev(`(() => {
    const s = window.__v4.getState();
    const t = document.body.innerText;
    const tok = document.querySelector('[data-testid="metric-tokens"]')?.innerText || '';
    const cost = document.querySelector('[data-testid="metric-cost"]')?.innerText || '';
    const unit = document.querySelector('[data-testid="metric-unit-cost"]')?.innerText || '';
    const cov = document.querySelector('[data-testid="overview-coverage-note"]')?.innerText || '';
    const banner = document.querySelector('[data-testid="overview-risk-banner"]')?.innerText || '';
    const tasks = document.querySelector('[data-testid="overview-tasks"]')?.innerText || '';
    const uniqueX = new Set([...document.querySelectorAll('[data-testid="overview-trend-chart"] svg circle')].map(c => Number(c.getAttribute('cx')).toFixed(1))).size;
    const sum = window.__v4.selectors.overviewSummary(s, 'today');
    const slots = window.__v4.selectors.hourlyBucketsInRange(s, T0000, T0800);
    const metricCards = (document.querySelector('[data-testid="metric-cards"]')?.innerText || '').replace(/\\s+/g, '');
    const donut = (document.querySelector('[data-testid="overview-donut"]')?.innerText || '').replace(/\\s+/g, '');
    return {
      clock: s.clock, tok, cost, unit, cov, banner, tasks, uniqueX, slots: slots.length,
      processed: sum.processed,
      cardCount: sum.cardCount, idleCards: sum.idleCards,
      metricCards, donut,
    };
  })()`.replace('T0000', JSON.stringify(T0000)).replace('T0800', JSON.stringify(T0800)));
  pass('A1 08:00 基线：8.00 亿 / 8 个已实现小时桶（00–08，不含 08–09）',
    base08.processed === 800000000 && base08.tok.includes('8.00 亿') && base08.slots === 8 && base08.uniqueX === 8 && base08.cov.includes('8/8 小时'),
    JSON.stringify({ processed: base08.processed, slots: base08.slots, uniqueX: base08.uniqueX, cov: base08.cov }));
  pass('A1 08:00 基线：40 卡 / 已部署 32 / 空闲 8，生产 ¥2,080 / 总 ¥2,480，单位 2.60 / 3.10，小时费率 ¥260/时',
    base08.cardCount === 40 && base08.idleCards === 8 && base08.metricCards.includes('40卡') && base08.metricCards.includes('空闲8卡') && base08.donut.includes('已部署32卡') && base08.donut.includes('空闲8卡') &&
    base08.cost.includes('¥2,080') && base08.cost.includes('总租 ¥2,480') && base08.cost.includes('费率 ¥260/时') && base08.unit.includes('¥2.60') && base08.unit.includes('¥3.10'),
    JSON.stringify({ cardCount: base08.cardCount, idle: base08.idleCards, metricCards: base08.metricCards.slice(0, 80), donut: base08.donut.slice(0, 80), cost: base08.cost, unit: base08.unit }));
  pass('A1 08:00 缺口条仅未满足需求客户 1（青禾智能），待办 1 客户',
    base08.banner.includes('未满足需求客户（1）：青禾智能') && !base08.banner.includes('星河云科技') && base08.tasks.includes('1 客户'),
    base08.banner.replace(/\n/g, ' '));
  await shot('P01-ops-1440.png');

  // A2. P13 D-C02 缺口 → P11 自动选中 L02/AS03 → 扩容预热 → 联验 → P13 复评确认
  await go('/production/demands?demand=D-C02');
  const d02 = await ev(`(() => {
    const s = window.__v4.getState();
    const dv = window.__v4.selectors.demandView(s, 'D-C02');
    const w08 = window.__v4.selectors.ledgerAt(s, 'PL01', ${JSON.stringify(T0800)});
    const t = document.querySelector('[data-testid="p13-detail"]')?.innerText || '';
    return {
      requested: dv?.detail?.requested || null,
      worstGap: dv?.detail?.worstGap || null,
      w08: { e: w08.effective, g: w08.guaranteed, r: w08.remaining },
      hasGapText: t.includes('20,000') && t.includes('4,000'),
      hasEntry: !!document.querySelector('[data-testid="p13-entry-expand"]'),
    };
  })()`);
  pass('A2 P13 D-C02 需求 120k/24k；08:00 E=180k/36k、G=80k/16k、剩余 100k/20k、缺口 20k/4k',
    d02.requested && d02.requested.in === 120000 && d02.requested.out === 24000 &&
    d02.w08.e.in === 180000 && d02.w08.e.out === 36000 && d02.w08.g.in === 80000 && d02.w08.g.out === 16000 &&
    d02.w08.r.in === 100000 && d02.w08.r.out === 20000 &&
    d02.worstGap && d02.worstGap.in === 20000 && d02.worstGap.out === 4000 && d02.hasGapText && d02.hasEntry,
    JSON.stringify({ req: d02.requested, gap: d02.worstGap, w08: d02.w08 }));
  await shot('P13-demand-gap.png');
  await click('[data-testid="p13-entry-expand"]');
  await sleep(500);
  const onLines = await ev(`location.pathname + '?' + new URLSearchParams(location.search).toString()`);
  const expandOpen = await waitFor(`!!document.querySelector('[data-testid="p11-action-expand"]')`);
  const nodeVal = await ev(`document.querySelector('[data-testid="p11-action-node"]')?.value || ''`);
  pass('A2 缺口入口进 P11 自动选中 L02/AS03 并打开扩容预览', expandOpen && onLines.includes('line=L02') && nodeVal === 'AS03', `${onLines} node=${nodeVal}`);
  await shot('P11-AS03-scale-preview.png');
  await click('[data-testid="p11-action-confirm"]');
  await sleep(350);
  const warm = await stateExpr(`({
    as03: s.nodes.find(n => n.id === 'AS03')?.usage,
    pending: s.productionLines.find(l => l.id === 'L02')?.pendingScale,
    status: s.productionLines.find(l => l.id === 'L02')?.status,
    cap: window.__v4.selectors.productLineCapacityAt(s, 'PL01', s.clock),
    warmText: !!document.querySelector('[data-testid="p11-warming"]'),
  })`);
  pass('A2 扩容预热：AS03 占用、有效产能不变 180k/36k 且显示预热提示',
    warm.as03 === '已占用' && warm.pending === 1 && warm.cap.effective.in === 180000 && warm.cap.effective.out === 36000 && warm.warmText,
    JSON.stringify(warm));
  await click('[data-testid="p11-validate"]');
  await sleep(350);
  const afterVal = await stateExpr(`(() => {
    const cap = window.__v4.selectors.productLineCapacityAt(s, 'PL01', s.clock);
    const l2 = cap.lines.find(l => l.lineId === 'L02');
    const rate = window.__v4.selectors.costRateAt(s, s.clock);
    return { l2: l2.effective, all: cap.effective, prod: rate.production, idle: rate.idle };
  })()`);
  pass('A2 联验通过：L02 120k/24k、全线 220k/44k，小时生产 310 / 闲置 0',
    afterVal.l2.in === 120000 && afterVal.l2.out === 24000 && afterVal.all.in === 220000 && afterVal.all.out === 44000 && near(afterVal.prod, 310) && near(afterVal.idle, 0),
    JSON.stringify(afterVal));

  await go('/production/demands?demand=D-C02');
  await click('[data-testid="p13-reevaluate"]');
  await sleep(350);
  await click('[data-testid="p13-confirm"]');
  await sleep(300);
  const modalInfo = await ev(`(() => {
    const m = document.querySelector('[data-testid="p13-confirm-modal"]');
    const btn = document.querySelector('[data-testid="p13-confirm-submit"]');
    return { text: m?.innerText || '', disabledBefore: btn?.disabled };
  })()`);
  pass('A2 确认弹窗含「已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底」，未勾选不可提交',
    modalInfo.text.includes('已预留，网关未启用客户优先调度') && modalInfo.text.includes('基础网关不执行客户级抢占、优先调度或严格吞吐兜底') && modalInfo.disabledBefore === true,
    `disabledBefore=${modalInfo.disabledBefore}`);
  await click('[data-testid="p13-confirm-ack"]');
  await sleep(200);
  await click('[data-testid="p13-confirm-submit"]');
  await sleep(400);
  const conf = await stateExpr(`(() => {
    const dv = window.__v4.selectors.demandView(s, 'D-C02');
    const w08 = window.__v4.selectors.ledgerAt(s, 'PL01', ${JSON.stringify(T0800)});
    const w09 = window.__v4.selectors.ledgerAt(s, 'PL01', ${JSON.stringify(T0900)});
    return { st: dv.statusKey, g08: w08.guaranteed, g09: w09.guaranteed, r09: w09.remaining, box: !!document.querySelector('[data-testid="p13-confirmed-box"]') };
  })()`);
  pass('A2 复评确认：08:00 G=80k/16k；09:00 G=200k/40k、剩余 20k/4k',
    conf.st === '已确认' && conf.g08.in === 80000 && conf.g08.out === 16000 && conf.g09.in === 200000 && conf.g09.out === 40000 && conf.r09.in === 20000 && conf.r09.out === 4000 && conf.box,
    JSON.stringify(conf));

  // A3. 推进 09:00：P01 / P14 / P27
  await click('[data-testid="advance-clock"]');
  await sleep(450);
  const clock09 = await stateExpr('s.clock');
  pass('A3 顶栏推进 09:00', clock09 === T0900, clock09);
  await go('/overview');
  const p01at09 = await ev(`(() => {
    const s = window.__v4.getState();
    const tok = document.querySelector('[data-testid="metric-tokens"]')?.innerText || '';
    const cost = document.querySelector('[data-testid="metric-cost"]')?.innerText || '';
    const unit = document.querySelector('[data-testid="metric-unit-cost"]')?.innerText || '';
    const cov = document.querySelector('[data-testid="overview-coverage-note"]')?.innerText || '';
    const uniqueX = new Set([...document.querySelectorAll('[data-testid="overview-trend-chart"] svg circle')].map(c => Number(c.getAttribute('cx')).toFixed(1))).size;
    const sum = window.__v4.selectors.overviewSummary(s, 'today');
    const slots = window.__v4.selectors.hourlyBucketsInRange(s, ${JSON.stringify(T0000)}, ${JSON.stringify(T0900)});
    return { tok, cost, unit, cov, uniqueX, processed: sum.processed, slots: slots.length };
  })()`);
  pass('A3 09:00 P01：9.00 亿 / 9 槽，生产 ¥2,390 / 总 ¥2,790，单位 2.66 / 3.10，小时费率 ¥310/时',
    p01at09.processed === 900000000 && p01at09.tok.includes('9.00 亿') && p01at09.slots === 9 && p01at09.uniqueX === 9 && p01at09.cov.includes('9/9 小时') &&
    p01at09.cost.includes('¥2,390') && p01at09.cost.includes('总租 ¥2,790') && p01at09.cost.includes('费率 ¥310/时') && p01at09.unit.includes('¥2.66') && p01at09.unit.includes('¥3.10'),
    JSON.stringify({ slots: p01at09.slots, tok: p01at09.tok.replace(/\n/g, ' '), cost: p01at09.cost.replace(/\n/g, ' '), unit: p01at09.unit.replace(/\n/g, ' ') }));
  await go(`/production/ledger?productLine=PL01&from=${encodeURIComponent(T0900)}&to=${encodeURIComponent(T1000)}`);
  const p14at09 = await stateExpr(`(() => {
    const w = window.__v4.selectors.ledgerAt(s, 'PL01', ${JSON.stringify(T0900)});
    const t = document.querySelector('[data-testid="page-P14"]')?.innerText || '';
    return { e: w.effective, g: w.guaranteed, r: w.remaining, has: t.includes('220,000') && t.includes('44,000') && t.includes('200,000') && t.includes('20,000') };
  })()`);
  pass('A3 P14 09:00 窗：E=220k/44k、G=200k/40k、剩余 20k/4k',
    p14at09.e.in === 220000 && p14at09.e.out === 44000 && p14at09.g.in === 200000 && p14at09.g.out === 40000 && p14at09.r.in === 20000 && p14at09.r.out === 4000 && p14at09.has,
    JSON.stringify(p14at09));
  await shot('P14-0900.png');
  await go('/analytics/cost');
  const p27at09 = await ev(`(() => {
    const s = window.__v4.getState();
    const rate = window.__v4.selectors.costRateAt(s, s.clock);
    const t = document.querySelector('[data-testid="page-P27"]')?.innerText || '';
    return { prod: rate.production, idle: rate.idle, total: rate.total, hasRate: t.includes('¥310.00') && t.includes('生产 ¥310.00') && t.includes('闲置 ¥0.00') };
  })()`);
  pass('A3 P27 09:00 小时成本：生产 310 / 闲置 0 / 总 310',
    near(p27at09.prod, 310) && near(p27at09.idle, 0) && near(p27at09.total, 310) && p27at09.hasRate, JSON.stringify(p27at09));
  await shot('P27-cost-ops-0900.png');

  // A4. 09:00 注入 L02 整线故障
  await click('[data-testid="inject-fault"]');
  await sleep(500);
  const fault = await stateExpr(`(() => {
    const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock);
    const rate = window.__v4.selectors.costRateAt(s, s.clock);
    const alert = s.alerts.find(a => a.ruleId === 'R-INST-ABN' && a.status === '待确认');
    return {
      e: w.effective, g: w.guaranteed, gap: w.gap, r: w.remaining,
      prod: rate.production, faultCost: rate.fault, total: rate.total,
      alertId: alert?.id, alertLevel: alert?.level,
      targets: window.__v4.selectors.availablePolicyTargets(s, 'PL01', s.clock).join(','),
    };
  })()`);
  pass('A4 L02 整线故障（09:00）：E=100k/20k、G=200k/40k、缺口 100k/20k、剩余 0',
    fault.e.in === 100000 && fault.e.out === 20000 && fault.g.in === 200000 && fault.g.out === 40000 && fault.gap.in === 100000 && fault.gap.out === 20000 && fault.r.in === 0 && fault.r.out === 0,
    JSON.stringify({ e: fault.e, g: fault.g, gap: fault.gap, r: fault.r }));
  pass('A4 故障产生 P23 告警待确认（严重），P15/P16 仅 L01 可选',
    !!fault.alertId && fault.alertLevel === '严重' && fault.targets === 'L01', JSON.stringify({ id: fault.alertId, level: fault.alertLevel, targets: fault.targets }));
  pass('A4 故障期五类成本 160+150=310', near(fault.prod, 160) && near(fault.faultCost, 150) && near(fault.total, 310), `${fault.prod}+${fault.faultCost}=${fault.total}`);

  await go('/overview');
  const p01fault = await ev(`(() => {
    const banner = document.querySelector('[data-testid="overview-risk-banner"]')?.innerText || '';
    const tasks = document.querySelector('[data-testid="overview-tasks"]')?.innerText || '';
    return { banner, tasks };
  })()`);
  pass('A4 P01 故障 banner 已保障客户 2（星河云科技、青禾智能）与待办 2 客户一致',
    p01fault.banner.includes('已保障客户（2）') && p01fault.banner.includes('星河云科技') && p01fault.banner.includes('青禾智能') && p01fault.banner.includes('100,000 / 20,000') && p01fault.tasks.includes('2 客户'),
    p01fault.banner.replace(/\n/g, ' '));
  await shot('P01-ops-fault-1440.png');

  await go('/production/ledger?productLine=PL01&from=' + encodeURIComponent(T0900) + '&to=' + encodeURIComponent(T1000));
  const p14fault = await ev(`(() => {
    const t = document.querySelector('[data-testid="page-P14"]')?.innerText || '';
    return { hasGap: t.includes('100,000') && t.includes('20,000'), hasR: t.includes('待评估'), hasFaultText: t.includes('故障') || t.includes('保障缺口') };
  })()`);
  pass('A4 P21/P14 有效台账缺口 100k/20k 与实时风险 R 待评估分列', p14fault.hasGap && p14fault.hasR && p14fault.hasFaultText, JSON.stringify(p14fault));
  await shot('P14-fault-window.png');

  await go('/monitoring/products');
  const p21fault = await ev(`(() => {
    const t = document.querySelector('[data-testid="page-P21"]')?.innerText || '';
    return { t: t.includes('100,000 / 20,000') && t.includes('200,000 / 40,000') && t.includes('保障缺口') && t.includes('实时风险缺口') && t.includes('待评估') };
  })()`);
  pass('A4 P21 故障态：有效 100k/20k、保障 200k/40k、有效缺口与实时 R 待评估分列', p21fault.t);

  await go('/monitoring/alerts');
  const p23text = await text();
  pass('A4 P23 告警中心显示 L02 整线故障（严重 · 待确认）', p23text.includes('生产线 L02 整线故障') && p23text.includes('待确认') && p23text.includes('严重'));
  await shot('P23-alerts-fault.png');

  await go('/scheduling/gateway');
  const p15fault = await ev(`(() => {
    const t = document.querySelector('[data-testid="p15-lines"]')?.innerText || '';
    const checks = document.querySelector('[data-testid="p15-health-checks"]')?.innerText || '';
    return { l02Removed: t.includes('L02') && t.includes('已摘除'), checkRemoved: checks.includes('L02') && checks.includes('已摘除'), l01Ok: t.includes('L01') };
  })()`);
  pass('A4 P15 仅 L01 可选（L02 已摘除，健康检查同步）', p15fault.l01Ok && p15fault.l02Removed && p15fault.checkRemoved, JSON.stringify(p15fault));
  await cdp.click('[data-testid="p15-sim-run"]');
  await sleep(500);
  const simFault = await ev(`(() => {
    const box = document.querySelector('[data-testid="p15-result"]')?.innerText || '';
    const trace = document.querySelector('[data-testid="p15-result-trace"]')?.innerText || '';
    const s = window.__v4.getState();
    const r = s.requests[0];
    return { box, trace, line: r?.policyResult, input: r?.input, hit: r?.hit, output: r?.output, processed: r?.processed, miss: r?.missInput };
  })()`);
  pass('A4 P15 模拟调用走 L01：1,000/600/200 → 1,200/未命中 400，返回追踪号',
    simFault.trace.startsWith('TR-') && simFault.line === 'L01' && simFault.input === 1000 && simFault.hit === 600 && simFault.output === 200 && simFault.processed === 1200 && simFault.miss === 400 && simFault.box.includes('L01'),
    JSON.stringify({ trace: simFault.trace, line: simFault.line, processed: simFault.processed }));
  await shot('P15-gateway-fault.png');
  await click('[data-testid="p15-goto-trace"]');
  await sleep(500);
  const p17fault = await ev(`(() => {
    const t = document.querySelector('[data-testid="p17-detail"]')?.innerText || '';
    const trace = document.querySelector('[data-testid="p17-trace"]')?.innerText || '';
    return { trace, hasRound: t.includes('轮询'), hasV1: t.includes('v1'), has1200: t.includes('1,200'), hasMiss400: t.includes('400'), hasInstance: /I-L01-\\d/.test(t), hasBasis: t.includes('调度依据') };
  })()`);
  pass('A4 P17 追踪：实例/部署版本 v1/轮询调度依据/处理量 1,200/未命中 400',
    p17fault.trace.startsWith('TR-') && p17fault.hasRound && p17fault.hasV1 && p17fault.has1200 && p17fault.hasMiss400 && p17fault.hasInstance && p17fault.hasBasis,
    JSON.stringify(p17fault));
  await shot('P17-trace-fault.png');

  await go('/scheduling/policies');
  const p16fault = await text();
  pass('A4 P16 生效策略中 L02 故障显示不可选原因', p16fault.includes('L02') && (p16fault.includes('健康检查未通过') || p16fault.includes('已摘除') || p16fault.includes('故障')));

  await go('/analytics/cost');
  const p27fault = await ev(`(() => {
    const s = window.__v4.getState();
    const rate = window.__v4.selectors.costRateAt(s, s.clock);
    const ca = window.__v4.selectors.costAnalytics(s, 'day');
    const t = document.querySelector('[data-testid="page-P27"]')?.innerText || '';
    const hrText = document.querySelector('[data-testid="p27-hour-rate"]')?.innerText || '';
    return {
      prod: rate.production,
      fault: rate.fault,
      idle: rate.idle,
      total: rate.total,
      compProcessed: ca.comparisonWindow.summary.processedTokens,
      hasText: t.includes('¥160.00') && t.includes('¥150.00') && t.includes('¥310.00'),
      hrOk: hrText.includes('当前小时实时处理量 1,200 Token') && hrText.includes('¥133,333.33') && !hrText.includes('零处理量费用保留'),
    };
  })()`);
  pass('A4 P27 故障期：生产 160 + 故障 150 = 310；09:00 调用不串入 08–09 且当前小时提示准确',
    near(p27fault.prod, 160) && near(p27fault.fault, 150) && near(p27fault.idle, 0) && near(p27fault.total, 310) && p27fault.hasText && p27fault.compProcessed === 100000000 && p27fault.hrOk,
    JSON.stringify(p27fault));
  await shot('P27-cost-fault.png');

  // A5. 推进 10:00 → 恢复复验 → 告警自动恢复 → 空原因关闭被阻 → 填原因关闭成功
  await click('[data-testid="advance-clock"]');
  await sleep(400);
  await click('[data-testid="recover-fault"]');
  await sleep(500);
  const recovered = await stateExpr(`(() => {
    const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock);
    const alert = s.alerts.find(a => a.ruleId === 'R-INST-ABN' && a.status === '已恢复');
    return {
      clock: s.clock, e: w.effective, gap: w.gap, r: w.remaining,
      alertId: alert?.id, alertStatus: alert?.status,
      targets: window.__v4.selectors.availablePolicyTargets(s, 'PL01', s.clock).join(','),
    };
  })()`);
  pass('A5 恢复复验（10:00）：E=220k/44k、缺口 0、剩余 20k/4k，告警自动已恢复',
    recovered.clock === T1000 && recovered.e.in === 220000 && recovered.e.out === 44000 && near(recovered.gap.in, 0) && near(recovered.gap.out, 0) && recovered.r.in === 20000 && recovered.r.out === 4000 && recovered.alertStatus === '已恢复' && recovered.targets === 'L01,L02',
    JSON.stringify(recovered));

  await go('/monitoring/alerts');
  const alertId = recovered.alertId;
  await click(`[data-testid="p23-close-${alertId}"]`);
  await sleep(300);
  await click('[data-testid="p23-close-submit"]');
  await sleep(300);
  const emptyClose = await stateExpr(`(() => {
    const a = s.alerts.find(x => x.id === ${JSON.stringify(alertId)});
    const modal = document.querySelector('[data-testid="p23-close-modal"]');
    return { modalOpen: !!modal, modalText: modal?.innerText || '', status: a?.status };
  })()`);
  pass('A5 空原因关闭被阻（弹窗保留并提示必填原因，告警仍已恢复）',
    emptyClose.modalOpen && emptyClose.modalText.includes('关闭告警必须填写处置结论/原因') && emptyClose.status === '已恢复',
    emptyClose.modalText.slice(0, 160));
  await fill('[data-testid="p23-close-reason"]', 'L02 故障排除并完成复验，操作员记录原因后关闭');
  await click('[data-testid="p23-close-submit"]');
  await sleep(400);
  const closed = await stateExpr(`(() => {
    const a = s.alerts.find(x => x.id === ${JSON.stringify(alertId)});
    return { status: a?.status, resolution: a?.resolution, modalOpen: !!document.querySelector('[data-testid="p23-close-modal"]') };
  })()`);
  pass('A5 填原因关闭成功（记录处置结论，弹窗关闭）',
    closed.status === '已关闭' && String(closed.resolution).includes('记录原因') && closed.modalOpen === false, JSON.stringify(closed));

  await go(`/production/ledger?productLine=PL01&from=${encodeURIComponent(T0900)}&to=${encodeURIComponent(T1000)}`);
  const p14hist = await ev(`(() => {
    const s = window.__v4.getState();
    const d = window.__v4.selectors.ledgerDetail(s, 'PL01', ${JSON.stringify(T0900)}, ${JSON.stringify(T1000)});
    const t = document.querySelector('[data-testid="page-P14"]')?.innerText || '';
    return { hasFaultWin: d.windows.some(x => x.gap && x.gap.in === 100000 && x.gap.out === 20000), rows: t.includes('09:00') && t.includes('100,000') && t.includes('20,000'), hasR: t.includes('待评估') };
  })()`);
  pass('A5 P14 09:00–10:00 故障窗口可查（缺口 100k/20k，R 待评估）', p14hist.hasFaultWin && p14hist.rows && p14hist.hasR, JSON.stringify(p14hist));

  // A6. 推进 18:00：C02 到期，AS03 仍占用计租
  await ev(`window.__v4.advanceClock(${JSON.stringify(T1800)})`);
  await sleep(400);
  const at18 = await stateExpr(`(() => {
    const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock);
    const rate = window.__v4.selectors.costRateAt(s, s.clock);
    return {
      clock: s.clock, g: w.guaranteed, r: w.remaining, prod: rate.production, idle: rate.idle,
      as03: s.nodes.find(n => n.id === 'AS03')?.usage,
      demand: window.__v4.selectors.demandView(s, 'D-C02').statusKey,
    };
  })()`);
  pass('A6 18:00：C02 到期 G=80k/16k、剩余 140k/28k，AS03 仍占用计租（生产 310 / 闲置 0），不自动缩容',
    at18.clock === T1800 && at18.g.in === 80000 && at18.g.out === 16000 && at18.r.in === 140000 && at18.r.out === 28000 && near(at18.prod, 310) && near(at18.idle, 0) && at18.as03 === '已占用' && at18.demand === '已到期',
    JSON.stringify(at18));

  // A7. 独立成本对照：08:00 种子 08–09 不提前计入；09:00 显式 08–09 窗口
  await ev(`window.__v4.resetScenario('ops')`);
  await sleep(350);
  const early08 = await stateExpr(`(() => {
    const win = window.__v4.selectors.usageInWindow(s, ${JSON.stringify(T0800)}, ${JSON.stringify(T0900)});
    const slots = window.__v4.selectors.hourlyBucketsInRange(s, ${JSON.stringify(T0000)}, ${JSON.stringify(T0800)});
    return { processed: win.processed, requests: win.requests, slots: slots.length };
  })()`);
  pass('A7 08:00 时种子 08–09 不提前计入（08–09 窗 0，趋势仍 8 槽）', early08.processed === 0 && early08.requests === 0 && early08.slots === 8, JSON.stringify(early08));
  await ev(`window.__v4.advanceClock(${JSON.stringify(T0900)})`);
  await sleep(400);
  const comp08 = await stateExpr(`(() => {
    const s2 = s;
    const win = window.__v4.selectors.usageInWindow(s2, ${JSON.stringify(T0800)}, ${JSON.stringify(T0900)});
    const ca = window.__v4.selectors.costAnalytics(s2, 'custom', { startIso: ${JSON.stringify(T0800)}, endIso: ${JSON.stringify(T0900)} });
    const zero = window.__v4.selectors.analyticsCostSummary(s2, ${JSON.stringify(T1000)}, ${JSON.stringify(T1100)}, false);
    const sm = ca.summary;
    return {
      processed: win.processed, input: win.input, hit: win.hit, output: win.output, requests: win.requests,
      cardHoursTotal: sm.cardHoursTotal, cardHoursProduction: sm.cardHoursProduction, cardHoursIdle: sm.cardHoursIdle,
      prod: sm.productionCost, total: sm.totalCost, unitProd: sm.productionUnitCost, unitTotal: sm.totalUnitCost,
      zero: { processed: zero.processedTokens, prod: zero.productionCost, total: zero.totalCost, unitProd: zero.productionUnitCost, unitTotal: zero.totalUnitCost },
    };
  })()`);
  pass('A7 09:00 独立对照 08:00–09:00：1 亿 Token（入 60,000,000 / 命中 36,000,000 / 出 40,000,000）',
    comp08.processed === 100000000 && comp08.input === 60000000 && comp08.hit === 36000000 && comp08.output === 40000000 && comp08.requests === 6000,
    JSON.stringify({ processed: comp08.processed, input: comp08.input, hit: comp08.hit, output: comp08.output }));
  pass('A7 独立对照：40 卡时 = 生产 32 + 闲置 8，生产 260 / 总 310，单位 2.60 / 3.10',
    near(comp08.cardHoursTotal, 40) && near(comp08.cardHoursProduction, 32) && near(comp08.cardHoursIdle, 8) && near(comp08.prod, 260) && near(comp08.total, 310) && near(comp08.unitProd, 2.6) && near(comp08.unitTotal, 3.1),
    JSON.stringify(comp08));
  pass('A7 零处理量窗口费用保留、单位成本 null',
    comp08.zero.processed === 0 && near(comp08.zero.prod, 260) && near(comp08.zero.total, 310) && comp08.zero.unitProd === null && comp08.zero.unitTotal === null,
    JSON.stringify(comp08.zero));

  // A8. 场景独立 / 刷新 / 存储
  const opsBefore = await stateExpr(`(() => { const w = window.__v4.selectors.overviewSummary(s, 'today'); return { clock: s.clock, processed: w.processed }; })()`);
  await ev(`window.__v4.switchScenario('fresh'); window.__v4.resetScenario('fresh');`);
  await sleep(300);
  await ev(`window.__v4.switchScenario('ops');`);
  await sleep(300);
  const opsAfterFreshReset = await stateExpr(`(() => { const w = window.__v4.selectors.overviewSummary(s, 'today'); return { clock: s.clock, processed: w.processed }; })()`);
  pass('A8 切 fresh 并重置不影响 ops 进度', opsAfterFreshReset.clock === opsBefore.clock && opsAfterFreshReset.processed === opsBefore.processed && opsBefore.clock === T0900,
    JSON.stringify({ opsBefore, opsAfterFreshReset }));

  await ev(`window.__v4.switchScenario('fresh'); window.__v4.resetScenario('fresh'); window.__v4.advanceClock(${JSON.stringify(T0900)}); window.__v4.actions.registerCenter({ code: 'DC-QA', name: '隔离测试中心' });`);
  await sleep(350);
  await ev(`window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops');`);
  await sleep(300);
  const opsResetState = await stateExpr(`(() => { const w = window.__v4.selectors.overviewSummary(s, 'today'); return { clock: s.clock, processed: w.processed }; })()`);
  await ev(`window.__v4.switchScenario('fresh');`);
  await sleep(300);
  const freshKept = await stateExpr(`({ clock: s.clock, centers: s.centers.map(c => c.code).join(','), hasDcQa: s.centers.some(c => c.code === 'DC-QA') })`);
  pass('A8 ops 重置不影响 fresh；fresh 保留时钟与已建中心',
    opsResetState.clock === T0800 && opsResetState.processed === 800000000 && freshKept.clock === T0900 && freshKept.hasDcQa,
    JSON.stringify({ opsResetState, freshKept }));

  // 刷新保留：路由 / 场景 / 时钟 / 故障进度
  await ev(`window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops'); window.__v4.advanceClock(${JSON.stringify(T0900)}); window.__v4.injectFault('L02');`);
  await sleep(400);
  await go('/monitoring/alerts');
  await cdp.send('Page.reload', {});
  await sleep(1000);
  const refreshed = await ev(`(() => {
    const s = window.__v4.getState();
    return {
      path: location.pathname, scenario: window.__v4.getScenario(), clock: s.clock,
      faultActive: s.faults.some(f => f.targetId === 'L02' && f.status === 'active'),
      alert: s.alerts.some(a => a.ruleId === 'R-INST-ABN' && a.status === '待确认'),
      v3Sentinel: localStorage.getItem('tf-v3:legacy-sentinel'),
      v4Keys: Object.values(window.__v4.storageKeys).every(k => localStorage.getItem(k) !== null),
    };
  })()`);
  pass('A8 刷新保留路由/场景/时钟/故障进度；旧 V3 存储键哨兵不变；V4 存储键完整',
    refreshed.path === '/monitoring/alerts' && refreshed.scenario === 'ops' && refreshed.clock === T0900 && refreshed.faultActive && refreshed.alert && refreshed.v3Sentinel === 'keep-me' && refreshed.v4Keys,
    JSON.stringify(refreshed));

  // 390 窄屏截图
  await ev(`window.__v4.resetScenario('ops');`);
  await go('/overview');
  await setViewport(390, 844, 1);
  const w390 = await ev(`({ overflow: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })`);
  pass('A8 390 窄屏无横向溢出', !w390.overflow, JSON.stringify(w390));
  await shot('P01-ops-390.png');
  await setViewport(1440, 900, 1);

  /* ==================== B. 06 fresh 从零建厂到首笔调用 ==================== */
  await ev(`window.__v4.switchScenario('fresh'); window.__v4.resetScenario('fresh'); window.__v4.setRole('admin');`);
  await sleep(400);
  await go('/overview');
  const freshBase = await ev(`(() => {
    const s = window.__v4.getState();
    return { clock: s.clock, steps: document.querySelectorAll('[data-testid^="fresh-step-"]').length, hasGuide: !!document.querySelector('[data-testid="overview-fresh"]') };
  })()`);
  pass('B0 fresh 空厂：投建指引 9 步可见，时钟 08:00', freshBase.clock === T0800 && freshBase.steps === 9 && freshBase.hasGuide, JSON.stringify(freshBase));
  await shot('P01-fresh-1440.png');

  // B1. 步骤 1–5（正式 actions 前置；对应 UI 表单流程由 qa/v4/compute-models/browser.mjs 全量验证）
  const prep = await ev(`(() => {
    const A = window.__v4.actions; const v = window.__v4;
    A.registerCenter({ code:'DC01', name:'杭州算力中心' });
    A.createFactory({ code:'F01', name:'杭州一厂', centerId:'DC01' });
    A.registerNode({ code:'NV01', nodeModel:'H800', vendor:'NVIDIA', hourlyPrice:80 });
    A.registerNode({ code:'NV02', nodeModel:'H800', vendor:'NVIDIA', hourlyPrice:80 });
    A.assignNodeToFactory('NV01'); A.assignNodeToFactory('NV02');
    A.takeOverNode('NV01'); A.takeOverNode('NV02');
    const k = A.createCluster({ code:'K01', name:'H800-集群-01', nodeModel:'H800', nodeIds:['NV01','NV02'] });
    const g = A.createGroup({ code:'G01', name:'H800-资源组', clusterId:k.id, nodeIds:['NV01','NV02'] });
    const m = A.addModel({ name:'Qwen3-32B', category:'文本生成', vendor:'阿里云', paramScale:'32B', version:'v1.2.0', precision:'BF16', maxContext:32768, maxOutput:8192 });
    const img = A.addImage({ repo:'registry.factory.local/inference/vllm-h800', tag:'0.7.2', models:['H800'], framework:'vLLM', frameworkVersion:'0.7.2', runtime:'CUDA 12.4', digest:'sha256:abc123def456' });
    A.validateImage(img.id); A.setImageEnabled(img.id, true);
    const s = v.getState(); const mv = s.modelVersions.find(x => x.modelId === m.id); const w = s.weights.find(x => x.modelVersionId === mv.id);
    A.validateWeight(w.id);
    const rec = A.addRecipe({ code:'R01', name:'H800 混合配方', modelVersionId: mv.id, weightId: w.id, imageId: img.id, nodeModel:'H800', maxContext:32768 });
    A.validateRecipe(rec.id); A.submitRecipe(rec.id);
    A.addQaRecord({ recipeVersionId: rec.id, throughput:{ in:50000, out:10000 }, hitRate:60, conclusion:'通过', quality:'效果评测通过（一致性 99.1%）', stability:'24 小时稳定性通过' });
    A.publishStandardBaseline({ recipeVersionId: rec.id, name:'QA-01 标准基线', throughput:{ in:50000, out:10000 }, hitRate:60 });
    return { mv: mv.id, w: w.id, recipe: rec.id, cluster: k.id, group: g.id };
  })()`);
  pass('B1 步骤 1–5：中心/工厂/2×H800 节点/集群/资源组/文本模型/权重/镜像/配方 R01/QA 标准基线完成', !!(prep && prep.recipe === 'R01'), JSON.stringify(prep));

  // B1. 步骤 6–7：P11 五步建线（UI 向导）
  await go('/production/lines?new=1&productLine=PL01');
  const wiz = await waitFor(`!!document.querySelector('[data-testid="p11-wizard"]')`);
  pass('B1 P11 打开五步建线向导', wiz);
  for (let i = 0; i < 4; i += 1) {
    await click('[data-testid="p11-wizard-next"]');
    await sleep(250);
  }
  const step4 = await ev(`!!document.querySelector('[data-testid="p11-wizard-step4"]')`);
  await click('[data-testid="p11-wizard-deploy"]');
  await sleep(550);
  const freshLine = await stateExpr(`(() => {
    const l = s.productionLines[0];
    const lv = l ? window.__v4.selectors.lineView(s, l.id) : null;
    return {
      id: l?.id, status: l?.status,
      occupied: s.nodes.filter(n => n.usage === '已占用').length,
      free: s.nodes.filter(n => n.usage === '空闲').length,
      eff: lv ? { in: lv.effective.in, out: lv.effective.out } : null,
      productLines: s.productLines.length,
    };
  })()`);
  pass('B1 P11 五步建线 L01：自动选机/部署/预热/联验 → 1 台占用 1 台空闲，有效 50k/10k，未关联产品线',
    step4 && freshLine.id === 'L01' && freshLine.status === '生产中' && freshLine.occupied === 1 && freshLine.free === 1 && freshLine.eff.in === 50000 && freshLine.eff.out === 10000 && freshLine.productLines === 0,
    JSON.stringify(freshLine));

  await go('/production/products');
  await click('[data-testid="p10-create"]');
  await sleep(300);
  await fill('[data-testid="p10-form-name"]', '通用文本生成产品线');
  await fill('[data-testid="p10-form-precision"]', 'BF16');
  await click('[data-testid="p10-create-submit"]');
  await sleep(400);
  const plCreated = await stateExpr(`(() => {
    const pl = s.productLines[0];
    const cap = pl ? window.__v4.selectors.productLineCapacityAt(s, pl.id, s.clock) : null;
    return { id: pl?.id, status: pl?.status, effBeforeBind: cap?.effective || null, activeBindings: s.lineBindings.filter(b => b.status === 'active').length };
  })()`);
  pass('B1 P10 建 PL01（待投产），未接入前不贡献产品线产能',
    plCreated.id === 'PL01' && plCreated.status === '待投产' && plCreated.activeBindings === 0 && plCreated.effBeforeBind && plCreated.effBeforeBind.in === 0 && plCreated.effBeforeBind.out === 0,
    JSON.stringify(plCreated));
  const bindVisible = await ev(`!!document.querySelector('[data-testid="p10-bind-L01"]')`);
  await click('[data-testid="p10-bind-L01"]');
  await sleep(350);
  const bound = await stateExpr(`s.lineBindings.filter(b => b.status === 'active').length`);
  pass('B1 P10 接入 L01 准入通过', bindVisible && bound === 1, `bound=${bound}`);

  await go('/scheduling/policies?productLine=PL01');
  const editorAuto = await waitFor(`!!document.querySelector('[data-testid="p16-editor"]')`, 1800);
  if (editorAuto) {
    const pubDisabled = await ev(`document.querySelector('[data-testid="p16-publish"]')?.disabled`);
    if (pubDisabled === true) {
      await ev(`(() => { const el = document.querySelector('[data-testid="p16-target-L01"]'); if (el && !el.checked) el.click(); })()`);
      await sleep(250);
    }
    await click('[data-testid="p16-publish"]');
    await sleep(450);
  }
  const policy1 = await stateExpr(`(() => {
    const p = window.__v4.selectors.activePolicyOf(s, 'PL01');
    return { v: p?.version, strategy: p?.strategy, targets: p?.targets.map(t => t.lineId).join(',') };
  })()`);
  pass('B1 P16 发布轮询策略 v1（目标 L01）', policy1.v === 1 && policy1.strategy === 'round_robin' && policy1.targets === 'L01', JSON.stringify(policy1));

  await go('/production/products?line=PL01');
  const beforeEnable = await stateExpr(`(() => { const pl = s.productLines[0]; const cap = window.__v4.selectors.productLineCapacityAt(s, 'PL01', s.clock); return { status: pl?.status, eff: { in: cap.effective.in, out: cap.effective.out } }; })()`);
  await click('[data-testid="p10-enable"]');
  await sleep(450);
  const enabled = await stateExpr(`(() => {
    const pl = s.productLines[0];
    const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock);
    return { status: pl?.status, eff: { in: w.effective.in, out: w.effective.out } };
  })()`);
  pass('B1 P10 启用 PL01 → 有效 50,000/10,000（启用前待投产）',
    beforeEnable.status === '待投产' && enabled.status === '已启用' && enabled.eff.in === 50000 && enabled.eff.out === 10000,
    JSON.stringify({ beforeEnable, enabled }));
  await shot('P10-fresh-enabled.png');

  // B2. 步骤 8–9：P12 建 C01 → P15 首笔调用 → P17 追踪 → live 即时可见 → P24/P28 核对 → 09:00 不重复
  await go('/production/customers');
  await click('[data-testid="p12-create"]');
  await sleep(280);
  await fill('[data-testid="p12-form-name"]', '星河云科技');
  await fill('[data-testid="p12-form-external"]', 'mvs-c-2001');
  await click('[data-testid="p12-form-submit"]');
  await sleep(400);
  const cust = await stateExpr(`(() => { const c = s.customers[0]; return { id: c?.id, name: c?.name }; })()`);
  pass('B2 P12 建客户 C01（星河云科技）', cust.id === 'C01' && cust.name === '星河云科技', JSON.stringify(cust));

  await go('/scheduling/gateway');
  const beforeToday = await stateExpr(`window.__v4.selectors.overviewSummary(s, 'today').processed`);
  await fill('[data-testid="p15-sim-customer"]', 'C01');
  await fill('[data-testid="p15-sim-pl"]', 'PL01');
  const simSel = await ev(`({ customer: document.querySelector('[data-testid="p15-sim-customer"]')?.value, pl: document.querySelector('[data-testid="p15-sim-pl"]')?.value })`);
  await click('[data-testid="p15-sim-run"]');
  await sleep(500);
  const freshCall = await ev(`(() => {
    const box = document.querySelector('[data-testid="p15-result"]')?.innerText || '';
    const trace = document.querySelector('[data-testid="p15-result-trace"]')?.innerText || '';
    const s = window.__v4.getState();
    const r = s.requests[0];
    const win = window.__v4.selectors.usageInWindow(s, ${JSON.stringify(T0800)}, ${JSON.stringify(T0900)});
    const live = s.usage.find(u => u.live === true);
    return {
      trace, box, input: r?.input, hit: r?.hit, output: r?.output, processed: r?.processed, miss: r?.missInput, customer: r?.customerId, pl: r?.productLineId,
      win: { processed: win.processed, requests: win.requests }, live: live ? { input: live.input, hit: live.hit, output: live.output, live: live.live } : null,
      today: window.__v4.selectors.overviewSummary(s, 'today').processed,
    };
  })()`);
  pass('B2 P15 选 C01/PL01 首笔模拟调用：1,000/600/200 → 1,200/未命中 400，返回追踪号',
    simSel.customer === 'C01' && simSel.pl === 'PL01' && freshCall.trace.startsWith('TR-') && freshCall.customer === 'C01' && freshCall.input === 1000 && freshCall.hit === 600 && freshCall.output === 200 && freshCall.processed === 1200 && freshCall.miss === 400,
    JSON.stringify({ sel: simSel, trace: freshCall.trace, p: freshCall.processed }));
  pass('B2 live 用量 08:00 即时可见：独立 live 桶，08–09 窗 1,200/1 请求，今日 1,200，种子前 0',
    beforeToday === 0 && freshCall.live && freshCall.live.live === true && freshCall.live.input === 1000 && freshCall.live.hit === 600 && freshCall.live.output === 200 && freshCall.win.processed === 1200 && freshCall.win.requests === 1 && freshCall.today === 1200,
    JSON.stringify({ beforeToday, win: freshCall.win, today: freshCall.today }));
  await shot('P15-fresh-first-call.png');
  await click('[data-testid="p15-goto-trace"]');
  await sleep(500);
  const freshTrace = await ev(`(() => {
    const t = document.querySelector('[data-testid="p17-detail"]')?.innerText || '';
    const trace = document.querySelector('[data-testid="p17-trace"]')?.innerText || '';
    return { trace, hasInstance: /I-L01-\\d/.test(t), hasV1: t.includes('v1'), hasRound: t.includes('轮询'), has1200: t.includes('1,200'), hasMiss400: t.includes('400'), hasBasis: t.includes('调度依据') };
  })()`);
  pass('B2 P17 追踪详情：实例/部署版本 v1/轮询调度依据/处理量 1,200/未命中 400',
    freshTrace.trace.startsWith('TR-') && freshTrace.hasInstance && freshTrace.hasV1 && freshTrace.hasRound && freshTrace.has1200 && freshTrace.hasMiss400 && freshTrace.hasBasis,
    JSON.stringify(freshTrace));
  await click('[data-testid="p17-toggle-customer-view"]');
  await sleep(280);
  const custView = await ev(`(() => { const t = document.querySelector('[data-testid="p17-detail"]')?.innerText || ''; return { label: t.includes('客户交付视图'), has1200: t.includes('1,200') }; })()`);
  pass('B2 P17 客户交付视图仅确认交付 1,200', custView.label && custView.has1200, JSON.stringify(custView));
  await shot('P17-trace-fresh.png');
  const procBefore = await stateExpr(`s.requests[0].processed`);
  await go('/scheduling/requests');
  const procAfter = await stateExpr(`(() => {
    const r = s.requests[0];
    window.__v4.selectors.requestDetail(s, r.traceId);
    window.__v4.selectors.requestDetail(s, r.traceId);
    const win = window.__v4.selectors.usageInWindow(s, ${JSON.stringify(T0800)}, ${JSON.stringify(T0900)});
    return { proc: r.processed, win: win.processed };
  })()`);
  pass('B2 重看 P17 详情不增加处理量（仍 1,200 / live 窗口 1,200）', procBefore === 1200 && procAfter.proc === 1200 && procAfter.win === 1200, JSON.stringify({ procBefore, ...procAfter }));

  await go('/analytics/production');
  const p24 = await stateExpr(`(() => {
    const r = window.__v4.selectors.productionAnalytics(s, 'day');
    const f = r.factoryRow;
    return { input: f.input, hit: f.hit, output: f.output, processed: f.processed, hitRate: f.hitRate };
  })()`);
  const p24text = await text();
  pass('B2 P24 生产分析核对：输入 1,000 / 命中 600 / 输出 200 / 处理量 1,200 / 命中率 60%',
    p24.input === 1000 && p24.hit === 600 && p24.output === 200 && p24.processed === 1200 && near(p24.hitRate, 0.6, 1e-9) && p24text.includes('1,000') && p24text.includes('600') && p24text.includes('200') && /命中率\s*60(\.0+)?%/.test(p24text),
    JSON.stringify(p24));
  await shot('P24-fresh-first-call.png');

  await go('/analytics/customers');
  const p28 = await stateExpr(`(() => {
    const r = window.__v4.selectors.customerAnalytics(s, 'day');
    const c = r.rows.find(x => x.customerId === 'C01');
    return c ? { input: c.input, hit: c.hit, output: c.output, processed: c.processed, hitRate: c.hitRate, code: c.code } : null;
  })()`);
  const p28text = await text();
  pass('B2 P28 客户分析核对：C01 输入 1,000 / 命中 600 / 输出 200 / 处理量 1,200 / 命中率 60%',
    p28 && p28.code === 'C01' && p28.input === 1000 && p28.hit === 600 && p28.output === 200 && p28.processed === 1200 && near(p28.hitRate, 0.6, 1e-9) && p28text.includes('星河云科技') && p28text.includes('1,200'),
    JSON.stringify(p28));
  await shot('P28-fresh-first-call.png');

  await ev(`window.__v4.advanceClock(${JSON.stringify(T0900)})`);
  await sleep(350);
  const win9 = await stateExpr(`(() => {
    const w = window.__v4.selectors.usageInWindow(s, ${JSON.stringify(T0800)}, ${JSON.stringify(T0900)});
    const p24 = window.__v4.selectors.productionAnalytics(s, 'day').factoryRow;
    return { winProcessed: w.processed, winRequests: w.requests, today: window.__v4.selectors.overviewSummary(s, 'today').processed, p24Processed: p24.processed, reqs: s.requests.length };
  })()`);
  pass('B2 推进 09:00 后 live 桶累计仍 1,200（不重复计入，请求 1）',
    win9.winProcessed === 1200 && win9.winRequests === 1 && win9.today === 1200 && win9.p24Processed === 1200 && win9.reqs === 1,
    JSON.stringify(win9));

  // 9. 网络与控制台
  const apiReqs = cdp.network.filter((n) => n.url.includes('/api/'));
  const consoleErrors = cdp.console.filter((c) => c.type === 'error');
  const errLogs = cdp.logs.filter((l) => /error/i.test(l));
  pass('无 /api 后端请求、无 console/page error', apiReqs.length === 0 && consoleErrors.length === 0 && errLogs.length === 0, JSON.stringify({ api: apiReqs.slice(0, 2), consoleErrors: consoleErrors.slice(0, 2), errLogs: errLogs.slice(0, 2) }));

  const failed = results.filter((r) => !r.ok);
  const summary = { capturedAt: new Date().toISOString(), base: BASE, passed: results.length - failed.length, failed: failed.length, total: results.length, results };
  writeFileSync(new URL('./screenshots/acceptance-mainline-result.json', import.meta.url).pathname, JSON.stringify(summary, null, 2) + '\n');
  console.log(`\nACCEPTANCE_MAINLINE ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('FAILED:');
    for (const r of failed) console.log(` - ${r.name} :: ${r.detail}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error('ACCEPTANCE ERROR:', e);
  writeFileSync(new URL('./screenshots/acceptance-mainline-result.json', import.meta.url).pathname, JSON.stringify({ error: String(e && e.stack || e), results }, null, 2) + '\n');
  process.exitCode = 1;
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { browser?.proc?.kill('SIGKILL'); } catch {}
}