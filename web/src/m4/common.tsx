// M4 页面共享 UI：复用 m1/common（分页/幂等/空态/错误态/风险确认）与 m3 的钱格/状态标签。
// 新增 M4 专属：账单状态、关账期状态、支出/开票状态分离、费用桶标签、成本期间状态机、
// 保底进度条、未归属/未分配/暂估/未知标签、L1/L2/L3 禁止跨层相加提示。
import React from 'react';
import { fmt } from '../api';
import {
  M1Head, EmptyBox, ErrorBox, RiskModal, usePagedList, useM1Write, M1Tag, money, num,
} from '../m1/common';
import type { RiskAction } from '../m1/common';
import { ChannelTag } from '../m3/common';

export {
  EmptyBox, ErrorBox, RiskModal, usePagedList, useM1Write, M1Tag, money, num, ChannelTag,
};
export type { RiskAction };

/** 页面头别名。 */
export const M4Head = M1Head;

/* ---------------- 金额列守卫（财务分授，admin 无隐式财务权） ---------------- */

export function MoneyCell({ canSee, value, currency = 'CNY' }: { canSee: boolean; value?: string; currency?: string }) {
  if (!canSee) return <span className="sub" title="需成本/金额/毛利单独授权（admin 无隐式财务权）">🔒 已隐藏</span>;
  if (value === undefined || value === null || value === '') return <span className="mono">-</span>;
  return <span className="mono">{currency === 'CNY' ? '¥' : currency + ' '}{fmt(value)}</span>;
}

/* ---------------- 金额（跨来源不可直接相加，用于守恒核对） ---------------- */

/** 十进制字符串求和/差，用于分摊守恒/收支守恒复算展示；NaN 回退 '-'。 */
export function sumDec(values: (string | undefined)[], invert: boolean[] = []): string {
  let acc = 0;
  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    if (Number.isNaN(v)) return '-';
    acc += invert[i] ? -v : v;
  }
  return acc.toFixed(4).replace(/\.?0+$/, '');
}

/* ---------------- 状态标签 ---------------- */

const STATUS: Record<string, { tone: string; label: string }> = {
  draft: { tone: 'ghost', label: '草稿' },
  closed: { tone: 'ghost', label: '已关账' },
  adjusted: { tone: 'warn', label: '已调整' },
  finalized: { tone: 'ok', label: '已定稿' },
  open: { tone: 'brand', label: '开账' },
  closing: { tone: 'warn', label: '关账中' },
  reopened: { tone: 'warn', label: '已重开' },
  posted: { tone: 'ok', label: '已入账' },
  reversed: { tone: 'err', label: '已冲正' },
  pending: { tone: 'warn', label: '待处理' },
  applied: { tone: 'ok', label: '已应用' },
  active: { tone: 'ok', label: '生效中' },
  exhausted: { tone: 'warn', label: '已耗尽' },
  issued: { tone: 'ok', label: '已开具' },
  voided: { tone: 'err', label: '已作废' },
  running: { tone: 'brand', label: '运行中' },
  balanced: { tone: 'ok', label: '已平衡' },
  unbalanced: { tone: 'err', label: '有差异' },
  imported: { tone: 'info', label: '已导入' },
  deduplicated: { tone: 'ghost', label: '重复导入' },
  allocated: { tone: 'ok', label: '已分摊' },
  verified: { tone: 'info', label: '已核对' },
  estimated: { tone: 'warn', label: '预估' },
  superseded: { tone: 'ghost', label: '已被替代' },
  provisional: { tone: 'warn', label: '暂估' },
  analysis: { tone: 'info', label: '仅分析' },
};

export function M4Status({ status }: { status: string }) {
  const s = STATUS[status] || { tone: 'ghost', label: status };
  return <span className={`tag ${s.tone}`} title={s.label === status ? undefined : status}><i className="dot" />{s.label}</span>;
}

/* ---------------- 费用桶标签（R6 §3.2.3） ---------------- */

