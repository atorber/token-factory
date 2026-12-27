// M2 合同与开通：合同列表/创建/详情、版本追加、签署、开通（分片/锁定/冲突）、续约、变更、终止；项目开通与权益/额度。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal, StatusTag } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m2List, m2Get, m2Write, buildQuery, parseConflict, m2Simulate } from './client';
import { M2Head, EmptyBox, ErrorBox, ConflictBox, RiskModal, RISK_TEMPLATES, DualSpec, sourceText, GuardedAmount } from './common';
import { isConflict, isForbidden, errText } from '../m1/client';
import type { CapacityConflict, Contract, ContractVersion, Entitlement, Quota, ServiceItem } from './types';

interface ContractDetail {
  contract?: Contract;
  versions?: ContractVersion[];
  serviceItems?: ServiceItem[];
}

export function ContractPage({ notify }: PageProps) {
  const [items, setItems] = useState<Contract[] | null>(null);
  const [err, setErr] = useState('');
  const [detail, setDetail] = useState<ContractDetail | null>(null);
  const [activeId, setActiveId] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ customerId: '', tenantId: '', salesId: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');
  const [risk, setRisk] = useState<keyof typeof RISK_TEMPLATES | null>(null);
  const [reason, setReason] = useState('');
  const [changeForm, setChangeForm] = useState({ priceBaseIds: '', serviceWindowStart: '', serviceWindowEnd: '', reason: '', inputTps: '', outputTps: '' });
  const [renewForm, setRenewForm] = useState({ inputTps: '', outputTps: '', windowStart: '', windowEnd: '', reason: '' });
  const [activateForm, setActivateForm] = useState({ inputTps: '', outputTps: '', windowStart: '', windowEnd: '', guarantee: true, skuCode: '' });
  const [conflict, setConflict] = useState<CapacityConflict | null>(null);
  const [activateResult, setActivateResult] = useState<{ entitlements: any[]; reservationIds: string[]; version: number } | null>(null);

  const load = useCallback(() => {
    setErr('');
    m2List<Contract>('/api/v2/contracts' + buildQuery({ limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, []);
  useEffect(() => { load(); }, [load]);

  const loadDetail = useCallback(async (id: string) => {
    setActiveId(id); setDetail(null); setConflict(null); setActivateResult(null);
    try {
      const c = await m2Get<Contract>(`/api/v2/contracts/${id}`);
      setDetail({ contract: c });
      // 服务项与版本后端未挂独立 GET 时静默空态；由详情页兜底。
      m2List<ServiceItem>(`/api/v2/contracts/${id}/service-items`).then(r => setDetail(d => ({ ...(d || {}), serviceItems: r.items }))).catch(() => {});
      m2List<ContractVersion>(`/api/v2/contracts/${id}/versions`).then(r => setDetail(d => ({ ...(d || {}), versions: r.items }))).catch(() => {});
    } catch (e) { notify(errText(e), 'err'); }
  }, [notify]);

  const create = async () => {
    if (!f.customerId.trim() || !f.reason.trim()) { notify('客户与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write<Contract>('/api/v2/contracts', f, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('合同已创建（draft）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  const sign = async () => {
    if (!detail?.contract) return;
    try {
      await m2Write(`/api/v2/contracts/${detail.contract.id}/sign`, { expectedVersion: detail.contract.revision, reason: '签署合同' }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('合同已签署（缺必填条款将被 422 拒绝）', 'ok'); loadDetail(detail.contract.id);
    } catch (e) { notify(errText(e), 'err'); }
  };

  const activate = async () => {
    const c = detail?.contract; if (!c) return;
    setConflict(null); setBusy(true);
    try {
      const svc = { skuCode: activateForm.skuCode, guarantee: activateForm.guarantee, source: { kind: 'independent', inputTps: Number(activateForm.inputTps) || 0, outputTps: Number(activateForm.outputTps) || 0 } as const, spec: { inputTps: Number(activateForm.inputTps) || 0, outputTps: Number(activateForm.outputTps) || 0, windowStart: activateForm.windowStart, windowEnd: activateForm.windowEnd }, windowStart: activateForm.windowStart, windowEnd: activateForm.windowEnd };
      const r = await m2Write<{ entitlements: any[]; reservationIds: string[]; version: number }>(`/api/v2/contracts/${c.id}/activate`, { serviceItems: [svc], expectedVersions: [c.revision], reason: '开通合同' }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; setActivateResult(r); notify('开通成功：全部时窗锁定完成', 'ok'); loadDetail(c.id);
    } catch (e) {
      const cf = parseConflict(e);
      if (cf) { setConflict(cf); notify('开通冲突：存在最早不足时段（保留选型可改）', 'warn'); }
      else if (isConflict(e)) { notify(errText(e) + '（已保留草稿，请刷新后人工重试）', 'warn'); }
      else notify(errText(e), 'err');
    } finally { setBusy(false); }
  };

  const renew = async () => {
    const c = detail?.contract; if (!c) return;
    setBusy(true);
    try {
      await m2Write(`/api/v2/contracts/${c.id}/renew`, { serviceItems: [{ windowStart: renewForm.windowStart, windowEnd: renewForm.windowEnd, source: { kind: 'independent', inputTps: Number(renewForm.inputTps) || 0, outputTps: Number(renewForm.outputTps) || 0 } }], reason: renewForm.reason || '续约' }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('续约已提交（仅占新增时段）', 'ok'); loadDetail(c.id);
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  const change = async (confirmReason: string) => {
    const c = detail?.contract; if (!c) return;
    setConflict(null); setBusy(true);
    try {
      await m2Write(`/api/v2/contracts/${c.id}/change`, { newSpec: { inputTps: Number(changeForm.inputTps) || 0, outputTps: Number(changeForm.outputTps) || 0, windowStart: changeForm.serviceWindowStart, windowEnd: changeForm.serviceWindowEnd }, priceBaseIds: changeForm.priceBaseIds.split(',').map(s => s.trim()).filter(Boolean), expectedVersion: c.revision, reason: confirmReason }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()), ifMatch: c.revision });
      keyRef.current = ''; setRisk(null); setReason(''); notify('合同变更成功：旧分配已替换', 'ok'); loadDetail(c.id);
    } catch (e) {
      const cf = parseConflict(e);
      if (cf) { setConflict(cf); notify('变更校验失败，旧分配已保留', 'warn'); }
      else if (isConflict(e)) { notify(errText(e) + '（版本冲突，旧分配保留，请刷新后人工重试）', 'warn'); }
      else notify(errText(e), 'err');
    } finally { setBusy(false); setRisk(null); setReason(''); }
  };

  const terminate = async (confirmReason: string) => {
    const c = detail?.contract; if (!c) return;
    setBusy(true);
    try {
      await m2Write(`/api/v2/contracts/${c.id}/terminate`, { reason: confirmReason }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()), ifMatch: c.revision });
      keyRef.current = ''; setRisk(null); setReason(''); notify('合同已终止，锁定已释放', 'ok'); load();
    } catch (e) { notify(errText(e), 'err'); setRisk(null); }
    finally { setBusy(false); }
  };

  const appendVersion = async () => {
    const c = detail?.contract; if (!c) return;
    const r = window.prompt('变更原因（版本追加必填）', '新增解约服务项') || '';
    if (!r) { notify('原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write(`/api/v2/contracts/${c.id}/versions`, { serviceItemIds: [], priceBaseIds: [], reason: r, changeReason: r }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('合同版本已追加', 'ok'); loadDetail(c.id);
    } catch (e) { notify(errText(e), 'err'); }
    finally { setBusy(false); }
  };

  const riskCfg = risk ? RISK_TEMPLATES[risk] : null;

  return (
    <>
      <M2Head title="合同与开通" desc="合同全生命周期：版本追加/签署/开通/续约/变更/终止 · /api/v2/contracts · contract.read（金额/成本单独授权）"
        actions={<button className="btn pri" onClick={() => setOpen(true)}>＋ 新建合同</button>} />

      <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 12 }}>
        <Card title="合同列表" noPad>
          <ErrorBox err={err} />
          {items && items.length === 0 && !err && <EmptyBox icon="📜" title="暂无合同" desc="创建合同后在此管理生命周期" />}
          {items && items.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>客户</th><th>租户</th><th>销售</th><th>当前版本</th><th>状态</th><th></th></tr></thead>
              <tbody>{items.map(c => (
                <tr key={c.id} className={activeId === c.id ? 'row-active' : ''}>
                  <td className="mono">{c.customerId}</td><td className="mono">{c.tenantId}</td><td className="sub">{c.salesId || '-'}</td><td className="mono">{c.currentVersionId || '-'}</td><td><StatusTag status={c.status} /></td>
                  <td><button className="btn sm" onClick={() => loadDetail(c.id)}>详情</button></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>

        <div>
          {detail?.contract ? (
            <>
              <Card title={`合同详情 · ${detail.contract.id}`} className="mb12">
                <div className="dl">
                  <dt>客户</dt><dd className="mono">{detail.contract.customerId}</dd>
                  <dt>状态</dt><dd><StatusTag status={detail.contract.status} /></dd>
                  <dt>版本</dt><dd className="num">{detail.contract.revision}</dd>
                  <dt>当前版本ID</dt><dd className="mono">{detail.contract.currentVersionId || '-'}</dd>
                </div>
                <div className="flex gap8 wrap mt12">
                  <button className="btn" onClick={sign}>签署</button>
                  <button className="btn" onClick={appendVersion}>版本追加</button>
                  <button className="btn" onClick={() => setRisk('change')}>变更</button>
                  <button className="btn" onClick={() => setRisk('terminate')}>终止</button>
                </div>
              </Card>

              <Card title="开通（展示资源分片与锁定窗口）" className="mb12">
                <div className="flex gap8 wrap">
                  <input className="inp" style={{ width: 140 }} placeholder="SKU" value={activateForm.skuCode} onChange={e => setActivateForm(v => ({ ...v, skuCode: e.target.value }))} />
                  <input className="inp" type="number" style={{ width: 130 }} placeholder="输入 Token/s" value={activateForm.inputTps} onChange={e => setActivateForm(v => ({ ...v, inputTps: e.target.value }))} />
                  <input className="inp" type="number" style={{ width: 130 }} placeholder="输出 Token/s" value={activateForm.outputTps} onChange={e => setActivateForm(v => ({ ...v, outputTps: e.target.value }))} />
                  <input className="inp" style={{ width: 180 }} placeholder="窗开始" value={activateForm.windowStart} onChange={e => setActivateForm(v => ({ ...v, windowStart: e.target.value }))} />
                  <input className="inp" style={{ width: 180 }} placeholder="窗结束" value={activateForm.windowEnd} onChange={e => setActivateForm(v => ({ ...v, windowEnd: e.target.value }))} />
                  <label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={activateForm.guarantee} onChange={e => setActivateForm(v => ({ ...v, guarantee: e.target.checked }))} /> 锁定产能</label>
                  <button className="btn pri" disabled={busy} onClick={activate}>开通</button>
                </div>
                <div className="sub mt8">冲突时展示最早不足时段与 start/end/required/available/shortfall 瓶颈；保留草稿可改选型。</div>
                {conflict && <div className="mt8"><ConflictBox c={conflict} /></div>}
                {activateResult && <div className="alert ok mt8"><span className="ai">✅</span><div>开通成功：权益 {activateResult.entitlements.length} 条 · 锁定 {activateResult.reservationIds.length} 项 · 版本 {activateResult.version}</div></div>}
              </Card>

              <Card title="续约（仅新增时段）" className="mb12">
                <div className="flex gap8 wrap">
                  <input className="inp" type="number" style={{ width: 130 }} placeholder="新增时段输入" value={renewForm.inputTps} onChange={e => setRenewForm(v => ({ ...v, inputTps: e.target.value }))} />
                  <input className="inp" type="number" style={{ width: 130 }} placeholder="新增时段输出" value={renewForm.outputTps} onChange={e => setRenewForm(v => ({ ...v, outputTps: e.target.value }))} />
                  <input className="inp" style={{ width: 180 }} placeholder="窗开始" value={renewForm.windowStart} onChange={e => setRenewForm(v => ({ ...v, windowStart: e.target.value }))} />
                  <input className="inp" style={{ width: 180 }} placeholder="窗结束" value={renewForm.windowEnd} onChange={e => setRenewForm(v => ({ ...v, windowEnd: e.target.value }))} />
                  <button className="btn" disabled={busy} onClick={renew}>续约</button>
                </div>
              </Card>

              <Card title="合同变更（先校验新方案再替换旧分配）" className="mb12">
                <div className="flex gap8 wrap">
                  <input className="inp" type="number" style={{ width: 130 }} placeholder="新输入" value={changeForm.inputTps} onChange={e => setChangeForm(v => ({ ...v, inputTps: e.target.value }))} />
                  <input className="inp" type="number" style={{ width: 130 }} placeholder="新输出" value={changeForm.outputTps} onChange={e => setChangeForm(v => ({ ...v, outputTps: e.target.value }))} />
                  <input className="inp" style={{ width: 220 }} placeholder="价格版本 priceBaseIds(逗号)" value={changeForm.priceBaseIds} onChange={e => setChangeForm(v => ({ ...v, priceBaseIds: e.target.value }))} />
                </div>
              </Card>

              {detail.serviceItems && detail.serviceItems.length > 0 && (
                <Card title="服务项" noPad>
                  <div className="tbl-wrap"><table className="tbl">
                    <thead><tr><th>SKU</th><th>原始规格</th><th>折算双维</th><th>锁定产能</th><th>状态</th></tr></thead>
                    <tbody>{detail.serviceItems.map(s => (
                      <tr key={s.id}><td className="mono">{s.skuCode}</td><td className="sub">{sourceText(s.source)}</td><td><DualSpec inputTps={s.spec.inputTps} outputTps={s.spec.outputTps} compact /></td><td>{s.guarantee ? '是' : '否'}</td><td><StatusTag status={s.status} /></td></tr>
                    ))}</tbody>
                  </table></div>
                </Card>
              )}
            </>
          ) : <EmptyBox icon="📜" title="选择合同查看详情" desc="点击左侧列表「详情」进入" />}
        </div>
      </div>

      <Modal open={open} title="新建合同" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>取消</button><button className="btn pri" disabled={busy} onClick={create}>创建</button></>}>
        <div className="grid2">
          <Field label="客户 customerId" req><input className="inp w-full" value={f.customerId} onChange={e => setF(v => ({ ...v, customerId: e.target.value }))} /></Field>
          <Field label="租户 tenantId"><input className="inp w-full" value={f.tenantId} onChange={e => setF(v => ({ ...v, tenantId: e.target.value }))} /></Field>
          <Field label="销售 salesId"><input className="inp w-full" value={f.salesId} onChange={e => setF(v => ({ ...v, salesId: e.target.value }))} /></Field>
          <Field label="原因 reason" req><input className="inp w-full" value={f.reason} onChange={e => setF(v => ({ ...v, reason: e.target.value }))} /></Field>
        </div>
      </Modal>

      <RiskModal open={!!riskCfg} risk={riskCfg} reason={reason} busy={busy} onReason={setReason}
        onClose={() => { setRisk(null); setReason(''); }}
        onConfirm={(r) => { if (risk === 'terminate') terminate(r); else if (risk === 'change') change(r); else if (risk === 'release' || risk === 'move') { setRisk(null); setReason(''); } }} />
    </>
  );
}

/* ---------- 项目开通与权益/额度 ---------- */

export function ProjectPage({ notify }: PageProps) {
  const [items, setItems] = useState<any[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ tenantId: '', name: '', customerId: '', reason: '' });
  const [ent, setEnt] = useState<Entitlement[] | null>(null);
  const [quota, setQuota] = useState<Quota[] | null>(null);
  const [activeId, setActiveId] = useState('');
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<any>('/api/v2/projects' + buildQuery({ limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, []);
  useEffect(() => { load(); }, [load]);

  const loadEnt = useCallback(async (id: string) => {
    setActiveId(id);
    try {
      const e = await m2List<Entitlement>(`/api/v2/projects/${id}/entitlements`);
      setEnt(e.items);
      m2List<Quota>(`/api/v2/projects/${id}/quotas`).then(r => setQuota(r.items)).catch(() => setQuota(null));
    } catch (e) { notify(errText(e), 'err'); setEnt(null); }
  }, [notify]);

  const create = async () => {
    if (!f.tenantId.trim() || !f.name.trim() || !f.reason.trim()) { notify('租户、名称、原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write('/api/v2/projects', f, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('项目已开通', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M2Head title="项目与权益" desc="项目开通、权益与额度查看 · /api/v2/projects · entitlement.read（本租户授权项目）" actions={<button className="btn pri" onClick={() => setOpen(true)}>＋ 开通项目</button>} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 12 }}>
        <Card title="项目列表" noPad>
          <ErrorBox err={err} />
          {items && items.length === 0 && !err && <EmptyBox icon="📦" title="暂无项目" desc="为租户开通项目" />}
          {items && items.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>名称</th><th>租户</th><th>状态</th><th></th></tr></thead>
              <tbody>{items.map(p => (
                <tr key={p.id} className={activeId === p.id ? 'row-active' : ''}>
                  <td className="cell-main">{p.name}</td><td className="mono">{p.tenantId}</td><td><StatusTag status={p.status} /></td>
                  <td><button className="btn sm" onClick={() => loadEnt(p.id)}>权益/额度</button></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
        <div>
          <Card title="权益" className="mb12" noPad>
            {ent && ent.length === 0 && <EmptyBox icon="🎫" title="暂无权益" desc="项目开通后分配服务项子集" />}
            {ent && ent.length > 0 && (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>服务项</th><th>合同</th><th>有效期</th><th>状态</th></tr></thead>
                <tbody>{ent.map(e => (
                  <tr key={e.id}><td className="mono">{e.serviceItemId}</td><td className="mono">{e.contractId}</td><td className="sub">{new Date(e.validFrom).toLocaleDateString('zh-CN')}~{e.validTo ? new Date(e.validTo).toLocaleDateString('zh-CN') : '-'}</td><td><StatusTag status={e.status} /></td></tr>
                ))}</tbody>
              </table></div>
            )}
            {!ent && <div className="sub" style={{ padding: 12 }}>选择项目查看权益（entitlement.read）</div>}
          </Card>
          <Card title="额度（与保障/预算分账）" noPad>
            {quota && quota.length === 0 && <EmptyBox icon="🧾" title="暂无额度" />}
            {quota && quota.length > 0 && (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>SKU</th><th className="num">输入额度</th><th className="num">输出额度</th><th>状态</th></tr></thead>
                <tbody>{quota.map(q => (
                  <tr key={q.id}><td className="mono">{q.skuCode}</td><td className="num">{q.limitInputTps.toLocaleString()}</td><td className="num">{q.limitOutputTps.toLocaleString()}</td><td><StatusTag status={q.status} /></td></tr>
                ))}</tbody>
              </table></div>
            )}
            {!quota && <div className="sub" style={{ padding: 12 }}>额度随权益分配</div>}
          </Card>
        </div>
      </div>
      <Modal open={open} title="开通项目" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>取消</button><button className="btn pri" disabled={busy} onClick={create}>开通</button></>}>
        <div className="grid2">
          <Field label="租户 tenantId" req><input className="inp w-full" value={f.tenantId} onChange={e => setF(v => ({ ...v, tenantId: e.target.value }))} /></Field>
          <Field label="项目名称" req><input className="inp w-full" value={f.name} onChange={e => setF(v => ({ ...v, name: e.target.value }))} /></Field>
          <Field label="客户 customerId"><input className="inp w-full" value={f.customerId} onChange={e => setF(v => ({ ...v, customerId: e.target.value }))} /></Field>
          <Field label="原因 reason" req><input className="inp w-full" value={f.reason} onChange={e => setF(v => ({ ...v, reason: e.target.value }))} /></Field>
        </div>
      </Modal>
    </>
  );
}