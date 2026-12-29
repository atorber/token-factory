/**
 * 运维/告警域 Mock（基线 stub，由「监控分析与系统」Track 替换扩展）。
 * 当前最小实现：告警领取/关闭（需恢复后才可关闭并填写原因）、规则启停、故障注入便捷入口。
 */
import type { Alert, AlertRule, V4State } from './types';
import { activeFaultsAt, currentActor, riskItems, todoItems } from './core';
import { getRole, injectFault, recoverFault, tx } from './store';

export const opsSelectors = {
  alerts: (s: V4State) => s.alerts,
  alertRules: (s: V4State) => s.alertRules,
  activeAlerts: (s: V4State) => s.alerts.filter((a) => a.status === '待确认' || a.status === '处理中'),
  currentAlerts: (s: V4State) => s.alerts.filter((a) => a.status !== '已关闭'),
  historyAlerts: (s: V4State) => s.alerts.filter((a) => a.status === '已关闭'),
  alertById: (s: V4State, id: string) => s.alerts.find((a) => a.id === id) || null,
  activeFaults: (s: V4State) => activeFaultsAt(s, s.clock),
  monitorSamples: (s: V4State) => s.monitorSamples,
  riskItems: (s: V4State) => riskItems(s),
  todoItems: (s: V4State) => todoItems(s),
};

export const opsActions = {
  /** 领取告警：待确认 → 处理中。 */
  ackAlert(alertId: string): Alert {
    return tx(
      (draft) => {
        const a = draft.alerts.find((x) => x.id === alertId);
        if (!a) throw new Error(`告警不存在：${alertId}`);
        if (a.status !== '待确认') throw new Error(`当前状态不可领取：${a.status}`);
        const actor = currentActor(draft, getRole());
        a.status = '处理中';
        a.assignee = actor.name;
        a.timeline.push({ at: draft.clock, actor: actor.name, action: '领取', note: '开始处置' });
        return a;
      },
      { action: '领取告警', objectType: 'alert', objectId: alertId, objectName: alertId, after: '告警进入处理中' },
    );
  },

  /** 关闭告警：恢复前不允许关闭；必须记录处置原因。 */
  closeAlert(alertId: string, reason: string): Alert {
    return tx(
      (draft) => {
        const a = draft.alerts.find((x) => x.id === alertId);
        if (!a) throw new Error(`告警不存在：${alertId}`);
        if (a.status === '已关闭') throw new Error('告警已关闭，不能重复关闭');
        if (a.status !== '已恢复') throw new Error('告警尚未恢复，不能以关闭隐藏异常');
        const trimmed = (reason || '').trim();
        if (!trimmed) throw new Error('关闭告警必须填写处置结论/原因');
        const actor = currentActor(draft, getRole());
        a.status = '已关闭';
        a.closedAt = draft.clock;
        a.resolution = trimmed;
        a.assignee = a.assignee || actor.name;
        a.timeline.push({ at: draft.clock, actor: actor.name, action: '关闭', note: trimmed });
        return a;
      },
      {
        action: '关闭告警',
        objectType: 'alert',
        objectId: alertId,
        objectName: alertId,
        reason,
        before: '已恢复',
        after: '已关闭',
      },
    );
  },

  /** 启停告警规则。 */
  toggleAlertRule(ruleId: string, enabled: boolean): AlertRule {
    return tx(
      (draft) => {
        const rule = draft.alertRules.find((r) => r.id === ruleId);
        if (!rule) throw new Error(`告警规则不存在：${ruleId}`);
        if (rule.enabled === enabled) return rule;
        rule.enabled = enabled;
        rule.updatedAt = draft.clock;
        return rule;
      },
      { action: enabled ? '启用告警规则' : '停用告警规则', objectType: 'alertRule', objectId: ruleId, objectName: ruleId },
    );
  },

  /** 演示：注入 L02 整线故障（等价 store.injectFault('L02')）。 */
  injectL02Fault: () => injectFault('L02'),
  /** 演示：恢复 L02 故障（等价 store.recoverFault('L02')）。 */
  recoverL02Fault: () => recoverFault('L02'),
};

export const opsStubsNote = 'ops.ts 为基线最小实现，后续由监控分析与系统 Track 扩展。';