const BUCKETS: Record<string, { tone: string; label: string; desc: string }> = {
  production: { tone: 'ok', label: '有效生产', desc: '实际生产消耗' },
  reserve: { tone: 'brand', label: '保障预留', desc: '未实际使用的保障份额（已借用计实际使用）' },
  idle: { tone: 'ghost', label: '闲置', desc: '未利用产能（闲置保留）' },
  fault: { tone: 'err', label: '故障', desc: '故障期间成本' },
  failureLoss: { tone: 'warn', label: '失败损耗', desc: '失败重试损耗（保留分类）' },
  test: { tone: 'info', label: '测试', desc: '测试/QA 消耗' },
  build: { tone: 'info', label: '建设', desc: '产线建设期成本' },
  abnormal: { tone: 'err', label: '异常池', desc: '未归属费用' },
};

export function BucketTag({ bucket }: { bucket: string }) {
  const b = BUCKETS[bucket] || { tone: 'ghost', label: bucket, desc: bucket };
  return <span className={`tag ${b.tone}`} title={b.desc}><i className="dot" />{b.label}</span>;
}

/* ---------------- 成本期间状态机（预估→已导入→已分摊→已核对→已关账） ---------------- */

export const COST_PERIOD_STEPS = [
  { key: 'estimated', label: '预估' },
  { key: 'imported', label: '已导入' },
  { key: 'allocated', label: '已分摊' },
  { key: 'verified', label: '已核对' },
  { key: 'closed', label: '已关账' },
];

/* ---------------- 保底进度条（季度保底独立于出账周期） ---------------- */

export function FloorProgress({ consumption, floor, guaranteeFee }: { consumption?: string; floor?: string; guaranteeFee?: string }) {
  const cons = Number(consumption || 0);
  const fl = Number(floor || 0);
  const effCons = cons + Number(guaranteeFee || 0); // 计入保底的保障费（合同配置）
  const ratio = fl > 0 ? Math.min(1, effCons / fl) : 0;
  const topUp = Math.max(0, fl - effCons);
  return (
    <div>
      <div className="pbar" style={{ marginBottom: 6 }}>
        <div className={`bar ${ratio >= 1 ? 'ok' : ratio > 0.75 ? 'warn' : 'err'}`}>
          <i style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
        </div>
        <span>{fl > 0 ? (ratio * 100).toFixed(1) + '%' : '无保底'}</span>
      </div>
      <div className="sub">
        合资格净消费 {money(consumption)}{guaranteeFee ? ` + 计入保底保障费 ${money(guaranteeFee)}` : ''} = {money(effCons.toFixed(2))}
        {fl > 0 ? ` / 保底 ${money(String(fl))}` : ''}；补差 <span className="mono">{money(topUp.toFixed(2))}</span>
      </div>
    </div>
  );
}

/* ---------------- L1/L2/L3 累计展示（禁止跨层相加） ---------------- */

export function LayerBar({ l1, l2, l3 }: { l1?: string; l2?: string; l3?: string }) {
  const v1 = Number(l1 || 0); const v2 = Number(l2 || 0); const v3 = Number(l3 || 0);
  const max = Math.max(1, v1, v2, v3);
  return (
    <div>
      {[['L1 GPU 租金', v1, 'brand'], ['L2 +基础设施', v2, 'info'], ['L3 +费销研管', v3, 'warn']].map(([k, v, cls]) => (
        <div key={k as string} style={{ marginBottom: 8 }}>
          <div className="flex-c" style={{ marginBottom: 4 }}>
            <span style={{ fontSize: 12.5 }} className="f1">{k}</span>
            <span className="mono" style={{ fontSize: 12.5 }}>{money(String(v))}</span>
          </div>
          <div className={`bar ${cls}`}><i style={{ width: `${((v as number) / max * 100).toFixed(1)}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

/** 未归属/未分配明示（含非请求项回到工厂总额）。 */
export function UnallocatedTag({ unallocated }: { unallocated?: boolean }) {
  if (!unallocated) return null;
  return <span className="tag warn" title="未归属/未分配明示：含非请求项时必须回到工厂总额">未归属/未分配</span>;
}

/** 缓存偏差仅分析、禁止重复入账标签。 */
export function AnalysisOnlyNote({ text = '缓存偏差为分析指标（仅分析，禁止重复入账），不计入利润层。' }: { text?: string }) {
  return <div className="sub">📊 {text}</div>;
}

/** 保底周期独立于出账周期提示。 */
export function FloorPeriodNote() {
  return <div className="alert info"><span className="ai">ℹ️</span><div>保底周期独立于出账周期：季度保底只在季度末补差，首尾月按合同折算/结转；账单仍按月出账。</div></div>;
}