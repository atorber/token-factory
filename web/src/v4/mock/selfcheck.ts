/**
 * V4 纯函数/隔离自检（浏览器 window.__v4SelfCheck()）。
 * 覆盖：两场景隔离/重置/刷新键、ops 06 容量/成本/单位成本/零处理量/故障/到期、fresh 空态、权限。
 * 自检前快照 tf-v4 存储键，结束后完整恢复（不破坏用户当前场景与进度）。
 */
import {
  KEY_ACTIVE_SCENARIO,
  KEY_ROLE,
  KEY_SCENARIO_FRESH,
  KEY_SCENARIO_OPS,
  advanceClock,
  getRole,
  getScenario,
  getState,
  injectFault,
  reloadFromStorage,
  recoverFault,
  resetScenario,
  restoreStorageSnapshot,
  setRole,
  storageSnapshot,
  switchScenario,
  tx,
} from './store';
import {
  activeReservationsAt,
  costForWindow,
  costRateAt,
  ledgerAt,
  lineCapacityDetailAt,
  overviewSummary,
  plantCapacityAt,
  productLineCapacityAt,
  requestStatsInWindow,
  riskItems,
  unitCostsForWindow,
  usageInWindow,
} from './core';
import { productionActions } from './production';
import { schedulingSelectors, schedulingActions } from './scheduling';
import { opsSelectors, opsActions } from './ops';
import { systemActions, systemSelectors } from './system';
import { canAccessPage, can } from '../permissions';

export interface SelfCheckItem {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface SelfCheckResult {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  finishedAt: string;
  results: SelfCheckItem[];
}

const T0800 = '2026-12-29T08:00:00+08:00';
const T0900 = '2026-12-29T09:00:00+08:00';
const T1000 = '2026-12-29T10:00:00+08:00';
const T1100 = '2026-12-29T11:00:00+08:00';
const T1800 = '2026-12-29T18:00:00+08:00';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

function near(a: number | null | undefined, b: number, eps = 1e-6): boolean {
  return a != null && Math.abs(a - b) <= eps;
}

function vecStr(v: { in: number; out: number }): string {
  return `${v.in}/${v.out}`;
}

function vecIs(v: { in: number; out: number }, i: number, o: number): boolean {
  return Math.abs(v.in - i) < 1e-6 && Math.abs(v.out - o) < 1e-6;
}

function listNonV4Keys(): string[] {
  try {
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && !k.startsWith('tf-v4:')) out.push(k);
    }
    return out.sort();
  } catch {
    return [];
  }
}

