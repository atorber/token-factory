import React, { useCallback, useEffect, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal, StatusTag, KpiCard } from '../components/ui';
import { m1Get, errText } from './client';
import {
  usePagedList, useM1Write, M1Head, M1Tag, EmptyBox, ErrorBox, money, RiskModal, writeRouted,
} from './common';
import type { Offer, ComputeDemand, Delivery, TrialRentCost } from './types';

type Tab = 'offers' | 'demand' | 'delivery';

const DEMAND_STEPS: { key: string; label: string }[] = [
  { key: 'draft', label: '草稿' },
  { key: 'submitted', label: '已提交' },
  { key: 'accepted', label: '已受理' },
  { key: 'partiallyDelivered', label: '部分交付' },
  { key: 'fulfilled', label: '已交付' },
  { key: 'released', label: '已释放' },
];

export function SupplyPage({ notify }: PageProps) {
  const [tab, setTab] = useState<Tab>('offers');

  // 报价查询：草稿与已应用筛选分离，点击“查询”才请求。
  const [draftQ, setDraftQ] = useState({ region: '', from: '', to: '', machine: '' });
  const [appliedQ, setAppliedQ] = useState({ region: '', from: '', to: '', machine: '' });
  const offers = usePagedList<Offer>('/api/v2/supply/offers', appliedQ);

  // 需求提交
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitFor, setSubmitFor] = useState<Offer | null>(null);
  const [demandForm, setDemandForm] = useState({ planId: '', offerId: '', quantity: '', alternatives: '', reason: '' });
  const demandWrite = useM1Write();

  // 需求详情
  const [demandId, setDemandId] = useState('');
  const [demand, setDemand] = useState<ComputeDemand | null>(null);
  const [demandErr, setDemandErr] = useState('');
  const [demandLoading, setDemandLoading] = useState(false);

  // 交付与费用
  const [deliveryId, setDeliveryId] = useState('');
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [deliveryErr, setDeliveryErr] = useState('');
  const [charges, setCharges] = useState<TrialRentCost[] | null>(null);
  const [chargesErr, setChargesErr] = useState('');
  const [risk, setRisk] = useState<{ action: string; impacts: string[]; confirmLabel: string; exec: (reason: string) => Promise<void> } | null>(null);
  const [riskReason, setRiskReason] = useState('');
  const actionWrite = useM1Write();

  const loadDemand = useCallback(async (id: string) => {
    if (!id.trim()) return;
    setDemandLoading(true);
    setDemandErr('');
    try {
      setDemand(await m1Get<ComputeDemand>(`/api/v2/compute-demands/${id.trim()}`));
    } catch (e) { setDemandErr(errText(e)); setDemand(null); }
    finally { setDemandLoading(false); }
  }, []);

  const loadDelivery = useCallback(async (id: string) => {
    if (!id.trim()) return;
    setDeliveryErr('');
    try {
      const d = await m1Get<any>(`/api/v2/deliveries/${id.trim()}`);
      // 价格类字段按合同隐藏展示由后端决定；前端仅展示返回字段。
      setDelivery(d as Delivery);
    } catch (e) { setDeliveryErr(errText(e)); setDelivery(null); }
  }, []);

  const loadCharges = useCallback(async (id: string) => {
    if (!id.trim()) return;
    setChargesErr('');
    try {
      const r = await m1Get<{ items: TrialRentCost[] }>(`/api/v2/deliveries/${id.trim()}/charges`);
      setCharges(r.items || []);
    } catch (e) { setChargesErr(errText(e)); setCharges(null); }
  }, []);

  useEffect(() => { if (deliveryId.trim()) { void loadDelivery(deliveryId); void loadCharges(deliveryId); } }, [deliveryId, loadDelivery, loadCharges]);

  const openSubmit = (o: Offer) => {
    setSubmitFor(o);
    setDemandForm(f => ({ ...f, offerId: o.id, planId: '', quantity: '', alternatives: '', reason: '' }));
    setSubmitOpen(true);
  };

  const doSubmitDemand = async () => {
    if (!demandForm.planId.trim() || !demandForm.offerId.trim() || !demandForm.quantity || !demandForm.reason.trim()) {
      notify('计划单、报价、数量与原因必填', 'warn');
      return;
    }
    await demandWrite.run(async (key) => {
      const res = await writeRouted<{ taskId?: string; demandId?: string; demand?: ComputeDemand }>(
        '/api/v2/compute-demands',
        {
          planId: demandForm.planId.trim(),
          offerId: demandForm.offerId.trim(),
          quantity: Number(demandForm.quantity),
          alternatives: demandForm.alternatives.split(',').map(s => s.trim()).filter(Boolean),
          reason: demandForm.reason.trim(),
        },
        { slot: { get: () => key } },
        notify
      );
      if (res) {
        const id = res.demandId || res.demand?.id;
        setSubmitOpen(false);
        if (id) { setDemandId(id); void loadDemand(id); setTab('demand'); }
        if (res.taskId) notify(`已提交，异步任务号 ${res.taskId}，可离页追踪`, 'ok');
        else notify('需求已提交', 'ok');
      }
    });
  };

  const runDeliveryAction = (action: string, impacts: string[], confirmLabel: string, path: string, buildBody: (reason: string) => unknown, after?: () => void) => {
    setRisk({ action, impacts, confirmLabel, exec: async (reason) => {
      await actionWrite.run(async (key) => {
        const res = await writeRouted<any>(path, buildBody(reason), { slot: { get: () => key } }, notify);
        if (res) { setRisk(null); setRiskReason(''); after?.(); if (deliveryId.trim()) { void loadDelivery(deliveryId); void loadCharges(deliveryId); } }
      });
    }});
    setRiskReason('');
  };

  const remainCards = (d: Delivery | null) => d ? Math.max(0, d.totalCards - d.acceptedCards) : 0;

  return (
    <>
      <M1Head
        title="供应与试租"
        desc="报价查询、需求提交、逐批交付验收与试租成本 · /api/v2/supply · /api/v2/compute-demands · /api/v2/deliveries"
      />
      <div className="alert info">
        <span className="ai">ℹ️</span>
        <div>
          待测量机型<b>不入可售容量</b>、仅可进试租方案；通过基线认证后才可计入可售供给。替代机型需工厂确认，系统不自动变更需求单。
        </div>
      </div>

      <div className="tabs">
        {([
          ['offers', '报价查询'], ['demand', '需求详情'], ['delivery', '交付与费用'],
        ] as [Tab, string][]).map(([k, t]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>
        ))}
      </div>

      {tab === 'offers' && (
        <>
          <Card title="报价查询" desc="按地域 / 有效期 / 机型过滤可租规格，展示价格、交期与替代机型" className="mb16">
            <div className="flex gap8 wrap">
              <input className="inp" style={{ width: 150 }} placeholder="地域 region" value={draftQ.region} onChange={e => setDraftQ(q => ({ ...q, region: e.target.value }))} />
              <input className="inp" style={{ width: 150 }} placeholder="生效起始 from (RFC3339)" value={draftQ.from} onChange={e => setDraftQ(q => ({ ...q, from: e.target.value }))} />
              <input className="inp" style={{ width: 150 }} placeholder="生效截止 to" value={draftQ.to} onChange={e => setDraftQ(q => ({ ...q, to: e.target.value }))} />
              <input className="inp" style={{ width: 170 }} placeholder="机型 machine" value={draftQ.machine} onChange={e => setDraftQ(q => ({ ...q, machine: e.target.value }))} />
              <button className="btn pri" onClick={() => setAppliedQ(draftQ)}>查询</button>
              <button className="btn" onClick={() => { setDraftQ({ region: '', from: '', to: '', machine: '' }); setAppliedQ({ region: '', from: '', to: '', machine: '' }); }}>清空</button>
            </div>
          </Card>

          <ErrorBox err={offers.err} retry onRetry={offers.reload} />
          <Card title={`可租报价${offers.items ? `（${offers.items.length}）` : ''}`} noPad>
            {offers.items && offers.items.length === 0 && (
              <EmptyBox icon="🔎" title="暂无匹配报价" desc="尝试调整地域或机型筛选；首动作：提交需求单或等待底座同步报价" />
            )}
            {offers.items && offers.items.length > 0 && (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>机型</th><th className="num">卡数</th><th>地域</th><th>价格</th><th>有效期</th><th>交期(计费起点)</th><th>替代机型</th><th></th></tr></thead>
                  <tbody>
                    {offers.items.map(o => (
                      <tr key={o.id}>
                        <td className="cell-main">{o.machine}</td>
                        <td className="num">{o.cards}</td>
                        <td className="mono">{o.region}</td>
                        <td className="num">{money(o.rate)}/卡/小时</td>
                        <td className="sub">{o.billFrom ? o.billFrom.slice(0, 10) : '-'} ~ {o.billTo ? o.billTo.slice(0, 10) : '-'}</td>
                        <td className="sub">{o.billFrom ? new Date(o.billFrom).toLocaleString('zh-CN') : '待定'}</td>
                        <td className="sub">{o.externalId ? <span className="mono">{o.provider}/{o.externalId}</span> : '-'}</td>
                        <td><button className="btn sm pri" onClick={() => openSubmit(o)}>提交需求</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {offers.hasMore && <div className="pd" style={{ padding: 12 }}><button className="btn sm" disabled={offers.loading} onClick={offers.loadMore}>加载更多</button></div>}
          </Card>
        </>
      )}

      {tab === 'demand' && (
        <>
          <Card title="需求单详情" desc="按需求单 ID 查询提交/交付状态" className="mb16">
            <div className="flex gap8 wrap">
              <input className="inp" style={{ width: 280 }} placeholder="需求单 ID" value={demandId} onChange={e => setDemandId(e.target.value)} />
              <button className="btn pri" disabled={demandLoading} onClick={() => loadDemand(demandId)}>查询</button>
            </div>
          </Card>
          <ErrorBox err={demandErr} />
          {demand && (
            <Card title="需求明细" desc={`${demand.offerId} · revision ${demand.revision}`}>
              <div className="mb12"><StatusTag status={demand.status} /></div>
              <div className="dl">
                <dt>计划单</dt><dd className="mono">{demand.planId}</dd>
                <dt>报价</dt><dd className="mono">{demand.offerId}</dd>
                <dt>数量</dt><dd>{demand.quantity}</dd>
                <dt>替代机型</dt>
                <dd>{demand.alternatives?.length ? demand.alternatives.join(', ') : <M1Tag kind="ghost" text="无" />}</dd>
                <dt>创建时间</dt><dd className="sub">{demand.createdAt}</dd>
              </div>
              <div className="hr" />
              <div className="sub">交付验收请切换到「交付与费用」页签，输入该需求下的交付批次 ID。</div>
            </Card>
          )}
        </>
      )}

      {tab === 'delivery' && (
        <>
          <Card title="逐批交付验收" desc="按交付批次 ID 验收卡数、查看剩余量与释放回执" className="mb16">
            <div className="flex gap8 wrap">
              <input className="inp" style={{ width: 280 }} placeholder="交付批次 ID (delivery)" value={deliveryId} onChange={e => setDeliveryId(e.target.value)} />
              <button className="btn pri" onClick={() => { void loadDelivery(deliveryId); void loadCharges(deliveryId); }}>查询</button>
            </div>
          </Card>
          <ErrorBox err={deliveryErr} />
          {delivery && (
            <>
              <div className="kpi-grid mb16">
                <KpiCard label="总卡数" value={delivery.totalCards} unit="卡" />
                <KpiCard label="已验收" value={delivery.acceptedCards} unit="卡" />
                <KpiCard label="剩余待验收" value={remainCards(delivery)} unit="卡" />
                <KpiCard label="计费起点" value={delivery.billFrom ? new Date(delivery.billFrom).toLocaleDateString('zh-CN') : '待定'} />
              </div>
              <Card title={`批次 ${delivery.externalId || delivery.id}`} desc={`${delivery.machine} · ${delivery.region}`} className="mb16">
                <div className="flex-c gap8 mb12">
                  <StatusTag status={delivery.status} />
                  <span className="sub mono">{delivery.externalId}</span>
                  {delivery.releaseReceipt && <M1Tag kind="estimate" text={`回执 ${delivery.releaseReceipt}`} />}
                </div>
                <div className="flex gap8 wrap">
                  <button className="btn" onClick={() => runDeliveryAction(
                    `验收交付批次 ${delivery.externalId || delivery.id}`,
                    ['按底座进厂批次登记接受卡数', '验收后剩余量计入在租量', '逐批计费起点 billFrom 可能滞后于验收'],
                    '确认验收',
                    `/api/v2/deliveries/${delivery.id}/accept`,
                    (reason) => ({ acceptedCards: delivery.totalCards, inspection: '进厂抽检通过', reason })
                  )}>验收整批</button>
                  <button className="btn danger" onClick={() => runDeliveryAction(
                    `释放交付批次 ${delivery.externalId || delivery.id}`,
                    [`释放 ${remainCards(delivery)} 张未用卡`, '按底座回执核对末笔费用', '释放后剩余量不再计入在租'],
                    '确认释放',
                    `/api/v2/deliveries/${delivery.id}/release`,
                    (reason) => ({ reason })
                  )}>申请释放</button>
                </div>
              </Card>
            </>
          )}
          <Card title="试租 / 租金 / 释放费用" desc="ListCharges 只读投影，末笔费用随释放回执提示">
            <ErrorBox err={chargesErr} />
            {charges && charges.length === 0 && <EmptyBox icon="🧾" title="暂无费用记录" desc="待验收、计费或释放后生成费用行" />}
            {charges && charges.length > 0 && (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>类型</th><th className="num">金额</th><th>币种</th><th>起</th><th>止</th></tr></thead>
                  <tbody>
                    {charges.map(c => (
                      <tr key={c.id}>
                        <td>{c.kind === 'trial' ? <M1Tag kind="mock" text="试租" /> : c.kind === 'rent' ? '租金' : <M1Tag kind="estimate" text="释放" />}</td>
                        <td className="num">{money(c.amount, c.currency)}</td>
                        <td className="mono">{c.currency}</td>
                        <td className="sub">{c.from ? c.from.slice(0, 16) : '-'}</td>
                        <td className="sub">{c.to ? c.to.slice(0, 16) : '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      {/* 需求提交 */}
      <Modal open={submitOpen} title={`提交需求 · ${submitFor?.machine || ''}`} size="lg" onClose={() => setSubmitOpen(false)}
        footer={<><button className="btn" onClick={() => setSubmitOpen(false)}>取消</button><button className="btn pri" disabled={demandWrite.busy} onClick={doSubmitDemand}>提交需求</button></>}>
        <div className="grid2">
          <Field label="计划单 planId" req><input className="inp w-full" value={demandForm.planId} onChange={e => setDemandForm(f => ({ ...f, planId: e.target.value }))} /></Field>
          <Field label="报价 offerId" req hint="来自报价列表，可手改"><input className="inp w-full mono" value={demandForm.offerId} onChange={e => setDemandForm(f => ({ ...f, offerId: e.target.value }))} /></Field>
          <Field label="数量" req><input className="inp w-full" type="number" min={1} value={demandForm.quantity} onChange={e => setDemandForm(f => ({ ...f, quantity: e.target.value }))} /></Field>
          <Field label="替代机型 offerId" hint="逗号分隔，仅作候选供工厂确认"><input className="inp w-full mono" value={demandForm.alternatives} onChange={e => setDemandForm(f => ({ ...f, alternatives: e.target.value }))} /></Field>
        </div>
        <Field label="原因 reason" req hint="必填，写入审计与事件"><textarea className="inp w-full" rows={2} value={demandForm.reason} onChange={e => setDemandForm(f => ({ ...f, reason: e.target.value }))} /></Field>
      </Modal>

      {/* 高风险确认 */}
      <RiskModal
        open={!!risk}
        risk={risk ? { action: risk.action, impacts: risk.impacts, confirmLabel: risk.confirmLabel } : null}
        reason={riskReason}
        busy={actionWrite.busy}
        onReason={setRiskReason}
        onClose={() => { setRisk(null); setRiskReason(''); }}
        onConfirm={(reason) => { if (risk) void risk.exec(reason); }}
      />
    </>
  );
}