// P10–P17 真实浏览器定向冒烟（headless Chrome + CDP 点击/输入/断言）
// 运行：node qa/v4/cc/smoke-ui.mjs  （需 18392 预览已启动；证据截图写入 qa/v4/cc/screenshots/）
import { mkdirSync } from 'node:fs';
import { launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';

const BASE = process.env.TF_BASE || 'http://127.0.0.1:18392';
const SHOTS = new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const browser = launch({ port: 9463 });
let cdp;
const results = [];
const pass = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 500) });
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + String(detail).slice(0, 240) : ''}`);
};
const ev = (expr) => cdp.eval(expr);
async function waitFor(expr, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await ev(expr)) return true; } catch { /* ignore */ }
    await sleep(120);
  }
  return false;
}
async function go(path) {
  await cdp.navigate(BASE + path);
  await sleep(450);
}
async function click(sel) {
  const ok = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  await sleep(280);
  return ok;
}
async function clickText(sel, text) {
  const ok = await ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => (x.textContent||'').includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`);
  await sleep(280);
  return ok;
}

try {
  await sleep(900);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try { cdp = await newTab(9463); } catch { await sleep(300); }
  }
  await cdp.enable();
  await cdp.navigate(`${BASE}/overview`);
  await sleep(700);
  await ev(`window.__v4.setRole('admin'); window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops')`);
  await sleep(300);

  /* ============ 1. 页面直达与截图 ============ */
  const pages = [
    ['/production/products', 'page-P10', 'p10'],
    ['/production/lines', 'page-P11', 'p11'],
    ['/production/customers', 'page-P12', 'p12'],
    ['/production/demands?demand=D-C02', 'page-P13', 'p13'],
    ['/production/ledger', 'page-P14', 'p14'],
    ['/scheduling/gateway', 'page-P15', 'p15'],
    ['/scheduling/policies', 'page-P16', 'p16'],
    ['/scheduling/requests', 'page-P17', 'p17'],
  ];
  let okPages = 0;
  for (const [path, tid, shot] of pages) {
    await go(path);
    const info = await ev(`(() => { const el = document.querySelector('[data-testid="${tid}"]'); const err = document.querySelector('[data-testid="page-error"]'); const len = (document.querySelector('[data-testid="v4-content"]')?.innerText || '').trim().length; return { present: !!el, err: err ? (err.innerText || '').slice(0, 200) : '', len }; })()`);
    if (info.present && !info.err && info.len > 200) okPages += 1;
    else console.log('   page issue:', path, JSON.stringify(info));
    await cdp.screenshot(`${SHOTS}${shot}.png`);
  }
  pass('P10–P17 八页直达可达、非空、无渲染异常并截图', okPages === 8, `ok=${okPages}/8`);

  /* ============ 2. 06 ops 主线：缺口 → 直接选 AS03 → 扩容 → 复评确认 ============ */
  await go('/production/demands?demand=D-C02');
  const d02 = await ev(`(() => { const t = document.querySelector('[data-testid="p13-detail"]')?.innerText || ''; return { hasGap: t.includes('20,000') && t.includes('4,000'), hasEntry: !!document.querySelector('[data-testid="p13-entry-expand"]'), label: document.querySelector('[data-testid="p13-entry-expand"]')?.textContent || '' }; })()`);
  pass('P13 D-C02 详情显示缺口 20,000/4,000 与去扩产入口', d02.hasGap && d02.hasEntry, d02.label);
  await click('[data-testid="p13-entry-expand"]');
  await sleep(500);
  const onLines = await ev(`location.pathname + '?' + new URLSearchParams(location.search).toString()`);
  const expandOpen = await waitFor(`!!document.querySelector('[data-testid="p11-action-expand"]')`);
  const nodeVal = await ev(`document.querySelector('[data-testid="p11-action-node"]')?.value || ''`);
  pass('点击去扩产跳入 P11 自动选中 L02/AS03 并打开扩容预览', expandOpen && onLines.includes('line=L02') && nodeVal === 'AS03', `${onLines} node=${nodeVal}`);
  await click('[data-testid="p11-action-confirm"]');
  await sleep(350);
  const warm = await ev(`(() => { const s = window.__v4.getState(); const as03 = s.nodes.find(n => n.id === 'AS03'); const l2 = s.productionLines.find(l => l.id === 'L02'); const cap = window.__v4.selectors.productLineCapacityAt(s, 'PL01', s.clock); return { as03: as03.usage, pending: l2.pendingScale, status: l2.status, eff: cap.effective.in + '/' + cap.effective.out, warmText: !!document.querySelector('[data-testid="p11-warming"]') }; })()`);
  pass('扩容确认：AS03 占用、预热有效产能不变 180k/36k 且显示预热提示', warm.as03 === '已占用' && warm.pending === 1 && warm.eff === '180000/36000' && warm.warmText, JSON.stringify(warm));
  await click('[data-testid="p11-validate"]');
  await sleep(350);
  const afterVal = await ev(`(() => { const s = window.__v4.getState(); const cap = window.__v4.selectors.productLineCapacityAt(s, 'PL01', s.clock); const l2 = cap.lines.find(l => l.lineId === 'L02'); const rate = window.__v4.selectors.costRateAt(s, s.clock); return { l2: l2.effective.in + '/' + l2.effective.out, all: cap.effective.in + '/' + cap.effective.out, prod: rate.production, idle: rate.idle }; })()`);
  pass('P11 联验通过：L02 120k/24k、全线 220k/44k、成本 310（生产 310/闲置 0）', afterVal.l2 === '120000/24000' && afterVal.all === '220000/44000' && afterVal.prod === 310 && afterVal.idle === 0, JSON.stringify(afterVal));
  await cdp.screenshot(`${SHOTS}p11-after-validate.png`);

  await go('/production/demands?demand=D-C02');
  await click('[data-testid="p13-reevaluate"]');
  await sleep(350);
  const canConfirm = await ev(`!!document.querySelector('[data-testid="p13-confirm"]')`);
  pass('P13 复评后显示可确认按钮', canConfirm);
  await click('[data-testid="p13-confirm"]');
  await sleep(300);
  const modalInfo = await ev(`(() => { const m = document.querySelector('[data-testid="p13-confirm-modal"]'); const btn = document.querySelector('[data-testid="p13-confirm-submit"]'); return { text: m?.innerText || '', disabledBefore: btn?.disabled }; })()`);
  pass('确认保障弹窗展示网关边界提示（已预留，网关未启用客户优先调度）且未勾选不可提交', modalInfo.text.includes('已预留，网关未启用客户优先调度') && modalInfo.text.includes('不执行客户级抢占') && modalInfo.disabledBefore === true, `disabledBefore=${modalInfo.disabledBefore}`);
  await click('[data-testid="p13-confirm-ack"]');
  await sleep(200);
  await click('[data-testid="p13-confirm-submit"]');
  await sleep(400);
  const conf = await ev(`(() => { const s = window.__v4.getState(); const w08 = window.__v4.selectors.ledgerAt(s, 'PL01', '2026-12-29T08:00:00+08:00'); const w09 = window.__v4.selectors.ledgerAt(s, 'PL01', '2026-12-29T09:00:00+08:00'); const d = window.__v4.selectors.demandView(s, 'D-C02'); return { st: d.statusKey, g08: w08.guaranteed.in + '/' + w08.guaranteed.out, r08: w08.remaining.in + '/' + w08.remaining.out, g09: w09.guaranteed.in + '/' + w09.guaranteed.out, r09: w09.remaining.in + '/' + w09.remaining.out, box: !!document.querySelector('[data-testid="p13-confirmed-box"]') }; })()`);
  pass('确认保障：08:00 G 80k/16k 剩余 140k/28k；09:00 G 200k/40k 剩余 20k/4k；已确认展示', conf.st === '已确认' && conf.g08 === '80000/16000' && conf.r08 === '140000/28000' && conf.g09 === '200000/40000' && conf.r09 === '20000/4000' && conf.box, JSON.stringify(conf));

  /* ============ 3. 推进 09:00（顶栏）→ 故障 → P15/P16/P17 → 恢复 → 18:00 ============ */
  await click('[data-testid="advance-clock"]');
  await sleep(400);
  const at09 = await ev(`(() => { const s = window.__v4.getState(); const rate = window.__v4.selectors.costRateAt(s, s.clock); const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock); return { clock: s.clock, prod: rate.production, idle: rate.idle, total: rate.total, g: w.guaranteed.in + '/' + w.guaranteed.out }; })()`);
  pass('顶栏推进到 09:00：保障生效 G=200k/40k，小时成本生产 310/闲置 0/总 310', at09.clock === '2026-12-29T09:00:00+08:00' && at09.g === '200000/40000' && at09.prod === 310 && at09.idle === 0 && at09.total === 310, JSON.stringify(at09));

  await click('[data-testid="inject-fault"]');
  await sleep(450);
  const faultInfo = await ev(`(() => { const s = window.__v4.getState(); const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock); const gw = window.__v4.selectors.gatewayOverview(s); const pv = window.__v4.selectors.productLineView(s, 'PL01'); return { eff: w.effective.in + '/' + w.effective.out, g: w.guaranteed.in + '/' + w.guaranteed.out, gap: w.gap.in + '/' + w.gap.out, targets: window.__v4.selectors.availablePolicyTargets(s, 'PL01', s.clock).join(','), pl: pv.deliveryLabel, gw: gw.entryStatus, alert: s.alerts.some(a => a.status === '待确认') }; })()`);
  pass('L02 整线故障：E=100k/20k、G=200k/40k、缺口 100k/20k、轮询仅 L01、PL 降级、告警待确认', faultInfo.eff === '100000/20000' && faultInfo.g === '200000/40000' && faultInfo.gap === '100000/20000' && faultInfo.targets === 'L01' && faultInfo.pl === '降级' && faultInfo.gw === '降级' && faultInfo.alert, JSON.stringify(faultInfo));

  await go('/production/products?line=PL01');
  const p10deg = await ev(`(() => { const t = document.querySelector('[data-testid="p10-detail"]')?.innerText || ''; return { degraded: !!document.querySelector('[data-testid="p10-degraded"]'), hasHealth: t.includes('降级') }; })()`);
  pass('P10 产品线部分失效显示降级', p10deg.degraded && p10deg.hasHealth, `degraded=${p10deg.degraded}`);

  await go('/scheduling/gateway');
  const gwPage = await ev(`(() => { const t = document.querySelector('[data-testid="p15-lines"]')?.innerText || ''; const checks = document.querySelector('[data-testid="p15-health-checks"]')?.innerText || ''; const notice = document.querySelector('[data-testid="gateway-boundary-notice"]')?.innerText || ''; return { l02Removed: t.includes('L02') && t.includes('已摘除'), checkRemoved: checks.includes('L02') && checks.includes('已摘除'), noticeOk: notice.includes('不执行客户级抢占') && notice.includes('已预留') }; })()`);
  pass('P15 网关展示目标摘除原因、健康检查与基础网关边界提示', gwPage.l02Removed && gwPage.checkRemoved && gwPage.noticeOk, JSON.stringify(gwPage));
  await click('[data-testid="p15-sim-run"]');
  await sleep(450);
  const simRes = await ev(`(() => { const box = document.querySelector('[data-testid="p15-result"]')?.innerText || ''; const trace = document.querySelector('[data-testid="p15-result-trace"]')?.innerText || ''; const s = window.__v4.getState(); const req = s.requests[0]; return { box, trace, line: req?.policyResult, processed: req?.processed }; })()`);
  pass('P15 故障期模拟调用返回追踪号并选中 L01（处理量 1200）', simRes.trace.startsWith('TR-') && simRes.line === 'L01' && simRes.processed === 1200 && simRes.box.includes('L01'), `trace=${simRes.trace} line=${simRes.line}`);
  await cdp.screenshot(`${SHOTS}p15-fault-result.png`);
  await click('[data-testid="p15-goto-trace"]');
  await sleep(500);
  const p17 = await ev(`(() => { const t = document.querySelector('[data-testid="p17-detail"]')?.innerText || ''; return { path: location.pathname + '?' + new URLSearchParams(location.search).toString(), trace: document.querySelector('[data-testid="p17-trace"]')?.innerText || '', hasRoundRobin: t.includes('轮询'), hasV1: t.includes('v1'), hasProcessed: t.includes('1,200'), hasInstance: t.includes('I-L01-'), hasBasis: t.includes('调度依据') }; })()`);
  pass('P15 追踪直达 P17：显示实例/部署版本 v1/轮询调度依据/结果 1,200', p17.path.includes('/scheduling/requests') && p17.trace.startsWith('TR-') && p17.hasRoundRobin && p17.hasV1 && p17.hasProcessed && p17.hasInstance && p17.hasBasis, JSON.stringify(p17));
  await cdp.screenshot(`${SHOTS}p17-trace.png`);

  await go('/scheduling/policies');
  const p16fault = await ev(`(() => { const t = document.querySelector('[data-testid="p16-active-PL01"]')?.innerText || ''; return { l02unavail: t.includes('L02') && (t.includes('健康检查未通过') || t.includes('已摘除') || t.includes('故障')) }; })()`);
  pass('P16 生效策略中 L02 故障显示不可选原因', p16fault.l02unavail, JSON.stringify(p16fault));

  // 推进 10:00（故障时段可查），恢复故障
  await click('[data-testid="advance-clock"]');
  await sleep(350);
  await click('[data-testid="recover-fault"]');
  await sleep(450);
  const recovered = await ev(`(() => { const s = window.__v4.getState(); const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock); const alert = s.alerts.find(a => a.ruleId === 'R-INST-ABN' && a.productLineId === 'PL01'); const d = window.__v4.selectors.ledgerDetail(s, 'PL01', '2026-12-29T09:00:00+08:00', '2026-12-29T10:00:00+08:00'); return { eff: w.effective.in + '/' + w.effective.out, gap: w.gap.in + '/' + w.gap.out, rem: w.remaining.in + '/' + w.remaining.out, alert: alert?.status, faultWindow: d.windows.some(x => x.gap.in === 100000), targets: window.__v4.selectors.availablePolicyTargets(s, 'PL01', s.clock).join(',') }; })()`);
  pass('恢复故障：E=220k/44k、缺口 0、剩余 20k/4k、告警自动已恢复、轮询恢复 L01/L02、故障时段可查', recovered.eff === '220000/44000' && recovered.gap === '0/0' && recovered.rem === '20000/4000' && recovered.alert === '已恢复' && recovered.faultWindow && recovered.targets === 'L01,L02', JSON.stringify(recovered));
  const closed = await ev(`(() => { const s = window.__v4.getState(); const alert = s.alerts.find(a => a.ruleId === 'R-INST-ABN' && a.productLineId === 'PL01' && a.status === '已恢复'); if (!alert) return 'no recovered alert'; const r = window.__v4.actions.closeAlert(alert.id, '故障排除并复验通过，记录原因关闭'); return r.status + ':' + (r.resolution || ''); })()`);
  pass('操作员记录原因关闭已恢复告警', closed.startsWith('已关闭:'), closed);
  await ev(`window.__v4.advanceClock('18:00')`);
  await sleep(350);
  const at18 = await ev(`(() => { const s = window.__v4.getState(); const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock); const rate = window.__v4.selectors.costRateAt(s, s.clock); const as03 = s.nodes.find(n => n.id === 'AS03'); return { g: w.guaranteed.in + '/' + w.guaranteed.out, rem: w.remaining.in + '/' + w.remaining.out, prod: rate.production, idle: rate.idle, as03: as03.usage, demand: window.__v4.selectors.demandView(s, 'D-C02').statusKey }; })()`);
  pass('推进 18:00：C02 到期，剩余 140k/28k，AS03 仍占用计租（生产 310 闲置 0），不自动缩容', at18.g === '80000/16000' && at18.rem === '140000/28000' && at18.prod === 310 && at18.idle === 0 && at18.as03 === '已占用' && at18.demand === '已到期', JSON.stringify(at18));

  /* ============ 4. P14 台账 UI / 客户保障释放 ============ */
  await go('/production/ledger?productLine=PL01&from=2026-12-29T09:00:00%2B08:00&to=2026-12-29T10:00:00%2B08:00');
  const p14 = await ev(`(() => { const t = document.querySelector('[data-testid="page-P14"]')?.innerText || ''; const rows = document.querySelector('[data-testid="p14-windows"]')?.innerText || ''; return { hasEffective: t.includes('100,000') && t.includes('20,000'), hasGap: rows.includes('100,000') && rows.includes('20,000'), hasR: t.includes('待评估'), hasFaultWindow: rows.includes('09:00') }; })()`);
  pass('P14 时间窗查询 09:00–10:00 显示故障缺口 100k/20k 与实时 R 待评估', p14.hasEffective && p14.hasGap && p14.hasR && p14.hasFaultWindow, JSON.stringify(p14));
  await cdp.screenshot(`${SHOTS}p14-fault-window.png`);
  await ev(`window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops')`);
  await sleep(200);
  await go('/production/ledger?productLine=PL01');
  const tabCust = await clickText('.v4-tab', '客户保障');
  const relBtn = await ev(`!!document.querySelector('[data-testid="p14-release-RES-01"]')`);
  pass('P14 客户保障标签可进入并有释放按钮', tabCust && relBtn);
  await click('[data-testid="p14-release-RES-01"]');
  await sleep(250);
  await cdp.fill('[data-testid="p14-release-reason"]', '客户调整，释放未来时段');
  await sleep(150);
  await click('[data-testid="p14-release-confirm"]');
  await sleep(350);
  const rel = await ev(`(() => { const s = window.__v4.getState(); const rv = window.__v4.selectors.reservationViews(s).find(r => r.id === 'RES-01'); const w09 = window.__v4.selectors.ledgerAt(s, 'PL01', '2026-12-29T09:00:00+08:00'); return { status: rv?.derivedStatus, end: rv?.endIso, g09: w09.guaranteed.in }; })()`);
  pass('P14 释放保障（原因必填）后标注已释放并仅释放未来时段', rel.status === '已释放' && rel.end === '2026-12-29T08:00:00+08:00' && rel.g09 === 0, JSON.stringify(rel));

  /* ============ 5. P16 策略 UI：加权 → 指定 → 指定失效 → 恢复历史 ============ */
  await ev(`window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops')`);
  await sleep(250);
  await go('/scheduling/policies');
  await click('[data-testid="p16-edit-PL01"]');
  await sleep(300);
  await ev(`(() => { const s = document.querySelector('[data-testid="p16-strategy"]'); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(s, 'weighted'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(250);
  await cdp.fill('[data-testid="p16-weight-L01"]', '3');
  await cdp.fill('[data-testid="p16-weight-L02"]', '1');
  await sleep(250);
  const previewWeighted = await ev(`(() => { const t = document.querySelector('[data-testid="p16-preview"]')?.innerText || ''; return { ok: t.includes('校验通过'), ratio: t.includes('75.0%') && t.includes('25.0%') }; })()`);
  pass('P16 加权轮询预览 3:1 预期比例 75%/25% 且校验通过', previewWeighted.ok && previewWeighted.ratio, JSON.stringify(previewWeighted));
  await click('[data-testid="p16-publish"]');
  await sleep(400);
  const v2 = await ev(`(() => { const s = window.__v4.getState(); const p = window.__v4.selectors.activePolicyOf(s, 'PL01'); return { v: p.version, strategy: p.strategy }; })()`);
  pass('P16 发布加权轮询新版本 v2，旧版本保留历史', v2.v === 2 && v2.strategy === 'weighted', JSON.stringify(v2));
  await click('[data-testid="p16-edit-PL01"]');
  await sleep(250);
  await ev(`(() => { const s = document.querySelector('[data-testid="p16-strategy"]'); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(s, 'pinned'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(250);
  const l02Target = await ev(`(() => { const el = document.querySelector('[data-testid="p16-target-L02"]'); if (!el) return false; el.click(); return true; })()`);
  await sleep(300);
  await click('[data-testid="p16-publish"]');
  await sleep(400);
  const v3 = await ev(`(() => { const s = window.__v4.getState(); const p = window.__v4.selectors.activePolicyOf(s, 'PL01'); return { v: p.version, strategy: p.strategy, targets: p.targets.map(t => t.lineId).join(',') }; })()`);
  pass('P16 发布指定生产线 L02 策略 v3', l02Target && v3.v === 3 && v3.strategy === 'pinned' && v3.targets === 'L02', JSON.stringify(v3));
  await ev(`window.__v4.injectFault('L02')`);
  await sleep(300);
  await go('/scheduling/gateway');
  await click('[data-testid="p15-sim-run"]');
  await sleep(450);
  const pinRes = await ev(`(() => { const box = document.querySelector('[data-testid="p15-result"]')?.innerText || ''; const s = window.__v4.getState(); const r = s.requests[0]; const meta = window.__v4.selectors.requestDetail(s, r.traceId)?.meta; return { box, status: r.status, code: meta?.reasonCode, line: r.policyResult, err: r.error }; })()`);
  pass('指定生产线 L02 失效：调用明确失败不静默换线或换模型（可追踪）', pinRes.status === '失败' && pinRes.code === 'PINNED_FAILED' && !pinRes.box.includes('L01'), JSON.stringify(pinRes).slice(0, 300));
  await ev(`window.__v4.recoverFault('L02')`);
  await sleep(250);
  await go('/scheduling/policies');
  const restoreBtn = await ev(`document.querySelector('[data-testid="p16-restore-POL-01"]') ? true : false`);
  if (restoreBtn) await click('[data-testid="p16-restore-POL-01"]');
  await sleep(400);
  const v4 = await ev(`(() => { const s = window.__v4.getState(); const p = window.__v4.selectors.activePolicyOf(s, 'PL01'); const h = window.__v4.selectors.policyHistory(s, 'PL01'); return { v: p.version, strategy: p.strategy, restored: h.find(x => x.policy.id === p.id)?.restoredFrom }; })()`);
  pass('P16 恢复历史配置 v1（轮询）重验后发布为 v4 并记录 restoredFrom=1', v4.v === 4 && v4.strategy === 'round_robin' && v4.restored === 1, JSON.stringify(v4));

  /* ============ 6. P12 客户：去重 / 停用阻止 / 新增 ============ */
  await go('/production/customers');
  const rows12 = await ev(`document.querySelectorAll('[data-testid^="p12-row-"]').length`);
  pass('P12 客户列表显示 C01/C02/C03', rows12 >= 3, `rows=${rows12}`);
  await click('[data-testid="p12-create"]');
  await sleep(250);
  await cdp.fill('[data-testid="p12-form-name"]', '去重测试客户');
  await cdp.fill('[data-testid="p12-form-external"]', 'mvs-c-1002');
  await sleep(200);
  const dupInfo = await ev(`(() => { const m = document.querySelector('[data-testid="p12-form-modal"]')?.innerText || ''; const btn = document.querySelector('[data-testid="p12-form-submit"]'); return { dup: m.includes('来源 + 外部 ID 重复'), disabled: btn?.disabled }; })()`);
  pass('P12 来源+外部ID重复被识别且不可保存', dupInfo.dup && dupInfo.disabled === true, JSON.stringify(dupInfo));
  await cdp.fill('[data-testid="p12-form-external"]', 'mvs-c-9999');
  await sleep(200);
  await click('[data-testid="p12-form-submit"]');
  await sleep(350);
  const custCreated = await ev(`window.__v4.getState().customers.some(c => c.externalId === 'mvs-c-9999')`);
  pass('P12 新增客户成功（来源+外部ID 唯一）', custCreated);
  await go('/production/customers?customer=C01');
  await click('[data-testid="p12-disable"]');
  await sleep(250);
  const disBlock = await ev(`(() => { const m = document.querySelector('[data-testid="p12-disable-modal"]')?.innerText || ''; const btn = document.querySelector('[data-testid="p12-disable-confirm"]'); return { blockers: !!document.querySelector('[data-testid="p12-disable-blockers"]'), disabled: btn?.disabled, text: m.includes('RES-01') }; })()`);
  pass('P12 停用 C01 被生效/未来保障阻止并列出需处理的保障', disBlock.blockers && disBlock.disabled === true && disBlock.text, JSON.stringify(disBlock));
  await clickText('[data-testid="p12-disable-modal"] button', '取消');

  /* ============ 7. P13 新建表单：五组等价样例 + 非法参数 + 草稿 ============ */
  await ev(`window.__v4.advanceClock('09:00')`);
  await go('/production/demands');
  await click('[data-testid="p13-create"]');
  await sleep(300);
  const sampleVisible = await ev(`!!document.querySelector('[data-testid="p13-fill-sample"]')`);
  pass('P13 创建表单提供 06 ops 样例快速填入', sampleVisible);
  await click('[data-testid="p13-fill-sample"]');
  await sleep(250);
  const samplePreview = await ev(`(() => { const t = document.querySelector('[data-testid="p13-form-preview"]')?.innerText || ''; return { ok: t.includes('120,000') && t.includes('24,000'), gap: t.includes('20,000') && t.includes('4,000') }; })()`);
  pass('P13 样例折算 120,000/24,000 并按 09:00 窗口评估缺口 20,000/4,000', samplePreview.ok && samplePreview.gap, JSON.stringify(samplePreview));
  // 非法参数：TPM 比例为负
  await ev(`(() => { const s = document.querySelector('[data-testid="p13-form-rawtype"]'); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(s, 'tpm'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(200);
  await cdp.fill('[data-testid="p13-form-iratio"]', '-1');
  await cdp.fill('[data-testid="p13-form-oratio"]', '2');
  await sleep(250);
  const badForm = await ev(`(() => { const err = document.querySelector('[data-testid="p13-form-errors"]')?.innerText || ''; const btn = document.querySelector('[data-testid="p13-submit"]'); return { err: err.length > 0, disabled: btn?.disabled }; })()`);
  pass('P13 非法参数（比例为负）展示错误且不能提交确认', badForm.err && badForm.disabled === true, JSON.stringify(badForm));
  // 等价样例 TPM 3.6M 5:1 → 50,000/10,000
  await cdp.fill('[data-testid="p13-form-tpm"]', '3600000');
  await cdp.fill('[data-testid="p13-form-iratio"]', '5');
  await cdp.fill('[data-testid="p13-form-oratio"]', '1');
  await sleep(250);
  const eq = await ev(`(() => { const t = document.querySelector('[data-testid="p13-form-preview"]')?.innerText || ''; return { v: t.includes('50,000') && t.includes('10,000'), hit: t.includes('命中率 60%') }; })()`);
  pass('P13 TPM 3,600,000 比例 5:1 折算 50,000/10,000 并展示命中率依据', eq.v && eq.hit, JSON.stringify(eq));
  // 切换并发 20×2s 同样 50,000/10,000
  await ev(`(() => { const s = document.querySelector('[data-testid="p13-form-rawtype"]'); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(s, 'concurrency'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(200);
  await cdp.fill('[data-testid="p13-form-concurrency"]', '20');
  await cdp.fill('[data-testid="p13-form-duration"]', '2');
  await cdp.fill('[data-testid="p13-form-inlen"]', '5000');
  await cdp.fill('[data-testid="p13-form-outlen"]', '1000');
  await sleep(250);
  const eq2 = await ev(`(() => { const t = document.querySelector('[data-testid="p13-form-preview"]')?.innerText || ''; return { v: t.includes('50,000') && t.includes('10,000'), note: t.includes('稳态') }; })()`);
  pass('P13 并发 20 × 持续 2s 稳态折算 50,000/10,000', eq2.v && eq2.note, JSON.stringify(eq2));
  // 保存草稿（把日期改为次日、客户 C02 产品线 PL01）
  await cdp.fill('[data-testid="p13-form-date"]', '2026-12-30');
  await sleep(150);
  await click('[data-testid="p13-save-draft"]');
  await sleep(350);
  const draftSaved = await ev(`(() => { const s = window.__v4.getState(); const d = s.demands[s.demands.length - 1]; return { id: d.id, status: d.status }; })()`);
  pass('P13 保存草稿成功（草稿状态，可稍后提交评估）', draftSaved.status === '草稿' && !!draftSaved.id, JSON.stringify(draftSaved));

  /* ============ 8. 查看者只读 ============ */
  await ev(`window.__v4.setRole('viewer')`);
  await sleep(200);
  const roChecks = [];
  for (const [path, sels] of [
    ['/production/products', ['[data-testid="p10-create"]']],
    ['/production/lines', ['[data-testid="p11-new"]']],
    ['/production/customers', ['[data-testid="p12-create"]']],
    ['/production/demands?demand=D-C02', ['[data-testid="p13-create"]']],
    ['/production/ledger', ['[data-testid="p14-release-RES-01"]']],
    ['/scheduling/gateway', ['[data-testid="p15-sim-run"]']],
    ['/scheduling/policies', ['[data-testid="p16-edit-PL01"]']],
  ]) {
    await go(path);
    for (const s of sels) {
      const exists = await ev(`!!document.querySelector(${JSON.stringify(s)})`);
      roChecks.push({ path, s, exists });
    }
  }
  const leaked = roChecks.filter((x) => x.exists);
  pass('查看者只读：P10–P16 写操作入口全部隐藏', leaked.length === 0, leaked.map((x) => x.s).join(','));
  await ev(`window.__v4.setRole('admin')`);
  await sleep(200);

  /* ============ 9. fresh 主线（UI 向导 + 首笔调用 live 即时可见） ============ */
  await ev(`window.__v4.switchScenario('fresh'); window.__v4.resetScenario('fresh')`);
  await sleep(250);
  // 通过页面调用的正式动作完成前置（与 P02–P09 一致）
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
  pass('fresh 前置投建（中心/工厂/节点/集群/组/模型权重镜像/配方/QA 基线）完成', !!(prep && prep.recipe === 'R01'), JSON.stringify(prep));

  await go('/production/lines?new=1&productLine=PL01');
  const wiz = await waitFor(`!!document.querySelector('[data-testid="p11-wizard"]')`);
  pass('fresh 从 P11 打开建线向导', wiz);
  for (let i = 0; i < 4; i += 1) {
    await click('[data-testid="p11-wizard-next"]');
    await sleep(250);
  }
  const step4 = await ev(`!!document.querySelector('[data-testid="p11-wizard-step4"]')`);
  await click('[data-testid="p11-wizard-deploy"]');
  await sleep(500);
  const freshLine = await ev(`(() => { const s = window.__v4.getState(); const l = s.productionLines[0]; const lv = l ? window.__v4.selectors.lineView(s, l.id) : null; return { id: l?.id, status: l?.status, occupied: s.nodes.filter(n => n.usage === '已占用').length, free: s.nodes.filter(n => n.usage === '空闲').length, eff: lv?.effective.in + '/' + lv?.effective.out }; })()`);
  pass('fresh 向导五步部署 L01：自动选机/部署/预热/验收 → 1 台占用 1 台空闲，有效 50k/10k', step4 && freshLine.id === 'L01' && freshLine.status === '生产中' && freshLine.occupied === 1 && freshLine.free === 1 && freshLine.eff === '50000/10000', JSON.stringify(freshLine));

  await go('/production/products');
  await click('[data-testid="p10-create"]');
  await sleep(300);
  await cdp.fill('[data-testid="p10-form-name"]', '通用文本生成产品线');
  await cdp.fill('[data-testid="p10-form-precision"]', 'BF16');
  await sleep(200);
  await click('[data-testid="p10-create-submit"]');
  await sleep(400);
  const plCreated = await ev(`(() => { const s = window.__v4.getState(); const pl = s.productLines[0]; return { id: pl?.id, status: pl?.status }; })()`);
  pass('fresh P10 建 PL01（待投产）', plCreated.id === 'PL01' && plCreated.status === '待投产', JSON.stringify(plCreated));
  const bindVisible = await ev(`!!document.querySelector('[data-testid="p10-bind-L01"]')`);
  await click('[data-testid="p10-bind-L01"]');
  await sleep(350);
  const bound = await ev(`(() => { const s = window.__v4.getState(); return s.lineBindings.filter(b => b.status === 'active').length; })()`);
  pass('fresh P10 接入 L01 准入通过', bindVisible && bound === 1);
  await go('/scheduling/policies?productLine=PL01');
  const editorAuto = await waitFor(`!!document.querySelector('[data-testid="p16-editor"]')`, 1500);
  if (editorAuto) {
    const pubDisabled = await ev(`document.querySelector('[data-testid="p16-publish"]')?.disabled`);
    if (pubDisabled === true) {
      // 选中唯一候选 L01（无生效策略时默认已选第一条；若未选则勾选）
      await ev(`(() => { const el = document.querySelector('[data-testid="p16-target-L01"]'); if (el && !el.checked) el.click(); })()`);
      await sleep(250);
    }
    await click('[data-testid="p16-publish"]');
    await sleep(400);
  }
  const policy1 = await ev(`(() => { const s = window.__v4.getState(); const p = window.__v4.selectors.activePolicyOf(s, 'PL01'); return { v: p?.version, strategy: p?.strategy, targets: p?.targets.map(t => t.lineId).join(',') }; })()`);
  pass('fresh P16 发布轮询策略（目标 L01）', policy1.v === 1 && policy1.strategy === 'round_robin' && policy1.targets === 'L01', JSON.stringify(policy1));
  await go('/production/products?line=PL01');
  await click('[data-testid="p10-enable"]');
  await sleep(400);
  const enabled = await ev(`(() => { const s = window.__v4.getState(); const pl = s.productLines[0]; const w = window.__v4.selectors.ledgerAt(s, 'PL01', s.clock); return { status: pl?.status, eff: w.effective.in + '/' + w.effective.out }; })()`);
  pass('fresh P10 启用 PL01 → 有效产能 50,000/10,000', enabled.status === '已启用' && enabled.eff === '50000/10000', JSON.stringify(enabled));

  await go('/production/customers');
  await click('[data-testid="p12-create"]');
  await sleep(250);
  await cdp.fill('[data-testid="p12-form-name"]', '星河云科技');
  await cdp.fill('[data-testid="p12-form-external"]', 'mvs-c-2001');
  await sleep(150);
  await click('[data-testid="p12-form-submit"]');
  await sleep(350);
  const cust = await ev(`(() => { const s = window.__v4.getState(); const c = s.customers[0]; return { id: c?.id, name: c?.name }; })()`);
  pass('fresh P12 建客户 C01', cust.id === 'C01', JSON.stringify(cust));

  await go('/scheduling/gateway');
  const beforeToday = await ev(`window.__v4.selectors.overview(window.__v4.getState(), 'today').processed`);
  await click('[data-testid="p15-sim-run"]');
  await sleep(450);
  const freshCall = await ev(`(() => { const box = document.querySelector('[data-testid="p15-result"]')?.innerText || ''; const s = window.__v4.getState(); const r = s.requests[0]; const trace = document.querySelector('[data-testid="p15-result-trace"]')?.innerText || ''; const win = window.__v4.selectors.usageInWindow(s, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00'); const live = s.usage.find(u => u.live === true); return { trace, input: r?.input, hit: r?.hit, output: r?.output, processed: r?.processed, miss: r?.missInput, box, winProcessed: win.processed, live: live ? { in: live.input, hit: live.hit, out: live.output, live: live.live } : null, today: window.__v4.selectors.overview(s, 'today').processed }; })()`);
  pass('fresh P15 首笔模拟调用：输入 1,000/命中 600/输出 200 → 处理量 1,200/未命中 400，返回追踪号', freshCall.trace.startsWith('TR-') && freshCall.input === 1000 && freshCall.hit === 600 && freshCall.output === 200 && freshCall.processed === 1200 && freshCall.miss === 400, JSON.stringify({ trace: freshCall.trace, p: freshCall.processed }));
  pass('fresh live 用量 08:00 即时可见（独立 live 桶，不提前计入种子；今日处理量 1,200 / 请求 1）', beforeToday === 0 && freshCall.live && freshCall.live.live === true && freshCall.winProcessed === 1200 && freshCall.today === 1200, JSON.stringify({ beforeToday, win: freshCall.winProcessed, today: freshCall.today, live: freshCall.live }));
  await cdp.screenshot(`${SHOTS}p15-fresh-first-call.png`);
  await click('[data-testid="p15-goto-trace"]');
  await sleep(450);
  const freshTrace = await ev(`(() => { const t = document.querySelector('[data-testid="p17-detail"]')?.innerText || ''; const s = window.__v4.getState(); const r = s.requests[0]; const trace = document.querySelector('[data-testid="p17-trace"]')?.innerText || ''; return { trace, hasInstance: /I-L01-\\d/.test(t), hasV1: t.includes('v1'), hasRound: t.includes('轮询'), has1200: t.includes('1,200'), hasMiss400: t.includes('400'), hasBasis: t.includes('调度依据'), processed: r.processed }; })()`);
  pass('fresh P17 追踪详情：实例/部署版本 v1/轮询调度依据/结果 1200（未命中 400）', freshTrace.trace.startsWith('TR-') && freshTrace.hasInstance && freshTrace.hasV1 && freshTrace.hasRound && freshTrace.has1200 && freshTrace.hasMiss400 && freshTrace.hasBasis, JSON.stringify(freshTrace).slice(0, 260));
  await click('[data-testid="p17-toggle-customer-view"]');
  await sleep(250);
  const custView = await ev(`(() => { const t = document.querySelector('[data-testid="p17-detail"]')?.innerText || ''; return { label: t.includes('客户交付视图'), has1200: t.includes('1,200') }; })()`);
  pass('fresh P17 客户交付视图仅确认交付 1,200', custView.label && custView.has1200, JSON.stringify(custView));
  const procBefore = await ev(`window.__v4.getState().requests[0].processed`);
  await go('/scheduling/requests');
  const procAfter = await ev(`(() => { const s = window.__v4.getState(); const r = s.requests[0]; const d = window.__v4.selectors.requestDetail(s, r.traceId); window.__v4.selectors.requestDetail(s, r.traceId); return { proc: r.processed, win: window.__v4.selectors.usageInWindow(s, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00').processed }; })()`);
  pass('fresh 重看 P17 详情不增加处理量（仍 1,200 / live 窗口 1,200）', procBefore === 1200 && procAfter.proc === 1200 && procAfter.win === 1200, JSON.stringify({ procBefore, ...procAfter }));
  await ev(`window.__v4.advanceClock('09:00')`);
  await sleep(250);
  const win9fresh = await ev(`(() => { const s = window.__v4.getState(); const w = window.__v4.selectors.usageInWindow(s, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00'); return { processed: w.processed, requests: w.requests }; })()`);
  pass('fresh 推进 09:00 后 live 桶累计仍 1,200（无种子 08–09 桶，不重复）', win9fresh.processed === 1200 && win9fresh.requests === 1, JSON.stringify(win9fresh));
  await go(`/production/lines?line=L01&deployment=v1`);
  const depView = await ev(`(() => { const t = document.querySelector('[data-testid="p11-tab-deployments"]')?.innerText || ''; return { selected: t.includes('v1'), current: t.includes('当前') }; })()`);
  pass('fresh 请求可跳转当时部署版本（P11 line=L01&deployment=v1 定位）', depView.selected && depView.current, JSON.stringify(depView));

  const failed = results.filter((r) => !r.ok);
  console.log(`\nUI_SUMMARY ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
} finally {
  if (browser?.proc) browser.proc.kill('SIGKILL');
}