export function runSelfCheck(): SelfCheckResult {
  const results: SelfCheckItem[] = [];
  const check = (name: string, fn: () => boolean | string) => {
    try {
      const r = fn();
      if (r === false) results.push({ name, pass: false, detail: '断言不成立' });
      else results.push({ name, pass: true, detail: typeof r === 'string' ? r : '' });
    } catch (e) {
      results.push({ name, pass: false, detail: e instanceof Error ? e.message : String(e) });
    }
  };

  const snapshot = storageSnapshot();
  const prevScenario = getScenario();
  const prevRole = getRole();
  const v3KeysBefore = listNonV4Keys();

  try {
    setRole('admin');
    /* ---------------- 1. 场景切换、存储键与隔离 ---------------- */
    check('ops：重置后写入独立存储键与当前场景键', () => {
      switchScenario('ops');
      resetScenario('ops');
      const snap = storageSnapshot();
      assert(snap[KEY_SCENARIO_OPS] && JSON.parse(snap[KEY_SCENARIO_OPS] as string).scenario === 'ops', 'ops key 未写入或内容错误');
      assert(snap[KEY_ACTIVE_SCENARIO] === 'ops', 'active-scenario key 非 ops');
      return `active=${snap[KEY_ACTIVE_SCENARIO]}`;
    });

    check('fresh：重置只影响当前场景，ops 数据保持不变', () => {
      const opsRawBefore = storageSnapshot()[KEY_SCENARIO_OPS];
      switchScenario('fresh');
      resetScenario('fresh');
      const snap = storageSnapshot();
      assert(snap[KEY_SCENARIO_FRESH] && JSON.parse(snap[KEY_SCENARIO_FRESH] as string).scenario === 'fresh', 'fresh key 未写入');
      assert(snap[KEY_ACTIVE_SCENARIO] === 'fresh', 'active-scenario key 非 fresh');
      assert(snap[KEY_SCENARIO_OPS] === opsRawBefore, '重置 fresh 影响了 ops 场景数据');
      let threw = false;
      try {
        resetScenario('ops');
      } catch {
        threw = true;
      }
      assert(threw, '非当前场景重置未被阻止');
      return 'fresh/ops 各自独立 key；resetScenario 仅允许当前场景';
    });

    /* ---------------- 2. ops seed 基线数值（06 §3） ---------------- */
    check('ops seed：5 节点 40 卡，部署率 80%，08:00 时钟', () => {
      switchScenario('ops');
      resetScenario('ops');
      const s = getState();
      assert(s.nodes.length === 5, `节点数 ${s.nodes.length} ≠ 5`);
      assert(s.cards.length === 40, `卡数 ${s.cards.length} ≠ 40`);
      const occupiedCards = s.nodes.filter((n) => n.usage === '已占用').reduce((a, n) => a + n.cards, 0);
      assert(occupiedCards === 32, `占用卡数 ${occupiedCards} ≠ 32`);
      assert(s.clock === T0800, `时钟 ${s.clock} ≠ 08:00`);
      return `节点=5 卡=40 部署率=${(occupiedCards / 40) * 100}%`;
    });

    check('ops seed：AS03 已入 K02/G02 且空闲、未占用，可被 L02 扩容选中', () => {
      const s = getState();
      const as03 = s.nodes.find((n) => n.id === 'AS03');
      if (!as03) throw new Error('缺少 AS03');
      assert(as03.clusterId === 'K02' && as03.groupId === 'G02' && as03.org === '已分组', `AS03 组织归属 cluster=${as03.clusterId} group=${as03.groupId} org=${as03.org}`);
      assert(as03.usage === '空闲' && as03.status === '空闲' && (as03.lineId == null || as03.lineId === ''), `AS03 占用状态 ${as03.usage}/${as03.status}/${as03.lineId}`);
      assert(!s.occupancies.some((o) => o.nodeId === 'AS03'), 'AS03 不应有占用记录');
      const g02 = s.groups.find((g) => g.id === 'G02');
      assert(g02 && g02.nodeIds.includes('AS03') && g02.nodeIds.includes('AS01') && g02.nodeIds.includes('AS02'), 'G02 成员缺少 AS03');
      assert(g02 && g02.linkedLineIds.includes('L02'), 'G02 未关联 L02');
      assert(g02 && !g02.schedulingConditions?.includes('未分组'), 'G02 文案不应含未分组描述');
      const k02 = s.clusters.find((k) => k.id === 'K02');
      assert(k02 && k02.nodeIds.includes('AS03'), 'K02 成员不应移除 AS03');
      const l02 = s.productionLines.find((l) => l.id === 'L02');
      assert(l02 && l02.groupIds.includes('G02'), 'L02 资源组范围不含 G02');
      return 'AS03=K02/G02/空闲 无占用；G02=[AS01,AS02,AS03] → L02';
    });

    check('ops 容量：L01 100k/20k，L02 80k/16k，PL01 180k/36k', () => {
      const s = getState();
      const plCap = productLineCapacityAt(s, 'PL01', s.clock);
      assert(vecIs(plCap.standard, 180000, 36000), `PL01 标准 ${vecStr(plCap.standard)}`);
      assert(vecIs(plCap.effective, 180000, 36000), `PL01 有效 ${vecStr(plCap.effective)}`);
      const l1 = plCap.lines.find((l) => l.lineId === 'L01');
      const l2 = plCap.lines.find((l) => l.lineId === 'L02');
      assert(l1 && vecIs(l1.effective, 100000, 20000), 'L01 有效 ≠ 100k/20k');
      assert(l2 && vecIs(l2.effective, 80000, 16000), 'L02 有效 ≠ 80k/16k');
      return 'L01=100000/20000 L02=80000/16000 PL01=180000/36000';
    });

    check('ops 小时成本速率：总 310 = 生产 260 + 闲置 50，卡时 40 = 32 + 8', () => {
      const s = getState();
      const rate = costRateAt(s, s.clock);
      assert(near(rate.total, 310), `总租金 ${rate.total}`);
      assert(near(rate.production, 260), `生产成本 ${rate.production}`);
      assert(near(rate.idle, 50), `闲置成本 ${rate.idle}`);
      assert(near(rate.cardHours.total, 40), `总卡时 ${rate.cardHours.total}`);
      assert(near(rate.cardHours.production, 32), `生产卡时 ${rate.cardHours.production}`);
      assert(near(rate.cardHours.idle, 8), `闲置卡时 ${rate.cardHours.idle}`);
      return 'total=310 production=260 idle=50 cardHours=40/32/8';
    });

    check('C01 全天保障 80,000 / 16,000；C02 需求 09:00–18:00 折算 120,000 / 24,000', () => {
      const s = getState();
      const res = activeReservationsAt(s, 'PL01', s.clock);
      assert(res.length === 1 && res[0].customerId === 'C01', '08:00 应仅有 C01 一条有效保障');
      assert(vecIs(res[0].guaranteed, 80000, 16000), `C01 保障 ${vecStr(res[0].guaranteed)}`);
      const d = s.demands.find((x) => x.id === 'D-C02');
      if (!d) throw new Error('缺少 C02 需求 D-C02');
      assert(d.startIso === T0900 && d.endIso === T1800, 'C02 窗口 ≠ 09:00–18:00');
      assert(vecIs(d.requested, 120000, 24000), `C02 申请 ${vecStr(d.requested)}`);
      assert(d.rawSpec.rpm === 1440 && d.rawSpec.inputPerReq === 5000 && d.rawSpec.outputPerReq === 1000, 'C02 原始规格不符');
      return 'C01=80000/16000；C02 1440 RPM×(5000,1000)=120000/24000';
    });

    check('C02 评估：08:00 剩余 100,000/20,000，新增需求缺口 20,000/4,000，无已保障缺口', () => {
      const s = getState();
      const w08 = ledgerAt(s, 'PL01', T0800);
      assert(vecIs(w08.remaining, 100000, 20000), `08:00 剩余 ${vecStr(w08.remaining)}`);
      assert(vecIs(w08.gap, 0, 0), `08:00 已保障缺口 ${vecStr(w08.gap)}`);
      const w09 = ledgerAt(s, 'PL01', T0900);
      assert(vecIs(w09.remaining, 100000, 20000), `09:00 剩余 ${vecStr(w09.remaining)}`);
      assert(vecIs(w09.pendingDemand, 120000, 24000), `09:00 待满足需求 ${vecStr(w09.pendingDemand)}`);
      assert(vecIs(w09.demandGap, 20000, 4000), `09:00 需求缺口 ${vecStr(w09.demandGap)}`);
      assert(vecIs(w09.gap, 0, 0), '09:00 不应有已保障缺口');
      return 'remaining=100000/20000 demandGap=20000/4000 guaranteeGap=0';
    });

    /* ---------------- 3. 扩产预热 → 联验 → 复评确认 → 09:00 生效 ---------------- */
    check('L02 扩产：预热期间有效产能不变（80k/16k）', () => {
      const before = getState();
      const occupiedBefore = before.nodes.filter((n) => n.usage === '已占用').length;
      productionActions.expandLine('L02');
      const s = getState();
      const as03 = s.nodes.find((n) => n.id === 'AS03');
      assert(as03 && as03.usage === '已占用', 'AS03 未被占用');
      assert(s.nodes.filter((n) => n.usage === '已占用').length === occupiedBefore + 1, '占用节点数未 +1');
      const l2 = lineCapacityDetailAt(s, s.productionLines.find((l) => l.id === 'L02')!, s.clock);
      assert(vecIs(l2.effective, 80000, 16000), `预热期 L02 有效 ${vecStr(l2.effective)}`);
      assert(vecIs(l2.standard, 80000, 16000), `预热期 L02 标准 ${vecStr(l2.standard)}`);
      return 'AS03 占用，预热期间 L02 仍 80000/16000';
    });

    check('L02 联验通过：L02 120k/24k，全线 220k/44k；小时租金 310 生产 310 闲置 0', () => {
      productionActions.validateLine('L02');
      const s = getState();
      const cap = productLineCapacityAt(s, 'PL01', T0900);
      const l2 = cap.lines.find((l) => l.lineId === 'L02');
      assert(l2 && vecIs(l2.standard, 120000, 24000) && vecIs(l2.effective, 120000, 24000), `L02 ${l2 ? vecStr(l2.effective) : '缺失'}`);
      assert(vecIs(cap.effective, 220000, 44000), `全线有效 ${vecStr(cap.effective)}`);
      const rate = costRateAt(s, s.clock);
      assert(near(rate.total, 310) && near(rate.production, 310) && near(rate.idle, 0), `成本 ${rate.production}/${rate.idle}/${rate.total}`);
      return 'L02=120000/24000 全线=220000/44000 生产=310 闲置=0';
    });

    check('C02 复评可确认并确认：08:00 保障 80k/16k；09:00 保障 200k/40k，剩余 20k/4k', () => {
      const ev = productionActions.evaluateDemand('D-C02');
      assert(ev.status === '可确认', `复评状态 ${ev.status} 应为可确认`);
      const res = productionActions.confirmDemand('D-C02');
      assert(res.startIso === T0900 && res.endIso === T1800, '保障窗口不符');
      assert(vecIs(res.guaranteed, 120000, 24000), '保障数量不符');
      assert((res.note || '').includes('已预留，网关未启用客户优先调度'), '缺少网关限制提示');
      const s = getState();
      const w08 = ledgerAt(s, 'PL01', T0800);
      const w09 = ledgerAt(s, 'PL01', T0900);
      assert(vecIs(w08.guaranteed, 80000, 16000), `08:00 保障 ${vecStr(w08.guaranteed)}`);
      assert(vecIs(w09.guaranteed, 200000, 40000), `09:00 保障 ${vecStr(w09.guaranteed)}`);
      assert(vecIs(w09.remaining, 20000, 4000), `09:00 剩余 ${vecStr(w09.remaining)}`);
      assert(vecIs(w09.gap, 0, 0), '09:00 不应有保障缺口');
      return '08:00 G=80000/16000；09:00 G=200000/40000 剩余=20000/4000';
    });

    /* ---------------- 4. L02 整线故障、告警、恢复复验与关闭 ---------------- */
    check('L02 整线故障：有效产能 100k/20k，保障 200k/40k，缺口 100k/20k；轮询仅 L01', () => {
      advanceClock(T0900);
      const fault = injectFault('L02');
      assert(fault.status === 'active', '故障未激活');
      const s = getState();
      const w09 = ledgerAt(s, 'PL01', T0900);
      assert(vecIs(w09.effective, 100000, 20000), `故障后有效 ${vecStr(w09.effective)}`);
      assert(vecIs(w09.guaranteed, 200000, 40000), `故障后保障 ${vecStr(w09.guaranteed)}`);
      assert(vecIs(w09.gap, 100000, 20000), `故障缺口 ${vecStr(w09.gap)}`);
      assert(vecIs(w09.remaining, 0, 0), '故障后剩余应为 0');
      const targets = schedulingSelectors.availablePolicyTargets(s, 'PL01', T0900);
      assert(targets.length === 1 && targets[0] === 'L01', `可接流目标 ${targets.join(',')}`);
      const activeAlerts = opsSelectors.activeAlerts(s);
      assert(activeAlerts.length === 1 && activeAlerts[0].status === '待确认', '未生成待确认告警');
      const rate = costRateAt(s, T0900);
      assert(near(rate.total, 310) && near(rate.production, 160) && near(rate.fault, 150), `故障成本 ${rate.production}/${rate.fault}/${rate.total}`);
      assert(riskItems(s).some((r) => r.kind === 'guarantee_gap' && r.severity === 'high'), '风险项缺少保障缺口');
      return `目标=${targets.join(',')} 缺口=${vecStr(w09.gap)} 生产/故障成本=160/150`;
    });

    check('恢复前不允许关闭告警；恢复后自动已恢复，填写原因可关闭且故障时段可查', () => {
      let s = getState();
      const alertId = opsSelectors.activeAlerts(s)[0].id;
      let blocked = false;
      try {
        opsActions.closeAlert(alertId, '试图提前关闭');
      } catch {
        blocked = true;
      }
      assert(blocked, '未恢复告警被错误关闭');
      recoverFault('L02');
      s = getState();
      const w09 = ledgerAt(s, 'PL01', T0900);
      assert(vecIs(w09.effective, 220000, 44000), `恢复后有效 ${vecStr(w09.effective)}`);
      assert(vecIs(w09.gap, 0, 0), `恢复后缺口 ${vecStr(w09.gap)}`);
      const targets = schedulingSelectors.availablePolicyTargets(s, 'PL01', T0900);
      assert(targets.length === 2, `恢复后可接流目标 ${targets.join(',')}`);
      const recoveredAlert = s.alerts.find((a) => a.id === alertId);
      assert(recoveredAlert && recoveredAlert.status === '已恢复', `告警状态 ${recoveredAlert?.status}`);
      let emptyReasonBlocked = false;
      try {
        opsActions.closeAlert(alertId, '   ');
      } catch {
        emptyReasonBlocked = true;
      }
      assert(emptyReasonBlocked, '空原因关闭未被阻止');
      const closed = opsActions.closeAlert(alertId, '故障排除并复验通过，已记录原因');
      assert(closed.status === '已关闭' && closed.resolution === '故障排除并复验通过，已记录原因', '关闭结果未记录原因');
      const fault = getState().faults.find((f) => f.targetType === 'line' && f.targetId === 'L02');
      assert(fault && fault.status === 'recovered' && fault.startedAt === T0900 && fault.recoveredAt === T0900, '故障时段记录缺失');
      return '恢复→已恢复→填写原因关闭；fault 保留 09:00–09:00 时段';
    });

    /* ---------------- 5. 18:00 C02 到期，AS03 仍计租 ---------------- */
    check('推进 18:00：C02 到期，剩余 140k/28k，AS03 仍占用计租（生产 310）', () => {
      advanceClock(T1800);
      const s = getState();
      const w = ledgerAt(s, 'PL01', T1800);
      assert(vecIs(w.guaranteed, 80000, 16000), `18:00 保障 ${vecStr(w.guaranteed)}`);
      assert(vecIs(w.effective, 220000, 44000), `18:00 有效 ${vecStr(w.effective)}`);
      assert(vecIs(w.remaining, 140000, 28000), `18:00 剩余 ${vecStr(w.remaining)}`);
      const as03 = s.nodes.find((n) => n.id === 'AS03');
      assert(as03 && as03.usage === '已占用', 'AS03 不应自动缩容释放');
      const rate = costRateAt(s, T1800);
      assert(near(rate.total, 310) && near(rate.production, 310) && near(rate.idle, 0), `18:00 成本 ${rate.production}/${rate.idle}/${rate.total}`);
      const c02res = s.reservations.find((r) => r.customerId === 'C02');
      assert(c02res && c02res.endIso === T1800, 'C02 保障记录缺失');
      return 'G=80000/16000 剩余=140000/28000 生产=310 闲置=0';
    });

    /* ---------------- 6. 独立成本对照（重置 ops，08:00–09:00） ---------------- */
    check('独立成本对照：08:00–09:00 不扩容无故障，1 亿 Token，单位成本 2.60 / 3.10', () => {
      switchScenario('ops');
      resetScenario('ops');
      const s = getState();
      const cost = costForWindow(s, T0800, T0900);
      assert(near(cost.total, 310) && near(cost.production, 260) && near(cost.idle, 50), `成本 ${cost.production}/${cost.idle}/${cost.total}`);
      assert(near(cost.cardHours.total, 40) && near(cost.cardHours.production, 32) && near(cost.cardHours.idle, 8), `卡时 ${cost.cardHours.total}/${cost.cardHours.production}/${cost.cardHours.idle}`);
      const usage = usageInWindow(s, T0800, T0900);
      assert(usage.input === 60_000_000 && usage.hit === 36_000_000 && usage.output === 40_000_000, `用量 ${usage.input}/${usage.hit}/${usage.output}`);
      assert(usage.processed === 100_000_000, `处理量 ${usage.processed}`);
      const uc = unitCostsForWindow(s, T0800, T0900);
      assert(uc.processedTokens === 100_000_000, `单位成本处理量 ${uc.processedTokens}`);
      assert(near(uc.productionUnitCost, 2.6), `生产单位成本 ${uc.productionUnitCost}`);
      assert(near(uc.totalUnitCost, 3.1), `综合单位成本 ${uc.totalUnitCost}`);
      const ov = overviewSummary(s, 'today');
      assert(ov.currentHour.processedTokens === 100_000_000, '总览当前小时处理量不符');
      assert(near(ov.currentHour.productionUnitCost, 2.6) && near(ov.currentHour.totalUnitCost, 3.1), `当前小时单位成本 ${ov.currentHour.productionUnitCost}/${ov.currentHour.totalUnitCost}`);
      return '处理量=100,000,000 生产成本=260 总租金=310 单位成本=2.60/3.10';
    });

    check('零处理量：费用保留，单位成本为空', () => {
      const s = getState();
      const uc = unitCostsForWindow(s, T1000, T1100);
      assert(uc.processedTokens === 0, `处理量应为 0，实际 ${uc.processedTokens}`);
      assert(near(uc.productionCost, 260) && near(uc.totalCost, 310), `零处理量费用 ${uc.productionCost}/${uc.totalCost}`);
      assert(uc.productionUnitCost === null && uc.totalUnitCost === null, '零处理量单位成本应为空');
      return '费用 260/310 保留；单位成本 null';
    });

    check('总览聚合：今日/近 7 日/近 30 日/自定义非空且口径一致', () => {
      const s = getState();
      const y = overviewSummary(s, 'yesterday');
      const d7 = overviewSummary(s, 'last7');
      const d30 = overviewSummary(s, 'last30');
      assert(y.processed === 100_000_000 && y.requests > 0, `昨日处理量 ${y.processed}`);
      assert(d7.processed > y.processed && d30.processed > d7.processed, '近 7/30 日聚合应大于昨日');
      assert(y.productionCost > 0 && y.totalCost >= y.productionCost, '历史成本缺失');
      const custom = overviewSummary(s, 'custom', { startIso: T0800, endIso: T0900 });
      assert(custom.processed === 100_000_000 && near(custom.totalCost, 310), `自定义窗口 ${custom.processed}/${custom.totalCost}`);
      assert(near(custom.totalUnitCost, 3.1), `自定义单位成本 ${custom.totalUnitCost}`);
      return `昨日=${y.processed} 近7日=${d7.processed} 近30日=${d30.processed}`;
    });

    /* ---------------- 7. fresh 空态 ---------------- */
    check('fresh 空态：无工厂/节点/模型/产线/客户/请求，总览显示投建指引', () => {
      switchScenario('fresh');
      resetScenario('fresh');
      const s = getState();
      assert(s.factory === null, 'fresh 不应有工厂');
      assert(s.nodes.length === 0 && s.models.length === 0 && s.productionLines.length === 0 && s.customers.length === 0 && s.requests.length === 0, 'fresh 应为空');
      assert(s.catalog.machineModels.length >= 2, '缺少机型目录');
      assert(s.catalog.freshSteps.length === 9, `投建指引步骤 ${s.catalog.freshSteps.length} ≠ 9`);
      const ov = overviewSummary(s, 'today');
      assert(ov.empty === true, 'empty 标记应为 true');
      assert(ov.processed === 0 && vecIs(ov.effectiveCapacity, 0, 0), '空厂产能/处理量应为 0');
      assert(vecIs(plantCapacityAt(s, s.clock).effective, 0, 0), '空厂有效产能应为 0');
      return 'factory=null 节点/模型/产线/客户/请求=0 freshSteps=9';
    });

    /* ---------------- 8. fresh 首笔调用口径（1200/400）与权限/审计 ---------------- */
    check('ops 模拟调用：首笔输入 1000、命中 600、输出 200 → 处理量 1200、未命中 400', () => {
      switchScenario('ops');
      resetScenario('ops');
      setRole('operator');
      const before = requestStatsInWindow(getState(), '2026-12-29T00:00:00+08:00', '2026-12-29T08:00:00+08:00');
      const res = schedulingActions.call('C02', 'PL01');
      assert(res.processed === 1200, `处理量 ${res.processed} ≠ 1200`);
      assert(res.missInput === 400, `未命中输入 ${res.missInput} ≠ 400`);
      assert(res.request.input === 1000 && res.request.hit === 600 && res.request.output === 200, '请求计量字段不符');
      assert(res.request.attempts.length === 1 && res.request.traceId.length > 0, '尝试或追踪号缺失');
      const s = getState();
      const after = requestStatsInWindow(s, '2026-12-29T00:00:00+08:00', '2026-12-29T08:00:00+08:00');
      assert(after.processed - before.processed === 1200, `统计增量 ${after.processed - before.processed} ≠ 1200`);
      assert(after.requests - before.requests === 1, '请求数增量 ≠ 1');
      assert(s.requests.filter((r) => r.requestId === res.requestId).length === 1, '请求不唯一');
      // 重看请求不增加处理量
      const again = requestStatsInWindow(getState(), '2026-12-29T00:00:00+08:00', '2026-12-29T08:00:00+08:00');
      assert(again.processed === after.processed, '重看请求导致处理量重复增加');
      const lastAudit = getState().auditLogs[getState().auditLogs.length - 1];
      assert(lastAudit.action === '模拟调用' && lastAudit.actorName === '李操作' && lastAudit.result === '成功', `审计 ${lastAudit.action}/${lastAudit.actorName}/${lastAudit.result}`);
      return `processed=1200 missInput=400 追踪号=${res.traceId}`;
    });

    check('权限：查看者不可写、不可见操作日志；操作员仅见本人日志；管理员管理用户', () => {
      const s = getState();
      assert(canAccessPage('viewer', 'system-audit') === false, '查看者不应看到操作日志');
      assert(canAccessPage('operator', 'system-audit') === true, '操作员应可查看本人日志');
      assert(canAccessPage('operator', 'system-users') === false && canAccessPage('admin', 'system-users') === true, '用户管理页权限不符');
      assert(can('operator', 'system:edit') === false && can('admin', 'system:edit') === true, '工厂设置编辑权限不符');
      setRole('viewer');
      let viewerWriteBlocked = false;
      try {
        schedulingActions.call('C01', 'PL01');
      } catch {
        viewerWriteBlocked = true;
      }
      assert(viewerWriteBlocked, '查看者写操作未被拒绝');
      let txBlocked = false;
      try {
        tx(() => 1, { action: '查看者写入' });
      } catch {
        txBlocked = true;
      }
      assert(txBlocked, '查看者 tx 未被拒绝');
      assert(systemSelectors.auditLogsForRole(getState(), 'viewer').length === 0, '查看者不应读取任何日志');
      setRole('operator');
      const own = systemSelectors.auditLogsForRole(getState(), 'operator');
      assert(own.length > 0 && own.every((l) => l.role === 'operator' || l.actorName === '李操作'), '操作员日志未按本人过滤');
      assert(can('viewer', 'demo:control') === true, '查看者应可操作演示控制');
      return 'viewer 写拒绝/日志为空；operator 仅本人；admin 可管理用户';
    });

    /* ---------------- 8b. 共享契约：有效账号校验 / 写前身份捕获 / 审计脱敏 ---------------- */
    check('有效操作员写入：审计 actorId 为 U02，而非 ROLE-operator', () => {
      switchScenario('ops');
      resetScenario('ops');
      setRole('operator');
      const created = productionActions.createCustomer({ code: 'C-QA', name: '契约自检客户' });
      const lastAudit = getState().auditLogs[getState().auditLogs.length - 1];
      assert(created && created.code === 'C-QA', '新增客户未成功');
      assert(lastAudit.actorId === 'U02', `actorId=${lastAudit.actorId} ≠ U02`);
      assert(lastAudit.actorId !== 'ROLE-operator', '日志 actorId 不应回退为 ROLE-operator');
      assert(lastAudit.actorName === '李操作' && lastAudit.role === 'operator', `actor=${lastAudit.actorName}/${lastAudit.role}`);
      return `actor=${lastAudit.actorId}/${lastAudit.actorName}/${lastAudit.role}`;
    });

    check('停用或降权 U02 后无有效账号：共享 tx 业务写被拒且业务数据不变，demo:control 仍可用', () => {
      // 停用 U02
      switchScenario('ops');
      resetScenario('ops');
      setRole('admin');
      systemActions.setUserStatus('U02', '停用');
      setRole('operator');
      const beforeDisabled = JSON.stringify({
        customers: getState().customers,
        seq: getState().seq,
        auditCount: getState().auditLogs.length,
      });
      let disabledErr = '';
      try {
        productionActions.createCustomer({ code: 'C-BLOCK1', name: '不应创建客户1' });
      } catch (e) {
        disabledErr = e instanceof Error ? e.message : String(e);
      }
      assert(disabledErr.includes('停用或撤权'), `停用后未以身份失效拒绝：${disabledErr || '未抛错'}`);
      const afterDisabled = JSON.stringify({
        customers: getState().customers,
        seq: getState().seq,
        auditCount: getState().auditLogs.length,
      });
      assert(afterDisabled === beforeDisabled, '停用后业务数据/审计发生变化');
      assert(!getState().customers.some((c) => c.code === 'C-BLOCK1'), '停用后仍创建了客户');
      // demo:control 不被锁死：时钟可推进
      const clockBefore = getState().clock;
      advanceClock(60 * 1000);
      assert(getState().clock !== clockBefore, '无有效账号时 demo:control 时钟推进被错误阻止');
      // 降权 U02 为查看者
      switchScenario('ops');
      resetScenario('ops');
      setRole('admin');
      systemActions.setUserRole('U02', 'viewer');
      setRole('operator');
      const beforeDowngrade = JSON.stringify({ customers: getState().customers, seq: getState().seq });
      let downgradeErr = '';
      try {
        productionActions.createCustomer({ code: 'C-BLOCK2', name: '不应创建客户2' });
      } catch (e) {
        downgradeErr = e instanceof Error ? e.message : String(e);
      }
      assert(downgradeErr.includes('停用或撤权'), `降权后未以身份失效拒绝：${downgradeErr || '未抛错'}`);
      assert(JSON.stringify({ customers: getState().customers, seq: getState().seq }) === beforeDowngrade, '降权后业务数据发生变化');
      setRole('admin');
      return '停用/降权后 createCustomer 均抛“当前演示身份已停用或撤权”，数据不变；时钟 demo 控制可用';
    });

    check('改动自身角色/状态：成功与失败审计 actor 均为操作前身份（U01 admin）', () => {
      switchScenario('ops');
      resetScenario('ops');
      setRole('admin');
      tx(
        (draft) => {
          const u = draft.users.find((x) => x.id === 'U01');
          if (u) u.role = 'viewer';
        },
        { action: '自检：变更自身角色', objectType: 'user', objectId: 'U01', objectName: '张厂长', permission: 'demo:control' },
      );
      const successLog = getState().auditLogs[getState().auditLogs.length - 1];
      assert(successLog.action === '自检：变更自身角色' && successLog.result === '成功', '自身角色变更日志动作/结果不符');
      assert(successLog.actorId === 'U01' && successLog.actorName === '张厂长' && successLog.role === 'admin', `成功日志 actor=${successLog.actorId}/${successLog.actorName}/${successLog.role}`);
      assert(getState().users.find((u) => u.id === 'U01')?.role === 'viewer', 'draft 自身角色变更未生效');
      // 失败路径：事务内停用自己后抛错，仍归属操作前身份，且草稿丢弃
      switchScenario('ops');
      resetScenario('ops');
      setRole('admin');
      let threw = false;
      try {
        tx(
          (draft) => {
            const u = draft.users.find((x) => x.id === 'U01');
            if (u) u.status = '停用';
            throw new Error('自检：模拟事务失败');
          },
          { action: '自检：自身状态变更失败', objectType: 'user', objectId: 'U01', permission: 'demo:control' },
        );
      } catch {
        threw = true;
      }
      assert(threw, '失败事务未抛出');
      const failLog = getState().auditLogs[getState().auditLogs.length - 1];
      assert(failLog.action === '自检：自身状态变更失败' && failLog.result.startsWith('失败'), '失败日志未记录');
      assert(failLog.actorId === 'U01' && failLog.actorName === '张厂长' && failLog.role === 'admin', `失败日志 actor=${failLog.actorId}/${failLog.actorName}/${failLog.role}`);
      assert(getState().users.find((u) => u.id === 'U01')?.status === '正常', '失败事务未回滚状态');
      return '成功/失败日志 actor=U01 张厂长 admin（操作前身份）';
    });

    check('审计脱敏：明文密钥/凭据/请求正文在落盘前统一脱敏，正常文本可读', () => {
      switchScenario('ops');
      resetScenario('ops');
      setRole('admin');
      const secrets = ['hunter2pass', 'sk-live-xyz987654', 'dbpass-9988', 'AKIAABCDEFGHIJKLMN'];
      tx(() => null, {
        action: '脱敏自检',
        objectType: 'customer',
        objectId: 'C-TEST',
        objectName: '正常客户 C-TEST',
        taskId: 'TASK-SEC',
        reason: `环境变量 API_KEY=${secrets[0]}；凭据明文`,
        before: `password=${secrets[0]}; Authorization: Bearer ${secrets[1]}; 请求正文：敏感正文样本`,
        after: `postgres://admin:${secrets[2]}@db.local/app; key=${secrets[3]}`,
      });
      const log = getState().auditLogs[getState().auditLogs.length - 1];
      const stateRaw = JSON.stringify(getState().auditLogs);
      const storedRaw = storageSnapshot()[KEY_SCENARIO_OPS] || '';
      secrets.forEach((secret, idx) => {
        assert(!stateRaw.includes(secret), `state.auditLogs 含明文凭据[${idx}]`);
        assert(!storedRaw.includes(secret), `localStorage 含明文凭据[${idx}]`);
      });
      assert(log.action === '脱敏自检' && log.objectId === 'C-TEST' && log.objectName === '正常客户 C-TEST' && log.taskId === 'TASK-SEC', '正常业务字段被误脱敏');
      assert(log.before === '（已脱敏）' && log.after === '（已脱敏）' && log.reason === '（已脱敏）', `敏感字段未标已脱敏：${log.before}/${log.after}/${log.reason}`);
      assert(log.actorId === 'U01' && log.actorName === '张厂长', '正常人员字段被破坏');
      // 失败消息脱敏
      let failedMsg = '';
      try {
        tx(() => {
          throw new Error('boom password=leak-fail-777 token sk-fail-abcdef123');
        }, { action: '脱敏失败自检', objectType: 'customer', objectId: 'C-TEST' });
      } catch (e) {
        failedMsg = e instanceof Error ? e.message : String(e);
      }
      assert(failedMsg.includes('leak-fail-777'), '抛错原文应保持供调用方处理');
      const failLog = getState().auditLogs[getState().auditLogs.length - 1];
      const raw2 = JSON.stringify(getState().auditLogs) + (storageSnapshot()[KEY_SCENARIO_OPS] || '');
      assert(failLog.action === '脱敏失败自检' && failLog.result.startsWith('失败') && failLog.result.includes('（已脱敏）'), `失败日志未脱敏：${failLog.result}`);
      assert(failLog.actorId === 'U01' && failLog.actorName === '张厂长', '失败日志人员字段不符');
      assert(!raw2.includes('leak-fail-777') && !raw2.includes('sk-fail-abcdef123'), '失败消息明文凭据落盘');
      // 超长截断且正常文本可读
      tx(() => null, { action: '超长文本自检', objectType: 'customer', objectId: 'C-LONG', after: '正常业务记录-'.repeat(60) });
      const longLog = getState().auditLogs[getState().auditLogs.length - 1];
      assert(longLog.after && longLog.after.endsWith('（已截断）') && longLog.after.length < 360, `超长审计文本未截断：len=${longLog.after?.length}`);
      assert(longLog.action === '超长文本自检' && longLog.objectId === 'C-LONG', '超长事务正常字段被破坏');
      return '敏感 before/after/reason/失败消息 → （已脱敏）且不落盘；超长截断；正常字段可读';
    });

    /* ---------------- 9. 推进时钟与刷新/持久化 ---------------- */
    check('刷新保留：推进时钟与场景进度持久化，reloadFromStorage 恢复', () => {
      switchScenario('ops');
      resetScenario('ops');
      setRole('admin');
      advanceClock(60 * 60 * 1000);
      assert(getState().clock === T0900, `推进 1 小时时钟 ${getState().clock}`);
      switchScenario('fresh');
      resetScenario('fresh');
      switchScenario('ops');
      assert(getState().clock === T0900, '场景切换丢失 ops 进度');
      const seqBefore = getState().seq;
      const loaded = reloadFromStorage();
      assert(getScenario() === 'ops', 'reload 后场景不符');
      assert(loaded.clock === T0900 && loaded.seq === seqBefore, 'reload 后时钟/序号丢失');
      assert(getRole() === 'admin', 'reload 后角色不符');
      return `clock=${T0900} seq=${seqBefore} 场景/角色持久化`;
    });

    check('V3 key 零改动、tf-v4 独立前缀', () => {
      const before = v3KeysBefore.join('|');
      const after = listNonV4Keys().join('|');
      assert(before === after, '检测到非 tf-v4 存储键变化');
      return '非 tf-v4 存储键前后一致';
    });
  } finally {
    try {
      restoreStorageSnapshot(snapshot);
      setRole(prevRole);
      // 恢复后不改变原场景：snapshot 已包含 active-scenario 原始值
      if (getScenario() !== prevScenario) switchScenario(prevScenario);
      void KEY_ROLE;
    } catch {
      /* 恢复失败不影响结果返回 */
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  return {
    ok: failed === 0,
    total: results.length,
    passed,
    failed,
    finishedAt: new Date().toISOString(),
    results,
  };
}

