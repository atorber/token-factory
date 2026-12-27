// M2 产能台账/锁定：产能台账（按线/时窗）、锁定列表/详情/移动/释放、维护窗口（缺口不可锁定）。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, KpiCard, Modal, StatusTag } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m2List, m2Get, m2Write, buildQuery, parseConflict } from './client';
import { M2Head, EmptyBox, ErrorBox, ConflictBox, RiskModal, RISK_TEMPLATES, DualSpec, GuardedAmount } from './common';
import { isConflict, errText } from '../m1/client';
import type { CapacityLedger, CapacitySlice, MaintenanceWindow, Reservation } from './types';

const SLICE_STATE: Record<string, string> = { idle: '空闲', locked: '锁定', guaranteed: '保障', maintenance: '维护', released: '已释放' };
const SLICE_TONE: Record<string, string> = { idle: 'ghost', locked: 'brand', guaranteed: 'ok', maintenance: 'warn', released: 'off' };

function SliceState({ state }: { state: string }) {
  const tone = SLICE_TONE[state] || 'ghost';
  return <span className={`tag ${tone}`}><i className="dot" />{SLICE_STATE[state] || state}</span>;
}

export function CapacityLedgerPage({ notify }: PageProps) {
  const [lineId, setLineId] = useState('');
  const [items, setItems] = useState<CapacityLedger[] | null>(null);
  const [slices, setSlices] = useState<CapacitySlice[] | null>(null);
  const [windows, setWindows] = useState<MaintenanceWindow[] | null>(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    setErr('');
    m2List<CapacityLedger>('/api/v2/capacity' + buildQuery({ lineId, limit: 50 })).then(r => {
      setItems(r.items);
      // 同时抓取该线维护窗口（缺口不可锁定）。
      m2List<MaintenanceWindow>(`/api/v2/capacity/maintenance` + buildQuery({ lineId })).then(w => setWindows(w.items)).catch(() => setWindows(null));
    }).catch(e => setErr(errText(e)));
  }, [lineId]);
  useEffect(() => { load(); }, [load]);

  const showSlices = (ledgerId: string) => {
    m2List<CapacitySlice>(`/api/v2/capacity/${ledgerId}/slices`).then(r => setSlices(r.items)).catch(e => notify(errText(e), 'err'));
  };

  return (
    <>
      <M2Head title="产能台账（按线/时窗）" desc="核定/冗余/承诺/占用/余缺 · 分片状态 idle/locked/guaranteed/maintenance/released · 输入输出并列 Token/s 与时区 · /api/v2/capacity · capacity.read" />
      <Card title="查询台账" desc="按产线/时窗；维护窗口（缺口不可锁定）" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 240 }} placeholder="产线 lineId" value={lineId} onChange={e => setLineId(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
        </div>
      </Card>

      {windows && windows.length > 0 && (
        <Card title="维护窗口" className="mb16" desc="维护缺口不得被锁定覆盖">
          {windows.map(w => (
            <div key={w.id} className="flex-c gap8 mb8">
              <span className="tag warn">🛠 维护</span>
              <span className="sub">{new Date(w.windowStart).toLocaleString('zh-CN')} ~ {new Date(w.windowEnd).toLocaleString('zh-CN')}</span>
              <span className="sub">原因：{w.reason || '-'}</span>
              <StatusTag status={w.status} />
            </div>
          ))}
        </Card>
      )}

      <ErrorBox err={err} />
      {items && items.length === 0 && !err && <EmptyBox icon="📊" title="暂无台账" desc="输入产线 ID 查询核定/冗余/承诺/占用/余缺" />}
      {items && items.length > 0 && (
        <Card title="台账列表" noPad>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>产线</th><th>时窗</th><th className="num">核定(入/出)</th><th className="num">冗余</th><th className="num">承诺(入/出)</th><th className="num">占用(入/出)</th><th className="num">余缺(入/出)</th><th className="num">版本</th><th></th></tr></thead>
            <tbody>{items.map(l => (
              <tr key={l.id}>
                <td className="mono">{l.lineId}</td><td className="sub">{new Date(l.windowStart).toLocaleDateString('zh-CN')}~{new Date(l.windowEnd).toLocaleDateString('zh-CN')}</td>
                <td><DualSpec inputTps={l.certifiedInputTps} outputTps={l.certifiedOutputTps} compact /></td>
                <td className="num">{l.redundantInputTps.toLocaleString()}</td>
                <td><DualSpec inputTps={l.committedInputTps} outputTps={l.committedOutputTps} compact /></td>
                <td><DualSpec inputTps={l.reservedInputTps} outputTps={l.reservedOutputTps} compact /></td>
                <td><span className="mono" style={{ color: l.surplusInputTps < 0 || l.surplusOutputTps < 0 ? 'var(--err)' : undefined }}>{l.surplusInputTps.toLocaleString()} / {l.surplusOutputTps.toLocaleString()}</span></td>
                <td className="num">{l.version}</td>
                <td><button className="btn sm" onClick={() => showSlices(l.id)}>分片</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      )}

      {slices && (
        <Card title="分片状态" className="mt16" desc="分片落到 line+时间区间，输入输出同时约束" noPad>
          {slices.length === 0 ? <EmptyBox icon="🧩" title="无分片" /> : (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>时窗</th><th className="num">输入</th><th className="num">输出</th><th>状态</th><th className="num">版本</th></tr></thead>
              <tbody>{slices.map(s => (
                <tr key={s.id}><td className="sub">{new Date(s.windowStart).toLocaleString('zh-CN')}~{new Date(s.windowEnd).toLocaleString('zh-CN')}</td><td className="num">{s.inputTps.toLocaleString()}</td><td className="num">{s.outputTps.toLocaleString()}</td><td><SliceState state={s.state} /></td><td className="num">{s.version}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      )}
    </>
  );
}

export function ReservationPage({ notify }: PageProps) {
  const [items, setItems] = useState<Reservation[] | null>(null);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState('');
  const [detail, setDetail] = useState<Reservation | null>(null);
  const [slices, setSlices] = useState<CapacitySlice[] | null>(null);
  const [risk, setRisk] = useState<'release' | 'move' | null>(null);
  const [reason, setReason] = useState('');
  const [moveTarget, setMoveTarget] = useState('');
  const [conflict, setConflict] = useState<import('./types').CapacityConflict | null>(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<Reservation>('/api/v2/reservations' + buildQuery({ status, limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (id: string) => {
    try {
      const r = await m2Get<Reservation>(`/api/v2/reservations/${id}`);
      setDetail(r);
      m2List<CapacitySlice>(`/api/v2/reservations/${id}/slices`).then(s => setSlices(s.items)).catch(() => setSlices(null));
    } catch (e) { notify(errText(e), 'err'); }
  };

  const release = async (r: string) => {
    if (!detail) return;
    setBusy(true);
    try {
      await m2Write(`/api/v2/reservations/${detail.id}/release`, { reason: r }, { ifMatch: detail.version, idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; setRisk(null); setReason(''); notify('锁定已释放（分片回 idle）', 'ok'); load(); setDetail(null);
    } catch (e) { if (isConflict(e)) notify(errText(e) + '（版本冲突，请刷新后人工重试）', 'warn'); else notify(errText(e), 'err'); setRisk(null); }
    finally { setBusy(false); }
  };

  const move = async (r: string) => {
    if (!detail) return;
    if (!moveTarget.trim()) { notify('目标分片/时窗必填', 'warn'); return; }
    setConflict(null); setBusy(true);
    try {
      await m2Write(`/api/v2/reservations/${detail.id}/move`, { targetSliceIds: [moveTarget], reason: r }, { ifMatch: detail.version, idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; setRisk(null); setReason(''); notify('迁移成功（整套分配为单位切换）', 'ok'); load();
    } catch (e) {
      const cf = parseConflict(e);
      if (cf) { setConflict(cf); notify('迁移冲突，已保留原分配', 'warn'); }
      else if (isConflict(e)) notify(errText(e) + '（版本冲突，原分配保留，请刷新后人工重试）', 'warn');
      else notify(errText(e), 'err');
      setRisk(null); setReason('');
    } finally { setBusy(false); }
  };

  return (
    <>
      <M2Head title="产能锁定" desc="锁定列表/详情/移动/释放（Reserve 唯一产能写入口；Move/Release 校验版本 If-Match）· /api/v2/reservations · reservation.read（隐藏成本/利润）" />
      <Card title="锁定列表" desc="按状态筛选" noPad>
        <div className="flex gap8 wrap" style={{ padding: '10px 14px' }}>
          <select className="inp" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            {['pending', 'locked', 'active', 'released'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🔒" title="暂无锁定" desc="合同开通成功后生成锁定（active/locked）" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>合同</th><th>服务项</th><th>时窗</th><th>锁定量</th><th className="num">版本</th><th>状态</th><th></th></tr></thead>
            <tbody>{items.map(r => (
              <tr key={r.id}><td className="mono">{r.contractId}</td><td className="mono">{r.serviceItemId}</td><td className="sub">{new Date(r.windowStart).toLocaleDateString('zh-CN')}~{new Date(r.windowEnd).toLocaleDateString('zh-CN')}</td><td><DualSpec inputTps={r.lockedInputTps} outputTps={r.lockedOutputTps} compact /></td><td className="num">{r.version}</td><td><StatusTag status={r.status} /></td><td><button className="btn sm" onClick={() => openDetail(r.id)}>详情</button></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {detail && (
        <Card title={`锁定详情 · ${detail.id}`} className="mt16" noPad>
          <div className="dl" style={{ padding: '14px' }}>
            <dt>合同</dt><dd className="mono">{detail.contractId}</dd>
            <dt>服务项</dt><dd className="mono">{detail.serviceItemId}</dd>
            <dt>时窗</dt><dd className="sub">{new Date(detail.windowStart).toLocaleString('zh-CN')} ~ {new Date(detail.windowEnd).toLocaleString('zh-CN')}</dd>
            <dt>锁定量</dt><dd><DualSpec inputTps={detail.lockedInputTps} outputTps={detail.lockedOutputTps} /></dd>
            <dt>分片</dt><dd className="mono">{detail.sliceIds?.length ? detail.sliceIds.join(', ') : '-'}</dd>
            <dt>版本</dt><dd className="num">{detail.version}</dd>
          </div>
          <div className="flex gap8 wrap" style={{ padding: '0 14px 14px' }}>
            <input className="inp" style={{ width: 220 }} placeholder="目标分片/时窗（迁移)" value={moveTarget} onChange={e => setMoveTarget(e.target.value)} />
            <button className="btn" onClick={() => setRisk('move')}>移动</button>
            <button className="btn danger" onClick={() => setRisk('release')}>释放</button>
          </div>
          {conflict && <div style={{ padding: '0 14px 14px' }}><ConflictBox c={conflict} /></div>}
          {slices && slices.length === 0 && <EmptyBox icon="🧩" title="无关联分片" />}
        </Card>
      )}

      <RiskModal open={!!risk} risk={risk ? RISK_TEMPLATES[risk] : null} reason={reason} busy={busy} onReason={setReason}
        onClose={() => { setRisk(null); setReason(''); }}
        onConfirm={(r) => { if (risk === 'release') release(r); else if (risk === 'move') move(r); }} />
    </>
  );
}