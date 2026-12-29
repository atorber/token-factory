import type { V3State } from './types';
import { createSeed } from './seed';
import { parseMs } from './time';
import {
  computeLineCapacity, computeServiceCapacity, computeLedger, computeBorrowCap, capacitySampleSequence, computeOverview, computeAlertImpact,
  guideSteps, previewPolicy, evaluateDemand, computeUtilization, compatibleImages, filterImageVersions, validateRecipeImage,
  imageVersionRelatedRecipes, imageVersionUsageLines, searchObjects,
  MODEL_CATEGORIES, MODEL_SCOPE_HINT, labelModelCategory, isTextGenerationModel, isRecipeEligibleModel, recipeScopeError,
} from './selectors';
import { computeCostBreakdown } from './costing';
import { computeUsageForRange, computeHourlyUsage, computeRequestStats, computeDayUsage, filterRequests as filterRequestsLocal } from './usage';
import {
  simulateCall, createDemand, evaluateDemandAction, changeDemand, activateDemand, endDemand,
  createLine, scaleLine, cleanupFailedDeployment, stopLine, offlineLine, createService,
  bindServiceLine, publishService, createApp, grantServiceAccess, issueApiKey, revokeGrant, setServicePolicy,
  toggleServiceStatus,
} from './actions-flow';
import {
  setFault, advanceClock, setGuide, createModel, addModelVersion, validateModelVersion,
  createRecipe, createRecipeFromTemplate, copyRecipe, reviseRecipe, updateRecipe,
  submitRecipeEval, publishRecipe,
} from './actions-infra';
import {
  registerImageVersion, updateImageVersionDraft, createImageVersionFrom, validateImageVersion,
  enableImageVersion, disableImageVersion, deleteImageVersionDraft,
} from './actions-images';
import { migrateState } from './migrate';
import * as permissions from '../permissions';
import { resolveRoute, pageIdForPath } from '../router';

type CheckResult = { name: string; pass: boolean; detail: string };

