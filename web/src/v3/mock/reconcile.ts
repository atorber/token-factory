import type { V3State } from './types';
import { computeAlertImpact, computeLedger, lineFaultInfo, nodePoolInfo } from './selectors';
import { nextId } from './actions-utils';
import { syncImagesAlias } from './image-utils';
import { DAY_MS, addMinutesIso, dayEndMs, dayMinutes, dayStartMs, parseMs, toShDay, toShIso } from './time';

/**
 * 由状态推导的自动维护（每次成功 action 与推进时钟后执行）：
 * 1) 到期保障自动释放；2) 借用回收在途 15 分钟后归还；3) 当前窗口保障缺口自动告警并刷新影响；
 * 4) 租期临近（≤7 天）告警；5) 故障/端点/借用告警影响按实时台账刷新。
 * 注意：此函数可重复执行（幂等），不产生审计条目。
 */
export function reconcileState(state: V3State): void {
  const nowMs = parseMs(state.clock);

  // 1) 到期保障自动释放（含末日晚间时段：到达 endDate 当日 dailyEnd 即视为到期）
  for (const g of state.guarantees) {
    if (g.status !== 'active' && g.status !== 'pending') continue;
    if (g.endDate) {
      const endMs = g.allDay ? dayEndMs(g.endDate) : dayStartMs(g.endDate) + Math.min(1440, dayMinutes(g.dailyEnd)) * 60000;
      if (nowMs >= endMs) {
        g.status = 'expired';
        g.updatedAt = state.clock;
      }
    }
  }
  // 1b) 共享授权升级为时段保障的授权：保障到期/释放后恢复共享模式（保留原授权）
  for (const grant of state.grants) {
    if (grant.status !== 'active' || grant.mode !== 'guarantee' || grant.fallbackMode !== 'shared') continue;
    const stillCovered = state.guarantees.some((g) => g.grantId === grant.id && (g.status === 'active' || g.status === 'pending'));
    if (!stillCovered) {
      grant.mode = 'shared';
      grant.fallbackMode = null;
      grant.updatedAt = state.clock;
    }
  }

  // 2) 借用回收：在途流式请求完成后归还（以推进 15 分钟为完成界限）
  for (const b of state.borrows) {
    if (b.status === 'reclaiming' && b.reclaimStartedAt && nowMs - parseMs(b.reclaimStartedAt) >= 15 * 60 * 1000) {
      b.status = 'returned';
      b.returnedInput = b.input;
      b.returnedOutput = b.output;
      b.returnedAt = state.clock;
    }
  }
  const reclaimAlert = state.alerts.find((a) => a.code === 'BORROW-RECLAIM');
  if (reclaimAlert) {
    const pending = state.borrows.some((b) => b.status === 'reclaiming');
    if (!pending && !state.faults.guaranteeRecover && !reclaimAlert.recoveredAt) {
      reclaimAlert.recoveredAt = state.clock;
      reclaimAlert.desc = '借用已全部归还，原保障恢复正常。';
    }
  }

  // 3) 保障缺口告警（当前窗口）
  for (const svc of state.services) {
    if (svc.status !== 'enabled') continue;
    const ledger = computeLedger(state, { serviceId: svc.id });
    const cur = ledger.current;
    const gapIn = cur?.gInput ?? 0;
    const gapOut = cur?.gOutput ?? 0;
    const dedupe = `gap:${svc.id}`;
    const existing = state.alerts.find((a) => a.dedupeKey === dedupe);
    if (gapIn > 0 || gapOut > 0) {
      const desc = `服务 ${svc.callId} 当前窗口可用 ${Math.round(cur?.cInput ?? 0).toLocaleString('en-US')} / ${Math.round(cur?.cOutput ?? 0).toLocaleString('en-US')}，已保障 ${Math.round(cur?.lInput ?? 0).toLocaleString('en-US')} / ${Math.round(cur?.lOutput ?? 0).toLocaleString('en-US')}，缺口 ${Math.round(gapIn).toLocaleString('en-US')} / ${Math.round(gapOut).toLocaleString('en-US')} Token/s。`;
      if (!existing) {
        state.alerts.push({
          id: nextId(state, 'alert', 'AL-', 3), code: 'GAP', dedupeKey: dedupe, level: 'critical', type: 'gap',
          title: `保障缺口：${svc.displayName || svc.callId}`, desc, resourceType: 'service', resourceId: svc.id,
          status: 'open', createdAt: state.clock, recoveredAt: null, closedAt: null, updatedAt: state.clock,
          impact: { serviceId: svc.id, gapInput: gapIn, gapOutput: gapOut },
        });
      } else {
        existing.desc = desc;
        existing.recoveredAt = null;
        existing.status = existing.status === 'closed' ? 'open' : existing.status;
        existing.impact = { ...(existing.impact || {}), serviceId: svc.id, gapInput: gapIn, gapOutput: gapOut };
        existing.updatedAt = state.clock;
      }
    } else if (existing && existing.status !== 'closed' && !existing.recoveredAt) {
      existing.recoveredAt = state.clock;
      existing.desc = (existing.desc || '').replace(/缺口.*$/, '') + '当前窗口保障缺口已消除。';
      existing.updatedAt = state.clock;
    }
  }

  // 4) 租期临近告警（≤7 天）
  for (const node of state.nodes) {
    if (!node.factoryId) continue;
    const remain = (parseMs(node.leaseEnd) - nowMs) / DAY_MS;
    const dedupe = `lease:${node.id}`;
    const existing = state.alerts.find((a) => a.dedupeKey === dedupe);
    if (remain <= 7 && remain >= 0) {
      if (!existing) {
        state.alerts.push({
          id: nextId(state, 'alert', 'AL-', 3), code: 'LEASE', dedupeKey: dedupe, level: 'warning', type: 'lease',
          title: `租期临近：${node.name}`, desc: `节点 ${node.name} 租约将于 ${toShDay(parseMs(node.leaseEnd))} 到期，请提前续租或规划迁移。`,
          resourceType: 'node', resourceId: node.id, status: 'open', createdAt: state.clock, recoveredAt: null, closedAt: null,
          updatedAt: state.clock, impact: { note: '租期临近，请规划续租或迁移。' },
        });
      }
    } else if (existing && existing.status !== 'closed' && !existing.recoveredAt) {
      existing.recoveredAt = state.clock;
    }
  }

  // 5) 刷新活动告警影响（故障/端点/缺口/借用）
  for (const a of state.alerts) {
    if (a.status === 'closed') continue;
    if (['node_fault', 'endpoint', 'gap', 'borrow_reclaim'].includes(a.type)) {
      const imp = computeAlertImpact(state, a);
      a.impact = { ...(a.impact || {}), serviceId: imp.serviceId, gapInput: imp.gapInput, gapOutput: imp.gapOutput, note: imp.note };
    }
  }

  // 6) 故障/节点标签一致性（L02 故障节点）
  const l02Nodes = ['AS-01', 'AS-02'];
  for (const nid of l02Nodes) {
    const node = state.nodes.find((n) => n.id === nid);
    if (!node) continue;
    if (state.faults.l02Fault) {
      node.health = 'fault';
      node.fault = true;
      node.faultNote = 'L02 故障模拟注入（占用继续计费）';
    } else if (node.faultNote === 'L02 故障模拟注入（占用继续计费）') {
      node.health = 'healthy';
      node.fault = false;
      node.faultNote = null;
    }
  }

  // 7) 借用回收告警的 impact 刷新（含在途未归还）
  if (reclaimAlert) {
    const imp = computeAlertImpact(state, reclaimAlert);
    reclaimAlert.impact = { ...(reclaimAlert.impact || {}), serviceId: imp.serviceId, gapInput: imp.gapInput, gapOutput: imp.gapOutput, note: imp.note };
    if (!reclaimAlert.recoveredAt) {
      const rt = state.realtimeUsage['客服部'] || state.realtimeUsage.A01;
      reclaimAlert.desc = `客服部当前实时用量 ${rt?.input?.toLocaleString('en-US') ?? '—'} / ${rt?.output?.toLocaleString('en-US') ?? '—'}；办公室借用显示“回收中”，已停止新增借用并收紧共享新请求。无法即时满足的借用将在在途流式请求完成后归还。`;
    }
  }
  syncImagesAlias(state);
  state.updatedAt = state.clock;
  void addMinutesIso;
  void toShIso;
  void lineFaultInfo;
  void nodePoolInfo;
}