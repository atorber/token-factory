// M4 企业控制台入口（企业财务角色，tenant_finance）：月结账单/保底进度/应付/
// 支付与开票/对账下载/调整明细。金额/成本/利润字段按 grants 隐藏（admin 无隐式财务权），
// 企业财务角色字段与权限按 grants 严格渲染——不展示内部机型成本。
import React, { useCallback, useEffect, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card } from '../components/ui';
import { m4List, buildQuery, errText } from './client';
import { M4Head, EmptyBox, ErrorBox, MoneyCell, M4Status, FloorProgress, FloorPeriodNote, ChannelTag } from './common';
import type { SettlementBill, BillPayment, BillInvoice } from './types';

export function EntConsolePage({ notify }: PageProps) {
  const [bills, setBills] = useState<SettlementBill[] | null>(null);
  const [err, setErr] = useState('');
  const [enterpriseId, setEnterpriseId] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [payments, setPayments] = useState<BillPayment[] | null>(null);
  const [invoices, setInvoices] = useState<BillInvoice[] | null>(null);

  const load = useCallback(() => {
    setErr('');
    m4List<SettlementBill>('/api/v2/bills' + buildQuery({ enterpriseId: enterpriseId || undefined, limit: 50 }))
      .then(r => setBills(r.items)).catch(e => setErr(errText(e)));
  }, [enterpriseId]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (id: string) => {
    setDetailId(id); setPayments(null); setInvoices(null);
    try {
      const [ps, is] = await Promise.allSettled([
        m4List<BillPayment>(`/api/v2/bills/${id}/payments` + buildQuery({ limit: 50 })),
        m4List<BillInvoice>(`/api/v2/bills/${id}/invoices` + buildQuery({ limit: 50 })),
      ]);
      setPayments(ps.status === 'fulfilled' ? ps.value.items : []);
      setInvoices(is.status === 'fulfilled' ? is.value.items : []);
    } catch (e) { notify(errText(e), 'warn'); setPayments([]); setInvoices([]); }
  };

  return (
    <>
      <M4Head title="企业月结账单视图（企业财务角色）" desc="月结账单/保底进度/应付/支付与开票/对账下载/调整明细 · 企业财务角色字段与权限按 grants 严格渲染（不展示内部机型成本）· /api/v2/bills · bill.read/profit.read" />
      <FloorPeriodNote />
      <Card title="月结账单 / 保底进度 / 应付" className="mb16" actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label>}>
        <div className="flex gap8 wrap mb8">
          <input className="inp" style={{ width: 200 }} placeholder="企业 enterpriseId" value={enterpriseId} onChange={e => setEnterpriseId(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <ErrorBox err={err} />
        {bills && bills.length === 0 && !err && <EmptyBox icon="🏢" title="暂无月结账单" desc="后端未接线或不存在账单（企业月结账单视图端点未接线或空态）。" />}
        {bills && bills.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>渠道</th><th>周期</th><th>合同/企业</th><th>保底进度</th><th className="num">应付</th><th>状态</th><th></th></tr></thead>
            <tbody>{bills.map(b => (
              <tr key={b.id}>
                <td><ChannelTag channel={b.channel} /></td>
                <td className="mono">{b.billPeriodId || '-'}</td>
                <td className="mono">{b.contractId}{b.enterpriseId ? ' / ' + b.enterpriseId : ''}</td>
                <td style={{ minWidth: 220 }}><FloorProgress consumption={b.netConsumption} floor={undefined} guaranteeFee={b.guaranteeFees} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={b.outstanding} currency={b.currency} /></td>
                <td><M4Status status={b.status} /></td>
                <td><button className="btn sm" onClick={() => openDetail(b.id)}>支付/开票</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {detailId && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <Card title={`支付记录 · ${detailId}`}>
            {payments && payments.length === 0 && <div className="sub">暂无支付记录。</div>}
            {payments && payments.length > 0 && (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>业务键</th><th>类型</th><th className="num">金额</th><th className="num">核销</th><th>状态</th></tr></thead>
                <tbody>{payments.map(p => (
                  <tr key={p.businessKey}><td className="mono" title={p.businessKey}>{p.businessKey.slice(0, 10)}…</td><td className="mono">{p.paymentKind}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={p.amount} currency={p.currency} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={p.appliedAmount} currency={p.currency} /></td><td><M4Status status={p.status} /></td></tr>
                ))}</tbody>
              </table></div>
            )}
          </Card>
          <Card title={`发票（支付与开票状态分离）· ${detailId}`}>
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
      )}

      <Card title="对账下载 / 调整明细" className="mb16">
        <div className="sub">
          企业财务角色可在「底座/渠道对账」（reconciliation.read）查看对账与内部收入抵消、下载对账清单；
          调整明细在「账单与保底月结」详情内查看（调整单/末期调整/迟到用量/退款，引用原行、不改历史关账）。
          本视图不展示内部机型成本（企业控制台边界：不展示内部成本细节）。
        </div>
        <div className="sub mt8">保底周期独立于出账周期：季度保底只在季度末补差，首尾月按合同折算/结转。</div>
      </Card>
    </>
  );
}