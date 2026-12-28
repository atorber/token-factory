// 商品定价：价格发布、折扣授权、套餐与额度。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal } from '../components/ui';
import { genIdempotencyKey, fmt } from '../api';
import { m3List, m3Write, m3WriteRouted, buildQuery, errText, isConflict, isForbidden } from './client';
import { M3Head, EmptyBox, ErrorBox, SimTag, NoApprovalNote, M3Status, M4BoundaryNote } from './common';
import type { PriceSnapshot, DiscountAuthorization, UsagePackage } from './types';

/* 价格版本列表条目（SKU 编码/版本/生效时间/失效时间/状态）。 */
interface PriceVersion {
  id: string;
  skuCode: string;
  version: string;
  effectiveAt?: string;
  expiresAt?: string;
  status: string;
  revision: number;
  rules?: { kind: string; factor?: string; discount?: string }[];
}

/* ==================== 价格发布（价格基础/版本列表/定时发布） ==================== */

export function PricePublishPage({ notify, can }: PageProps) {
  const canPublish = !can || can('price.publish');
  const [skuCode, setSkuCode] = useState('');
  const [items, setItems] = useState<PriceVersion[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ priceBaseId: '', effectiveAt: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m3List<PriceVersion>('/api/v2/prices/versions' + buildQuery({ skuCode: skuCode || undefined, limit: 50 }))
      .then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [skuCode]);
  useEffect(() => { load(); }, [load]);

  const publish = async () => {
    if (!f.priceBaseId.trim() || !f.effectiveAt.trim() || !f.reason.trim()) { notify('价格基础、生效时间与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m3Write(`/api/v2/prices/publish`, { priceBaseId: f.priceBaseId, effectiveAt: f.effectiveAt, reason: f.reason },
        { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('已定时发布价格版本（按生效时间执行并留痕）', 'ok'); setOpen(false); load();
    } catch (e) {
      if (isConflict(e)) notify('发布冲突或日历空档：' + errText(e) + '（冲突/空档阻止发布，请修正后人工重试）', 'warn');
      else notify(errText(e), 'err');
    } finally { setBusy(false); }
  };

  return (
    <>
      <M3Head title="价格发布" desc="价格基础/版本列表、定时发布（按生效时间执行、冲突空档提示、版本不可变、回滚新版本）" />
      <Card title="价格版本列表" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 220 }} placeholder="商品代码 skuCode" value={skuCode} onChange={e => setSkuCode(e.target.value)} />
          <button className="btn" onClick={load}>查询</button>
          {canPublish ? <button className="btn pri" onClick={() => setOpen(true)}>定时发布</button> : <span className="tag ghost">只读视图</span>}
        </div>
        <div className="sub mt8">价格版本追加不可变；回滚产生新版本、不改旧版。日历按特殊日期 &gt; 节假日 &gt; 周模板匹配；同优先级冲突或空档阻止发布。受理时间锁价（跨时段沿用受理快照）。{!canPublish ? ' 当前角色可查看价格版本，定时发布需价格发布授权。' : ''}</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="💰" title="暂无价格版本" desc="输入 SKU 编码查询价格版本列表。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>SKU</th><th>版本</th><th>生效时间</th><th>失效时间</th><th>状态</th><th className="num">rev</th></tr></thead>
            <tbody>{items.map(p => (
              <tr key={p.id}>
                <td className="mono">{p.skuCode}</td>
                <td className="mono">{p.version}</td>
                <td className="sub">{p.effectiveAt ? new Date(p.effectiveAt).toLocaleString('zh-CN') : '-'}</td>
                <td className="sub">{p.expiresAt ? new Date(p.expiresAt).toLocaleString('zh-CN') : '-'}</td>
                <td><M3Status status={p.status} /></td>
                <td className="num">{p.revision}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Modal open={open} title="定时发布价格版本" size="sm" onClose={() => setOpen(false)} footer={<>
        <button className="btn" onClick={() => setOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy} onClick={publish}>定时发布</button>
      </>}>
        <Field label="价格基础 priceBaseId" req><input className="inp w-full" value={f.priceBaseId} onChange={e => setF({ ...f, priceBaseId: e.target.value })} /></Field>
        <Field label="生效时间" req hint="定时发布：按生效时间执行，受理时间匹配生效价格"><input className="inp w-full" type="datetime-local" value={f.effectiveAt} onChange={e => setF({ ...f, effectiveAt: e.target.value })} /></Field>
        <Field label="操作原因" req><textarea className="inp w-full" rows={2} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

/* ==================== 折扣授权（越权拒绝/无审批任务/授权留痕） ==================== */

export function DiscountPage({ notify }: PageProps) {
  const [f, setF] = useState({ serviceItemId: '', contractId: '', customerId: '', discount: '', effectiveAt: '', expiresAt: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [lastRejected, setLastRejected] = useState(false);
  const keyRef = useRef('');

  const submit = async () => {
    if (!f.serviceItemId.trim() || !f.discount.trim() || !f.reason.trim()) { notify('服务项、折扣与原因必填', 'warn'); return; }
    const d = Number(f.discount);
    if (Number.isNaN(d) || d <= 0 || d > 1) { notify('折扣需在 (0,1] 区间（如销售八折 0.8）', 'warn'); return; }
    setBusy(true); setLastRejected(false);
    try {
      await m3Write<DiscountAuthorization>('/api/v2/discounts', {
        serviceItemId: f.serviceItemId, contractId: f.contractId || undefined, customerId: f.customerId || undefined,
        discount: f.discount, effectiveAt: f.effectiveAt || undefined, expiresAt: f.expiresAt || undefined, reason: f.reason,
      }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('折扣已授权（授权人=actorId 留痕，无审批任务）', 'ok'); setF({ ...f, discount: '', reason: '' });
    } catch (e) {
      if (isForbidden(e)) { setLastRejected(true); notify('折扣超出授权范围，已拒绝：' + errText(e), 'err'); }
      else notify(errText(e), 'err');
    } finally { setBusy(false); }
  };

  return (
    <>
      <M3Head title="折扣授权" desc="授权人/范围/有效期/授权留痕；越权折扣拒绝并提示" />
      <Card title="提交折扣授权" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 220 }} placeholder="服务项 serviceItemId" value={f.serviceItemId} onChange={e => setF({ ...f, serviceItemId: e.target.value })} />
          <input className="inp" style={{ width: 200 }} placeholder="合同 contractId（可选）" value={f.contractId} onChange={e => setF({ ...f, contractId: e.target.value })} />
          <input className="inp" style={{ width: 200 }} placeholder="客户 customerId（可选）" value={f.customerId} onChange={e => setF({ ...f, customerId: e.target.value })} />
          <input className="inp" style={{ width: 120 }} placeholder="折扣 0.8" value={f.discount} onChange={e => setF({ ...f, discount: e.target.value })} />
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="生效时间" value={f.effectiveAt} onChange={e => setF({ ...f, effectiveAt: e.target.value })} />
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="失效时间" value={f.expiresAt} onChange={e => setF({ ...f, expiresAt: e.target.value })} />
        </div>
        <div className="flex gap8 mt8">
          <input className="inp f1" placeholder="操作原因（审计必填）" value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} />
          <button className="btn pri" disabled={busy} onClick={submit}>提交授权</button>
        </div>
        <div className="sub mt8">折扣按 服务项 → 合同 → 客户 取首个有效值；固定成交价关闭额外折扣（固定价商品不叠折）。超出授权范围的折扣会标注允许区间并阻止发布。</div>
        <NoApprovalNote />
      </Card>

      {lastRejected && (
        <div className="alert err"><span className="ai">⛔</span><div><b>折扣超出授权范围，已拒绝</b><div className="sub mt4">当前账号无权提交该折扣；请由财务或商务授权后重试。</div></div></div>
      )}
    </>
  );
}

/* ==================== 套餐管理（套餐抵扣查看 + 创建） ==================== */

export function PackagePage({ notify, can }: PageProps) {
  const canManage = !can || can('package.manage');
  const [items, setItems] = useState<UsagePackage[] | null>(null);
  const [quota, setQuota] = useState<any[] | null>(null);
  const [quotaDenied, setQuotaDenied] = useState(false);
  const [tenantId, setTenantId] = useState('');
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ skuCode: '', accountId: '', totalTokens: '', currency: 'CNY', validFrom: '', validTo: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    // 套餐抵扣顺序写入合同：缺省先套餐后阶梯；额度抵扣查看为可选数据（403 本地隐藏区块）。
    setQuotaDenied(false);
    m3List<UsagePackage>('/api/v2/packages').then(r => setItems(Array.isArray(r?.items) ? r.items : [])).catch(e => { setItems(null); setErr(errText(e)); });
    m3List<any>('/api/v2/quota-grants' + buildQuery({ tenantId: tenantId || undefined, limit: 50 }), undefined, { allowForbidden: true })
      .then(r => setQuota(Array.isArray(r?.items) ? r.items : []))
      .catch(() => { setQuota(null); setQuotaDenied(true); });
  }, [tenantId]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    if (!f.skuCode.trim() || !f.accountId.trim() || !f.totalTokens.trim() || !f.reason.trim()) { notify('SKU、账户、总量与原因必填', 'warn'); return; }
    const n = Number(f.totalTokens);
    if (!Number.isInteger(n) || n <= 0) { notify('总量需为正整数 Token', 'warn'); return; }
    setBusy(true);
    try {
      await m3Write<UsagePackage>('/api/v2/packages', {
        skuCode: f.skuCode, accountId: f.accountId, totalTokens: n, currency: f.currency,
        validFrom: f.validFrom || undefined, validTo: f.validTo || undefined, reason: f.reason,
      }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('套餐已创建（active）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e), 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M3Head title="套餐与额度" desc="SKU/总量/有效期、套餐抵扣（缺省先套餐后阶梯）、额度抵扣查看" />
      <Card title="额度/套餐抵扣查看" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 220 }} placeholder="租户 tenantId" value={tenantId} onChange={e => setTenantId(e.target.value)} />
          <button className="btn" onClick={load}>查询</button>
          {canManage && <button className="btn pri" onClick={() => setOpen(true)}>创建套餐</button>}
        </div>
        <ErrorBox err={err} />
        {quotaDenied && <div className="sub mt8">当前角色无额度/权益查看权限，已隐藏额度抵扣区块；套餐列表按授权正常展示。</div>}
        {quota && quota.length === 0 && items && items.length === 0 && !err && <EmptyBox icon="🎁" title="暂无额度/套餐" desc="输入租户查询额度抵扣，或创建新套餐。" />}
        {quota && quota.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>项目</th><th>SKU</th><th className="num">输入上限</th><th className="num">输出上限</th></tr></thead>
            <tbody>{quota.map(q => (
              <tr key={q.id}><td className="mono">{q.projectId || '-'}</td><td className="mono">{q.skuCode}</td><td className="num">{fmt(q.limitInputTps)}</td><td className="num">{fmt(q.limitOutputTps)}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>SKU</th><th>账户</th><th className="num">总量</th><th className="num">已用</th><th className="num">剩余</th><th>有效期</th><th>状态</th></tr></thead>
            <tbody>{items.map(p => (
              <tr key={p.id}>
                <td className="mono">{p.skuCode}</td><td className="mono">{p.accountId}</td>
                <td className="num">{fmt(p.totalTokens)}</td><td className="num">{fmt(p.usedTokens)}</td>
                <td className="num">{fmt(p.totalTokens - p.usedTokens)}</td>
                <td className="sub">{p.validFrom ? new Date(p.validFrom).toLocaleDateString('zh-CN') : '-'}~{p.validTo ? new Date(p.validTo).toLocaleDateString('zh-CN') : '-'}</td>
                <td><M3Status status={p.status} /></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Modal open={open} title="创建套餐" size="sm" onClose={() => setOpen(false)} footer={<>
        <button className="btn" onClick={() => setOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy} onClick={create}>创建</button>
      </>}>
        <Field label="SKU" req><input className="inp w-full" value={f.skuCode} onChange={e => setF({ ...f, skuCode: e.target.value })} /></Field>
        <Field label="账户 accountId" req><input className="inp w-full" value={f.accountId} onChange={e => setF({ ...f, accountId: e.target.value })} /></Field>
        <Field label="总量 Token" req><input className="inp w-full" value={f.totalTokens} onChange={e => setF({ ...f, totalTokens: e.target.value })} /></Field>
        <Field label="有效期" hint="左闭右开；缺省长期有效"><div className="flex gap8"><input className="inp f1" type="datetime-local" value={f.validFrom} onChange={e => setF({ ...f, validFrom: e.target.value })} /><input className="inp f1" type="datetime-local" value={f.validTo} onChange={e => setF({ ...f, validTo: e.target.value })} /></div></Field>
        <Field label="操作原因" req><textarea className="inp w-full" rows={2} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}