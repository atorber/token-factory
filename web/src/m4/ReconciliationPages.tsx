// M4-B 底座/渠道对账：对账列表/发起、差异项（暂估 provisional/缺成本未知不填零）、
// 底座费用 vs 导入费用、内部收入合并抵消数据、差异明细与追踪。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m4List, m4WriteRouted, buildQuery, errText } from './client';
import { M4Head, EmptyBox, ErrorBox, RiskModal, MoneyCell, M4Status } from './common';
import type { CostReconciliation } from './types';

export function ReconciliationPage({ notify }: PageProps) {
  const [items, setItems] = useState<CostReconciliation[] | null>(null);
  const [err, setErr] = useState('');
  const [channel, setChannel] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  // 发起对账表单
  const [createOpen, setCreateOpen] = useState(false);
  const [cf, setCf] = useState({ channel: 'lease', periodStart: '', periodEnd: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');
  const slot = { get: () => keyRef.current || (keyRef.current = genIdempotencyKey()) };

  const load = useCallback(() => {
    setErr('');
    m4List<CostReconciliation>('/api/v2/cost-reconciliations' + buildQuery({
      channel: channel || undefined, periodStart: periodStart || undefined, periodEnd: periodEnd || undefined, limit: 50,
    })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [channel, periodStart, periodEnd]);
  useEffect(() => { load(); }, [load]);

  const create = async (r: string) => {
    setBusy(true);
    try {
      const res = await m4WriteRouted('/api/v2/cost-reconciliations', {
        channel: cf.channel, periodStart: cf.periodStart, periodEnd: cf.periodEnd, reason: r,
      }, { slot }, notify);
      if (res) { keyRef.current = ''; notify('对账已发起（差异项/内部抵消由后端返回）', 'ok'); setCreateOpen(false); setCf({ ...cf, reason: '' }); load(); }
    } finally { setBusy(false); }
  };

  return (
    <>
      <M4Head title="底座/渠道对账" desc="对账列表/发起、差异项（暂估 provisional/缺成本未知不填零）、底座费用 vs 导入费用、内部收入合并抵消 · /api/v2/cost-reconciliations · reconciliation.*" />
      <Card title="查询/发起对账" className="mb16" actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label>}>
        <div className="flex gap8 wrap">
          <select className="inp" value={channel} onChange={e => setChannel(e.target.value)}>
            <option value="">全部渠道</option>
            <option value="lease">lease 底座租赁</option>
            <option value="internal">internal 内部</option>
          </select>
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="periodStart" value={periodStart} onChange={e => setPeriodStart(e.target.value)} />
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="periodEnd" value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
          <button className="btn" onClick={() => setCreateOpen(true)}>发起对账</button>
        </div>
        <div className="sub mt8">底座费用（M1 交付/试租/分配）与费用导入按批次核对；缺费用显示「暂估」（provisional），缺成本显示「未知」且不填零（diff="unknown"）；内部收入合并抵消数据（internalEliminated）。</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="⚖️" title="暂无底座/渠道对账" desc="后端未接线或不存在对账（/api/v2/cost-reconciliations 未接线或空态）。" />}
        {items && items.length > 0 && items.map(r => (
          <Card title={`${r.channel} · ${r.periodStart.slice(0, 10)} ~ ${r.periodEnd.slice(0, 10)}`} key={r.id} className="mt8" noPad>
            <div className="flex-c gap8" style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)' }}>
              <M4Status status={r.status} />
              {r.internalEliminated && <span className="sub">内部收入抵消 <MoneyCell canSee={canSeeFinance} value={r.internalEliminated} /></span>}
              {r.status === 'unbalanced' && <span className="sub" style={{ color: 'var(--err)' }}>存在差异（未解决差异可导出追踪清单）</span>}
            </div>
            {r.items && r.items.length > 0 && (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>类型</th><th>差异项 itemKey</th><th className="num">底座费用 expected</th><th className="num">导入费用 actual</th><th className="num">差异 diff</th><th>备注</th></tr></thead>
                <tbody>{r.items.map((it, i) => (
                  <tr key={i}>
                    <td><span className="tag ghost">{it.kind}</span></td>
                    <td className="mono" title={it.itemKey}>{it.itemKey}</td>
                    <td className="num">{it.kind === 'provisional' ? <span className="tag warn" title="缺费用，暂估">暂估</span> : <MoneyCell canSee={canSeeFinance} value={it.expectedAmount} />}</td>
                    <td className="num"><MoneyCell canSee={canSeeFinance} value={it.actualAmount} /></td>
                    <td className="num">{it.diff === 'unknown' ? <span className="tag err" title="缺成本：未知，不填零">未知</span> : <MoneyCell canSee={canSeeFinance} value={it.diff} />}</td>
                    <td className="sub">{it.note || '-'}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </Card>
        ))}
      </Card>

      <RiskModal
        open={createOpen}
        risk={{ action: `发起底座/渠道对账（${cf.channel}）`, impacts: ['按批次核对底座费用与导入费用', '差异项：缺费用暂估、缺成本未知不填零', '写审计，需操作人确认与原因'], confirmLabel: '确认发起' }}
        reason={cf.reason}
        busy={busy}
        onReason={v => setCf({ ...cf, reason: v })}
        onClose={() => { setCreateOpen(false); setCf({ ...cf, reason: '' }); keyRef.current = ''; }}
        onConfirm={(r) => create(r)}
      />
    </>
  );
}