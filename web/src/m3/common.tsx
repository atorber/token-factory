// M3 页面共享 UI：复用 m1/common（分页/幂等/空态/错误态/风险确认）与 m2/common（财务守卫/只读模拟标签）。
// 新增 M3 专属：用量来源标签、账户渠道标签、尝试结果标签、费用行状态、流式部分交付/中断提示。
import React from 'react';
import { fmt } from '../api';
import {
  M1Head, EmptyBox, ErrorBox, RiskModal, usePagedList, useM1Write, M1Tag, money, num, hitRatioText,
} from '../m1/common';
import { GuardedAmount } from '../m2/common';
import { SIM_NOTE } from '../m2/client';

export { EmptyBox, ErrorBox, RiskModal, usePagedList, useM1Write, M1Tag, money, num, hitRatioText, GuardedAmount };

/** 页面头别名。 */
export const M3Head = M1Head;

/** 只读模拟/回放标签。 */
export function SimTag() {
  return <span className="tag info" title={SIM_NOTE}>只读模拟/回放</span>;
}

/* ---------------- 用量来源标签（实测/估计/待核对挂账） ---------------- */

const USAGE_SRC: Record<string, { tone: string; label: string }> = {
  measured: { tone: 'ok', label: '实测' },
  estimated: { tone: 'warn', label: '估计' },
  pending: { tone: 'err', label: '待核对挂账' },
};

export function UsageSourceTag({ source }: { source: string }) {
  const s = USAGE_SRC[source] || { tone: 'ghost', label: source };
  return <span className={`tag ${s.tone}`} title={source === 'pending' ? '未知用量挂账：缺少必要实测字段，待核对后结清' : undefined}><i className="dot" />{s.label}</span>;
}

/* ---------------- 账户渠道标签（open/internal/enterprise 三渠道独立可追踪） ---------------- */

const CHANNEL: Record<string, { tone: string; label: string }> = {
  open: { tone: 'brand', label: '开放平台' },
  internal: { tone: 'info', label: '内部成本中心' },
  enterprise: { tone: 'ok', label: '企业月结' },
};

export function ChannelTag({ channel }: { channel: string }) {
  const c = CHANNEL[channel] || { tone: 'ghost', label: channel };
  return <span className={`tag ${c.tone}`}><i className="dot" />{c.label}</span>;
}

/* ---------------- 尝试结果标签（失败/重试/部分交付） ---------------- */

const OUTCOME: Record<string, { tone: string; label: string }> = {
  pending: { tone: 'ghost', label: '待执行' },
  success: { tone: 'ok', label: '成功' },
  failed: { tone: 'err', label: '失败' },
  partial: { tone: 'warn', label: '部分交付' },
};

export function OutcomeTag({ outcome, partial }: { outcome: string; partial?: boolean }) {
  const o = OUTCOME[outcome] || { tone: 'ghost', label: outcome };
  return (
    <span className={`tag ${o.tone}`}>
      <i className="dot" />{partial && outcome !== 'partial' ? o.label + '·部分交付' : o.label}
    </span>
  );
}

/* ---------------- 费用行状态（pending/posted/reversed + 冲正引用） ---------------- */

const CHARGE_STATUS: Record<string, { tone: string; label: string }> = {
  pending: { tone: 'warn', label: '待入账' },
  posted: { tone: 'ok', label: '已入账' },
  reversed: { tone: 'err', label: '已冲正' },
};

export function ChargeStatusTag({ status }: { status: string }) {
  const s = CHARGE_STATUS[status] || { tone: 'ghost', label: status };
  return <span className={`tag ${s.tone}`}><i className="dot" />{s.label}</span>;
}

/* ---------------- 通用状态标签 ---------------- */

