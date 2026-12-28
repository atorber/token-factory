// M4-B 账单与保底月结：账单列表/详情/保底进度/补差/保障费/调整/核销/应付、
// 关账操作（幂等/重关无新增补差）、调整单/末期调整/迟到用量/退款（引用原行不改历史、
// 高风险确认）、支付登记/核销（businessKey 防重/禁止重复扣款/核销上限）、
// 发票开具/状态（支付与开票状态分离）、企业月结账单视图与内部收入抵消展示。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, KpiCard } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m4List, m4Get, m4Write, m4WriteRouted, m4Task, buildQuery, errText } from './client';
import {
  M4Head, EmptyBox, ErrorBox, RiskModal, MoneyCell, M4Status, FloorProgress, FloorPeriodNote,
  ChannelTag, M1Tag,
} from './common';
import type { SettlementBill, BillLine, BillAdjustment, BillPayment, BillInvoice, BalanceOffset, BillDetail } from './types';

const BILL_CHANNELS = ['', 'enterprise', 'internal', 'open'];

const RISK: Record<string, { action: string; impacts: string[]; confirmLabel: string }> = {
  close: {
    action: '账单关账（保底补差/应收结算）',
    impacts: ['按分组/规则版本计算各保底组补差、独立保障费与其他调整', '关账幂等：再次关账无新增补差（复用已存在补差行）', '写审计，需操作人确认与原因'],
    confirmLabel: '确认关账',
  },
  adjust: {
    action: '调整单（credit/debit/refund/correction）',
    impacts: ['负向冲正引用原行（refLineId）、不改历史关账', '金额单独授权（admin 无隐式财务权）', '写审计，需操作人确认与原因'],
    confirmLabel: '确认提交调整',
  },
  late: {
    action: '迟到用量/退款/成本纠正（末期调整）',
    impacts: ['写关联调整单、不改历史关账', '迟到用量/退款/成本纠正写 BillAdjustment 关联行', '写审计，需操作人确认与原因'],
    confirmLabel: '确认提交',
  },
  pay: {
    action: '支付登记/核销（预付款/余额/已收款）',
    impacts: ['BusinessKey 唯一（支付防重、禁止重复扣款）', '核销不超过应收上限（appliedAmount ≤ 应收）', '支付状态与开票状态分离', '写审计，需操作人确认与原因'],
    confirmLabel: '确认登记',
  },
  invoice: {
    action: '发票开具（支付与开票状态分离）',
    impacts: ['开具发票（可含税率 taxRate），开票状态独立于支付', '作废发票为高风险操作（voided）', '写审计，需操作人确认与原因'],
    confirmLabel: '确认开具/作废',
  },
};

