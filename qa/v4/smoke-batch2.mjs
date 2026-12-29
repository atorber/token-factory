// Focused verification for Batch 1 & Batch 2 cross-module linkages and UI controls.
// Run: TF_BASE=http://127.0.0.1:18390 QA_PORT=9472 node qa/v4/smoke-batch2.mjs
import { launch, newTab, sleep } from '../../web/tests/browser/cdp.mjs';

const BASE = process.env.TF_BASE || 'http://127.0.0.1:18390';
const port = Number(process.env.QA_PORT || 9472);
const browser = launch({ port });
let cdp;
let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} · ${name}${detail ? ' · ' + detail : ''}`);
};

try {
  await sleep(700);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try { cdp = await newTab(port); } catch { await sleep(300); }
  }
  if (!cdp) throw new Error('CDP failed');
  await cdp.enable();
  await cdp.navigate(`${BASE}/overview`);
  await sleep(700);

  // 1. Node rent price change (no retroactive overwrite + cost segment split)
  const priceRes = await cdp.eval(`(() => {
    const v = window.__v4;
    v.setRole('admin'); v.switchScenario('ops'); v.resetScenario('ops');
    const s0 = v.getState();
    const before = v.selectors.costForWindow(s0, '2026-12-29T07:00:00+08:00', '2026-12-29T08:00:00+08:00');
    v.actions.changeNodePrice('AS03', 60, '2026-12-29T09:00:00+08:00', '续租调价');
    v.advanceClock('2026-12-29T10:00:00+08:00');
    const s1 = v.getState();
    const hist = v.selectors.costForWindow(s1, '2026-12-29T07:00:00+08:00', '2026-12-29T08:00:00+08:00');
    const next = v.selectors.costForWindow(s1, '2026-12-29T09:00:00+08:00', '2026-12-29T10:00:00+08:00');
    const segs = v.selectors.nodeLeaseSegments(s1, s1.nodes.find(n => n.id === 'AS03'));
    return { beforeIdle: before.idle, histIdle: hist.idle, nextIdle: next.idle, segPrices: [...new Set(segs.map(x => x.price))] };
  })()`);
  check('租价变更不回溯历史并按生效时刻切段',
    priceRes.beforeIdle === 50 && priceRes.histIdle === 50 && priceRes.nextIdle === 60 && priceRes.segPrices.includes(50) && priceRes.segPrices.includes(60),
    JSON.stringify(priceRes));

  // 2. Domain eligibility (heartbeat expiry blocks expandLine)
  const hbRes = await cdp.eval(`(() => {
    const v = window.__v4;
    v.setRole('admin'); v.switchScenario('ops'); v.resetScenario('ops');
    v.advanceClock(20 * 60 * 1000);
    let blocked = '';
    try { v.actions.expandLine('L02', { nodeId: 'AS03', units: 1 }); } catch (e) { blocked = e.message; }
    return { blocked };
  })()`);
  check('心跳过期阻断 P11 扩容选机（域准入 eligibility 联动）',
    hbRes.blocked.includes('未通过域准入') && hbRes.blocked.includes('未知'),
    hbRes.blocked);

  // 3. All bound lines fail -> auto product-line-unavailable alert -> auto recovery
  const plAlertRes = await cdp.eval(`(() => {
    const v = window.__v4;
    v.setRole('admin'); v.switchScenario('ops'); v.resetScenario('ops');
    v.injectFault('L02');
    const oneDown = v.getState().alerts.some(a => a.note === 'auto:product-line-availability' && a.status === '待确认');
    v.injectFault('L01');
    const bothDown = v.getState().alerts.find(a => a.note === 'auto:product-line-availability');
    v.recoverFault('L02');
    const afterRecover = v.getState().alerts.find(a => a.id === bothDown?.id);
    return { oneDown, bothDownStatus: bothDown?.status, afterRecoverStatus: afterRecover?.status };
  })()`);
  check('产品线全部关联产线失效触发紧急告警，恢复任一产线自动恢复',
    plAlertRes.oneDown === false && plAlertRes.bothDownStatus === '待确认' && plAlertRes.afterRecoverStatus === '已恢复',
    JSON.stringify(plAlertRes));

  // 4. QA baseline replacement time-window wired into core capacity & ledger
  const baseRes = await cdp.eval(`(() => {
    const v = window.__v4;
    v.setRole('admin'); v.switchScenario('ops'); v.resetScenario('ops');
    const s0 = v.getState();
    const rec = s0.qaRecords.find(q => q.recipeVersionId === 'R01' && q.conclusion === '通过');
    const qaNew = v.actions.addQaRecord({
      recipeVersionId: 'R01', throughput: { in: 60000, out: 12000 }, hitRate: 60,
      conclusion: '通过', quality: '通过', stability: '通过',
    });
    v.actions.publishStandardBaseline({
      recipeVersionId: 'R01', recordId: qaNew.id, name: 'QA-R01-V2',
      effectiveFrom: '2026-12-29T09:00:00+08:00', reason: '未来窗口提效验证',
    });
    const s1 = v.getState();
    const c08 = v.selectors.productLineCapacityAt(s1, 'PL01', '2026-12-29T08:00:00+08:00');
    const c09 = v.selectors.productLineCapacityAt(s1, 'PL01', '2026-12-29T09:00:00+08:00');
    const wins = v.selectors.productLineLedger(s1, 'PL01', '2026-12-29T08:00:00+08:00', '2026-12-29T10:00:00+08:00');
    return { in08: c08.effective.in, in09: c09.effective.in, winCount: wins.length, hasRec: !!rec };
  })()`);
  check('P09 标准基线生效窗联动 core 产能与逐窗台账切分',
    baseRes.in08 === 180000 && baseRes.in09 === 200000 && baseRes.winCount >= 2,
    JSON.stringify(baseRes));

  // 5. Separated P/D KV transfer limit + rollback (V4-07)
  const sepRes = await cdp.eval(`(() => {
    const v = window.__v4;
    v.setRole('admin'); v.switchScenario('ops'); v.resetScenario('ops');
    v.actions.setLineTransportLimit('L02', 2);
    const limitVal = v.selectors.lineView(v.getState(), 'L02')?.roleDetail?.transportLimit;
    const beforeScale = v.getState().productionLines.find(l => l.id === 'L02').scale;
    v.actions.expandLine('L02', { nodeId: 'AS03', units: 1 });
    v.actions.rejectLinePending('L02', 'KV 传输瓶颈回滚测试');
    const after = v.getState();
    const l02 = after.productionLines.find(l => l.id === 'L02');
    const as03 = after.nodes.find(n => n.id === 'AS03');
    v.actions.setLineTransportLimit('L02', null);
    return { limitVal, beforeScale, afterScale: l02.scale, pending: l02.pendingScale, as03Usage: as03.usage };
  })()`);
  check('KV 传输上限配置与预热失败增量回收不伤原有产线',
    sepRes.limitVal === 2 && sepRes.beforeScale === 2 && sepRes.afterScale === 2 && sepRes.pending === 0 && sepRes.as03Usage === '空闲',
    JSON.stringify(sepRes));

  // 6. UI controls present on P11, P13, P14
  await cdp.navigate(`${BASE}/production/ledger`);
  await sleep(500);
  const p14Has = await cdp.eval(`!!document.querySelector('[data-testid="p14-shared-budget"]') && !!document.querySelector('[data-testid="p14-budget-save"]')`);
  check('P14 渲染共享传输预算配置控件', p14Has);

  await cdp.navigate(`${BASE}/production/lines?line=L01`);
  await sleep(500);
  await cdp.eval(`(() => { const el = [...document.querySelectorAll('.v4-tab')].find(b => b.textContent.includes('成本')); if (el) el.click(); })()`);
  await sleep(300);
  const p11Has = await cdp.eval(`!!document.querySelector('[data-testid="p11-feasible-points"]') && !!document.querySelector('[data-testid="p11-feasible-save"]')`);
  check('P11 成本 tab 渲染联合可行点配置控件', p11Has);

  await cdp.navigate(`${BASE}/production/demands`);
  await sleep(500);
  await cdp.eval(`(() => { const el = document.querySelector('[data-testid="p13-create"]'); if (el) el.click(); })()`);
  await sleep(300);
  const p13Has = await cdp.eval(`!!document.querySelector('[data-testid="p13-form-supplykey"]')`);
  check('P13 需求创建弹窗渲染物理供给标识输入框', p13Has);

  console.log(`\nBATCH2_SMOKE ${passed}/${passed + failed} passed (failed=${failed})`);
  if (failed > 0) process.exitCode = 1;
} catch (e) {
  console.error('BATCH2_ERROR:', e);
  process.exitCode = 1;
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { browser?.proc?.kill('SIGKILL'); } catch {}
}