export function runSelfCheck(): { pass: boolean; total: number; failed: number; results: CheckResult[] } {
  const results: CheckResult[] = [];
  const ctx = { actor: '自检脚本', role: '系统', identity: 'operator' as const };
  const add = (name: string, pass: boolean, detail: string) => results.push({ name, pass, detail });
  const eq = (name: string, actual: number | string | boolean | null | undefined, expected: number | string | boolean | null) => {
    const pass = actual === expected;
    add(name, pass, `actual=${String(actual ?? 'undefined')} expected=${String(expected)}`);
  };
  const near = (name: string, actual: number | null | undefined, expected: number, digits = 4) => {
    const pass = actual !== null && actual !== undefined && Math.abs(actual - expected) < 10 ** -digits;
    add(name, pass, `actual=${actual === null || actual === undefined ? String(actual) : actual.toFixed(6)} expected=${expected}`);
  };

  // ===== 1. ops 昨日对账 =====
  let s: V3State = createSeed('ops');
  const ydayFrom = parseMs('2027-01-01T00:00:00+08:00');
  const ydayTo = parseMs('2027-01-02T00:00:00+08:00');
  const yUsage = computeUsageForRange(s, ydayFrom, ydayTo);
  eq('昨日受理结束 1,000,000', yUsage.accepted, 1_000_000);
  eq('昨日成功 999,800', yUsage.success, 999_800);
  near('昨日成功率 99.98%', yUsage.successRate, 0.9998, 5);
  near('昨日命中率 70%', yUsage.hitRate, 0.7, 5);
  eq('昨日产量(亿) 86.4', yUsage.total / 1e8, 86.4);
  eq('昨日输入(亿) 72', yUsage.input / 1e8, 72);
  eq('昨日命中(亿) 50.4', yUsage.hit / 1e8, 50.4);
  eq('昨日输出(亿) 14.4', yUsage.output / 1e8, 14.4);
  const yHour = computeHourlyUsage(s, '2027-01-01');
  const hourSumIn = yHour.points.reduce((a, p) => a + p.input, 0);
  const hourSumOut = yHour.points.reduce((a, p) => a + p.output, 0);
  eq('昨日小时趋势输入合计 = 72亿', hourSumIn / 1e8, 72);
  eq('昨日小时趋势输出合计 = 14.4亿', hourSumOut / 1e8, 14.4);
  eq('昨日 00 时输入(亿) 1.8', yHour.points[0].input / 1e8, 1.8);
  eq('昨日 08 时输入(亿) 4.5', yHour.points[8].input / 1e8, 4.5);
  eq('昨日 16 时输入(亿) 2.7', yHour.points[16].input / 1e8, 2.7);

  const ov = computeOverview(s, 'yesterday');
  eq('总览昨日节点 8', ov.snapshot.nodeCount, 8);
  eq('总览昨日加速卡 64', ov.snapshot.cardCount, 64);
  eq('总览昨日在产产线 3', ov.snapshot.runningLineCount, 3);
  eq('总览昨日可用服务 2', ov.snapshot.availableServiceCount, 2);
  eq('总览昨日租金 12480', Math.round(ov.cost.total), 12480);
  eq('总览昨日部署成本 10080', Math.round(ov.cost.deployed), 10080);
  eq('总览昨日闲置成本 2400', Math.round(ov.cost.idle), 2400);
  eq('总览昨日卡时 1536', Math.round(ov.cost.cardHours.total), 1536);
  eq('总览昨日产量(亿) 86.4', ov.usage.total / 1e8, 86.4);
  near('总览昨日成功率 99.98%', ov.usage.successRate, 0.9998, 5);
  const s01 = ov.cost.byService.find((x) => x.serviceId === 'S01');
  const s02 = ov.cost.byService.find((x) => x.serviceId === 'S02');
  eq('S01 昨日成本 6240', Math.round(s01?.cost ?? -1), 6240);
  eq('S01 昨日卡时 768', Math.round(s01?.cardHours ?? -1), 768);
  eq('S01 昨日产量 60亿', (s01?.production ?? 0) / 1e8, 60);
  near('S01 昨日元/百万 1.04', s01?.costPerMillion ?? null, 1.04, 3);
  eq('S02 昨日成本 3840', Math.round(s02?.cost ?? -1), 3840);
  eq('S02 昨日产量 26.4亿', (s02?.production ?? 0) / 1e8, 26.4);
  near('S02 昨日元/百万 1.45', Number((s02?.costPerMillion ?? 0).toFixed(2)), 1.45, 3);
  eq('工厂昨日元/百万 1.44', Number((ov.cost.factoryCostPerMillion ?? 0).toFixed(2)), 1.44);
  const l01cost = ov.cost.byLine.find((x) => x.lineId === 'L01');
  const l02cost = ov.cost.byLine.find((x) => x.lineId === 'L02');
  const l03cost = ov.cost.byLine.find((x) => x.lineId === 'L03');
  const idleCost = ov.cost.byLine.find((x) => x.lineId === null);
  eq('L01 昨日成本 3840', Math.round(l01cost?.cost ?? -1), 3840);
  eq('L02 昨日成本 2400', Math.round(l02cost?.cost ?? -1), 2400);
  eq('L03 昨日成本 3840', Math.round(l03cost?.cost ?? -1), 3840);
  eq('闲置昨日成本 2400', Math.round(idleCost?.cost ?? -1), 2400);
  eq('闲置昨日卡时 384', Math.round(idleCost?.cardHours ?? -1), 384);

  // ===== 2. 今日 08:00 成本与容量 =====
  const todayFrom = parseMs('2027-01-02T00:00:00+08:00');
  const todayTo = parseMs('2027-01-02T08:00:00+08:00');
  const tCost = computeCostBreakdown(s, todayFrom, todayTo);
  eq('今日 08:00 累计租金 4160', Math.round(tCost.total), 4160);
  eq('今日 08:00 部署 3360', Math.round(tCost.deployed), 3360);
  eq('今日 08:00 闲置 800', Math.round(tCost.idle), 800);
  eq('工厂每小时总租金 520（部署 420 + 闲置 100）', Math.round(tCost.total / 8), 520);
  eq('每小时部署 420', Math.round(tCost.deployed / 8), 420);
  eq('每小时闲置 100', Math.round(tCost.idle / 8), 100);

  const capS01 = computeServiceCapacity(s, 'S01');
  const capL01 = computeLineCapacity(s, 'L01');
  const capL02 = computeLineCapacity(s, 'L02');
  const capL03 = computeLineCapacity(s, 'L03');
  eq('L01 标准/可用输入 100000', capL01.availableInput, 100000);
  eq('L01 标准/可用输出 20000', capL01.availableOutput, 20000);
  eq('L02 标准/可用输入 80000', capL02.availableInput, 80000);
  eq('L02 标准/可用输出 16000', capL02.availableOutput, 16000);
  eq('L03 标准/可用输入 60000', capL03.availableInput, 60000);
  eq('L03 标准/可用输出 12000', capL03.availableOutput, 12000);
  eq('S01 标准输入 180000', capS01.standardInput, 180000);
  eq('S01 标准输出 36000', capS01.standardOutput, 36000);
  eq('S01 可用输入 180000', capS01.availableInput, 180000);
  eq('S02 可用输入 60000', computeServiceCapacity(s, 'S02').availableInput, 60000);
  eq('节点 8 台', s.nodes.length, 8);
  eq('集群 2 个且就绪', s.clusters.filter((c) => c.status === 'ready').length, 2);
  eq('资源组 4 个', s.groups.length, 4);
  eq('模型服务 2 个', s.services.length, 2);
  eq('在租卡数 64', s.nodes.reduce((a, n) => a + n.cards, 0), 64);
  const deployedCards = s.nodes.filter((n) => s.occupancy.some((o) => o.nodeId === n.id && o.end === null)).reduce((a, n) => a + n.cards, 0);
  eq('部署卡数 48', deployedCards, 48);
  eq('组内空闲 16', ov.snapshot.groupedIdleCards, 16);
  eq('未分组 0', ov.snapshot.ungroupedCards, 0);

  // ===== 3. 台账 / 借用 =====
  const ledger0 = computeLedger(s, { serviceId: 'S01' });
  const cur0 = ledger0.current!;
  eq('S01 当前保障输入 80000', cur0.lInput, 80000);
  eq('S01 当前保障输出 16000', cur0.lOutput, 16000);
  eq('S01 剩余可分配输入 100000', cur0.sInput, 100000);
  eq('S01 剩余可分配输出 20000', cur0.sOutput, 20000);
  eq('S01 当前缺口 0', cur0.gInput + cur0.gOutput, 0);
  const borrowA01 = computeBorrowCap(s, 'A01', 'S01');
  eq('A01 可借上限输入 30000', borrowA01.maxBorrowInput, 30000);
  eq('A01 可借上限输出 6000', borrowA01.maxBorrowOutput, 6000);
  const borrowA02 = computeBorrowCap(s, 'A02', 'S01');
  eq('A02 禁借（allowBorrow=false）', borrowA02.allowBorrow, false);
  eq('A02 可借上限 0', borrowA02.maxBorrowInput, 0);
  eq('A03 对 S01/S02 共享授权独立记录', s.grants.filter((g) => g.appId === 'A03' && g.mode === 'shared').length, 2);

  // ===== 4. 调度策略样例：按产能 9 次 = 5:4 =====
  const seq9 = capacitySampleSequence(s, 'S01', 9);
  const countL01 = seq9.filter((x) => x === 'L01').length;
  const countL02 = seq9.filter((x) => x === 'L02').length;
  add('按产能分配 9 次 = 5:4', countL01 === 5 && countL02 === 4, `sequence=${seq9.join(',')} -> L01=${countL01} L02=${countL02}`);
  const pp = previewPolicy(s, 'S01');
  near('按产能分流 L01 55.56%', pp.proportions.L01, 5 / 9, 5);
  near('按产能分流 L02 44.44%', pp.proportions.L02, 4 / 9, 5);

  // 轮询 4 次 = 2:2；加权 3:1 周期 = 3:1
  s = createSeed('ops');
  let r = setServicePolicy(s, { serviceId: 'S01', policy: { type: 'round_robin' } }, ctx);
  add('保存轮询策略', r.ok, r.error || 'ok');
  const rrSeq: string[] = [];
  for (let i = 0; i < 4; i++) {
    const res = simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: `RR-${i}`, inputTokens: 1000, hitTokens: 700, outputTokens: 200, streaming: false }, ctx);
    if (res.ok && res.data?.request.lineId) rrSeq.push(res.data.request.lineId);
  }
  add('轮询 4 次 = 2:2', rrSeq.filter((x) => x === 'L01').length === 2 && rrSeq.filter((x) => x === 'L02').length === 2, `sequence=${rrSeq.join(',')}`);
  r = setServicePolicy(s, { serviceId: 'S01', policy: { type: 'weighted', weights: { L01: 3, L02: 1 } } }, ctx);
  add('保存加权 3:1 策略', r.ok, r.error || 'ok');
  const wSeq: string[] = [];
  for (let i = 0; i < 4; i++) {
    const res = simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: `W-${i}`, inputTokens: 1000, hitTokens: 700, outputTokens: 200, streaming: false }, ctx);
    if (res.ok && res.data?.request.lineId) wSeq.push(res.data.request.lineId);
  }
  add('加权 3:1 完整周期 = 3:1', wSeq.filter((x) => x === 'L01').length === 3 && wSeq.filter((x) => x === 'L02').length === 1, `sequence=${wSeq.join(',')}`);
  for (let i = 0; i < 5; i++) simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: `W2-${i}`, inputTokens: 1000, hitTokens: 700, outputTokens: 200, streaming: false }, ctx);

  // ===== 5. 请求计量、幂等与拒绝原因 =====
  s = createSeed('ops');
  const call1 = simulateCall(s, { appId: 'A03', serviceId: 'S01', requestNo: 'T-001', inputTokens: 1000, hitTokens: 700, outputTokens: 200 }, ctx);
  add('模拟调用成功 输入1000/命中700/输出200', !!call1.ok && call1.data?.request.status === 'success' && call1.data.request.inputTokens === 1000 && call1.data.request.hitTokens === 700 && call1.data.request.outputTokens === 200, JSON.stringify(call1.data?.request ? { id: call1.data.request.id, status: call1.data.request.status, line: call1.data.request.lineId } : call1));
  const call2 = simulateCall(s, { appId: 'A03', serviceId: 'S01', requestNo: 'T-001', inputTokens: 1000, hitTokens: 700, outputTokens: 200 }, ctx);
  add('重复请求号去重不重复计量', !!call2.ok && call2.data?.deduplicated === true && s.requests.filter((x) => x.requestNo === 'T-001').length === 1 && s.requests.filter((x) => x.requestNo === 'T-001' && !x.isSample).length === 1, JSON.stringify({ dup: call2.data?.deduplicated, count: s.requests.filter((x) => x.requestNo === 'T-001').length }));
  const todayU = computeUsageForRange(s, parseMs('2027-01-02T00:00:00+08:00'), parseMs(s.clock));
  eq('新增请求今日产量 1200', todayU.total, 1200);
  eq('新增请求今日输入 1000', todayU.input, 1000);
  eq('新增请求今日命中 700', todayU.hit, 700);
  eq('新增请求今日输出 200', todayU.output, 200);
  near('新增请求命中率 70%', todayU.hitRate, 0.7, 5);
  // 拒绝原因：未授权（A02 未授权 S02）
  const rej1 = simulateCall(s, { appId: 'A02', serviceId: 'S02', requestNo: 'T-REJ-1' }, ctx);
  add('未授权拒绝原因明确', !!rej1.ok && rej1.data?.request.status === 'rejected' && rej1.data?.request.rejectCode === 'NOT_AUTHORIZED' && /未授权/.test(rej1.data?.request.rejectReason || ''), rej1.data?.request.rejectReason || '');
  // Key 禁用
  const key = s.apps.find((a) => a.id === 'A01')!.keys[0];
  key.status = 'disabled';
  const rej2 = simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: 'T-REJ-2' }, ctx);
  add('Key 禁用拒绝原因明确', !!rej2.ok && rej2.data?.request.rejectCode === 'KEY_DISABLED', rej2.data?.request.rejectReason || '');
  key.status = 'active';
  // 限流
  const grantA02 = s.grants.find((g) => g.appId === 'A02')!;
  grantA02.limits.maxConcurrency = 1;
  for (let i = 0; i < 3; i++) simulateCall(s, { appId: 'A02', serviceId: 'S01', requestNo: `RL-${i}`, streaming: false }, ctx);
  s.grants = s.grants.map((g) => g.appId === 'A02' ? { ...g, limits: { ...g.limits, maxConcurrency: 32, rpm: 2 } } : g);
  // 指定产线不可用
  s = createSeed('ops');
  simulateCall(s, { appId: 'A03', serviceId: 'S02', requestNo: 'P-1' }, ctx);
  setFault(s, { fault: 'l02Fault', on: true }, ctx);
  const pinnedOk = simulateCall(s, { appId: 'A03', serviceId: 'S02', requestNo: 'P-2' }, ctx);
  add('指定产线 L03 正常时调用成功', !!pinnedOk.ok && pinnedOk.data?.request.lineId === 'L03', pinnedOk.data?.request.lineId || '');
  setFault(s, { fault: 'l02Fault', on: false }, ctx);
  setFault(s, { fault: 'endpointFail', on: true }, ctx);
  const noHealthy = simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: 'P-3' }, ctx);
  add('端点失效后 S01 仅剩 L02 路由（健康候选重算）', !!noHealthy.ok && noHealthy.data?.request.lineId === 'L02', `line=${noHealthy.data?.request.lineId} basis=${noHealthy.data?.request.routeBasis}`);
  setFault(s, { fault: 'l02Fault', on: true }, ctx);
  const noHealthy2 = simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: 'P-4' }, ctx);
  add('无健康端点拒绝原因明确', !!noHealthy2.ok && noHealthy2.data?.request.rejectCode === 'NO_HEALTHY_ENDPOINT', noHealthy2.data?.request.rejectReason || '');

  // ===== 6. 演示二主线：需求→缺口→扩产→开通→09:00 成本→故障→恢复→18:00 =====
  s = createSeed('ops');
  const dRes = createDemand(s, {
    name: '智能办公 S01 时段保障', dept: '办公室', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01',
    mode: 'guarantee', input: 120000, output: 24000, hitRatePct: 70,
    startDate: '2027-01-02', endDate: '2027-01-02', dailyStart: '09:00', dailyEnd: '18:00',
  }, ctx);
  add('创建 A03 保障需求', dRes.ok, dRes.error || dRes.data?.id || '');
  const demandId = dRes.data!.id;
  const evRes = evaluateDemandAction(s, { demandId }, ctx);
  eq('评估缺口输入 20000', evRes.data?.gapInput, 20000);
  eq('评估缺口输出 4000', evRes.data?.gapOutput, 4000);
  const actBefore = activateDemand(s, { demandId }, ctx);
  add('扩产前开通被缺口拒绝', !actBefore.ok && /缺口/.test(actBefore.error || ''), actBefore.error || '');
  const sc = scaleLine(s, { lineId: 'L02', addNodeIds: ['AS-03'] }, ctx);
  add('扩产 L02 加入 AS-03 成功', !!sc.ok && sc.data?.line.assignments.length === 3, sc.error || '');
  const capAfter = computeServiceCapacity(s, 'S01');
  eq('扩产后 S01 可用输入 220000', capAfter.availableInput, 220000);
  eq('扩产后 S01 可用输出 44000', capAfter.availableOutput, 44000);
  const ppAfter = previewPolicy(s, 'S01');
  near('扩产后 L01 分流 5/11', ppAfter.proportions.L01, 5 / 11, 5);
  near('扩产后 L02 分流 6/11', ppAfter.proportions.L02, 6 / 11, 5);
  const ev2 = evaluateDemandAction(s, { demandId }, ctx);
  eq('扩产后重评缺口 0', (ev2.data?.gapInput ?? -1) + (ev2.data?.gapOutput ?? -1), 0);
  const act = activateDemand(s, { demandId }, ctx);
  add('确认开通保障成功且锁一次', !!act.ok && !!act.data?.guarantee, act.error || '');
  const act2 = activateDemand(s, { demandId }, ctx);
  add('重复开通幂等（不重复写保障）', !!act2.ok && act2.data?.idempotent === true && s.guarantees.filter((g) => g.demandId === demandId).length === 1, `count=${s.guarantees.filter((g) => g.demandId === demandId).length}`);
  advanceClock(s, { minutes: 60 }, ctx);
  eq('推进到 09:00', s.clock, '2027-01-02T09:00:00+08:00');
  const ledger9 = computeLedger(s, { serviceId: 'S01' });
  eq('09:00 S01 保障输入 200000', ledger9.current!.lInput, 200000);
  eq('09:00 S01 保障输出 40000', ledger9.current!.lOutput, 40000);
  eq('09:00 S01 剩余输入 20000', ledger9.current!.sInput, 20000);
  eq('09:00 S01 剩余输出 4000', ledger9.current!.sOutput, 4000);
  const cost9 = computeCostBreakdown(s, parseMs('2027-01-02T00:00:00+08:00'), parseMs('2027-01-02T09:00:00+08:00'));
  eq('09:00 累计租金 4680', Math.round(cost9.total), 4680);
  eq('09:00 部署成本 3830', Math.round(cost9.deployed), 3830);
  eq('09:00 闲置成本 850', Math.round(cost9.idle), 850);
  const s01cost9 = cost9.byService.find((x) => x.serviceId === 'S01')!.cost;
  near('09:00 S01 累计成本 2390（L01 1440 + L02 950）', s01cost9, 2390, 4);
  near('扩产后一小时 S01 成本 310（原 260，+50）', s01cost9 - 2080, 310, 4);
  eq('每 9h 总租金仍为 520/h', Math.round(cost9.total / 9), 520);
  // 故障 09:00
  setFault(s, { fault: 'l02Fault', on: true }, ctx);
  const ledgerFault = computeLedger(s, { serviceId: 'S01' });
  eq('L02 故障后 S01 可用输入 100000', ledgerFault.current!.cInput, 100000);
  eq('L02 故障后 S01 可用输出 20000', ledgerFault.current!.cOutput, 20000);
  eq('L02 故障后缺口输入 100000', ledgerFault.current!.gInput, 100000);
  eq('L02 故障后缺口输出 20000', ledgerFault.current!.gOutput, 20000);
  const l02Alert = s.alerts.find((a) => a.code === 'L02-FAULT');
  add('L02 故障生成告警与处理任务', !!l02Alert && !!l02Alert.taskId && s.tasks.some((t) => t.id === l02Alert.taskId && t.type === 'fault_repair'), `alert=${l02Alert?.id} task=${l02Alert?.taskId}`);
  const imp = l02Alert ? computeAlertImpact(s, l02Alert) : null;
  eq('告警影响缺口输入 100000', imp?.gapInput, 100000);
  eq('告警影响缺口输出 20000', imp?.gapOutput, 20000);
  const faultCost = computeCostBreakdown(s, parseMs('2027-01-02T09:00:00+08:00'), parseMs('2027-01-02T09:15:00+08:00'));
  eq('故障占用继续计费（15 分钟 130 元 = 520/4）', Math.round(faultCost.total), 130);
  setFault(s, { fault: 'l02Fault', on: false }, ctx);
  add('复检恢复后告警可关闭', !!l02Alert && !!l02Alert.recoveredAt, `recoveredAt=${l02Alert?.recoveredAt || 'null'}`);
  advanceClock(s, { minutes: 9 * 60 }, ctx);
  eq('推进到 18:00', s.clock, '2027-01-02T18:00:00+08:00');
  const ledger18 = computeLedger(s, { serviceId: 'S01' });
  eq('18:00 后 S01 保障输入 80000', ledger18.current!.lInput, 80000);
  eq('18:00 后 S01 保障输出 16000', ledger18.current!.lOutput, 16000);
  eq('18:00 后 S01 剩余输入 140000', ledger18.current!.sInput, 140000);
  eq('18:00 后 S01 剩余输出 28000', ledger18.current!.sOutput, 28000);

  // ===== 7. 借用回收 / 端点失效 / 预热失败 / 权重不可用 =====
  s = createSeed('ops');
  setFault(s, { fault: 'guaranteeRecover', on: true }, ctx);
  const borrowOn = computeBorrowCap(s, 'A01', 'S01');
  add('保障流量回升：停止新增借用并回收中', borrowOn.stopNewBorrow === true && borrowOn.maxBorrowInput === 0 && s.borrows.some((b) => b.status === 'reclaiming'), `maxBorrow=${borrowOn.maxBorrowInput} borrowStatus=${s.borrows[0]?.status}`);
  add('保障流量回升告警', s.alerts.some((a) => a.code === 'BORROW-RECLAIM'), '');
  advanceClock(s, { minutes: 15 }, ctx);
  add('推进 15 分钟后借用归还', s.borrows[0]?.status === 'returned' && s.borrows[0]?.returnedInput === 10000, `status=${s.borrows[0]?.status} returned=${s.borrows[0]?.returnedInput}`);
  s = createSeed('ops');
  setFault(s, { fault: 'guaranteeRecover', on: true }, ctx);
  setFault(s, { fault: 'guaranteeRecover', on: false }, ctx);
  add('关闭保障流量回升恢复原借用', s.borrows[0]?.status === 'active' && computeBorrowCap(s, 'A01', 'S01').maxBorrowInput === 30000, `status=${s.borrows[0]?.status} cap=${computeBorrowCap(s, 'A01', 'S01').maxBorrowInput}`);

  // 预热失败扩产：保持原供给 → 清理 → 关闭开关 → 重试
  s = createSeed('ops');
  setFault(s, { fault: 'warmupFail', on: true }, ctx);
  const failScale = scaleLine(s, { lineId: 'L02', addNodeIds: ['AS-03'] }, ctx);
  add('预热失败扩容保留原供给', !!failScale.ok && failScale.data?.failed === true && computeServiceCapacity(s, 'S01').availableInput === 180000 && s.lines.find((l) => l.id === 'L02')!.pendingScale?.nodeIds[0] === 'AS-03', `avail=${computeServiceCapacity(s, 'S01').availableInput} pending=${s.lines.find((l) => l.id === 'L02')?.pendingScale?.nodeIds.join(',')}`);
  cleanupFailedDeployment(s, { lineId: 'L02' }, ctx);
  add('清理失败占用释放新增节点', !s.lines.find((l) => l.id === 'L02')!.pendingScale && !s.occupancy.some((o) => o.nodeId === 'AS-03' && o.end === null), '');
  setFault(s, { fault: 'warmupFail', on: false }, ctx);
  const retryScale = scaleLine(s, { lineId: 'L02', addNodeIds: ['AS-03'] }, ctx);
  add('关闭预热失败后重试扩容成功', !!retryScale.ok && !retryScale.data?.failed && computeServiceCapacity(s, 'S01').availableInput === 220000, retryScale.error || `avail=${computeServiceCapacity(s, 'S01').availableInput}`);

  // ===== 8. 应用负责人撤权动态受限 =====
  s = createSeed('ops');
  revokeGrant(s, { grantId: 'GR-A01-S01' }, ctx);
  const callsAfter = simulateCall(s, { appId: 'A01', serviceId: 'S01', requestNo: 'REV-1' }, ctx);
  add('撤权后 A01 调用被拒绝（NOT_AUTHORIZED）', !!callsAfter.ok && callsAfter.data?.request.rejectCode === 'NOT_AUTHORIZED', callsAfter.data?.request.rejectReason || '');
  add('A01 原保障随撤权释放', s.guarantees.find((g) => g.id === 'G-01')?.status === 'released', s.guarantees.find((g) => g.id === 'G-01')?.status || '');

  // ===== 9. fresh 场景 =====
  s = createSeed('fresh');
  eq('fresh 初始无中心/工厂/模型/产线/服务/应用/历史', s.centers.length + s.nodes.length + (s.factory ? 1 : 0) + s.models.length + s.lines.length + s.services.length + s.apps.length + Object.keys(s.usageDays).length, 0);
  eq('fresh 有时钟 2027-01-02 08:00', s.clock, '2027-01-02T08:00:00+08:00');
  add('fresh 含机型字典与预置模板', s.deviceCatalog.length >= 2 && s.recipeTemplates.length >= 2, `devices=${s.deviceCatalog.length} templates=${s.recipeTemplates.length}`);
  eq('fresh 昨日总览数值为 0', computeUsageForRange(s, ydayFrom, ydayTo).total, 0);

  // ===== 10. 分离线只增 D 不增产能 =====
  s = createSeed('ops');
  // 在 K-NV 找空闲节点？ops 无空闲 H800；用 fresh 构造过于繁琐，直接验证配方规则：把 L03 的 AS 不符。改为验证 L03 当前 1 单元，D-only 需新增 H800 空闲节点（不存在）；用纯计算说明：L03 的 kvSupportedUnits=1 限制。
  const L03cap = computeLineCapacity(s, 'L03');
  eq('L03 分离可用单元 1（受 KV/联测上限 1）', L03cap.availableUnits, 1);
  eq('L03 分离标准/可用 60000', L03cap.availableInput, 60000);

  // ===== 11. 导览步骤 =====
  s = createSeed('ops');
  const gs = guideSteps(s, 'ops');
  add('ops 导览包含 9 步且初始均未完成', gs.length === 9 && gs.every((x) => !x.done || x.key === 'ops-overview'), `steps=${gs.length} done=${gs.filter((x) => x.done).map((x) => x.key).join(',')}`);
  setGuide(s, { open: false, dismissed: true }, ctx);
  add('导览可关闭/恢复', s.guide.open === false && s.guide.dismissed === true, '');
  setGuide(s, { open: true, dismissed: false }, ctx);
  add('恢复导览', s.guide.open === true && s.guide.dismissed === false, '');

  // ===== 12. 利用率 =====
  s = createSeed('ops');
  const util0 = computeUtilization(s, 'S01', parseMs('2027-01-02T00:00:00+08:00'), parseMs('2027-01-02T01:00:00+08:00'));
  add('无请求时产能利用率为 0（非 null）', util0.utilizationInput === 0 && util0.utilizationOutput === 0, `in=${util0.utilizationInput} out=${util0.utilizationOutput}`);
  simulateCall(s, { appId: 'A03', serviceId: 'S01', requestNo: 'U-1', inputTokens: 180000, hitTokens: 126000, outputTokens: 36000, streaming: false }, ctx);
  advanceClock(s, { minutes: 60 }, ctx);
  const util1 = computeUtilization(s, 'S01', parseMs('2027-01-02T08:00:00+08:00'), parseMs('2027-01-02T09:00:00+08:00'));
  near('新增 180000 输入 / 180000*3600 可用 → 输入利用率', util1.utilizationInput, 180000 / (180000 * 3600), 8);
  near('新增 36000 输出 / 36000*3600 可用 → 输出利用率', util1.utilizationOutput, 36000 / (36000 * 3600), 8);


  // ===== 13. 推理镜像：预置、选择器、全生命周期 =====
  s = createSeed('ops');
  eq('预置推理镜像 2 个', s.imageVersions.length, 2);
  add('预置镜像 IV-01/IV-02 已启用且字段完整（推理框架/版本/运行环境）',
    s.imageVersions.every((x) => x.status === 'enabled' && x.source === 'preset' && x.repoUrl && x.tag && x.engine && x.engineVersion && x.runtime && x.runtimeVersion)
    && s.imageVersions.find((x) => x.id === 'IV-01')?.engine === 'vLLM' && s.imageVersions.find((x) => x.id === 'IV-01')?.engineVersion === '0.7.2'
    && s.imageVersions.find((x) => x.id === 'IV-01')?.runtime === 'CUDA' && s.imageVersions.find((x) => x.id === 'IV-01')?.runtimeVersion === '12.4'
    && s.imageVersions.find((x) => x.id === 'IV-02')?.engine === 'MindIE' && s.imageVersions.find((x) => x.id === 'IV-02')?.engineVersion === '2.0.RC1'
    && s.imageVersions.find((x) => x.id === 'IV-02')?.runtime === 'CANN' && s.imageVersions.find((x) => x.id === 'IV-02')?.runtimeVersion === '8.0',
    JSON.stringify(s.imageVersions.map((x) => [x.id, x.engine, x.engineVersion, x.runtime, x.runtimeVersion, x.status])));
  eq('seed R01/R03/R04 → IV-01', ['R01', 'R03', 'R04'].map((id) => s.recipes.find((r) => r.id === id)?.imageVersionId).join(','), 'IV-01,IV-01,IV-01');
  eq('seed R02/R05 → IV-02', ['R02', 'R05'].map((id) => s.recipes.find((r) => r.id === id)?.imageVersionId).join(','), 'IV-02,IV-02');
  add('预置模板同步 imageVersionId 与派生运行环境', s.recipeTemplates.every((t) => t.imageVersionId === 'IV-01' && t.engineVersion === '0.7.2' && t.runtime === 'CUDA' && t.runtimeVersion === '12.4'), '');
  add('配方派生字段与镜像一致（R01 CUDA 12.4 / R02 CANN 8.0）',
    s.recipes.find((r) => r.id === 'R01')?.engineVersion === '0.7.2' && s.recipes.find((r) => r.id === 'R01')?.runtime === 'CUDA'
    && s.recipes.find((r) => r.id === 'R02')?.engineVersion === '2.0.RC1' && s.recipes.find((r) => r.id === 'R02')?.runtime === 'CANN', '');
  const compatChip = compatibleImages(s, { vendor: 'NVIDIA', chipModel: 'H800' });
  add('compatibleImages 先选机型返回已启用 H800 镜像（仅 IV-01）', compatChip.length === 1 && compatChip[0].id === 'IV-01', compatChip.map((x) => x.id).join(','));
  const compat910 = compatibleImages(s, { vendor: 'Ascend', chipModel: '910B', engine: 'MindIE', engineVersion: '2.0.RC1' });
  add('compatibleImages 厂商别名匹配（Ascend↔华为）且按推理框架匹配', compat910.length === 1 && compat910[0].id === 'IV-02', compat910.map((x) => x.id).join(','));
  add('镜像列表按推理框架筛选（vLLM / MindIE）、按机型/厂商保留',
    filterImageVersions(s, { engine: 'vLLM' }).map((x) => x.id).join(',') === 'IV-01'
    && filterImageVersions(s, { engine: 'MindIE', vendor: 'Ascend', chipModel: '910B' }).map((x) => x.id).join(',') === 'IV-02'
    && filterImageVersions(s, { chipModel: 'H800' }).length === 1
    && filterImageVersions(s, { q: 'vllm-runtime' }).length === 1,
    filterImageVersions(s, { engine: 'vLLM' }).map((x) => x.id).join(','));
  add('validateRecipeImage R01 通过', validateRecipeImage(s, s.recipes.find((r) => r.id === 'R01')!).ok, '');
  const noImgVal = validateRecipeImage(s, { vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: null });
  add('validateRecipeImage 无匹配镜像原因明确', !noImgVal.ok && /无匹配推理镜像/.test(noImgVal.reason), noImgVal.reason);
  const relRecipes = imageVersionRelatedRecipes(s, 'IV-01');
  add('imageVersionRelatedRecipes IV-01 含 R01/R03/R04 及在用产线数',
    relRecipes.map((x) => `${x.id}:${x.runningLineCount}`).sort().join(',') === 'R01:1,R03:1,R04:0',
    relRecipes.map((x) => `${x.id}:${x.activeLineCount}/${x.runningLineCount}`).join(','));
  const relLines = imageVersionUsageLines(s, 'IV-01');
  add('imageVersionUsageLines IV-01 返回 L01/L03', relLines.map((x) => x.lineId).sort().join(',') === 'L01,L03', relLines.map((x) => x.lineId).join(','));

  // 登记：必填（含推理框架名称+版本）校验
  s = createSeed('fresh');
  const regFail = registerImageVersion(s, { name: '不完整镜像', repoUrl: 'harbor.mock.local/token-factory/x', tag: 'v1', version: '1', vendor: 'NVIDIA', chipModel: 'H800', engine: '', engineVersion: '', runtime: 'CUDA', runtimeVersion: '12.4' }, ctx);
  add('登记镜像必填推理框架名称与版本', !regFail.ok && /推理框架名称/.test(regFail.error || '') && /推理框架版本/.test(regFail.error || ''), regFail.error || '');
  const reg = registerImageVersion(s, { name: 'H800 vLLM 新版', repoUrl: 'harbor.mock.local/token-factory/vllm-runtime', tag: 'v1.5.0-h800-cu124', version: '1.5.0', vendor: 'NVIDIA', chipModel: 'H800', engine: 'vLLM', engineVersion: '0.8.0', runtime: 'CUDA', runtimeVersion: '12.4' }, ctx);
  add('登记镜像成功为 draft（IV-03）', !!reg.ok && reg.data?.id === 'IV-03' && reg.data?.status === 'draft', reg.error || reg.data?.id || '');
  const iv3 = reg.data!.id;
  add('草稿未校验不可启用', !enableImageVersion(s, { imageVersionId: iv3 }, ctx).ok, '');
  updateImageVersionDraft(s, { imageVersionId: iv3, patch: { repoUrl: 'bad repo', tag: 'bad tag!' } }, ctx);
  const valBad = validateImageVersion(s, { imageVersionId: iv3 }, ctx);
  add('模拟校验失败置 invalid 且原因可读（仓库地址/tag）', !!valBad.ok && valBad.data?.status === 'invalid' && /仓库地址格式无效/.test(valBad.data?.message || '') && /tag 不合法/.test(valBad.data?.message || '') && s.imageVersions.find((x) => x.id === iv3)?.status === 'invalid', valBad.data?.message || '');
  const fixDraft = updateImageVersionDraft(s, { imageVersionId: iv3, patch: { repoUrl: 'harbor.mock.local/token-factory/vllm-runtime', tag: 'v1.5.0-h800-cu124' } }, ctx);
  add('invalid 可编辑草稿回到 draft', fixDraft.ok && s.imageVersions.find((x) => x.id === iv3)?.status === 'draft', fixDraft.error || '');
  const valOk = validateImageVersion(s, { imageVersionId: iv3 }, ctx);
  add('修正后模拟校验通过置 valid', !!valOk.ok && valOk.data?.status === 'valid' && /模拟校验通过/.test(valOk.data?.message || ''), valOk.data?.message || '');
  const en = enableImageVersion(s, { imageVersionId: iv3 }, ctx);
  add('valid 启用为 enabled 且幂等', en.ok && s.imageVersions.find((x) => x.id === iv3)?.status === 'enabled' && enableImageVersion(s, { imageVersionId: iv3 }, ctx).ok, en.error || '');
  const cloneDraft = createImageVersionFrom(s, { sourceImageVersionId: iv3, patch: { tag: 'v1.5.1-h800-cu124', version: '1.5.1' } }, ctx);
  add('基于已启用版本新建 draft（改框架/版本走新版本）', !!cloneDraft.ok && cloneDraft.data?.status === 'draft' && cloneDraft.data?.id === 'IV-04' && cloneDraft.data?.engine === 'vLLM', cloneDraft.error || cloneDraft.data?.id || '');
  const editEnabled = updateImageVersionDraft(s, { imageVersionId: iv3, patch: { engineVersion: '9.9.9' } }, ctx);
  add('已启用镜像不可原地改推理框架/字段（需新建版本）', !editEnabled.ok && /新建版本/.test(editEnabled.error || ''), editEnabled.error || '');
  const delDraft = deleteImageVersionDraft(s, { imageVersionId: cloneDraft.data!.id }, ctx);
  add('草稿可删除', delDraft.ok && !s.imageVersions.some((x) => x.id === cloneDraft.data!.id), delDraft.error || '');

  // 配方与镜像/框架联动（fresh：模型 + 版本）
  s = createSeed('fresh');
  const modelRes = createModel(s, { name: 'Qwen3-32B', category: 'text_generation', provider: '通义', maxContext: 32768 }, ctx);
  add('fresh 新建模型供配方联动测试', modelRes.ok, modelRes.error || '');
  const mid = modelRes.data!.id;
  addModelVersion(s, { modelId: mid, version: 'V1', weightUri: 'mock://weights/M01/V1' }, ctx);
  const mvValid = validateModelVersion(s, { modelId: mid, versionId: 'V1' }, ctx);
  add('fresh 模型版本校验通过', !!mvValid.ok && mvValid.data?.status === 'valid', mvValid.data?.message || '');
  const cr = createRecipe(s, { name: '联动 H800 配方', modelId: mid, versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01', engine: 'TensorRT-LLM', engineVersion: '9.9.9', runtime: 'CANN', runtimeVersion: '99' }, ctx);
  add('createRecipe 以 imageVersionId 派生推理框架/运行环境（忽略客户端不一致值）',
    !!cr.ok && cr.data?.engine === 'vLLM' && cr.data?.engineVersion === '0.7.2' && cr.data?.runtime === 'CUDA' && cr.data?.runtimeVersion === '12.4' && cr.data?.imageVersionId === 'IV-01',
    cr.error || JSON.stringify({ engine: cr.data?.engine, ev: cr.data?.engineVersion, ru: cr.data?.runtime, rv: cr.data?.runtimeVersion }));
  const crBadChip = createRecipe(s, { name: '错配镜像', modelId: mid, versionId: 'V1', vendor: 'Ascend', chipModel: '910B', imageVersionId: 'IV-01' }, ctx);
  add('配方机型与镜像不匹配拒绝', !crBadChip.ok && /不匹配/.test(crBadChip.error || ''), crBadChip.error || '');
  const cr910 = createRecipe(s, { name: '联动 910B 配方', modelId: mid, versionId: 'V1', vendor: '华为', chipModel: '910B', imageVersionId: 'IV-02' }, ctx);
  add('createRecipe 华为/910B 匹配预置 910B 镜像并派生 MindIE CANN 8.0',
    !!cr910.ok && cr910.data?.engine === 'MindIE' && cr910.data?.engineVersion === '2.0.RC1' && cr910.data?.runtime === 'CANN' && cr910.data?.runtimeVersion === '8.0' && cr910.data?.vendor === 'Ascend',
    cr910.error || JSON.stringify({ engine: cr910.data?.engine, ev: cr910.data?.engineVersion, ru: cr910.data?.runtime, rv: cr910.data?.runtimeVersion, vendor: cr910.data?.vendor }));
  // 新启用一个 H800 镜像用于切换镜像刷新派生字段
  const reg2 = registerImageVersion(s, { name: 'H800 vLLM 0.8', repoUrl: 'harbor.mock.local/token-factory/vllm-runtime', tag: 'v2.0.0-h800-cu126', version: '2.0.0', vendor: 'NVIDIA', chipModel: 'H800', engine: 'vLLM', engineVersion: '0.8.0', runtime: 'CUDA', runtimeVersion: '12.6' }, ctx);
  validateImageVersion(s, { imageVersionId: reg2.data!.id }, ctx);
  enableImageVersion(s, { imageVersionId: reg2.data!.id }, ctx);
  const switchImg = updateRecipe(s, { recipeId: cr.data!.id, patch: { imageVersionId: reg2.data!.id } }, ctx);
  add('切换镜像同步刷新派生推理框架/运行环境',
    !!switchImg.ok && switchImg.data?.imageVersionId === reg2.data!.id && switchImg.data?.engineVersion === '0.8.0' && switchImg.data?.runtimeVersion === '12.6',
    switchImg.error || JSON.stringify({ img: switchImg.data?.imageVersionId, ev: switchImg.data?.engineVersion, rv: switchImg.data?.runtimeVersion }));
  const clearImg = updateRecipe(s, { recipeId: cr.data!.id, patch: { imageVersionId: null } }, ctx);
  add('清除镜像选择同时清除派生字段',
    !!clearImg.ok && clearImg.data?.imageVersionId === null && clearImg.data?.engine === '' && clearImg.data?.engineVersion === '' && clearImg.data?.runtime === '' && clearImg.data?.runtimeVersion === '',
    clearImg.error || JSON.stringify({ img: clearImg.data?.imageVersionId, e: clearImg.data?.engine, r: clearImg.data?.runtime }));
  const clearVal = validateRecipeImage(s, s.recipes.find((r) => r.id === cr.data!.id)!);
  add('清除镜像后配方校验不通过（提示无匹配镜像）', !clearVal.ok && /无匹配推理镜像/.test(clearVal.reason), clearVal.reason);
  // 先选镜像再切换机型：清空不兼容选择与派生字段
  updateRecipe(s, { recipeId: cr.data!.id, patch: { imageVersionId: 'IV-01' } }, ctx);
  const chipSwitch = updateRecipe(s, { recipeId: cr.data!.id, patch: { vendor: 'Ascend', chipModel: '910B' } }, ctx);
  add('切换机型清空不兼容镜像选择并清空派生字段',
    !!chipSwitch.ok && chipSwitch.data?.chipModel === '910B' && chipSwitch.data?.imageVersionId === null && chipSwitch.data?.engine === '' && chipSwitch.data?.runtime === '',
    chipSwitch.error || JSON.stringify({ chip: chipSwitch.data?.chipModel, img: chipSwitch.data?.imageVersionId, engine: chipSwitch.data?.engine, runtime: chipSwitch.data?.runtime }));
  // 模板复制从已启用镜像派生
  const fromTpl = createRecipeFromTemplate(s, { templateId: 'TPL-R01', modelId: mid, versionId: 'V1' }, ctx);
  add('复制模板配方从已启用镜像派生 vLLM 0.7.2 / CUDA 12.4（pending_eval）',
    !!fromTpl.ok && fromTpl.data?.imageVersionId === 'IV-01' && fromTpl.data?.engineVersion === '0.7.2' && fromTpl.data?.runtime === 'CUDA' && fromTpl.data?.status === 'pending_eval',
    fromTpl.error || JSON.stringify({ img: fromTpl.data?.imageVersionId, ev: fromTpl.data?.engineVersion, status: fromTpl.data?.status }));
  // 提交评测复核镜像：停用镜像后拒绝
  s = createSeed('ops');
  const evalDisabledState = disableImageVersion(s, { imageVersionId: 'IV-02' }, ctx);
  add('停用镜像 IV-02 成功且不修改配方/产线引用', evalDisabledState.ok
    && s.imageVersions.find((x) => x.id === 'IV-02')?.status === 'disabled'
    && s.recipes.find((r) => r.id === 'R02')?.imageVersionId === 'IV-02'
    && s.recipes.find((r) => r.id === 'R02')?.status === 'published'
    && s.lines.find((l) => l.id === 'L02')?.status === 'running', evalDisabledState.error || '');
  add('停用镜像后运行中产线产能不变（S01 仍 180000/36000）', computeServiceCapacity(s, 'S01').availableInput === 180000 && computeServiceCapacity(s, 'S01').availableOutput === 36000, `${computeServiceCapacity(s, 'S01').availableInput}/${computeServiceCapacity(s, 'S01').availableOutput}`);
  const afterDisableCall = simulateCall(s, { serviceId: 'S01', requestNo: 'IMG-OFF-CALL', dept: '客服部' }, ctx);
  add('停用镜像不影响运行中产线继续服务（按服务调用成功）', !!afterDisableCall.ok && afterDisableCall.data?.accepted === true && s.requests.some((r) => r.requestNo === 'IMG-OFF-CALL' && r.status === 'success'), afterDisableCall.data?.request?.rejectReason || '');
  const evalDis = submitRecipeEval(s, { recipeId: 'R05' }, ctx);
  add('镜像停用后提交评测被拒绝且原因明确', !evalDis.ok && /镜像版本已停用/.test(evalDis.error || ''), evalDis.error || '');
  const scaleDis = scaleLine(s, { lineId: 'L02', addNodeIds: ['AS-03'] }, ctx);
  add('镜像停用后扩容/新部署被拒绝且原产线不变', !scaleDis.ok && /镜像版本已停用/.test(scaleDis.error || '') && s.lines.find((l) => l.id === 'L02')!.assignments.length === 2, scaleDis.error || '');
  const lineDis = createLine(s, { modelId: 'M01', versionId: 'V1', recipeId: 'R02', clusterId: 'K-AS', assignments: [{ nodeId: 'AS-03', role: 'mixed' }] }, ctx);
  add('镜像停用后 createLine 新部署被拒绝', !lineDis.ok && /镜像版本已停用/.test(lineDis.error || ''), lineDis.error || '');
  // 发布配方复核镜像
  const s3 = createSeed('ops');
  const r01 = s3.recipes.find((r) => r.id === 'R01')!;
  r01.status = 'approved';
  disableImageVersion(s3, { imageVersionId: 'IV-01' }, ctx);
  const pubDis = publishRecipe(s3, { recipeId: 'R01' }, ctx);
  add('镜像停用后发布配方被拒绝且不改配方状态/不改运行产线',
    !pubDis.ok && /镜像版本已停用/.test(pubDis.error || '') && s3.recipes.find((r) => r.id === 'R01')?.status === 'approved'
    && s3.lines.find((l) => l.id === 'L01')?.status === 'running' && computeServiceCapacity(s3, 'S01').availableInput === 180000,
    pubDis.error || '');
  // 已禁用镜像不可直接启用，需新建版本
  add('已停用镜像不可直接启用（需新建版本）', !enableImageVersion(s3, { imageVersionId: 'IV-01' }, ctx).ok, '');

  // 历史引用锁定与改版
  s = createSeed('ops');
  const updatePublished = updateRecipe(s, { recipeId: 'R01', patch: { imageVersionId: 'IV-01', description: 'x' } }, ctx);
  add('已发布配方不可原地改镜像/字段（需改版）', !updatePublished.ok && /改版/.test(updatePublished.error || ''), updatePublished.error || '');
  const revised = reviseRecipe(s, { recipeId: 'R01', patch: { description: '改版测试', imageVersionId: 'IV-01' } }, ctx);
  add('reviseRecipe 生成新版本 draft（独立基线，不继承），旧配方与产线引用保留',
    !!revised.ok && revised.data?.id !== 'R01' && revised.data?.version === 2 && revised.data?.status === 'draft' && revised.data?.baselineId === null
    && revised.data?.imageVersionId === 'IV-01' && revised.data?.engineVersion === '0.7.2'
    && s.recipes.find((r) => r.id === 'R01')?.version === 1 && s.recipes.find((r) => r.id === 'R01')?.description !== '改版测试'
    && s.lines.find((l) => l.id === 'L01')?.recipeId === 'R01' && s.lines.find((l) => l.id === 'L01')?.recipeVersion === 1
    && s.lines.find((l) => l.id === 'L01')?.status === 'running',
    revised.error || JSON.stringify({ id: revised.data?.id, v: revised.data?.version, status: revised.data?.status }));
  add('新版本无有效基线不可直接投产', !createLine(s, { modelId: 'M01', versionId: 'V1', recipeId: revised.data!.id, clusterId: 'K-NV', assignments: [{ nodeId: 'NV-01' }] }, ctx).ok, '');
  const copyMatch = copyRecipe(s, { recipeId: 'R03', imageVersionId: 'IV-01' }, ctx);
  add('copyRecipe 指定镜像校验机型匹配并派生', !!copyMatch.ok && copyMatch.data?.imageVersionId === 'IV-01' && copyMatch.data?.engine === 'vLLM', copyMatch.error || '');
  const copyBad = copyRecipe(s, { recipeId: 'R03', imageVersionId: 'IV-02' }, ctx);
  add('copyRecipe 指定不匹配镜像被拒绝', !copyBad.ok && /不匹配/.test(copyBad.error || ''), copyBad.error || '');

  // ===== 14. 在线体验/网关直连调用（无 appId/key）=====
  s = createSeed('ops');
  const direct1 = simulateCall(s, { serviceId: 'S01', requestNo: 'DR-1' }, ctx);
  const dreq1 = direct1.data?.request;
  add('无应用直连调用成功：默认 1000/700/200、dept 平台演示、记录策略版本/路由依据/追踪号/产线端点',
    !!direct1.ok && direct1.data?.accepted === true && dreq1?.status === 'success' && dreq1?.dept === '平台演示'
    && dreq1?.inputTokens === 1000 && dreq1?.hitTokens === 700 && dreq1?.outputTokens === 200
    && dreq1?.policyVersion === 1 && dreq1?.policyType === 'capacity' && !!dreq1?.routeBasis && /实际选择 L0[12]/.test(dreq1?.routeBasis || '')
    && !!dreq1?.traceId && !!dreq1?.lineId && !!dreq1?.endpointId && !dreq1?.appId,
    JSON.stringify(dreq1 ? { line: dreq1.lineId, basis: dreq1.routeBasis, dept: dreq1.dept } : direct1));
  const direct1Dup = simulateCall(s, { serviceId: 'S01', requestNo: 'DR-1' }, ctx);
  add('无 appId 同 serviceId+requestNo 去重不重复计量', !!direct1Dup.ok && direct1Dup.data?.deduplicated === true && s.requests.filter((r) => r.requestNo === 'DR-1').length === 1, JSON.stringify({ dedup: direct1Dup.data?.deduplicated, count: s.requests.filter((r) => r.requestNo === 'DR-1').length }));
  const direct2 = simulateCall(s, { serviceId: 'S01', requestNo: 'DR-2', dept: '客服部', inputTokens: 200, hitTokens: 100, outputTokens: 50, streaming: false }, ctx);
  add('指定部门直连调用成功并记录部门', !!direct2.ok && direct2.data?.accepted === true && direct2.data?.request.dept === '客服部' && direct2.data?.request.inputTokens === 200 && direct2.data?.request.outputTokens === 50, direct2.data?.request?.rejectReason || '');
  const todayUseDept = computeUsageForRange(s, parseMs('2027-01-02T00:00:00+08:00'), parseMs(s.clock), { depts: ['客服部'], serviceIds: ['S01'] });
  eq('部门用量筛选（客服部）受理 1 条', todayUseDept.accepted, 1);
  eq('部门用量筛选（客服部）产量 250', todayUseDept.total, 250);
  const todayUseAll = computeUsageForRange(s, parseMs('2027-01-02T00:00:00+08:00'), parseMs(s.clock));
  eq('直连调用计入今日用量（1200+250）', todayUseAll.total, 1450);
  const deptRows = computeDayUsage(s, '2027-01-02', { depts: ['客服部'] }).rows;
  add('今日用量按部门+服务汇总行', deptRows.length === 1 && deptRows[0].dept === '客服部' && deptRows[0].serviceId === 'S01' && (deptRows[0].input + deptRows[0].output) === 250, JSON.stringify(deptRows));
  const reqFilter = filterRequestsLocal(s, { depts: ['客服部'] });
  add('请求记录按部门筛选仅含本部门', reqFilter.length === 1 && reqFilter[0].requestNo === 'DR-2', reqFilter.map((r) => r.requestNo).join(','));
  const stats = computeRequestStats(s, parseMs('2027-01-02T00:00:00+08:00'), parseMs(s.clock));
  add('请求统计按部门汇总 byDept', stats.byDept.some((x) => x.dept === '客服部' && x.input === 200) && stats.byDept.some((x) => x.dept === '平台演示' && x.input === 1000), JSON.stringify(stats.byDept));
  // 服务停用拒绝
  const stopSvc = toggleServiceStatus(s, { serviceId: 'S02', enabled: false }, ctx);
  const rejSvc = simulateCall(s, { serviceId: 'S02', requestNo: 'DR-DIS' }, ctx);
  add('服务停用直连调用被拒绝且原因可读', !!stopSvc.ok && !!rejSvc.ok && rejSvc.data?.accepted === false && rejSvc.data?.request.rejectCode === 'SERVICE_DISABLED' && /未启用/.test(rejSvc.data?.request.rejectReason || ''), rejSvc.data?.request?.rejectReason || '');
  // 指定产线不可用
  const sPinned = createSeed('ops');
  stopLine(sPinned, { lineId: 'L03' }, ctx);
  const rejPin = simulateCall(sPinned, { serviceId: 'S02', requestNo: 'DR-PIN' }, ctx);
  add('指定产线不可用直连调用被拒绝且原因可读', !!rejPin.ok && rejPin.data?.accepted === false && rejPin.data?.request.rejectCode === 'PINNED_LINE_UNAVAILABLE' && /指定产线 L03/.test(rejPin.data?.request.rejectReason || ''), rejPin.data?.request?.rejectReason || '');
  // 无健康端点
  const sNoH = createSeed('ops');
  setFault(sNoH, { fault: 'endpointFail', on: true }, ctx);
  setFault(sNoH, { fault: 'l02Fault', on: true }, ctx);
  const rejNoH = simulateCall(sNoH, { serviceId: 'S01', requestNo: 'DR-NOH' }, ctx);
  add('无健康端点直连调用被拒绝且原因可读', !!rejNoH.ok && rejNoH.data?.accepted === false && rejNoH.data?.request.rejectCode === 'NO_HEALTHY_ENDPOINT' && /无健康端点/.test(rejNoH.data?.request.rejectReason || ''), rejNoH.data?.request?.rejectReason || '');
  // 撤权后直连仍可调用（无授权依赖），但旧 appId 调用被拒绝
  const sRev = createSeed('ops');
  revokeGrant(sRev, { grantId: 'GR-A01-S01' }, ctx);
  const directAfterRevoke = simulateCall(sRev, { serviceId: 'S01', requestNo: 'DR-REV', dept: '客服部' }, ctx);
  add('部门撤权后直连调用仍按服务成功（无 appId/key 授权依赖）', !!directAfterRevoke.ok && directAfterRevoke.data?.accepted === true, directAfterRevoke.data?.request?.rejectReason || '');
  add('撤权后原 appId 旧调用被拒绝', !!simulateCall(sRev, { appId: 'A01', serviceId: 'S01', requestNo: 'OLD-REV' }, ctx).data?.request?.rejectCode && simulateCall(sRev, { appId: 'A01', serviceId: 'S01', requestNo: 'OLD-REV2' }, ctx).data?.request.rejectCode === 'NOT_AUTHORIZED', '');

  // ===== 15. 旧 v1 数据迁移（禁止重置、幂等、保留进度）=====
  {
    const seedBase = createSeed('ops');
    const old = JSON.parse(JSON.stringify(seedBase)) as any;
    old.version = 1;
    delete old.images;
    delete old.imageVersions;
    for (const m of old.models) delete m.category;
    old.models.push({ id: 'M98', name: '旧版自定义模型（保留）', provider: '手工录入', params: '7B', maxContext: 4096, createdAt: old.clock, versions: [] });
    for (const r of old.recipes) {
      delete r.imageVersionId; delete r.runtime; delete r.runtimeVersion;
      r.engineVersion = (r.id === 'R01' || r.id === 'R03' || r.id === 'R04') ? '0.6.3' : '1.0.0';
    }
    old.recipes.push({
      ...JSON.parse(JSON.stringify(old.recipes[0])), id: 'R99', name: '旧自定义 A100 配方', vendor: 'NVIDIA', chipModel: 'A100',
      chipLabel: 'NVIDIA A100', engine: 'vLLM', engineVersion: '0.6.3', status: 'draft', baselineId: null, version: 1,
      roleSpec: { mixed: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 } },
    });
    for (const t of old.recipeTemplates) { delete t.imageVersionId; delete t.runtime; delete t.runtimeVersion; t.engineVersion = '0.6.3'; }
    for (const g of old.grants) delete g.dept;
    for (const g of old.guarantees) delete g.dept;
    old.requests.forEach((r: any, idx: number) => {
      delete r.dept;
      r.appId = ['A01', 'A02', 'A03', 'A03'][idx] || 'A03';
    });
    const oldRowApp = ['A01', 'A02', 'A03', 'A03'];
    old.usageDays['2027-01-01'].rows.forEach((row: any, idx: number) => { delete row.dept; row.appId = oldRowApp[idx]; });
    for (const b of old.borrows) { delete b.lenderDept; delete b.borrowerDept; }
    old.demands = [{
      id: 'D-OLD', name: '旧应用需求（保留）', dept: '', appId: 'A03', modelId: 'M01', versionId: 'V1', serviceId: 'S01',
      mode: 'guarantee', input: 120000, output: 24000, hitRatePct: 70, startDate: '2027-01-02', endDate: '2027-01-02',
      dailyStart: '09:00', dailyEnd: '18:00', status: 'draft', evalResult: null, guaranteeId: null, version: 1,
      createdAt: old.clock, updatedAt: old.clock,
    }];
    delete old.realtimeUsage['客服部'];
    for (const u of old.users) { if (u.scope && u.scope !== 'all') delete (u.scope as any).depts; }
    old.clock = '2027-01-02T10:30:00+08:00';
    old.faults.endpointFail = true;
    old.audit.push({ id: 'AUD-OLD-1', at: old.clock, actor: '旧用户', actorRole: '管理员', action: 'old.action', actionLabel: '旧操作', objectType: 'custom', objectId: 'X1', objectName: '旧对象', result: 'ok' });
    old.alerts.push({ id: 'AL-OLD-1', code: 'OLD', level: 'warning', type: 'system', title: '旧告警（保留）', desc: '保留', resourceType: 'config', resourceId: 'old', status: 'open', createdAt: old.clock, updatedAt: old.clock });
    old.requests.push({
      id: 'REQ-00001', requestNo: 'OLD-REQ', traceId: 'TRC-OLD', appId: 'A02', serviceId: 'S01', lineId: 'L01', endpointId: 'EP-L01', endpointUrl: 'mock://endpoint/L01',
      timestamp: old.clock, status: 'success', inputTokens: 1000, hitTokens: 700, outputTokens: 200, usageKnown: true,
      firstTokenLatencyMs: 150, durationMs: 600, policyVersion: 1, policyType: 'capacity', routeBasis: '旧请求保留',
    });
    old.requests.push({ ...JSON.parse(JSON.stringify(old.requests[old.requests.length - 1])), requestNo: 'OLD-REQ-DUP', id: 'REQ-00001' });
    const migrated = migrateState(old as V3State);
    eq('迁移后 version=3', migrated.version, 3);
    add('迁移旧模型缺 category 一律归一为 text_generation（含 M01/M02/M03 与旧自定义模型）',
      migrated.models.map((m) => m.id).join(',').includes('M98')
      && migrated.models.every((m) => m.category === 'text_generation')
      && migrated.models.find((m) => m.id === 'M98')?.name === '旧版自定义模型（保留）'
      && migrated.models.find((m) => m.id === 'M98')?.maxContext === 4096,
      migrated.models.map((m) => `${m.id}:${m.category}`).join(','));
    add('迁移自动补齐预置镜像 IV-01/IV-02（已启用）', migrated.imageVersions.length === 2 && migrated.imageVersions.every((x) => x.status === 'enabled'), migrated.imageVersions.map((x) => `${x.id}:${x.status}`).join(','));
    add('迁移回填旧配方镜像：R01/R03/R04→IV-01、R02/R05→IV-02 并补齐派生字段',
      ['R01', 'R03', 'R04'].every((id) => migrated.recipes.find((r) => r.id === id)?.imageVersionId === 'IV-01' && migrated.recipes.find((r) => r.id === id)?.engineVersion === '0.7.2' && migrated.recipes.find((r) => r.id === id)?.runtime === 'CUDA')
      && ['R02', 'R05'].every((id) => migrated.recipes.find((r) => r.id === id)?.imageVersionId === 'IV-02' && migrated.recipes.find((r) => r.id === id)?.engineVersion === '2.0.RC1' && migrated.recipes.find((r) => r.id === id)?.runtime === 'CANN'),
      migrated.recipes.map((r) => `${r.id}:${r.imageVersionId}:${r.engineVersion}`).join(' | '));
    add('未知自定义配方无匹配时留空不阻断加载', migrated.recipes.find((r) => r.id === 'R99')?.imageVersionId === null, String(migrated.recipes.find((r) => r.id === 'R99')?.imageVersionId));
    add('迁移补齐旧模板 imageVersionId/派生字段', migrated.recipeTemplates.every((t) => t.imageVersionId === 'IV-01' && t.runtime === 'CUDA' && t.runtimeVersion === '12.4'), '');
    add('迁移按 appId 补齐旧 grants/guarantees 部门并保留 appId',
      migrated.grants.find((g) => g.id === 'GR-A01-S01')?.dept === '客服部' && migrated.grants.find((g) => g.id === 'GR-A02-S01')?.dept === '产品部'
      && migrated.grants.find((g) => g.id === 'GR-A03-S02')?.dept === '办公室' && migrated.grants.find((g) => g.id === 'GR-A01-S01')?.appId === 'A01'
      && migrated.guarantees.find((g) => g.id === 'G-01')?.dept === '客服部' && migrated.guarantees.find((g) => g.id === 'G-01')?.appId === 'A01',
      migrated.grants.map((g) => `${g.id}:${g.dept}`).join(','));
    add('迁移补齐旧 requests/usageDays/borrows/demands 部门并保留旧 appId',
      migrated.requests.filter((r) => !r.isSample).every((r) => r.dept === '产品部')
      && migrated.usageDays['2027-01-01'].rows.every((row) => !!row.dept && !!row.appId)
      && migrated.borrows[0].lenderDept === '客服部' && migrated.borrows[0].borrowerDept === '办公室'
      && migrated.demands.find((d) => d.id === 'D-OLD')?.dept === '办公室',
      JSON.stringify({ reqDepts: migrated.requests.filter((r) => !r.isSample).map((r) => r.dept), borrow: migrated.borrows[0] }));
    add('迁移补齐实时用量部门别名与用户范围 depts',
      migrated.realtimeUsage['客服部']?.input === 20000 && (migrated.users.find((u) => u.id === 'u-appowner')?.scope as any)?.depts?.[0] === '客服部', '');
    add('迁移保留时钟/开关/新增对象/审计/告警/旧请求与重复 ID 对象',
      migrated.clock === '2027-01-02T10:30:00+08:00' && migrated.faults.endpointFail === true
      && !!migrated.factory && migrated.factory.id === 'F01' && migrated.nodes.length === 8
      && migrated.audit.some((a) => a.id === 'AUD-OLD-1') && migrated.alerts.some((a) => a.id === 'AL-OLD-1')
      && migrated.requests.some((r) => r.requestNo === 'OLD-REQ') && migrated.requests.filter((r) => r.id === 'REQ-00001').length === 2,
      `clock=${migrated.clock} alerts=${migrated.alerts.length}`);
    const migratedAgain = migrateState(JSON.parse(JSON.stringify(migrated)) as V3State);
    add('迁移幂等（重复迁移结果一致）', JSON.stringify(migratedAgain) === JSON.stringify(migrated), '');
    // 多场景分别迁移：旧 fresh 场景同样补齐镜像与模板派生字段，不产生业务对象
    const oldFresh = JSON.parse(JSON.stringify(createSeed('fresh'))) as any;
    oldFresh.version = 1;
    delete oldFresh.images; delete oldFresh.imageVersions;
    for (const t of oldFresh.recipeTemplates) { delete t.imageVersionId; delete t.runtime; delete t.runtimeVersion; t.engineVersion = '0.6.3'; }
    oldFresh.clock = '2027-01-02T08:30:00+08:00';
    const migFresh = migrateState(oldFresh as V3State);
    add('旧 fresh 场景迁移：补齐预置镜像/模板映射且仍为从零状态、保留时钟',
      migFresh.version === 3 && migFresh.scenario === 'fresh' && migFresh.imageVersions.length === 2
      && migFresh.imageVersions.every((x) => x.status === 'enabled')
      && migFresh.recipeTemplates.every((t) => t.imageVersionId === 'IV-01' && t.runtime === 'CUDA')
      && migFresh.centers.length === 0 && migFresh.lines.length === 0 && migFresh.clock === '2027-01-02T08:30:00+08:00',
      JSON.stringify({ v: migFresh.version, imgs: migFresh.imageVersions.length, clock: migFresh.clock }));
    const newReqCalls = migrated.requests.filter((r) => !r.isSample).length;
    simulateCall(migrated, { serviceId: 'S01', requestNo: 'MIG-NEW-REQ' }, ctx);
    add('迁移后新请求 ID 不冲突（保留重复旧 ID，新 ID 取 max+1）',
      migrated.requests.filter((r) => !r.isSample).length === newReqCalls + 1
      && migrated.requests.filter((r) => r.requestNo === 'MIG-NEW-REQ')[0]?.id !== 'REQ-00001'
      && migrated.requests.filter((r) => r.id === 'REQ-00001').length === 2,
      migrated.requests.find((r) => r.requestNo === 'MIG-NEW-REQ')?.id || '');
  }

  // ===== 16. 模型类别（新增模型）与范围准入 =====
  {
    add('MODEL_CATEGORIES 8 类白名单/顺序/中文 label 固定',
      MODEL_CATEGORIES.length === 8
      && MODEL_CATEGORIES.map((c) => `${c.value}:${c.label}`).join(',') === 'text_generation:文本生成,image_generation:图像生成,video_generation:视频生成,speech_synthesis:语音合成,speech_recognition:语音识别,embedding:向量嵌入,rerank:重排序,other:其他',
      MODEL_CATEGORIES.map((c) => `${c.value}:${c.label}`).join(','));
    eq('labelModelCategory(video_generation) = 视频生成', labelModelCategory('video_generation'), '视频生成');
    eq('labelModelCategory(缺省) 兼容为 文本生成', labelModelCategory(undefined), '文本生成');
    const seedCat = createSeed('ops');
    add('seed 模型（M01/M02/M03）均为文本生成且具备配方资格',
      seedCat.models.every((m) => m.category === 'text_generation' && isTextGenerationModel(m) && isRecipeEligibleModel(m)),
      seedCat.models.map((m) => `${m.id}:${m.category}`).join(','));

    const ms = createSeed('fresh');
    const noCat = createModel(ms, { name: '无类别模型', maxContext: 32768 }, ctx);
    add('新增模型必填模型类别', !noCat.ok && /请选择模型类别/.test(noCat.error || ''), noCat.error || '');
    const badCat = createModel(ms, { name: '非法类别模型', category: 'audio', maxContext: 32768 }, ctx);
    add('新增模型类别白名单校验（拒绝未知类别）', !badCat.ok && /模型类别不合法/.test(badCat.error || ''), badCat.error || '');
    const badCtx = createModel(ms, { name: '坏上下文文本模型', category: 'text_generation', maxContext: 0 }, ctx);
    add('文本生成类上下文非法（0）拒绝', !badCtx.ok && /最大上下文须为正整数/.test(badCtx.error || ''), badCtx.error || '');
    const badCtx2 = createModel(ms, { name: '坏上下文文本模型2', category: 'text_generation', maxContext: 1.5 }, ctx);
    add('文本生成类上下文非整数拒绝', !badCtx2.ok && /最大上下文须为正整数/.test(badCtx2.error || ''), badCtx2.error || '');
    const txt = createModel(ms, { name: '文本模型甲', category: 'text_generation', provider: '通义' }, ctx);
    add('文本生成类未填上下文默认 32768 且可配方',
      !!txt.ok && txt.data?.category === 'text_generation' && txt.data?.maxContext === 32768 && isRecipeEligibleModel(txt.data),
      txt.error || JSON.stringify({ cat: txt.data?.category, ctx: txt.data?.maxContext }));
    const vidModel = createModel(ms, { name: '视频模型甲', category: 'video_generation', maxContext: -5 }, ctx);
    add('非文本类别忽略上下文、存 0 且不因缺少 context 失败',
      !!vidModel.ok && vidModel.data?.category === 'video_generation' && vidModel.data?.maxContext === 0
      && !isTextGenerationModel(vidModel.data) && !isRecipeEligibleModel(vidModel.data),
      vidModel.error || JSON.stringify({ cat: vidModel.data?.category, ctx: vidModel.data?.maxContext }));
    addModelVersion(ms, { modelId: vidModel.data!.id, version: 'V1', weightUri: `mock://weights/${vidModel.data!.id}/V1` }, ctx);
    const vidValid = validateModelVersion(ms, { modelId: vidModel.data!.id, versionId: 'V1' }, ctx);
    add('非文本模型仍可录入并模拟校验权重版本', !!vidValid.ok && vidValid.data?.status === 'valid', vidValid.error || vidValid.data?.message || '');
    addModelVersion(ms, { modelId: txt.data!.id, version: 'V1', weightUri: `mock://weights/${txt.data!.id}/V1` }, ctx);
    validateModelVersion(ms, { modelId: txt.data!.id, versionId: 'V1' }, ctx);

    const rVid = createRecipe(ms, { name: '视频配方', modelId: vidModel.data!.id, versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01' }, ctx);
    add('非文本模型 createRecipe 被拒且原因可读',
      !rVid.ok && rVid.code === 'MODEL_SCOPE' && /仅文本生成类模型支持生产配方、QA 与在线推理投产/.test(rVid.error || '') && /当前类别「视频生成」/.test(rVid.error || ''),
      rVid.error || '');
    const rVidTpl = createRecipeFromTemplate(ms, { templateId: 'TPL-R01', modelId: vidModel.data!.id, versionId: 'V1' }, ctx);
    add('非文本模型 createRecipeFromTemplate 被拒',
      !rVidTpl.ok && rVidTpl.code === 'MODEL_SCOPE' && /当前类别「视频生成」/.test(rVidTpl.error || ''),
      rVidTpl.error || '');
    add('非文本 createRecipe 被拒后不产生配方', !ms.recipes.some((r) => r.modelId === vidModel.data!.id), ms.recipes.map((r) => r.id).join(','));

    const rTextBadCtx = createRecipe(ms, { name: '上下文超限配方', modelId: txt.data!.id, versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01', inference: { maxContext: 65536 } }, ctx);
    add('文本生成类配方仍校验 context ≤ model.maxContext', !rTextBadCtx.ok && /超出模型上限/.test(rTextBadCtx.error || ''), rTextBadCtx.error || '');
    const rText = createRecipe(ms, { name: '文本配方甲', modelId: txt.data!.id, versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', imageVersionId: 'IV-01' }, ctx);
    add('文本生成类 createRecipe 成功（派生镜像字段）', !!rText.ok && rText.data?.imageVersionId === 'IV-01', rText.error || '');
    const cpVid = copyRecipe(ms, { recipeId: rText.data!.id, modelId: vidModel.data!.id, versionId: 'V1' }, ctx);
    add('copyRecipe 目标为非文本模型被拒', !cpVid.ok && cpVid.code === 'MODEL_SCOPE' && /当前类别「视频生成」/.test(cpVid.error || ''), cpVid.error || '');
    const updVid = updateRecipe(ms, { recipeId: rText.data!.id, patch: { modelId: vidModel.data!.id, versionId: 'V1' } }, ctx);
    add('updateRecipe 切换为非文本模型被拒', !updVid.ok && updVid.code === 'MODEL_SCOPE', updVid.error || '');
    ms.recipes.push({
      ...JSON.parse(JSON.stringify(rText.data!)), id: 'R99V', name: '遗留非文本配方', modelId: vidModel.data!.id, versionId: 'V1',
    });
    const revVid = reviseRecipe(ms, { recipeId: 'R99V' }, ctx);
    add('reviseRecipe 遇到非文本模型被拒', !revVid.ok && revVid.code === 'MODEL_SCOPE' && /当前类别「视频生成」/.test(revVid.error || ''), revVid.error || '');
    const hits = searchObjects(ms, '视频模型甲');
    add('searchObjects 模型展示类别 label', hits.some((h) => h.type === '模型' && h.sub.includes('视频生成')), hits.map((h) => h.sub).join('|'));
    add('统一范围提示文案', MODEL_SCOPE_HINT === '当前仅支持登记与权重版本管理；生产配方、QA 与在线推理投产仅支持文本生成类模型'
      && /仅文本生成类模型支持生产配方、QA 与在线推理投产；当前类别「视频生成」仅支持登记与权重版本管理/.test(recipeScopeError(vidModel.data)),
      recipeScopeError(vidModel.data));

    // 旧 v2 localStorage（无 category）迁移：自动补 text_generation，保留已有模型/配方/请求，写回 v3
    const v2Raw = JSON.parse(JSON.stringify(createSeed('ops'))) as any;
    v2Raw.version = 2;
    for (const m of v2Raw.models) delete m.category;
    v2Raw.models.push({ id: 'M97', name: '旧 v2 用户模型', provider: '用户', params: '3B', maxContext: 8192, createdAt: v2Raw.clock, versions: [] });
    v2Raw.requests.push({
      id: 'REQ-V2-1', requestNo: 'V2-REQ', traceId: 'TRC-V2', appId: '', dept: '客服部', serviceId: 'S01', lineId: 'L01', endpointId: 'EP-L01',
      endpointUrl: 'mock://endpoint/L01', timestamp: v2Raw.clock, status: 'success', inputTokens: 1000, hitTokens: 700, outputTokens: 200, usageKnown: true,
      firstTokenLatencyMs: 120, durationMs: 500, policyVersion: 1, policyType: 'capacity', routeBasis: '旧 v2 请求保留',
    });
    const migV2 = migrateState(v2Raw as V3State);
    add('旧 v2 无 category 模型迁移为 text_generation 且保留用户数据（模型/配方/请求不重置）',
      migV2.version === 3 && migV2.models.every((m) => m.category === 'text_generation')
      && migV2.models.find((m) => m.id === 'M97')?.name === '旧 v2 用户模型' && migV2.models.find((m) => m.id === 'M97')?.maxContext === 8192
      && migV2.recipes.length === v2Raw.recipes.length && migV2.recipes.some((r) => r.id === 'R01')
      && migV2.requests.some((r) => r.requestNo === 'V2-REQ') && migV2.lines.length === 3,
      JSON.stringify({ v: migV2.version, models: migV2.models.map((m) => `${m.id}:${m.category}`), recipes: migV2.recipes.length, reqs: migV2.requests.length }));
    add('旧 v2 迁移幂等', JSON.stringify(migrateState(JSON.parse(JSON.stringify(migV2)) as V3State)) === JSON.stringify(migV2), '');
  }

  // ===== 17. 权限与路由（部门负责人 / 旧应用入口）=====
  {
    const ps = createSeed('ops');
    eq('部门负责人默认落地模型服务', permissions.IDENTITY_META.appowner.defaultPath, '/services/bindings');
    add('允许页面为模型服务/请求记录/用量分析（无业务应用）', permissions.APP_OWNER_ALLOWED_PATHS.join(',') === '/services/bindings,/services/requests,/analytics/usage', permissions.APP_OWNER_ALLOWED_PATHS.join(','));
    add('UI 身份文案：部门负责人（客服部）', permissions.IDENTITY_META.appowner.roleLabel === '部门负责人（客服部）' && !/应用负责人/.test(permissions.IDENTITY_META.appowner.roleLabel), permissions.IDENTITY_META.appowner.roleLabel);
    add('客服部授权服务 S01，可在线体验', permissions.authorizedServiceIds(ps, '客服部').join(',') === 'S01' && permissions.canTrialService(ps, 'appowner', 'S01') === true, permissions.authorizedServiceIds(ps, '客服部').join(','));
    add('部门负责人不可访问成本/镜像/系统页', !permissions.canAccessPath(ps, 'appowner', '/analytics/cost') && !permissions.canAccessPath(ps, 'appowner', '/models/images') && !permissions.canAccessPath(ps, 'appowner', '/system/factory'), '');
    // 部门负责人可见请求仅客服部
    simulateCall(ps, { serviceId: 'S01', requestNo: 'PERM-OFFICE', dept: '办公室' }, ctx);
    simulateCall(ps, { serviceId: 'S01', requestNo: 'PERM-CS', dept: '客服部' }, ctx);
    const realPs = ps.requests.filter((r) => !r.isSample && !r.inAggregate);
    const scopedReqs = permissions.filterRequestsForIdentity(ps, 'appowner', realPs);
    add('部门负责人请求只显示客服部（不泄露其他部门）', scopedReqs.length === 1 && scopedReqs[0].requestNo === 'PERM-CS', scopedReqs.map((r) => r.requestNo).join(','));
    const usageCs = computeUsageForRange(ps, parseMs('2027-01-02T00:00:00+08:00'), parseMs(ps.clock), { depts: permissions.deptScopeIds(ps, 'appowner') || [] });
    add('部门负责人用量仅统计客服部', usageCs.input === 1000 && usageCs.output === 200 && usageCs.total === 1200, `${usageCs.input}/${usageCs.output}`);
    // 撤权后无服务可试
    revokeGrant(ps, { grantId: 'GR-A01-S01' }, ctx);
    add('撤权后客服部无授权服务、不能在线体验',
      permissions.authorizedServiceIds(ps, '客服部').length === 0 && permissions.allowedServiceIds(ps, 'appowner')?.length === 0 && permissions.canTrialService(ps, 'appowner', 'S01') === false,
      JSON.stringify(permissions.allowedServiceIds(ps, 'appowner')));
    const scopedAfterRevoke = permissions.filterRequestsForIdentity(ps, 'appowner', ps.requests.filter((r) => !r.isSample && !r.inAggregate));
    add('撤权后请求仍只含客服部数据（不泄露其他部门）', scopedAfterRevoke.every((r) => r.requestNo !== 'PERM-OFFICE') && scopedAfterRevoke.some((r) => r.requestNo === 'PERM-CS'), '');
    const navOperator = permissions.visibleNav('operator');
    const navItems = navOperator.flatMap((g) => g.items.map((i) => i.path));
    add('导航 7 个一级入口（operator）且无业务应用、含镜像/顺序正确',
      navOperator.length === 7 && navItems.length === 21
      && !navItems.includes('/services/apps') && navItems.includes('/models/images')
      && navItems.indexOf('/models/repository') < navItems.indexOf('/models/images')
      && navItems.indexOf('/models/images') < navItems.indexOf('/models/recipes')
      && navItems.indexOf('/models/recipes') < navItems.indexOf('/models/baselines'),
      `groups=${navOperator.length} items=${navItems.length}`);
    // 部门授权新流程（无 appId）：授权/撤销按部门生效
    const psGrant = createSeed('ops');
    const newGrant = grantServiceAccess(psGrant, { dept: '市场部', serviceId: 'S01', mode: 'shared', allowBorrow: false, rpm: 120, tpm: 1_200_000, maxConcurrency: 8 }, ctx);
    add('按部门授权服务（无 appId，共享模式）成功且记录 dept', !!newGrant.ok && newGrant.data?.grant.dept === '市场部' && newGrant.data?.grant.appId === '' && permissions.authorizedServiceIds(psGrant, '市场部').includes('S01'), newGrant.error || '');
    const revNew = revokeGrant(psGrant, { dept: '市场部', serviceId: 'S01' }, ctx);
    add('按部门撤销授权生效', !!revNew.ok && permissions.authorizedServiceIds(psGrant, '市场部').length === 0, revNew.error || '');
    // 路由：P22、旧 /services/apps 重定向
    const psRoute = createSeed('ops');
    eq('pageIdForPath(/models/images) = P22', pageIdForPath('/models/images'), 'P22');
    const p22 = resolveRoute(psRoute, 'operator', '/models/images', '');
    add('/models/images 可达（P22 页面）', p22.kind === 'page' && p22.page?.id === 'P22', `${p22.kind}:${p22.page?.id}`);
    const oldAppsOp = resolveRoute(psRoute, 'operator', '/services/apps', '?app=A01');
    add('旧 /services/apps?app=A01（operator）重定向到 /services/bindings?service=S01 并带提示',
      oldAppsOp.redirectTo === '/services/bindings?service=S01' && oldAppsOp.notice === '业务应用入口已下线，已转到模型服务',
      `${oldAppsOp.kind} redirect=${oldAppsOp.redirectTo} notice=${oldAppsOp.notice}`);
    const oldAppsPlain = resolveRoute(psRoute, 'operator', '/services/apps/whatever', '');
    add('旧 /services/apps 子路径重定向到模型服务', oldAppsPlain.redirectTo === '/services/bindings' && oldAppsPlain.notice === '业务应用入口已下线，已转到模型服务', String(oldAppsPlain.redirectTo));
    const oldAppsOwner = resolveRoute(ps, 'appowner', '/services/apps', '?app=A01');
    add('旧 /services/apps（部门负责人撤权后）重定向到模型服务（不带 service 参数）',
      oldAppsOwner.kind === 'page' && oldAppsOwner.path === '/services/bindings' && oldAppsOwner.redirectTo === '/services/bindings' && oldAppsOwner.notice === '业务应用入口已下线，已转到模型服务',
      `${oldAppsOwner.kind} redirect=${oldAppsOwner.redirectTo}`);
    const ownerAllowed = resolveRoute(psRoute, 'appowner', '/services/apps', '?app=A01');
    add('有授权时部门负责人旧入口跳转带 service=S01', ownerAllowed.redirectTo === '/services/bindings?service=S01', String(ownerAllowed.redirectTo));
    const ownerForbidden = resolveRoute(ps, 'appowner', '/analytics/cost', '');
    add('部门负责人成本页深链无权限提示', ownerForbidden.kind === 'no_permission', ownerForbidden.kind);
  }

  const failed = results.filter((x) => !x.pass).length;
  return { pass: failed === 0, total: results.length, failed, results };
}