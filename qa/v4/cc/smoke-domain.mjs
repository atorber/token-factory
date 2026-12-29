// 生产与调度域 Mock 定向冒烟（真实 headless Chrome + CDP，页面执行 __v4 actions/selectors）
// 运行：node qa/v4/cc/smoke-domain.mjs  （需 18392 预览已启动）
import { launch, newTab, sleep } from '../../../web/tests/browser/cdp.mjs';

const BASE = process.env.TF_BASE || 'http://127.0.0.1:18392';
const watchdog = setTimeout(() => { console.error('HARD TIMEOUT'); process.exit(2); }, 90000);
watchdog.unref?.();
const browser = launch({ port: 9461 });
let cdp;
const results = [];
const run = async (name, code) => {
  const wrapped = `(function(){ try { const __r = (function(){ ${code} })(); return { pass: true, detail: typeof __r === 'string' ? __r : JSON.stringify(__r) }; } catch (e) { return { pass: false, detail: (e && e.message) || String(e) }; } })()`;
  let r;
  try {
    r = await cdp.eval(wrapped);
  } catch (e) {
    r = { pass: false, detail: String(e) };
  }
  results.push({ name, ...r });
  console.log(`${r.pass ? 'PASS' : 'FAIL'} · ${name}${r.detail ? ' · ' + String(r.detail).slice(0, 260) : ''}`);
};