export function BillingPage({ notify }: PageProps) {
  const [items, setItems] = useState<SettlementBill[] | null>(null);
  const [err, setErr] = useState('');
  const [period, setPeriod] = useState('');
  const [contractId, setContractId] = useState('');
  const [status, setStatus] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const [detail, setDetail] = useState<SettlementBill | null>(null);
  const [lines, setLines] = useState<BillLine[] | null>(null);
  const [payments, setPayments] = useState<BillPayment[] | null>(null);
  const [invoices, setInvoices] = useState<BillInvoice[] | null>(null);
  const [adjustments, setAdjustments] = useState<BillAdjustment[] | null>(null);
  const [offsets, setOffsets] = useState<BalanceOffset[] | null>(null);

  const [op, setOp] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const [fForm, setFForm] = useState({ adjustmentType: 'credit', amount: '', refLineId: '', lateKind: 'lateUsage', paymentKind: 'cash', businessKey: '', invoiceNo: '', taxRate: '' });
  const [task, setTask] = useState<{ id: string; status: string; message?: string } | null>(null);

  const load = useCallback(() => {
    setErr('');
    m4List<SettlementBill>('/api/v2/bills' + buildQuery({
      period: period || undefined, contractId: contractId || undefined, status: status || undefined, limit: 50,
    })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [period, contractId, status]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (b: SettlementBill) => {
    setDetail(b); setLines(null); setPayments(null); setInvoices(null); setAdjustments(null); setOffsets(null); setTask(null);
    try {
      // GET /api/v2/bills/{id} 返回包装对象 {bill, lines, offsets, payments, invoices, adjustments}
      // （非裸 SettlementBill）；子资源数据优先使用内嵌字段，不再调用不存在的 GET /bills/{id}/lines|payments|invoices 与 /bill-periods。
      const d = await m4Get<BillDetail>(`/api/v2/bills/${b.id}`);
      setDetail(d.bill);
      setLines(d.lines || []);
      setOffsets(d.offsets || []);
      setPayments(d.payments || []);
      setInvoices(d.invoices || []);
      setAdjustments(d.adjustments || []);
    } catch (e) { notify(errText(e), 'warn'); setLines([]); }
  };

  // 关账为同步响应（后端返回 200 {taskId, status:"completed", bill}，非 202 异步任务）；
// 仍兼容可能出现的异步语义（status!="completed" 时经 /operations/{id} 轮询）。
  const confirmClose = async (r: string) => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await m4Write<{ taskId?: string; status?: string; bill?: SettlementBill }>('/api/v2/bills/close', {
        billPeriodId: detail.billPeriodId, reason: r,
      }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = '';
      setOp(null); setReason('');
      if (res?.status === 'completed' || res?.bill) {
        notify('关账完成（同步，幂等：重关无新增补差）', 'ok');
        load();
        openDetail(detail);
      } else if (res?.taskId && !['completed', 'succeeded'].includes(res.status || '')) {
        setTask({ id: res.taskId, status: res.status || 'running' });
        notify('关账任务已提交（异步）', 'ok');
        pollTask(res.taskId);
      } else {
        notify('关账已确认（无异步任务）', 'ok'); openDetail(detail);
      }
    } catch (e) { notify(errText(e), 'err'); setOp(null); }
    finally { setBusy(false); }
  };

  const pollTask = async (id: string) => {
    try {
      const t = await m4Task(id);
      setTask(t);
      if (!['succeeded', 'completed', 'failed', 'cancelled', 'partialFailed'].includes(t.status)) {
        setTimeout(() => pollTask(id), 2000);
      } else if (['succeeded', 'completed'].includes(t.status)) {
        notify('关账任务完成', 'ok'); load();
      } else {
        notify('关账任务 ' + t.status + (t.message ? '：' + t.message : ''), 'warn');
      }
    } catch { /* 任务端点未接线时静默保留状态 */ }
  };

  const slot = { get: () => keyRef.current || (keyRef.current = genIdempotencyKey()) };

  const confirmWrite = async (r: string) => {
    if (!detail) return;
    setBusy(true);
    try {
      if (op === 'adjust') {
        await m4WriteRouted(`/api/v2/bills/${detail.id}/adjustments`, {
          adjustmentType: fForm.adjustmentType, amount: fForm.amount, refLineId: fForm.refLineId || undefined, reason: r,
        }, { slot }, notify);
      } else if (op === 'late') {
        await m4WriteRouted(`/api/v2/bills/${detail.id}/late-adjustments`, {
          kind: fForm.lateKind, amount: fForm.amount, refLineId: fForm.refLineId || undefined, reason: r,
        }, { slot }, notify);
      } else if (op === 'pay') {
        await m4WriteRouted(`/api/v2/bills/${detail.id}/payments`, {
          paymentKind: fForm.paymentKind, amount: fForm.amount, businessKey: fForm.businessKey || undefined, reason: r,
        }, { slot }, notify);
      } else if (op === 'invoice') {
        await m4WriteRouted(`/api/v2/bills/${detail.id}/invoices`, {
          amount: fForm.amount, taxRate: fForm.taxRate || undefined, invoiceNo: fForm.invoiceNo || undefined, reason: r,
        }, { slot }, notify);
      }
      keyRef.current = ''; // 成功清除业务键
      setOp(null); setReason(''); openDetail(detail);
    } catch (e) { notify(errText(e), 'err'); setOp(null); }
    finally { setBusy(false); }
  };

  const riskSel = op === 'close' ? RISK.close : op === 'adjust' ? RISK.adjust : op === 'late' ? RISK.late : op === 'pay' ? RISK.pay : op === 'invoice' ? RISK.invoice : null;

  return (
    <>
      <M4Head title="账单与保底月结" desc="账单列表/详情（净消费/各保底组补差/独立保障费/其他调整/尾差/应收/预付款/余额/收款核销/应付）· 关账幂等 · 调整/末期/迟到/退款 · 支付核销 businessKey 防重 · 开票状态分离 · /api/v2/bills · bill.*" />
      <FloorPeriodNote />
      <Card title="账单列表" className="mb16" actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label>}>
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 140 }} placeholder="周期 period" value={period} onChange={e => setPeriod(e.target.value)} />
          <input className="inp" style={{ width: 200 }} placeholder="合同 contractId" value={contractId} onChange={e => setContractId(e.target.value)} />
          <select className="inp" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            {['draft', 'closed', 'adjusted', 'finalized'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <div className="sub mt8">周期应收 = 全部净消费 + 各组补差 + 独立保障费 + 其他合同调整；预付款/已扣余额/已收款核销应收（禁止重复扣款）；尾差单列（roundingDebit）。</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🧾" title="暂无账单" desc="后端未接线或不存在账单（列表端点 /api/v2/bills 未接线或空态）。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>渠道</th><th>周期</th><th>合同/企业</th><th className="num">净消费</th><th className="num">补差</th><th className="num">应收</th><th className="num">未结</th><th>状态</th><th></th></tr></thead>
            <tbody>{items.map(b => (
              <tr key={b.id}>
                <td><ChannelTag channel={b.channel} /></td>
                <td className="mono">{b.billPeriodId || '-'}</td>
                <td className="mono">{b.contractId}{b.enterpriseId ? ' / ' + b.enterpriseId : ''}</td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={b.netConsumption} currency={b.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={b.floorTopUps} currency={b.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={b.totalReceivable} currency={b.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={b.outstanding} currency={b.currency} /></td>
                <td><M4Status status={b.status} /></td>
                <td><button className="btn sm" onClick={() => openDetail(b)}>详情/关账/核销</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {detail && (
        <>
          <Card title={`账单详情 · ${detail.id}`} className="mb16" actions={<>
            <button className="btn" onClick={() => setOp('close')} title="bill.close">关账</button>
            <button className="btn" onClick={() => setOp('adjust')} title="bill.adjust">调整单</button>
            <button className="btn" onClick={() => setOp('late')} title="bill.adjust">末期/迟到/退款</button>
            <button className="btn" onClick={() => setOp('pay')} title="bill.pay">支付核销</button>
            <button className="btn" onClick={() => setOp('invoice')} title="bill.invoice">开票</button>
          </>}>
            <div className="kpis-wrap" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: 12 }}>
              <KpiCard label="净消费" value={<MoneyCell canSee={canSeeFinance} value={detail.netConsumption} currency={detail.currency} />} />
              <KpiCard label="各保底组补差" value={<MoneyCell canSee={canSeeFinance} value={detail.floorTopUps} currency={detail.currency} />} />
              <KpiCard label="独立保障费" value={<MoneyCell canSee={canSeeFinance} value={detail.guaranteeFees} currency={detail.currency} />} />
              <KpiCard label="其他调整" value={<MoneyCell canSee={canSeeFinance} value={detail.otherAdjustments} currency={detail.currency} />} />
              <KpiCard label="尾差" value={<MoneyCell canSee={canSeeFinance} value={detail.roundingDebit} currency={detail.currency} />} />
              <KpiCard label="周期应收" value={<MoneyCell canSee={canSeeFinance} value={detail.totalReceivable} currency={detail.currency} />} />
              <KpiCard label="预付款核销" value={<MoneyCell canSee={canSeeFinance} value={detail.prepaidApplied} currency={detail.currency} />} />
              <KpiCard label="已扣余额核销" value={<MoneyCell canSee={canSeeFinance} value={detail.balanceApplied} currency={detail.currency} />} />
              <KpiCard label="已收款核销" value={<MoneyCell canSee={canSeeFinance} value={detail.receivedApplied} currency={detail.currency} />} />
              <KpiCard label="未结应付" value={<MoneyCell canSee={canSeeFinance} value={detail.outstanding} currency={detail.currency} />} />
            </div>
          </Card>

          <Card title="保底进度与合同/保底组" className="mb16">
            <FloorProgress consumption={detail.netConsumption} floor={undefined} guaranteeFee={detail.guaranteeFees} />
            <div className="sub mt8">合同 <span className="mono">{detail.contractId}</span> · 出账周期（billPeriodId）<span className="mono">{detail.billPeriodId || '-'}</span> · 币种 <span className="mono">{detail.currency}</span> · <M4Status status={detail.status} /></div>
            <div className="sub mt8">保底周期独立于出账周期：季度保底只在季度末补差，首尾月按合同折算/结转（无 /bill-periods 列表端点，出账周期信息来自账单 billPeriodId）。</div>
          </Card>

          {task && <Card title="关账任务状态" className="mb16"><div className="flex gap8 wrap"><span className="mono">{task.id}</span><M4Status status={task.status} />{task.message && <span className="sub">{task.message}</span>}<span className="sub">重关无新增补差（以已存在补差行幂等返回）；任务可离页经 GET /operations/{'{id}'} 追踪。</span></div></Card>}

          {lines !== null && (
            <Card title="账单明细行（冲正引用原行、尾差单列）" className="mb16">
              {lines.length === 0 && <div className="sub">暂无明细行（内嵌于 GET /api/v2/bills/{'{id}'} 响应的 lines，未产生明细即空态）。</div>}
              {lines.length > 0 && (
                <div className="tbl-wrap"><table className="tbl">
                  <thead><tr><th>行类型</th><th>itemKey</th><th>保底组</th><th className="num">金额</th><th>引用原行</th><th>状态</th></tr></thead>
                  <tbody>{lines.map(l => (
                    <tr key={l.itemKey}><td><span className="tag ghost">{l.lineKind}</span></td><td className="mono" title={l.itemKey}>{l.itemKey.slice(0, 12)}…</td><td className="mono">{l.floorGroupId || '-'}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={l.amount} currency={l.currency} /></td><td className="mono">{l.refLineId || '-'}</td><td><M4Status status={l.status} /></td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </Card>
          )}

          {(adjustments !== null || offsets !== null) && (
            <Card title="调整单 / 末期 / 迟到 / 退款 / 核销 offset" className="mb16">
              <div className="sub mb8">负向冲正引用原行（refLineId），不改历史关账；核销 offset 记录预付款/已扣余额/已收款核销应收。</div>
              {adjustments && adjustments.length === 0 && offsets && offsets.length === 0 && <div className="sub">暂无调整单与核销 offset（内嵌数据空态）。</div>}
              {adjustments && adjustments.length > 0 && (
                <div className="tbl-wrap"><table className="tbl">
                  <thead><tr><th>调整单</th><th>类型</th><th className="num">金额</th><th>引用原行</th><th>状态</th></tr></thead>
                  <tbody>{adjustments.map(a => (
                    <tr key={a.id}><td className="mono" title={a.id}>{a.id.slice(0, 10)}…</td><td><span className="tag ghost">{a.adjustmentType}</span></td><td className="num"><MoneyCell canSee={canSeeFinance} value={a.amount} /></td><td className="mono">{a.refLineId || '-'}</td><td><M4Status status={a.status} /></td></tr>
                  ))}</tbody>
                </table></div>
              )}
              {offsets && offsets.length > 0 && (
                <div className="tbl-wrap mt8"><table className="tbl">
                  <thead><tr><th>核销</th><th>来源</th><th className="num">金额</th><th>状态</th></tr></thead>
                  <tbody>{offsets.map(o => (
                    <tr key={o.id}><td className="mono">{o.sourceKind}</td><td className="mono" title={o.sourceId}>{o.sourceId}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={o.amount} /></td><td><M4Status status={o.status} /></td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </Card>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <Card title="支付/核销记录（支付与开票状态分离）">
              {payments && payments.length === 0 && <div className="sub">暂无可削回款项。</div>}
              {payments && payments.length > 0 && (
                <div className="tbl-wrap"><table className="tbl">
                  <thead><tr><th>业务键</th><th>类型</th><th className="num">金额</th><th className="num">核销</th><th>状态</th></tr></thead>
                  <tbody>{payments.map(p => (
                    <tr key={p.businessKey}><td className="mono" title={p.businessKey}>{p.businessKey.slice(0, 10)}…</td><td className="mono">{p.paymentKind}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={p.amount} currency={p.currency} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={p.appliedAmount} currency={p.currency} /></td><td><M4Status status={p.status} /></td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </Card>
            <Card title="发票记录（状态独立于支付）">
              {invoices && invoices.length === 0 && <div className="sub">暂无发票。</div>}
              {invoices && invoices.length > 0 && (
                <div className="tbl-wrap"><table className="tbl">
                  <thead><tr><th>发票号</th><th className="num">金额</th><th className="num">税额</th><th>状态</th></tr></thead>
                  <tbody>{invoices.map(iv => (
                    <tr key={iv.id}><td className="mono">{iv.invoiceNo || '-'}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={iv.amount} currency={iv.currency} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={iv.taxAmount} currency={iv.currency} /></td><td><M4Status status={iv.status} /></td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </Card>
          </div>
        </>
      )}

      <RiskModal
        open={!!op}
        risk={riskSel}
        reason={reason}
        busy={busy}
        onReason={setReason}
        onClose={() => { setOp(null); setReason(''); }}
        onConfirm={(r) => {
          // 高风险确认：关账走异步任务，其余 /{id}/... 写。
          if (op === 'close') confirmClose(r);
          else confirmWrite(r);
        }}
      />
    </>
  );
}