const COMMON_STATUS: Record<string, { tone: string; label: string }> = {
  active: { tone: 'ok', label: '生效中' },
  draft: { tone: 'ghost', label: '草稿' },
  archived: { tone: 'ghost', label: '已归档' },
  retired: { tone: 'ghost', label: '已下线' },
  superseded: { tone: 'ghost', label: '已被替代' },
  exhausted: { tone: 'warn', label: '已耗尽' },
  expired: { tone: 'ghost', label: '已过期' },
  suspended: { tone: 'warn', label: '已暂停' },
  closed: { tone: 'ghost', label: '已关闭' },
  revoked: { tone: 'err', label: '已撤销' },
  balanced: { tone: 'ok', label: '已平衡' },
  unbalanced: { tone: 'err', label: '有差异' },
  running: { tone: 'brand', label: '运行中' },
  queued: { tone: 'ghost', label: '排队中' },
  validating: { tone: 'info', label: '校验中' },
  completed: { tone: 'ok', label: '已完成' },
  partialFailed: { tone: 'warn', label: '部分失败' },
  cancelled: { tone: 'ghost', label: '已取消' },
  succeeded: { tone: 'ok', label: '成功' },
  failed: { tone: 'err', label: '失败' },
  skipped: { tone: 'ghost', label: '跳过' },
  ready: { tone: 'ok', label: '可下载' },
};

export function M3Status({ status }: { status: string }) {
  const s = COMMON_STATUS[status] || { tone: 'ghost', label: status };
  return <span className={`tag ${s.tone}`}><i className="dot" />{s.label}</span>;
}

/* ---------------- 流式部分交付/中断错误帧提示 ---------------- */

export function StreamFaultNote({ requestId }: { requestId?: string }) {
  return (
    <div className="alert warn mt16">
      <span className="ai">⚠️</span>
      <div>
        <b>流式中断/部分交付</b>
        <div className="sub">流式已交付内容后故障：不拼接另一模型回答、不重复输出、不重复扣费。</div>
        {requestId && <div className="sub mt4">请求 ID：<span className="mono">{requestId}</span>（可到「请求追踪」核对已交付状态与用量）。</div>}
      </div>
    </div>
  );
}

/* ---------------- 重试幂等提示 ---------------- */

export function IdemNote({ note = '重试复用业务键（Idempotency-Key），成功行复用结果不重复生产，批量取消仅停未执行行。' }: { note?: string }) {
  return <div className="sub"><span className="mono">⚙</span> {note}</div>;
}

/* ---------------- 覆盖率缺失提示 ---------------- */

export function CoverageNote({ hits, total }: { hits?: number; total?: number }) {
  const pct = total && total > 0 ? ((hits || 0) / total * 100).toFixed(1) + '%' : null;
  return (
    <div className="sub">
      {pct
        ? <>样本覆盖率 <span className="mono">{hits}/{total}（{pct}）</span></>
        : <>历史指标缺失：样本覆盖率不足，未覆盖历史指标（无法可信比较）。</>}
    </div>
  );
}

/* ---------------- 越权/无审批任务提示 ---------------- */

export function NoApprovalNote({ text = '授权变更留痕，无审批任务；越权折扣拒绝且不产生审批任务。' }: { text?: string }) {
  return <div className="sub">📋 {text}</div>;
}

/* ---------------- M4 边界提示（月结账单/成本分摊留 M4） ---------------- */

export function M4BoundaryNote() {
  return <div className="alert info"><span className="ai">ℹ️</span><div>企业月结账单生成、保底补差、成本分摊与利润在 M4 交付；此处仅展示 M3 已交付的账户/用量/费用/流水可核对数据，不伪造账单。</div></div>;
}

/* ---------------- 金额列守卫（财务分授） ---------------- */

/** 十进制金额展示：授权展示，未授权隐藏。 */
export function MoneyCell({ canSee, value, currency = 'CNY' }: { canSee: boolean; value?: string; currency?: string }) {
  if (!canSee) return <span className="sub" title="需成本/金额单独授权（admin 无隐式财务权）">🔒 已隐藏</span>;
  if (value === undefined || value === null || value === '') return <span className="mono">-</span>;
  return <span className="mono">{currency === 'CNY' ? '¥' : currency + ' '}{fmt(value)}</span>;
}

/** 命中率：零输入 → 无样本。 */
export function hitRatio(hitTokens: number, inputTokens: number | undefined): React.ReactNode {
  if (!inputTokens || inputTokens === 0) return <M1Tag kind="empty" />;
  return <span className="mono">{((hitTokens / inputTokens) * 100).toFixed(1)}%</span>;
}