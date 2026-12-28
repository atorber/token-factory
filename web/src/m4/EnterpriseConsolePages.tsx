// 企业月结账单视图（企业财务角色）：月结账单/保底进度/应付/
// 支付与开票/对账下载/调整明细。金额/成本/利润字段按授权隐藏，
// 企业财务角色字段与权限按授权严格渲染，不展示内部机型成本。
import React, { useCallback, useEffect, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card } from '../components/ui';
import { m4List, m4Get, buildQuery, errText, isForbidden } from './client';
import { M4Head, EmptyBox, ErrorBox, MoneyCell, M4Status, FloorProgress, FloorPeriodNote, ChannelTag } from './common';
import type { SettlementBill, BillPayment, BillInvoice, BillDetail } from './types';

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
    setBills(null);
    m4List<SettlementBill>('/api/v2/bills' + buildQuery({ enterpriseId: enterpriseId || undefined, limit: 50 }), undefined, { allowForbidden: true })
      .then(r => setBills(Array.isArray(r?.items) ? r.items : []))
      .catch(e => {
        setBills([]);
        setErr(isForbidden(e)
          ? '当前账号暂无权查看企业月结账单，或企业租户账单数据范围尚未完成授权对齐；请稍后重试，其余账单与充值功能不受影响。'
          : errText(e));
      });
  }, [enterpriseId]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (id: string) => {
    setDetailId(id); setPayments(null); setInvoices(null);
    try {
      // GET /api/v2/bills/{id} 返回包装对象，支付/发票取内嵌字段（不调用不存在的 GET /bills/{id}/payments|invoices）。
      const d = await m4Get<BillDetail>(`/api/v2/bills/${id}`, { allowForbidden: true });
      setPayments(Array.isArray(d?.payments) ? d.payments : []);
      setInvoices(Array.isArray(d?.invoices) ? d.invoices : []);
    } catch (e) {
      notify(isForbidden(e) ? '当前账号暂无权查看该月结账单明细，请稍后重试。' : errText(e), 'warn');
      setPayments([]); setInvoices([]);
    }
  };

  return (
    <>
      <M4Head title="企业月结账单" desc="月结账单/保底进度/应付/支付与开票/对账下载/调整明细；按企业角色授权展示，不展示内部机型成本" />
      <FloorPeriodNote />
      <Card title="月结账单 / 保底进度 / 应付" className="mb16" actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label>}>
        <div className="flex gap8 wrap mb8">
          <input className="inp" style={{ width: 200 }} placeholder="企业 enterpriseId" value={enterpriseId} onChange={e => setEnterpriseId(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <ErrorBox err={err} />
        {bills && bills.length === 0 && !err && <EmptyBox icon="🏢" title="暂无月结账单" desc="暂无月结账单数据，可稍后重试或调整筛选条件。" />}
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
          企业财务角色可在「账单与充值 · 对账与财务记录」查看对账与内部收入抵消、下载对账清单；
          调整明细在「账单与保底月结」详情内查看（调整单/末期调整/迟到用量/退款，引用原行、不改历史关账）。
          本视图不展示内部机型成本（企业控制台边界：不展示内部成本细节）。
        </div>
        <div className="sub mt8">保底周期独立于出账周期：季度保底只在季度末补差，首尾月按合同折算/结转。</div>
      </Card>
    </>
  );
}