try {
  await sleep(900);
  for (let i = 0; i < 20 && !cdp; i += 1) {
    try {
      cdp = await newTab(9461);
    } catch {
      await sleep(300);
    }
  }
  await cdp.enable();
  await cdp.navigate(`${BASE}/overview`);
  await sleep(700);
  const resetOps = `window.__v4.setRole('admin'); window.__v4.switchScenario('ops'); window.__v4.resetScenario('ops'); return 'ops reset';`;
  const resetFresh = `window.__v4.switchScenario('fresh'); window.__v4.resetScenario('fresh'); return 'fresh reset';`;

  await run('ops reset baseline', resetOps);

  await run('06 ops ledger: 08:00 E/G/剩余/缺口 与 09:00 待满足缺口', `
    const v = window.__v4; const s = v.getState();
    const d = v.selectors.ledgerDetail(s, 'PL01', '2026-12-29T08:00:00+08:00', '2026-12-29T18:00:00+08:00');
    const w08 = d.windows.find(w => w.startIso <= s.clock && s.clock < w.endIso) || d.windows[0];
    const w09 = d.windows.find(w => w.startIso === '2026-12-29T09:00:00+08:00');
    if (!w08 || !w09) throw new Error('ledger windows missing');
    if (w08.effective.in !== 180000 || w08.effective.out !== 36000) throw new Error('08:00 E=' + JSON.stringify(w08.effective));
    if (w08.guaranteed.in !== 80000 || w08.remaining.in !== 100000) throw new Error('08:00 G/rem mismatch');
    if (w08.gap.in !== 0 && w08.gap.out !== 0) throw new Error('08:00 gap nonzero');
    if (w09.demandGap.in !== 20000 || w09.demandGap.out !== 4000) throw new Error('09:00 demandGap=' + JSON.stringify(w09.demandGap));
    if (w09.gap.in + w09.gap.out !== 0) throw new Error('09:00 guarantee gap nonzero');
    if (w09.realtimeRiskGap !== null) throw new Error('R should be 待评估 null');
    return 'windows=' + d.windows.length + ' w08 E=' + w08.effective.in + '/' + w08.effective.out + ' w09 demandGap=' + w09.demandGap.in + '/' + w09.demandGap.out + ' R=待评估';
  `);

  await run('P13 表单草案评估：C02 样例 → 缺口 20,000/4,000，入口含扩产 L02+AS03', `
    const v = window.__v4; const s = v.getState();
    const ev = v.selectors.demandEvaluation(s, {
      customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-29', startTime:'09:00', endTime:'18:00',
      rawSpec:{ type:'rpm', rpm:1440, inputPerReq:5000, outputPerReq:1000, hitRate:60 }
    });
    if (ev.errors.length) throw new Error('errors=' + ev.errors.join(';'));
    if (ev.requested.in !== 120000 || ev.requested.out !== 24000) throw new Error('requested=' + JSON.stringify(ev.requested));
    if (ev.detail.worstGap.in !== 20000 || ev.detail.worstGap.out !== 4000) throw new Error('gap=' + JSON.stringify(ev.detail.worstGap));
    const sug = ev.detail.suggested;
    if (!sug || sug.lineId !== 'L02' || sug.nodeId !== 'AS03' || !sug.resolves) throw new Error('suggestion=' + JSON.stringify(sug));
    const path = sug.path;
    if (!path.includes('line=L02') || !path.includes('node=AS03') || !path.includes('expand=1')) throw new Error('path=' + path);
    return 'requested=120000/24000 gap=20000/4000 suggest=' + sug.lineCode + '+' + sug.nodeCode + ' path=' + path;
  `);

  await run('L02 扩产：自动选 AS03、预热有效不变、联验 120k/24k 全线 220k/44k', `
    const v = window.__v4; const A = v.actions;
    const l0 = v.getState().productionLines.find(l => l.id === 'L02');
    if (v.selectors.candidateNodes(v.getState(), 'L02').map(n => n.id).join(',') !== 'AS03') throw new Error('candidates=' + v.selectors.candidateNodes(v.getState(), 'L02').map(n=>n.id).join(','));
    const prev = v.selectors.actionPreview(v.getState(), 'L02', 'expand', { nodeId: 'AS03', units: 1 });
    if (!prev.ok || prev.guaranteeImpact.blocked) throw new Error('expand preview blocked: ' + JSON.stringify(prev.errors.concat(prev.insufficientReasons)).slice(0,200));
    A.expandLine('L02', { nodeId: 'AS03' });
    let s = v.getState();
    const as03 = s.nodes.find(n => n.id === 'AS03');
    if (as03.usage !== '已占用' || as03.lineId !== 'L02') throw new Error('AS03 not occupied');
    const cap = v.selectors.productLineCapacityAt(s, 'PL01', s.clock);
    if (cap.effective.in !== 180000 || cap.effective.out !== 36000) throw new Error('during warmup E=' + JSON.stringify(cap.effective));
    const lv = v.selectors.lineView(s, 'L02');
    if (lv.line.status !== '生产中' || lv.counts.pendingAcceptance !== 1 || lv.counts.pendingDeploy !== 1) throw new Error('warming counts=' + JSON.stringify(lv.counts));
    A.validateLine('L02');
    s = v.getState();
    const cap2 = v.selectors.productLineCapacityAt(s, 'PL01', s.clock);
    const l2 = cap2.lines.find(l => l.lineId === 'L02');
    if (!l2 || l2.effective.in !== 120000 || l2.effective.out !== 24000) throw new Error('after L02=' + JSON.stringify(l2));
    if (cap2.effective.in !== 220000 || cap2.effective.out !== 44000) throw new Error('all E=' + JSON.stringify(cap2.effective));
    const rate = v.selectors.costRateAt(s, s.clock);
    if (Math.abs(rate.production - 310) > 1e-6 || Math.abs(rate.idle) > 1e-6) throw new Error('cost=' + rate.production + '/' + rate.idle);
    const lv2 = v.selectors.lineView(s, 'L02');
    if (lv2.deployment.currentVersion !== 'v2') throw new Error('deploy version=' + lv2.deployment.currentVersion);
    return 'warmup E unchanged 180k/36k; after L02=120k/24k all=220k/44k; cost prod=310 idle=0; L02 deploy v2';
  `);

  await run('C02 复评可确认 → 确认：08:00 G 80k/16k 剩余 140k/28k；09:00 G 200k/40k 剩余 20k/4k；重复确认不重复', `
    const v = window.__v4; const A = v.actions;
    const ev = A.evaluateDemand('D-C02');
    if (ev.status !== '可确认') throw new Error('status=' + ev.status + ' note=' + (ev.evaluation && ev.evaluation.note));
    const res = A.confirmDemand('D-C02');
    if (res.guaranteed.in !== 120000 || res.guaranteed.out !== 24000) throw new Error('reserved=' + JSON.stringify(res.guaranteed));
    if (!(res.note || '').includes('已预留，网关未启用客户优先调度')) throw new Error('missing gateway boundary note');
    if (res.startIso !== '2026-12-29T09:00:00+08:00' || res.endIso !== '2026-12-29T18:00:00+08:00') throw new Error('res window wrong');
    const res2 = A.confirmDemand('D-C02');
    if (res2.id !== res.id) throw new Error('repeat confirm created new reservation ' + res2.id);
    if (v.getState().reservations.filter(r => r.demandId === 'D-C02').length !== 1) throw new Error('duplicate reservation rows');
    const s = v.getState();
    const w08 = v.selectors.ledgerAt(s, 'PL01', '2026-12-29T08:00:00+08:00');
    const w09 = v.selectors.ledgerAt(s, 'PL01', '2026-12-29T09:00:00+08:00');
    if (w08.guaranteed.in !== 80000 || w08.remaining.in !== 140000 || w08.remaining.out !== 28000) throw new Error('08:00 ' + JSON.stringify(w08.guaranteed) + '/' + JSON.stringify(w08.remaining));
    if (w09.guaranteed.in !== 200000 || w09.guaranteed.out !== 40000 || w09.remaining.in !== 20000 || w09.remaining.out !== 4000) throw new Error('09:00 ' + JSON.stringify(w09.guaranteed) + '/' + JSON.stringify(w09.remaining));
    return 'confirm=' + res.id + ' 08:00 G=80k/16k 剩余=140k/28k；09:00 G=200k/40k 剩余=20k/4k；幂等OK';
  `);

  await run('推进 09:00：保障生效、小时成本 310（生产 310、闲置 0）', `
    const v = window.__v4; v.advanceClock('09:00'); const s = v.getState();
    if (s.clock !== '2026-12-29T09:00:00+08:00') throw new Error('clock=' + s.clock);
    const rate = v.selectors.costRateAt(s, s.clock);
    if (Math.abs(rate.total - 310) > 1e-6 || Math.abs(rate.production - 310) > 1e-6 || Math.abs(rate.idle) > 1e-6) throw new Error('cost=' + rate.production + '/' + rate.idle + '/' + rate.total);
    const w09 = v.selectors.ledgerAt(s, 'PL01', s.clock);
    if (w09.guaranteed.in !== 200000 || w09.guaranteed.out !== 40000) throw new Error('G=' + JSON.stringify(w09.guaranteed));
    return '09:00 G=200k/40k rate total=310 prod=310 idle=0';
  `);

  await run('L02 整线故障：E=100k/20k、G=200k/40k、缺口 100k/20k、轮询仅 L01、告警/降级/目标摘除', `
    const v = window.__v4; const f = v.injectFault('L02'); if (f.status !== 'active') throw new Error('not active');
    const s = v.getState();
    const w = v.selectors.ledgerAt(s, 'PL01', s.clock);
    if (w.effective.in !== 100000 || w.effective.out !== 20000) throw new Error('E=' + JSON.stringify(w.effective));
    if (w.guaranteed.in !== 200000 || w.guaranteed.out !== 40000) throw new Error('G=' + JSON.stringify(w.guaranteed));
    if (w.gap.in !== 100000 || w.gap.out !== 20000) throw new Error('gap=' + JSON.stringify(w.gap));
    if (w.remaining.in !== 0 || w.remaining.out !== 0) throw new Error('remaining=' + JSON.stringify(w.remaining));
    const targets = v.selectors.availablePolicyTargets(s, 'PL01', s.clock);
    if (targets.length !== 1 || targets[0] !== 'L01') throw new Error('targets=' + targets.join(','));
    const plv = v.selectors.productLineView(s, 'PL01');
    if (plv.deliveryLabel !== '降级') throw new Error('PL delivery=' + plv.deliveryLabel);
    const gw = v.selectors.gatewayOverview(s);
    if (gw.entryStatus !== '降级') throw new Error('gateway entry=' + gw.entryStatus);
    const checks = gw.healthChecks;
    const l02check = checks.find(c => c.lineId === 'L02');
    if (!l02check || l02check.result !== '已摘除') throw new Error('health check missing removal');
    const actives = v.getState().alerts.filter(a => a.status === '待确认');
    if (actives.length === 0) throw new Error('no alert');
    const rate = v.selectors.costRateAt(s, s.clock);
    if (Math.abs(rate.production - 160) > 1e-6 || Math.abs(rate.fault - 150) > 1e-6) throw new Error('fault cost=' + rate.production + '/' + rate.fault);
    return 'E=100k/20k gap=100k/20k targets=L01 PL=降级 gw=降级 alarm=' + actives[0].id + ' cost prod/fault=160/150';
  `);

  await run('故障期模拟调用轮询仅 L01；P15/P16 视图数据一致', `
    const v = window.__v4; const res = v.actions.call('C01', 'PL01');
    if (!res.ok || res.lineId !== 'L01') throw new Error('line=' + res.lineId + ' ok=' + res.ok + ' err=' + res.error);
    const s = v.getState();
    const d = v.selectors.requestDetail(s, res.traceId);
    if (!d || d.lineCode !== 'L01' || d.basis.strategy !== 'round_robin') throw new Error('detail mismatch');
    return 'trace=' + res.traceId + ' line=L01 processed=' + res.processed;
  `);

  await run('恢复 L02：E 220k/44k、缺口 0、剩余 20k/4k、告警自动已恢复、轮询恢复 L01/L02、故障时段可查', `
    const v = window.__v4;
    const alertId = v.getState().alerts.find(a => a.status === '待确认')?.id;
    v.advanceClock('10:00');
    v.recoverFault('L02');
    const s = v.getState();
    const w = v.selectors.ledgerAt(s, 'PL01', s.clock);
    if (w.effective.in !== 220000 || w.effective.out !== 44000) throw new Error('E=' + JSON.stringify(w.effective));
    if (w.gap.in !== 0 || w.gap.out !== 0) throw new Error('gap=' + JSON.stringify(w.gap));
    if (w.remaining.in !== 20000 || w.remaining.out !== 4000) throw new Error('rem=' + JSON.stringify(w.remaining));
    const targets = v.selectors.availablePolicyTargets(s, 'PL01', s.clock);
    if (targets.length !== 2) throw new Error('targets=' + targets.join(','));
    const alert = s.alerts.find(a => a.id === alertId);
    if (!alert || alert.status !== '已恢复') throw new Error('alert status=' + (alert && alert.status));
    const fault = s.faults.find(f => f.targetId === 'L02');
    if (!fault || fault.status !== 'recovered' || !fault.recoveredAt) throw new Error('fault period missing');
    // 故障时段台账可查
    const d = v.selectors.ledgerDetail(s, 'PL01', '2026-12-29T09:00:00+08:00', '2026-12-29T10:00:00+08:00');
    if (!d.windows.some(w => w.gap.in === 100000)) throw new Error('fault window not queryable');
    // 关闭告警（记录原因）
    let blocked = false; try { v.actions.closeAlert(alertId, '  '); } catch { blocked = true; }
    if (!blocked) throw new Error('empty reason not blocked');
    const closed = v.actions.closeAlert(alertId, 'L02 故障排除并复验通过，记录原因关闭');
    if (closed.status !== '已关闭' || !closed.resolution) throw new Error('close failed');
    return 'E=220k/44k gap=0 rem=20k/4k targets=L01,L02 alert=已恢复→已关闭 fault可查';
  `);

  await run('推进 18:00：C02 到期，剩余 140k/28k，AS03 仍占用计租（生产 310 闲置 0），不自动缩容', `
    const v = window.__v4; v.advanceClock('18:00'); const s = v.getState();
    const w = v.selectors.ledgerAt(s, 'PL01', s.clock);
    if (w.guaranteed.in !== 80000 || w.guaranteed.out !== 16000) throw new Error('G=' + JSON.stringify(w.guaranteed));
    if (w.effective.in !== 220000 || w.remaining.in !== 140000 || w.remaining.out !== 28000) throw new Error('rem=' + JSON.stringify(w.remaining));
    const as03 = s.nodes.find(n => n.id === 'AS03');
    if (as03.usage !== '已占用' || as03.lineId !== 'L02') throw new Error('AS03 released');
    const rate = v.selectors.costRateAt(s, s.clock);
    if (Math.abs(rate.production - 310) > 1e-6 || Math.abs(rate.idle) > 1e-6) throw new Error('cost=' + rate.production + '/' + rate.idle);
    const dv = v.selectors.demandView(s, 'D-C02');
    if (dv.statusKey !== '已到期') throw new Error('demand status=' + dv.statusKey);
    return 'G=80k/16k rem=140k/28k AS03=已占用 prod=310 idle=0 demand=已到期';
  `);

  await run('独立成本对照（重置 ops，推进 09:00 使 08–09 种子桶已实现）：08:00–09:00 1 亿 Token、40 卡时(32/8)、260/310、单位成本 2.60/3.10；零处理量单位成本空', `
    const v = window.__v4; v.switchScenario('ops'); v.resetScenario('ops'); v.advanceClock('09:00'); const s = v.getState();
    const cost = v.selectors.costForWindow(s, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00');
    if (Math.abs(cost.total - 310) > 1e-6 || Math.abs(cost.production - 260) > 1e-6 || Math.abs(cost.idle - 50) > 1e-6) throw new Error('cost=' + cost.production + '/' + cost.idle + '/' + cost.total);
    if (Math.abs(cost.cardHours.total - 40) > 1e-6 || Math.abs(cost.cardHours.production - 32) > 1e-6 || Math.abs(cost.cardHours.idle - 8) > 1e-6) throw new Error('cardHours=' + JSON.stringify(cost.cardHours));
    const uc = v.selectors.unitCostsForWindow(s, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00');
    if (uc.processedTokens !== 100000000 || Math.abs(uc.productionUnitCost - 2.6) > 1e-6 || Math.abs(uc.totalUnitCost - 3.1) > 1e-6) throw new Error('unit=' + uc.processedTokens + '/' + uc.productionUnitCost + '/' + uc.totalUnitCost);
    const zero = v.selectors.unitCostsForWindow(s, '2026-12-29T10:00:00+08:00', '2026-12-29T11:00:00+08:00');
    if (zero.productionUnitCost !== null || zero.totalUnitCost !== null || Math.abs(zero.productionCost - 260) > 1e-6) throw new Error('zero cost unit not null');
    return 'cost 260/50/310 cardHours 32/8/40 unit 2.60/3.10 zero null';
  `);

  await run('live 用量：模拟调用增量写入独立 live 桶，08:00 即时可见/种子 08–09 不提前；09:00 合并 100,001,200；不改种子桶', `
    const v = window.__v4; const A = v.actions;
    v.switchScenario('ops'); v.resetScenario('ops');
    const s0 = v.getState();
    const today0 = v.selectors.overview(s0, 'today');
    if (today0.processed !== 800000000 || today0.requests !== 48000) throw new Error('08:00 今日基线=' + today0.processed + '/' + today0.requests);
    if (v.selectors.usageInWindow(s0, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00').processed !== 0) throw new Error('seed 08-09 counted early');
    const seed0 = s0.usage.find(u => u.id === 'USE-20261229-08-L01');
    if (!seed0 || seed0.live === true) throw new Error('seed bucket missing or marked live');
    const r = A.call('C02', 'PL01');
    if (!r.ok || r.processed !== 1200 || r.missInput !== 400) throw new Error('call failed: ' + r.error);
    const s1 = v.getState();
    const live = s1.usage.find(u => u.live === true && u.bucketStart === '2026-12-29T08:00:00+08:00' && u.customerId === 'C02' && u.lineId === 'L01');
    if (!live || live.input !== 1000 || live.hit !== 600 || live.output !== 200) throw new Error('live bucket wrong: ' + JSON.stringify(live));
    const seed1 = s1.usage.find(u => u.id === 'USE-20261229-08-L01');
    if (!seed1 || seed1.live === true || seed1.input !== 33000000 || seed1.hit !== 19800000 || seed1.output !== 22000000) throw new Error('seed bucket mutated: ' + JSON.stringify({ i: seed1 && seed1.input, h: seed1 && seed1.hit, o: seed1 && seed1.output, live: seed1 && seed1.live }));
    const win08 = v.selectors.usageInWindow(s1, '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00');
    if (win08.processed !== 1200 || win08.requests !== 1) throw new Error('08-09 window=' + win08.processed + '/' + win08.requests);
    const today = v.selectors.overview(s1, 'today');
    if (today.processed !== 800001200 || today.requests !== 48001) throw new Error('today=' + today.processed + '/' + today.requests);
    if (today.currentHour.processedTokens !== 1200) throw new Error('currentHour=' + today.currentHour.processedTokens);
    v.advanceClock('09:00');
    const win9 = v.selectors.usageInWindow(v.getState(), '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00');
    if (win9.processed !== 100001200 || win9.requests !== 6001) throw new Error('09:00 window=' + win9.processed + '/' + win9.requests);
    return 'seed 08-09 untouched(1亿,非live); live 1200 即时(今日 800,001,200/48,001; currentHour 1200); 09:00 窗口 100,001,200/6,001';
  `);

  await run('五组等价需求折算 = 50,000/10,000；命中率 60% → 命中 30,000/未命中 20,000；非法参数拒绝', `
    const v = window.__v4; const A = v.actions;
    const cases = [
      ['token_per_s', { input: 50000, output: 10000 }],
      ['rpm', { rpm: 600, inputPerReq: 5000, outputPerReq: 1000 }],
      ['tpm', { tpm: 3600000, inputRatio: 5, outputRatio: 1 }],
      ['concurrency', { concurrency: 20, avgDurationSec: 2, inputPerReq: 5000, outputPerReq: 1000 }],
      ['daily_tokens', { dailyTokens: 864000000, businessSecondsPerDay: 28800, peakFactor: 2, inputRatio: 5, outputRatio: 1 }],
    ];
    const out = [];
    for (const [type, args] of cases) {
      const vec = A.convertDemandSpec({ type, ...args });
      if (Math.abs(vec.in - 50000) > 1e-6 || Math.abs(vec.out - 10000) > 1e-6) throw new Error(type + ' => ' + JSON.stringify(vec));
      out.push(type + '=' + Math.round(vec.in) + '/' + Math.round(vec.out));
    }
    const s = v.getState();
    const bad = [
      { type: 'tpm', tpm: 1000, inputRatio: -1, outputRatio: 2 },
      { type: 'tpm', tpm: 1000, inputRatio: 0, outputRatio: 0 },
      { type: 'concurrency', concurrency: 10, avgDurationSec: 0, inputPerReq: 100, outputPerReq: 10 },
      { type: 'daily_tokens', dailyTokens: 100000, businessSecondsPerDay: 0, peakFactor: 1, inputRatio: 1, outputRatio: 1 },
      { type: 'daily_tokens', dailyTokens: 100000, businessSecondsPerDay: 28800, peakFactor: 0.5, inputRatio: 1, outputRatio: 1 },
    ];
    for (const raw of bad) {
      const ev = v.selectors.demandEvaluation(s, { customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-29', startTime:'09:00', endTime:'18:00', rawSpec: raw });
      if (ev.errors.length === 0) throw new Error('invalid accepted: ' + JSON.stringify(raw));
    }
    const hitEv = v.selectors.demandEvaluation(s, { customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-29', startTime:'09:00', endTime:'18:00', rawSpec: { type:'rpm', rpm:600, inputPerReq:5000, outputPerReq:1000, hitRate:60 } });
    if (hitEv.validation.hit !== 30000 || hitEv.validation.miss !== 20000) throw new Error('hit/miss=' + hitEv.validation.hit + '/' + hitEv.validation.miss);
    const badHit = v.selectors.demandEvaluation(s, { customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-29', startTime:'09:00', endTime:'18:00', rawSpec: { type:'token_per_s', input:1000, output:100, hitRate:120 } });
    if (badHit.errors.length === 0) throw new Error('hitRate 120 accepted');
    return out.join('; ') + '; hit=30000/miss=20000; bad rejected=' + bad.length;
  `);

  await run('共享需求评估：不扣减、不锁定、不生成保障；确认被拒', `
    const v = window.__v4; const A = v.actions; const s = v.getState();
    const d = A.createDemand({ customerId:'C03', productLineId:'PL01', mode:'shared', date:'2026-12-29', startTime:'09:00', endTime:'18:00', rawSpec:{ type:'token_per_s', input:10000, output:2000 } });
    const ev = A.evaluateDemand(d.id);
    if (ev.status !== '待评估') throw new Error('shared status=' + ev.status);
    const vw = v.selectors.demandView(v.getState(), d.id);
    if (vw.displayStatus.indexOf('共享参考') < 0) throw new Error('display=' + vw.displayStatus);
    let threw = false; try { A.confirmDemand(d.id); } catch (e) { threw = true; }
    if (!threw) throw new Error('shared confirm not rejected');
    const w = v.selectors.ledgerAt(v.getState(), 'PL01', '2026-12-29T09:00:00+08:00');
    if (w.guaranteed.in !== 80000 || w.guaranteed.out !== 16000) throw new Error('shared affected G');
    const det = v.selectors.ledgerDetail(v.getState(), 'PL01', '2026-12-29T09:00:00+08:00', '2026-12-29T10:00:00+08:00');
    const sw = det.windows[0];
    if (!sw || !(sw.sharedRef.in >= 10000)) throw new Error('sharedRef missing: ' + JSON.stringify(sw && sw.sharedRef));
    return 'shared status=待评估 display=' + vw.displayStatus + ' confirm rejected; G unchanged; sharedRef=' + sw.sharedRef.in + '/' + sw.sharedRef.out;
  `);

  await run('04 联合可行点反例：单线可行点 (50k,6k)/(30k,10k)，已锁 (30k,6k)+新(20k,4k) 必须拒绝', `
    const v = window.__v4; const A = v.actions;
    v.switchScenario('ops'); v.resetScenario('ops');
    // 仅保留 L01 绑定（C01 80k/16k ≤ L01 100k/20k，不产生缺口，允许移出 L02）
    A.unbindLine('PL01', 'L02', '单线可行点测试');
    A.setLineFeasiblePoints('L01', [{ in: 50000, out: 6000 }, { in: 30000, out: 10000 }]);
    const d1 = A.createDemand({ customerId:'C01', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'09:00', endTime:'18:00', rawSpec:{ type:'token_per_s', input:30000, output:6000 } });
    const ev1 = A.evaluateDemand(d1.id);
    if (ev1.status !== '可确认') throw new Error('d1 status=' + ev1.status + ' ' + (ev1.evaluation && ev1.evaluation.note));
    A.confirmDemand(d1.id);
    const d2 = A.createDemand({ customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'09:00', endTime:'18:00', rawSpec:{ type:'token_per_s', input:20000, output:4000 } });
    const ev2 = A.evaluateDemand(d2.id);
    if (ev2.status !== '待满足') throw new Error('counterexample should be 待满足, got ' + ev2.status + ' note=' + (ev2.evaluation && ev2.evaluation.note));
    if (!(ev2.evaluation.note || '').includes('联合可行点')) throw new Error('reason should mention 联合可行点: ' + ev2.evaluation.note);
    let blocked = ''; try { A.confirmDemand(d2.id); } catch (e) { blocked = e.message; }
    if (!blocked) throw new Error('direct confirm should be rejected');
    if (!blocked.includes('待满足') && !blocked.includes('联合可行点')) throw new Error('unexpected confirm error: ' + blocked);
    return 'locked(30k,6k)+new(20k,4k) => ' + ev2.status + ' note=' + (ev2.evaluation.note || '').slice(0, 120) + '；confirm 拒绝: ' + blocked.slice(0, 40);
  `);

  await run('04 联合可行点：同线已锁 (30k,6k) + 新 (0,4000) 可落在第二可行点', `
    const v = window.__v4; const A = v.actions;
    v.switchScenario('ops'); v.resetScenario('ops');
    A.unbindLine('PL01', 'L02', '单线可行点测试');
    A.setLineFeasiblePoints('L01', [{ in: 50000, out: 6000 }, { in: 30000, out: 10000 }]);
    const d1 = A.createDemand({ customerId:'C01', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'09:00', endTime:'18:00', rawSpec:{ type:'token_per_s', input:30000, output:6000 } });
    A.evaluateDemand(d1.id); A.confirmDemand(d1.id);
    const d3 = A.createDemand({ customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'09:00', endTime:'18:00', rawSpec:{ type:'token_per_s', input:0, output:4000 } });
    const ev3 = A.evaluateDemand(d3.id);
    if (ev3.status !== '可确认') throw new Error('(0,4k) status=' + ev3.status + ' note=' + (ev3.evaluation && ev3.evaluation.note));
    const res3 = A.confirmDemand(d3.id);
    if (res3.guaranteed.in !== 0 || res3.guaranteed.out !== 4000) throw new Error('res3=' + JSON.stringify(res3.guaranteed));
    return 'locked(30k,6k)+new(0,4k) fits point2: 可确认 confirmed';
  `);

  await run('04 共享预算缺失阻止新增保障；预算内允许通过', `
    const v = window.__v4; const A = v.actions;
    A.setLineFeasiblePoints('L01', null); A.setLineFeasiblePoints('L02', null);
    A.setSharedBudget('PL01', { pending: true });
    const d = A.createDemand({ customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'19:00', endTime:'20:00', rawSpec:{ type:'token_per_s', input:1000, output:200 } });
    const ev = A.evaluateDemand(d.id);
    if (ev.status !== '待满足') throw new Error('pending budget should block, got ' + ev.status);
    if (!(ev.evaluation.note || '').includes('共享传输预算')) throw new Error('reason=' + ev.evaluation.note);
    A.setSharedBudget('PL01', { in: 100, out: 100 });
    const ev2 = A.evaluateDemand(d.id);
    if (ev2.status !== '待满足') throw new Error('over budget should block');
    A.setSharedBudget('PL01', { in: 5000, out: 1000 });
    const ev3 = A.evaluateDemand(d.id);
    if (ev3.status !== '可确认') throw new Error('within budget should pass, got ' + ev3.status + ' ' + (ev3.evaluation && ev3.evaluation.note));
    A.setSharedBudget('PL01', null);
    return 'pending blocked; over budget blocked; within budget 可确认';
  `);

  await run('04 物理分配去重（重复端点 supplyKey 不新增产能）', `
    const v = window.__v4; const A = v.actions;
    const d1 = A.createDemand({ customerId:'C01', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'21:00', endTime:'22:00', rawSpec:{ type:'token_per_s', input:1000, output:200 }, supplyKey:'ENDPOINT-X' });
    A.evaluateDemand(d1.id); A.confirmDemand(d1.id);
    const d2 = A.createDemand({ customerId:'C02', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'21:00', endTime:'22:00', rawSpec:{ type:'token_per_s', input:1000, output:200 }, supplyKey:'ENDPOINT-X' });
    A.evaluateDemand(d2.id);
    let blocked = false; let msg = '';
    try { A.confirmDemand(d2.id); } catch (e) { blocked = true; msg = e.message; }
    if (!blocked) throw new Error('duplicate supplyKey confirm not blocked');
    if (!msg.includes('重复端点')) throw new Error('wrong msg=' + msg);
    const rows = v.getState().reservations.filter(r => r.demandId === d2.id);
    if (rows.length !== 0) throw new Error('partial reservation created');
    return 'duplicate endpoint blocked: ' + msg.slice(0, 80);
  `);

  await run('变更需求：失败保留旧保障；成功替换保障并记录变更历史', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    // 不扩产，D-C02 待满足；先确认一个可满足需求（C01 夜间窗口）再尝试超额变更
    const d = A.createDemand({ customerId:'C01', productLineId:'PL01', mode:'guaranteed', date:'2026-12-30', startTime:'09:00', endTime:'10:00', rawSpec:{ type:'token_per_s', input:10000, output:2000 } });
    A.evaluateDemand(d.id); const res = A.confirmDemand(d.id);
    const oldG = v.getState().reservations.find(r => r.id === res.id).guaranteed;
    let blocked = false; let msg = '';
    try { A.changeDemand(d.id, { rawSpec:{ type:'token_per_s', input:500000, output:100000 }, reason:'超额变更' }); } catch (e) { blocked = true; msg = e.message; }
    if (!blocked || !msg.includes('保留旧保障')) throw new Error('change should fail with 保留旧保障: ' + msg);
    const still = v.getState().reservations.find(r => r.id === res.id);
    if (!still || still.guaranteed.in !== oldG.in || still.status === '已释放') throw new Error('old guarantee not preserved');
    const ok = A.changeDemand(d.id, { rawSpec:{ type:'token_per_s', input:20000, output:4000 }, reason:'正常变更' });
    if (ok.status !== '已确认') throw new Error('change ok status=' + ok.status);
    const resAfter = v.getState().reservations.find(r => r.id === res.id);
    if (resAfter.guaranteed.in !== 20000 || resAfter.guaranteed.out !== 4000) throw new Error('replacement wrong: ' + JSON.stringify(resAfter.guaranteed));
    const dv = v.selectors.demandView(v.getState(), d.id);
    if (dv.changeHistory.length === 0) throw new Error('change history missing');
    return 'failed change kept old 10k/2k; successful replacement 20k/4k; history=' + dv.changeHistory.length;
  `);

  await run('取消/到期仅释放未来时段不追溯历史：进行中保障截断至当前时刻', `
    const v = window.__v4; const A = v.actions;
    v.switchScenario('ops'); v.resetScenario('ops');
    A.advanceClock('09:00');
    // C01 全天保障 00:00-24:00 进行中；取消 D-C01
    A.cancelDemand('D-C01', '演示取消进行中保障');
    const s = v.getState();
    const r = s.reservations.find(x => x.id === 'RES-01');
    if (r.endIso !== '2026-12-29T09:00:00+08:00') throw new Error('endIso not truncated: ' + r.endIso);
    const w08 = v.selectors.ledgerAt(s, 'PL01', '2026-12-29T08:00:00+08:00');
    if (w08.guaranteed.in !== 80000) throw new Error('history guarantee lost at 08:00');
    const w10 = v.selectors.ledgerAt(s, 'PL01', '2026-12-29T10:00:00+08:00');
    if (w10.guaranteed.in !== 0) throw new Error('future guarantee not released: ' + JSON.stringify(w10.guaranteed));
    const dv = v.selectors.demandView(s, 'D-C01');
    if (dv.statusKey !== '已取消') throw new Error('demand status=' + dv.statusKey);
    return 'RES-01 truncated at 09:00; 08:00 G=80k retained; 10:00 G=0; demand 已取消';
  `);

  await run('P14 保障释放（原因必填、仅未来时段，进行中截断至当前时刻保留历史）', `
    const v = window.__v4; const A = v.actions;
    v.switchScenario('ops'); v.resetScenario('ops');
    let threw = false; try { A.releaseReservation('RES-01', { reason: '  ' }); } catch { threw = true; }
    if (!threw) throw new Error('empty reason not blocked');
    const r = A.releaseReservation('RES-01', { reason: '客户调整' });
    const s = v.getState();
    const rv = v.selectors.reservationViews(s).find(x => x.id === 'RES-01');
    if (!rv || rv.derivedStatus !== '已释放') throw new Error('derived status=' + (rv && rv.derivedStatus));
    if (rv.endIso !== '2026-12-29T08:00:00+08:00') throw new Error('endIso=' + rv.endIso);
    const w07 = v.selectors.ledgerAt(s, 'PL01', '2026-12-29T07:00:00+08:00');
    const w08 = v.selectors.ledgerAt(s, 'PL01', '2026-12-29T08:00:00+08:00');
    if (w07.guaranteed.in !== 80000) throw new Error('history before release lost: ' + JSON.stringify(w07.guaranteed));
    if (w08.guaranteed.in !== 0) throw new Error('future not released: ' + JSON.stringify(w08.guaranteed));
    void r;
    return 'release reason required; RES-01 truncated at 08:00 (已释放); 07:00 G=80k retained; 08:00 G=0';
  `);

  await run('P11 暂停/恢复/缩容/停产释放/归档 + 保障阻止与成本联动', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    // 有 C01 全天保障 80k/16k：暂停 L02 → E=100k/20k ≥ 80k/16k 不新增缺口 → 允许；
    // 暂停 L01（剩余 L02 80k/16k 恰好满足 C01 也不缺口）→ 允许；两者都暂停 → 缺口 → 阻止
    const p1 = S.actionPreview(v.getState(), 'L02', 'pause', {});
    if (!p1.ok) throw new Error('pause L02 should be ok: ' + p1.guaranteeImpact.note);
    A.pauseLine('L02', '维护窗口');
    let s = v.getState();
    let l2 = s.productionLines.find(l => l.id === 'L02');
    if (l2.status !== '已暂停') throw new Error('L02 not paused');
    const rate = S.costRateAt(s, s.clock);
    if (Math.abs(rate.production - 260) > 1e-6 || Math.abs(rate.idle - 50) > 1e-6) throw new Error('paused occupied nodes still production=260 idle=50 (AS03 idle), got ' + rate.production + '/' + rate.idle);
    const w = S.ledgerAt(s, 'PL01', s.clock);
    if (w.effective.in !== 100000) throw new Error('paused E=' + JSON.stringify(w.effective));
    // 暂停 L01 会导致 C01 缺口（L02 暂停中）→ 阻止
    const p2 = S.actionPreview(v.getState(), 'L01', 'pause', {});
    if (p2.ok || !p2.guaranteeImpact.blocked) throw new Error('pause L01 should be blocked by guarantee gap');
    let blocked = false; try { A.pauseLine('L01'); } catch { blocked = true; }
    if (!blocked) throw new Error('pause L01 not blocked in action');
    // 恢复 L02 复核（节点租期/配方/基线）通过 → 预热中 E 仍 0 → 联验通过 → 恢复
    A.resumeLine('L02', '恢复');
    s = v.getState(); l2 = s.productionLines.find(l => l.id === 'L02');
    if (l2.status !== '预热中') throw new Error('resume status=' + l2.status);
    if (S.ledgerAt(s, 'PL01', s.clock).effective.in !== 100000) throw new Error('resume warmup E should keep 0 for L02');
    A.validateLine('L02');
    s = v.getState();
    if (S.ledgerAt(s, 'PL01', s.clock).effective.in !== 180000) throw new Error('resumed E=' + JSON.stringify(S.ledgerAt(s, 'PL01', s.clock).effective));
    // 缩容 L02 到 1：E=140k/28k < G80k/16k? 140k>=80k & 28k>=16k 不缺口 → 允许
    const sp = S.actionPreview(s, 'L02', 'shrink', { units: 1 });
    if (!sp.ok) throw new Error('shrink preview blocked: ' + sp.notes.join(';'));
    A.shrinkLine('L02', { units: 1, reason: '测试缩容' });
    s = v.getState(); l2 = s.productionLines.find(l => l.id === 'L02');
    if (l2.scale !== 1 || l2.nodeIds.length !== 1) throw new Error('shrink scale/node=' + l2.scale + '/' + l2.nodeIds.length);
    const rate2 = S.costRateAt(s, s.clock);
    if (Math.abs(rate2.production - 210) > 1e-6 || Math.abs(rate2.idle - 100) > 1e-6 || Math.abs(rate2.total - 310) > 1e-6) throw new Error('after shrink prod/idle/total=' + rate2.production + '/' + rate2.idle + '/' + rate2.total);
    // 停产释放 L02：剩余 L01 100k/20k >= C01 80k/16k 不缺口 → 允许；节点释放改闲置
    const rp = S.actionPreview(s, 'L02', 'release', {});
    if (!rp.ok) throw new Error('release blocked: ' + rp.guaranteeImpact.note);
    A.releaseLine('L02', '下线测试');
    s = v.getState(); l2 = s.productionLines.find(l => l.id === 'L02');
    if (l2.status !== '已停产' || l2.nodeIds.length !== 0) throw new Error('release state=' + l2.status);
    const rate3 = S.costRateAt(s, s.clock);
    if (Math.abs(rate3.production - 160) > 1e-6 || Math.abs(rate3.idle - 150) > 1e-6) throw new Error('after release prod/idle=' + rate3.production + '/' + rate3.idle);
    A.archiveLine('L02', '归档测试');
    s = v.getState(); l2 = s.productionLines.find(l => l.id === 'L02');
    if (l2.status !== '已归档') throw new Error('archive failed');
    let redeployBlocked = false; try { A.redeployLine('L02'); } catch { redeployBlocked = true; }
    if (!redeployBlocked) throw new Error('archived redeploy not blocked');
    return 'pause keeps cost/nodes(260/50); blocked pause by guarantee; resume→warmup(E=0)→validate; shrink 210/100; release 160/150; archive read-only';
  `);

  await run('P11 预热/联验失败只回收本次增量并保留诊断（原实例继续运行）', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    A.expandLine('L02', { nodeId: 'AS03' });
    let s = v.getState();
    if (s.nodes.find(n => n.id === 'AS03').usage !== '已占用') throw new Error('AS03 not occupied');
    A.rejectLinePending('L02', 'D 侧传输瓶颈，联验不通过');
    s = v.getState();
    const l2 = s.productionLines.find(l => l.id === 'L02');
    const as03 = s.nodes.find(n => n.id === 'AS03');
    if (as03.usage !== '空闲' || as03.lineId) throw new Error('AS03 not freed: ' + as03.usage);
    if (l2.scale !== 2 || l2.pendingScale !== 0 || l2.nodeIds.length !== 2) throw new Error('L02 scale/pending=' + l2.scale + '/' + l2.pendingScale);
    if (l2.status !== '生产中' || l2.health !== '健康') throw new Error('L02 status=' + l2.status);
    const lv = S.lineView(s, 'L02');
    if (!lv.diagnostics.some(d => d.status === '失败' && d.message.includes('D 侧传输瓶颈'))) throw new Error('diagnostics missing');
    const rate = S.costRateAt(s, s.clock);
    if (Math.abs(rate.production - 260) > 1e-6 || Math.abs(rate.idle - 50) > 1e-6) throw new Error('cost after rollback=' + rate.production + '/' + rate.idle);
    if (S.ledgerAt(s, 'PL01', s.clock).effective.in !== 180000) throw new Error('effective changed after rollback');
    return 'AS03 freed→idle; L02 back to 2 nodes 生产中; diagnostic kept; cost 260/50; E=180k';
  `);

  await run('P10 准入逐条原因 + 同一产线不可同时关联两条产品线；产品线降级/不可用', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    // 建 FP8 高上下文产品线 PL02（与 L01/L02 权重 BF16 不符）
    const pl2 = A.createProductLine({ name:'FP8 试验产品线', modelVersionId:'MV01', precision:'FP8', maxContext:999999, maxOutput:10000, capabilities:['对话'], qualityThreshold:'效果评测通过' });
    const cand = S.productLineCandidates(v.getState(), pl2.id);
    const l01 = cand.find(c => c.line.id === 'L01');
    if (!l01) throw new Error('L01 not candidate');
    if (l01.admission.ok) throw new Error('incompatible PL admission should fail');
    const fails = l01.admission.failures.join(' ');
    for (const key of ['权重精度', '上下文']) if (!fails.includes(key)) throw new Error('missing failure ' + key + ': ' + fails);
    let bindErr = ''; try { A.bindLineToProductLine(pl2.id, 'L01'); } catch (e) { bindErr = e.message; }
    if (!bindErr.includes('准入不符')) throw new Error('bind not rejected: ' + bindErr);
    // 正确产品线 PL03 匹配 BF16/上下文 32768：先接入 L01
    const pl3 = A.createProductLine({ name:'BF16 第二产品线', modelVersionId:'MV01', precision:'BF16', maxContext:32768, maxOutput:8192, capabilities:['对话','长推理'.replace('长','')], qualityThreshold:'效果评测通过' });
    // 能力集：MV01 能力可能含 对话/推理/长上下文/流式输出；用 MV01 自带能力
    const mv = v.getState().modelVersions.find(x => x.id === 'MV01');
    const pl4 = A.createProductLine({ name:'BF16 第二产品线', modelVersionId:'MV01', precision:'BF16', maxContext:32768, maxOutput:8192, capabilities: mv.capabilities, qualityThreshold:'效果评测通过' });
    void pl3;
    let dupErr = ''; try { A.bindLineToProductLine(pl4.id, 'L01'); } catch (e) { dupErr = e.message; }
    if (!dupErr.includes('已被产品线')) throw new Error('duplicate binding not rejected: ' + dupErr);
    // 故障 → PL01 降级；再注入 L01 → 全部失效 → 不可用 + 告警（两条产线均故障）
    v.injectFault('L02');
    let pv = S.productLineView(v.getState(), 'PL01');
    if (pv.deliveryLabel !== '降级') throw new Error('expected 降级 got ' + pv.deliveryLabel);
    v.injectFault('L01');
    pv = S.productLineView(v.getState(), 'PL01');
    if (pv.deliveryLabel !== '不可用') throw new Error('expected 不可用 got ' + pv.deliveryLabel);
    const gw = S.gatewayOverview(v.getState());
    if (gw.entryStatus !== '不可用') throw new Error('gateway should be 不可用 got ' + gw.entryStatus);
    const res = A.call('C01', 'PL01');
    if (res.ok || !res.unavailable || res.reasonCode !== 'NO_TARGET' || !res.alertId) throw new Error('no-target call wrong: ' + JSON.stringify({ ok: res.ok, code: res.reasonCode, alert: res.alertId }));
    if (!v.getState().alerts.some(a => a.ruleId === 'R-GW-NO-TARGET' && a.productLineId === 'PL01')) throw new Error('gateway no-target alert missing');
    const w = S.ledgerAt(v.getState(), 'PL01', v.getState().clock);
    if (w.gap.in !== 80000) throw new Error('all-fault gap=' + JSON.stringify(w.gap));
    return 'admission fails=' + l01.admission.failures.length + '; duplicate binding rejected; 降级→不可用→no-target traceable+alert; gap=80k/16k';
  `);

  await run('P10 移出产线保障阻止：有 C02 保障时移出 L02 会缺口 → 阻止；释放后允许', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    A.expandLine('L02', { nodeId: 'AS03' }); A.validateLine('L02');
    A.evaluateDemand('D-C02'); A.confirmDemand('D-C02');
    const prev = S.actionPreview(v.getState(), 'L02', 'pause', {});
    // 直接测动作阻止：解绑 L02 在 08:00 时 C02 未来保障 09:00 存在 → 剩余 100k/20k < 120k/24k 缺口
    const impact = (() => { try { A.unbindLine('PL01', 'L02', '测试移出'); return 'unexpected success'; } catch (e) { return e.message; } })();
    if (!impact.includes('阻止')) throw new Error('unbind not blocked: ' + impact);
    // 先取消 C02，再移出 → 允许（C01 80k/16k ≤ L01 100k/20k）
    A.cancelDemand('D-C02', '测试清理');
    const b = A.unbindLine('PL01', 'L02', '释放保障后移出');
    if (b.status !== 'ended') throw new Error('unbind after release failed');
    const s = v.getState();
    if (s.productionLines.find(l => l.id === 'L02').productLineId !== null) throw new Error('line productLineId not cleared');
    if (S.productLineView(s, 'PL01').boundLineCount !== 1) throw new Error('bound count != 1');
    void prev;
    return 'unbind blocked with gap (C02); after cancel allowed; history binding ended';
  `);

  await run('P12 客户：来源+外部ID去重、停用前处理保障、停用后调用拒绝可追踪', `
    const v = window.__v4; const A = v.actions;
    v.switchScenario('ops'); v.resetScenario('ops');
    let dup = ''; try { A.createCustomer({ name:'重复客户', source:'人工登记', externalId:'mvs-c-1002' }); } catch (e) { dup = e.message; }
    if (!dup.includes('外部 ID 重复')) throw new Error('dedupe not working: ' + dup);
    let dis = ''; try { A.disableCustomer('C01', '测试停用'); } catch (e) { dis = e.message; }
    if (!dis.includes('保障')) throw new Error('disable not blocked by guarantee: ' + dis);
    // C03 无保障 → 可停用，然后调用被拒绝可追踪
    const c3 = A.disableCustomer('C03', '测试停用');
    if (c3.status !== '停用') throw new Error('C03 not disabled');
    const res = A.call('C03', 'PL01');
    if (res.ok || res.reasonCode !== 'CUSTOMER_DISABLED' || !res.traceId) throw new Error('disabled call wrong: ' + JSON.stringify({ ok: res.ok, code: res.reasonCode }));
    const d = v.selectors.requestDetail(v.getState(), res.traceId);
    if (!d || d.resultLabel !== '拒绝') throw new Error('rejected trace detail missing');
    return 'dedupe blocked; C01 disable blocked; C03 disabled → call rejected traceable ' + res.traceId;
  `);

  await run('P15 模拟调用拒绝可追踪：身份缺失、越权、无目标不可用+告警；正常首笔 1200/400', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    const r0 = A.call('C02', 'PL01', { input: 1000, hit: 600, output: 200 });
    if (!r0.ok || r0.processed !== 1200 || r0.missInput !== 400) throw new Error('first call wrong: ' + JSON.stringify({ p: r0.processed, m: r0.missInput }));
    // 重复 clientRequestId 幂等
    const r0b = A.call('C02', 'PL01', { clientRequestId: r0.requestId });
    if (!r0b.idempotent || r0b.request.id !== r0.request.id) throw new Error('idempotent call failed');
    const reqsBefore = v.getState().requests.length;
    const r0c = A.call('C02', 'PL01', { clientRequestId: r0.requestId });
    if (v.getState().requests.length !== reqsBefore) throw new Error('idempotent duplicated request');
    const rm = A.call('', 'PL01', {});
    if (rm.ok || rm.reasonCode !== 'MISSING_IDENTITY' || !rm.traceId) throw new Error('missing identity wrong: ' + rm.reasonCode);
    const ru = A.call('C01', 'PL01', { simulateUnauthorized: true });
    if (ru.ok || ru.reasonCode !== 'UNAUTHORIZED' || !ru.traceId) throw new Error('unauthorized wrong: ' + ru.reasonCode);
    // 新客户仅授权某产品线：先建第二产品线？简单用 C01 更新授权为 []，则正常调用越权拒绝
    A.updateCustomer('C01', { authorizedProductLines: [] });
    const ru2 = A.call('C01', 'PL01');
    if (ru2.ok || ru2.reasonCode !== 'UNAUTHORIZED') throw new Error('auth list not enforced: ' + ru2.reasonCode);
    A.updateCustomer('C01', { authorizedProductLines: ['*'] });
    // 越权拒绝记录 detail
    const d = v.selectors.requestDetail(v.getState(), ru2.traceId);
    if (!d || d.basis.reasonCode !== 'UNAUTHORIZED' || d.confirmedDelivery.processed !== 0) throw new Error('unauthorized detail wrong');
    // 重看详情不增加处理量
    const before = v.selectors.requestStatsInWindow(v.getState(), '2026-12-29T00:00:00+08:00', '2026-12-29T08:00:00+08:00').processed;
    v.selectors.requestDetail(v.getState(), r0.traceId);
    v.selectors.requestDetail(v.getState(), r0.traceId);
    const after = v.selectors.requestStatsInWindow(v.getState(), '2026-12-29T00:00:00+08:00', '2026-12-29T08:00:00+08:00').processed;
    if (after !== before) throw new Error('re-view increased processed');
    return 'first=1200/400; idempotent OK; missing identity / unauthorized rejected traceable; re-view no increment';
  `);

  await run('P16 策略：加权预览比例/发布新版本/历史保留；指定失效明确失败不换线；恢复历史需重验', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    // 加权 3:1
    const pv = S.policyPreview(v.getState(), { productLineId:'PL01', strategy:'weighted', targets:[{lineId:'L01',weight:3},{lineId:'L02',weight:1}] });
    if (!pv.ok) throw new Error('weighted preview invalid: ' + pv.errors.join(';'));
    const ratio = pv.expectedRatios.find(r => r.lineId === 'L01').ratio;
    if (Math.abs(ratio - 0.75) > 1e-6) throw new Error('ratio L01=' + ratio);
    const p2 = A.publishPolicy({ productLineId:'PL01', strategy:'weighted', targets:[{lineId:'L01',weight:3},{lineId:'L02',weight:1}] });
    if (p2.version !== 2 || p2.status !== '生效') throw new Error('p2=' + p2.version + '/' + p2.status);
    if (S.activePolicyOf(v.getState(), 'PL01').id !== p2.id) throw new Error('active not v2');
    const hist = S.policyHistory(v.getState(), 'PL01');
    if (hist.find(h => h.policy.version === 1)?.policy.status !== '历史') throw new Error('v1 not kept as history');
    // 加权调用按 3:1 分配：连续 4 次，L01 3 次 L02 1 次（游标）
    const counts = { L01:0, L02:0 };
    for (let i=0;i<4;i++){ const r = A.call('C01','PL01'); if (!r.ok) throw new Error('weighted call failed: ' + r.error); counts[r.lineId]++; }
    if (counts.L01 !== 3 || counts.L02 !== 1) throw new Error('weighted rotation=' + JSON.stringify(counts));
    // 指定 L02
    const p3 = A.publishPolicy({ productLineId:'PL01', strategy:'pinned', targets:[{lineId:'L02'}] });
    if (p3.version !== 3) throw new Error('pinned version=' + p3.version);
    // 注入 L02 故障 → 指定调用明确失败，不换线 L01
    v.injectFault('L02');
    const rpin = A.call('C01', 'PL01');
    if (rpin.ok || rpin.reasonCode !== 'PINNED_FAILED' || rpin.request.status !== '失败') throw new Error('pinned failure wrong: ' + JSON.stringify({ ok: rpin.ok, code: rpin.reasonCode, st: rpin.request.status }));
    if (rpin.lineId === 'L01') throw new Error('silent failover to L01!');
    if (!(rpin.error || '').includes('不静默换线')) throw new Error('pinned error text=' + rpin.error);
    // 故障期间发布 pinned(L02) 校验失败
    let pubBlocked = false; try { A.publishPolicy({ productLineId:'PL01', strategy:'pinned', targets:[{lineId:'L02'}] }); } catch (e) { pubBlocked = true; }
    if (!pubBlocked) throw new Error('pinned publish not blocked while target unavailable');
    v.recoverFault('L02');
    // 恢复历史 v1（轮询 L01,L02）重验通过 → 新版本 v4，restoredFrom=1
    const r1 = A.restorePolicyVersion(hist.find(h => h.policy.version === 1).policy.id);
    if (r1.version !== 4 || r1.strategy !== 'round_robin') throw new Error('restore wrong: ' + r1.version + '/' + r1.strategy);
    if (S.activePolicyOf(v.getState(), 'PL01').id !== r1.id) throw new Error('restored not active');
    const hist2 = S.policyHistory(v.getState(), 'PL01');
    if (hist2.find(h => h.policy.id === r1.id).restoredFrom !== 1) throw new Error('restoredFrom missing');
    // 非法配置：跨产品线/权重全0/无可用
    const pvBad = S.policyPreview(v.getState(), { productLineId:'PL01', strategy:'weighted', targets:[{lineId:'L01',weight:0},{lineId:'L02',weight:0}] });
    if (pvBad.ok) throw new Error('zero weights accepted');
    const pvCross = S.policyPreview(v.getState(), { productLineId:'PL01', strategy:'round_robin', targets:[{lineId:'L99'}] });
    if (pvCross.ok) throw new Error('unknown line accepted');
    return 'weighted v2 ratios 75/25, calls 3:1; pinned v3 fault → 失败不换线; restore v1 → v4 (restoredFrom=1); invalid rejected';
  `);

  await run('P17 请求记录：重试样本尝试分列、重复片段不重复计量、客户视图仅确认交付', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('ops'); v.resetScenario('ops');
    // 种子重试请求（两次尝试）
    const retry = v.getState().requests.find(r => r.requestId === 'REQ-20261228-013');
    const d = S.requestDetail(v.getState(), retry.traceId);
    if (!d || d.attempts.length !== 2) throw new Error('retry attempts=' + (d && d.attempts.length));
    if (d.attempts[0].attempt.status !== '超时' || d.attempts[1].attempt.status !== '成功') throw new Error('attempt statuses wrong');
    if (d.productionUsage.processed !== 2500) throw new Error('production processed=' + d.productionUsage.processed);
    if (d.confirmedDelivery.processed !== 1480) throw new Error('confirmed delivery should be 1100+380=1480, got ' + d.confirmedDelivery.processed);
    if (!d.requestUsageMatchesAttempts) throw new Error('usage mismatch');
    // 新调用 + 片段重报去重
    const r = A.call('C01', 'PL01', { input: 1000, hit: 600, output: 200 });
    const before = v.selectors.usageInWindow(v.getState(), '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00', true).processed;
    const rep1 = A.reportUsageSegment(r.requestId, { segmentId: 'SEG-X', input: 100, hit: 50, output: 10 });
    const rep2 = A.reportUsageSegment(r.requestId, { segmentId: 'SEG-X', input: 100, hit: 50, output: 10 });
    if (!rep1.unchanged === false && rep1.duplicate) throw new Error('first segment marked duplicate');
    if (!rep2.duplicate || !rep2.unchanged) throw new Error('duplicate segment not deduped');
    const after = v.selectors.usageInWindow(v.getState(), '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00', true).processed;
    if (after - before !== 110) throw new Error('segment delta=' + (after - before));
    // 用量缺失 + 中断
    const rm = A.call('C01', 'PL01', { simulateUsageMissing: true });
    if (!rm.ok || rm.request.note.indexOf('用量缺失') < 0) throw new Error('usage missing record wrong');
    const dm = S.requestDetail(v.getState(), rm.traceId);
    if (dm.productionUsage.unknown !== true || dm.productionUsage.processed !== null) throw new Error('unknown usage not marked');
    const ri = A.call('C01', 'PL01', { simulateInterrupt: true, output: 120 });
    if (!ri.ok || ri.request.status !== '中断') throw new Error('interrupt record wrong');
    const di = S.requestDetail(v.getState(), ri.traceId);
    if (di.productionUsage.knownBeforeInterrupt !== 120) throw new Error('known before interrupt=' + di.productionUsage.knownBeforeInterrupt);
    return 'retry 2 attempts; prod 2500 vs confirmed 1480; segment dedupe delta=110; usageMissing unknown; interrupt known=120';
  `);

  await run('fresh 主线：建厂/模型/建线 L01/产品线 PL01/策略轮询/启用/客户/调用/追踪/重看不增', `
    const v = window.__v4; const A = v.actions; const S = v.selectors;
    v.switchScenario('fresh'); v.resetScenario('fresh');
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
    const mv = v.getState().modelVersions.find(x => x.modelId === m.id);
    const w = v.getState().weights.find(x => x.modelVersionId === mv.id);
    A.validateWeight(w.id);
    const rec = A.addRecipe({ code:'R01', name:'H800 混合配方', modelVersionId: mv.id, weightId: w.id, imageId: img.id, nodeModel:'H800', maxContext:32768 });
    A.validateRecipe(rec.id); A.submitRecipe(rec.id);
    A.addQaRecord({ recipeVersionId: rec.id, throughput:{ in:50000, out:10000 }, hitRate:60, conclusion:'通过', quality:'效果评测通过（一致性 99%）', stability:'24 小时稳定性通过' });
    A.publishStandardBaseline({ recipeVersionId: rec.id, name:'QA-01 标准基线', throughput:{ in:50000, out:10000 }, hitRate:60 });
    // 建线预览 → 部署并自动验收
    const prev = S.linePreview(v.getState(), { clusterId: k.id, recipeVersionId: rec.id, groupIds: [g.id], target: 1 });
    if (!prev.ok || prev.selectedNodes.length !== 1) throw new Error('line preview failed: ' + JSON.stringify(prev.errors.concat(prev.insufficientReasons)));
    if (prev.unitCapacity.in !== 50000 || prev.unitCapacity.out !== 10000) throw new Error('unit capacity=' + JSON.stringify(prev.unitCapacity));
    const line = A.createProductionLine({ clusterId:k.id, recipeVersionId: rec.id, groupIds:[g.id], target:1, autoAccept:true });
    let s = v.getState();
    if (line.id !== 'L01' || line.status !== '生产中') throw new Error('line=' + line.id + '/' + line.status);
    const nodeState = s.nodes.map(n => n.id + ':' + n.usage).join(',');
    if (s.nodes.filter(n => n.usage === '已占用').length !== 1) throw new Error('nodes=' + nodeState);
    if (S.lineView(s, 'L01').effective.in !== 50000) throw new Error('L01 effective=' + JSON.stringify(S.lineView(s, 'L01').effective));
    // P10 建 PL01 + 关联 + P16 轮询 + 启用
    const pl = A.createProductLine({ name:'通用文本生成产品线', modelVersionId: mv.id, precision:'BF16', maxContext:32768, maxOutput:8192, capabilities: mv.capabilities, qualityThreshold:'效果评测通过' });
    if (pl.status !== '待投产') throw new Error('PL initial status=' + pl.status);
    // 未发布策略启用应失败
    let enableBlocked = false; try { A.enableProductLine(pl.id); } catch { enableBlocked = true; }
    if (!enableBlocked) throw new Error('enable without policy should fail');
    const bind = A.bindLineToProductLine(pl.id, line.id, { reason:'fresh 准入' });
    if (bind.status !== 'active') throw new Error('bind failed');
    const pol = A.publishPolicy({ productLineId: pl.id, strategy:'round_robin', targets:[{ lineId: line.id }] });
    if (pol.version !== 1) throw new Error('policy version=' + pol.version);
    const enabled = A.enableProductLine(pl.id);
    if (enabled.status !== '已启用') throw new Error('enable failed');
    s = v.getState();
    if (S.ledgerAt(s, pl.id, s.clock).effective.in !== 50000 || S.ledgerAt(s, pl.id, s.clock).effective.out !== 10000) throw new Error('PL01 E=' + JSON.stringify(S.ledgerAt(s, pl.id, s.clock).effective));
    // 客户 C01 + 调用 + 追踪
    const cust = A.createCustomer({ code:'C01', name:'星河云科技', type:'外部客户', source:'人工登记', externalId:'mvs-c-2001' });
    const call = A.call(cust.id, pl.id);
    if (!call.ok || call.processed !== 1200 || call.missInput !== 400) throw new Error('fresh call wrong: ' + JSON.stringify({ ok: call.ok, p: call.processed, m: call.missInput, e: call.error }));
    const d = S.requestDetail(v.getState(), call.traceId);
    if (!d || d.lineCode !== 'L01' || d.deploymentLinks[0].version !== 'v1' || d.basis.strategy !== 'round_robin') throw new Error('trace detail wrong');
    const before = S.usageInWindow(v.getState(), '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00', true).processed;
    S.requestDetail(v.getState(), call.traceId);
    const after = S.usageInWindow(v.getState(), '2026-12-29T08:00:00+08:00', '2026-12-29T09:00:00+08:00', true).processed;
    if (after !== before || call.request.input !== 1000 || call.request.hit !== 600 || call.request.output !== 200) throw new Error('fresh metering mismatch');
    return 'L01 生产中 1 台占用 1 台空闲; PL01 bind+policy v1+enabled; E=50k/10k; C01 call trace=' + call.traceId + ' 1200/400; deploy v1; re-view no increment';
  `);

  await run('权限：查看者不能写（生产/调度 actions 抛权限错误）', `
    const v = window.__v4; v.switchScenario('ops'); v.resetScenario('ops'); v.setRole('viewer');
    const probes = [
      ['createProductLine', () => v.actions.createProductLine({ name:'x', modelVersionId:'MV01' })],
      ['expandLine', () => v.actions.expandLine('L02')],
      ['confirmDemand', () => v.actions.confirmDemand('D-C02')],
      ['call', () => v.actions.call('C01','PL01')],
      ['publishPolicy', () => v.actions.publishPolicy({ productLineId:'PL01', strategy:'round_robin', targets:[{lineId:'L01'}] })],
      ['createCustomer', () => v.actions.createCustomer({ name:'x' })],
    ];
    for (const [name, fn] of probes) {
      let blocked = false; try { fn(); } catch (e) { blocked = String(e.message || e).includes('无权限'); }
      if (!blocked) throw new Error(name + ' not blocked for viewer');
    }
    v.setRole('admin');
    return 'viewer blocked on 6 write actions';
  `);

  const failed = results.filter((r) => !r.pass);
  console.log(`\nSUMMARY ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
} finally {
  if (browser?.proc) browser.proc.kill('SIGKILL');
}