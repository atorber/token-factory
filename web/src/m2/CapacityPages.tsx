// 产能台账与锁定：产能台账（按线/时窗）、锁定列表/详情/移动/释放、维护窗口（缺口不可锁定）。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal, StatusTag, Drawer, Pagination } from '../components/ui';
import { Icon } from '../components/Icon';
import { MultiLineChart } from '../components/Charts';
import { genIdempotencyKey } from '../api';
import { m2List, m2Get, m2Write, buildQuery, parseConflict } from './client';
import { M2Head, EmptyBox, ErrorBox, ConflictBox, RiskModal, RISK_TEMPLATES, DualSpec, GuardedAmount, M1Tag } from './common';
import { isConflict, errText } from '../m1/client';
import type { CapacityLedger, CapacityPoint, CapacitySlice, MaintenanceWindow, Reservation } from './types';

const SLICE_STATE: Record<string, string> = { idle: '空闲', locked: '锁定', guaranteed: '保障', maintenance: '维护', released: '已释放' };
const SLICE_TONE: Record<string, string> = { idle: 'ghost', locked: 'brand', guaranteed: 'ok', maintenance: 'warn', released: 'off' };

function SliceState({ state }: { state: string }) {
  const tone = SLICE_TONE[state] || 'ghost';
  return <span className={`tag ${tone}`}><i className="dot" />{SLICE_STATE[state] || state}</span>;
}

interface LineMeta {
  id: string;
  name?: string;
  topology?: string;
  status?: string;
  modelId?: string;
  machine?: string;
}

interface CapRow {
  key: string;
  id: string;
  lineId: string;
  lineName: string;
  machine: string;
  topologyRaw: string;
  topology: string;
  status: string;
  statusTone: 'ok' | 'warn' | 'err' | 'info' | 'ghost';
  windowStart: string;
  windowEnd: string;
  certifiedIn: number;
  certifiedOut: number;
  redundantIn: number;
  committedIn: number;
  committedOut: number;
  reservedIn: number;
  reservedOut: number;
  surplusIn: number;
  surplusOut: number;
  version: number;
  source: 'ledger' | 'snapshot';
  // V2.1 统一口径：C / L / S / gap 逐维分列（S 与 gap 均已钳制为非负）。
  lockedIn: number;
  lockedOut: number;
  sellableIn: number;
  sellableOut: number;
  gapIn: number;
  gapOut: number;
  authoritative: boolean;
  eligible: boolean;
  supplyVersion: string;
}

function pointRow(p: CapacityPoint, meta: LineMeta, source: 'ledger' | 'snapshot'): CapRow {
  const n = (v: unknown) => Number(v) || 0;
  const authoritative = p.authoritative !== false;
  return {
    key: `pt:${p.ledgerId || p.supplyId}:${p.windowStart}:${p.windowEnd}`, id: p.ledgerId || `${p.supplyId}:${p.windowStart}`,
    lineId: p.lineId || p.supplyId, lineName: meta.name || p.lineId || p.supplyId,
    machine: meta.machine || '-', topologyRaw: meta.topology || p.loadType || '', topology: topologyText(meta.topology || p.loadType),
    status: !p.eligible ? '不可售（资格失效/维护）' : authoritative ? (meta.status ? lineStatusInfo(meta.status).label : '可售') : '展示值·不可售',
    statusTone: !p.eligible ? 'err' : authoritative ? 'ok' : 'warn',
    windowStart: p.windowStart, windowEnd: p.windowEnd,
    certifiedIn: n(p.committedInputTps), certifiedOut: n(p.committedOutputTps), redundantIn: 0,
    committedIn: n(p.committedInputTps), committedOut: n(p.committedOutputTps),
    reservedIn: n(p.lockedInputTps), reservedOut: n(p.lockedOutputTps),
    // 不可售的展示值不计入剩余可售。
    surplusIn: authoritative ? n(p.sellableInputTps) : 0, surplusOut: authoritative ? n(p.sellableOutputTps) : 0,
    version: n(p.version), source,
    lockedIn: n(p.lockedInputTps), lockedOut: n(p.lockedOutputTps),
    sellableIn: authoritative ? n(p.sellableInputTps) : 0, sellableOut: authoritative ? n(p.sellableOutputTps) : 0,
    gapIn: n(p.gapInputTps), gapOut: n(p.gapOutputTps),
    authoritative, eligible: !!p.eligible, supplyVersion: p.supplyVersion || '',
  };
}

const TOPOLOGY_LABEL: Record<string, string> = { mixed: 'PD 混合', split: 'PD 分离', full: 'PD 混合', p: 'PD 分离', d: 'PD 分离' };

function topologyText(raw?: string): string {
  if (!raw) return '-';
  return TOPOLOGY_LABEL[raw] || raw;
}

function lineStatusInfo(lineStatus?: string, maintenanceActive?: boolean, hasSnapshot?: boolean, hasLedger?: boolean): { label: string; tone: 'ok' | 'warn' | 'err' | 'info' | 'ghost' } {
  if (maintenanceActive) return { label: '维护中', tone: 'warn' };
  const map: Record<string, { label: string; tone: 'ok' | 'warn' | 'err' | 'info' | 'ghost' }> = {
    serving: { label: '运行中', tone: 'ok' },
    accepting: { label: '验收中', tone: 'info' },
    preheating: { label: '预热中', tone: 'info' },
    deploying: { label: '部署中', tone: 'info' },
    planned: { label: '已规划', tone: 'ghost' },
    allocated: { label: '已分配', tone: 'info' },
    draining: { label: '排空中', tone: 'warn' },
    offline: { label: '已下线', tone: 'ghost' },
  };
  if (lineStatus && map[lineStatus]) return map[lineStatus];
  if (hasSnapshot) return { label: '已核定', tone: 'info' };
  if (hasLedger) return { label: '台账已建', tone: 'info' };
  return { label: '未知', tone: 'ghost' };
}

function windowLabel(ws?: string, we?: string): string {
  const f = (v?: string) => {
    if (!v) return '-';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString('zh-CN');
  };
  return ws && we ? `${f(ws)} ~ ${f(we)}` : '-';
}

function toIsoLocal(v: string): string {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
}

export function CapacityLedgerPage({ notify, go, liveTick, can, canAccess }: PageProps) {
  const [tab, setTab] = useState<'lines' | 'reservations' | 'trend'>('lines');
  const [ledgers, setLedgers] = useState<CapacityLedger[] | null>(null);
  const [allRows, setAllRows] = useState<CapRow[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceWindow[]>([]);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [machine, setMachine] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [detail, setDetail] = useState<CapRow | null>(null);
  const [moreOpen, setMoreOpen] = useState<string | null>(null);
  const [reservationTick, setReservationTick] = useState(0);

  const canReadLines = !can || can('line.read');
  const canReserve = !can || can('reservation.write');

  // 锁定产能（真实 POST /api/v2/reservations）
  const [lockOpen, setLockOpen] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [lockConflict, setLockConflict] = useState<import('./types').CapacityConflict | null>(null);
  const lockKeyRef = useRef('');
  const [lockForm, setLockForm] = useState({
    contractId: '', serviceItemId: '', windowStart: '', windowEnd: '', inputTps: '', outputTps: '', reason: '',
  });

  const load = useCallback(async () => {
    setErr('');
    setLoading(true);
    try {
      const [ledgerRes, pointRes, supplyRes, maintRes, lineRes] = await Promise.all([
        m2List<CapacityLedger>('/api/v2/capacity', { limit: 100 }),
        m2List<CapacityPoint>('/api/v2/capacity/ledgers', { limit: 100 }, { allowForbidden: true }).catch(() => ({ items: [], nextCursor: '' })),
        m2List<CapacityPoint>('/api/v2/capacity/supply', {}, { allowForbidden: true }).catch(() => ({ items: [], nextCursor: '' })),
        m2List<MaintenanceWindow>('/api/v2/capacity/maintenance', { limit: 100 }, { allowForbidden: true }).catch(() => ({ items: [], nextCursor: '' })),
        canReadLines
          ? m2List<any>('/api/v2/lines', { limit: 100 }, { allowForbidden: true }).catch(() => ({ items: [], nextCursor: '' }))
          : Promise.resolve({ items: [], nextCursor: '' }),
      ]);
      const ledgerItems = Array.isArray(ledgerRes?.items) ? ledgerRes.items : [];
      const lineList: any[] = Array.isArray(lineRes?.items) ? lineRes.items : [];
      const maintList: MaintenanceWindow[] = Array.isArray(maintRes?.items) ? maintRes.items : [];
      setLedgers(ledgerItems);
      setMaintenance(maintList);

      const lineIds = Array.from(new Set<string>([
        ...ledgerItems.map(l => l.lineId),
        ...lineList.map(l => l.id),
      ].filter(Boolean)));

      const detailMap: Record<string, any> = {};
      const snapMap: Record<string, any[]> = {};
      await Promise.all(lineIds.map(async id => {
        await Promise.all([
          canReadLines
            ? m2Get<any>(`/api/v2/lines/${encodeURIComponent(id)}`, { allowForbidden: true }).then(d => { detailMap[id] = d; }).catch(() => {})
            : Promise.resolve(),
          m2Get<{ items?: any[] }>(`/api/v2/capacity/lines/${encodeURIComponent(id)}`, { allowForbidden: true })
            .then(s => { snapMap[id] = Array.isArray(s?.items) ? s.items : []; }).catch(() => {}),
        ]);
      }));

      const lineMeta: Record<string, LineMeta> = {};
      for (const l of lineList) {
        lineMeta[l.id] = { id: l.id, name: l.name, topology: l.topology, status: l.status, modelId: l.modelId };
      }
      for (const id of lineIds) {
        const d = detailMap[id];
        const line = d?.line;
        const groups: any[] = Array.isArray(d?.groups) ? d.groups : [];
        const machines = Array.from(new Set<string>(groups.map((g: any) => g.machine).filter(Boolean)));
        const snapSorted = [...(snapMap[id] || [])].sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
        const latestSnap = snapSorted[snapSorted.length - 1];
        lineMeta[id] = {
          ...(lineMeta[id] || { id }),
          name: lineMeta[id]?.name || line?.name,
          topology: lineMeta[id]?.topology || line?.topology || latestSnap?.topology,
          status: lineMeta[id]?.status || line?.status,
          modelId: lineMeta[id]?.modelId || line?.modelId,
          machine: machines.length ? machines.join(' / ') : lineMeta[id]?.machine,
        };
      }
      const latestSnapOf = (id: string) => {
        const arr = [...(snapMap[id] || [])].sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
        return arr[arr.length - 1];
      };
      const maintActive = (id: string) => maintList.some(w => (w.lineId === id || !w.lineId) && ['planned', 'active'].includes(w.status));

      const pointItems: CapacityPoint[] = Array.isArray(pointRes?.items) ? pointRes.items : [];
      const supplyItems: CapacityPoint[] = Array.isArray(supplyRes?.items) ? supplyRes.items : [];
      const rows: CapRow[] = [];
      if (pointItems.length || supplyItems.length) {
        // V2.1 台账读面：台账时窗取 GET /api/v2/capacity/ledgers，尚无台账的已核定时窗取
        // GET /api/v2/capacity/supply（同一供给只列一次，按维护边界切窗）。
        const seen = new Set<string>();
        for (const p of pointItems) {
          seen.add(`${p.lineId}|${p.windowStart}|${p.windowEnd}`);
          rows.push(pointRow(p, lineMeta[p.lineId] || { id: p.lineId }, 'ledger'));
        }
        // 尚无任何台账时窗时，以已核定时窗（按维护边界切窗）展示供给，不伪造锁定。
        for (const p of pointItems.length ? [] : supplyItems) {
          if (p.ledgerId || seen.has(`${p.lineId}|${p.windowStart}|${p.windowEnd}`)) continue;
          rows.push(pointRow(p, lineMeta[p.lineId] || { id: p.lineId }, 'snapshot'));
        }
      }
      for (const l of pointItems.length || supplyItems.length ? [] : ledgerItems) {
        const meta = lineMeta[l.lineId] || { id: l.lineId };
        const snap = latestSnapOf(l.lineId);
        const st = lineStatusInfo(meta.status, maintActive(l.lineId), !!snap, true);
        rows.push({
          key: `led:${l.id}`, id: l.id, lineId: l.lineId,
          lineName: meta.name || l.lineId,
          machine: meta.machine || '-',
          topologyRaw: meta.topology || snap?.topology || '',
          topology: topologyText(meta.topology || snap?.topology),
          status: st.label, statusTone: st.tone,
          windowStart: l.windowStart, windowEnd: l.windowEnd,
          certifiedIn: Number(l.certifiedInputTps) || 0, certifiedOut: Number(l.certifiedOutputTps) || 0,
          redundantIn: Number(l.redundantInputTps) || 0,
          committedIn: Number(l.committedInputTps) || 0, committedOut: Number(l.committedOutputTps) || 0,
          reservedIn: Number(l.reservedInputTps) || 0, reservedOut: Number(l.reservedOutputTps) || 0,
          surplusIn: Number(l.surplusInputTps) || 0, surplusOut: Number(l.surplusOutputTps) || 0,
          version: Number(l.version) || 0, source: 'ledger',
          lockedIn: Number(l.reservedInputTps) || 0, lockedOut: Number(l.reservedOutputTps) || 0,
          sellableIn: Math.max(0, Number(l.surplusInputTps) || 0), sellableOut: Math.max(0, Number(l.surplusOutputTps) || 0),
          gapIn: Math.max(0, -Number(l.surplusInputTps) || 0), gapOut: Math.max(0, -Number(l.surplusOutputTps) || 0),
          authoritative: false, eligible: true, supplyVersion: '',
        });
      }
      // 若尚无 M2 台账，但具备产线读取权限且产线已核定（M1 容量快照），以真实核定快照展示产线行（不伪造锁定/余量）。
      if (!rows.length && canReadLines) {
        for (const l of lineList) {
          const snap = latestSnapOf(l.id);
          if (!snap) continue;
          const inCap = Number(snap.sellableInputTps) || Number(snap.inputTps) || 0;
          const outCap = Number(snap.sellableOutputTps) || Number(snap.outputTps) || 0;
          if (inCap <= 0 && outCap <= 0) continue;
          const meta = lineMeta[l.id] || { id: l.id };
          const st = lineStatusInfo(meta.status, maintActive(l.id), true, false);
          rows.push({
            key: `snap:${l.id}:${snap.id || snap.start || ''}`, id: snap.id || l.id, lineId: l.id,
            lineName: meta.name || l.id, machine: meta.machine || '-',
            topologyRaw: meta.topology || snap.topology || '',
            topology: topologyText(meta.topology || snap.topology),
            status: st.label, statusTone: st.tone,
            windowStart: snap.start || '', windowEnd: snap.end || '',
            certifiedIn: inCap, certifiedOut: outCap, redundantIn: 0,
            committedIn: inCap, committedOut: outCap, reservedIn: 0, reservedOut: 0,
            surplusIn: inCap, surplusOut: outCap,
            version: 0, source: 'snapshot',
            lockedIn: 0, lockedOut: 0, sellableIn: inCap, sellableOut: outCap, gapIn: 0, gapOut: 0,
          authoritative: false, eligible: true, supplyVersion: '',
          });
        }
      }
      rows.sort((a, b) => (a.lineName + a.lineId + a.windowStart).localeCompare(b.lineName + b.lineId + b.windowStart));
      setAllRows(rows);
    } catch (e) {
      setErr(errText(e));
      setLedgers([]);
      setAllRows([]);
    } finally {
      setLoading(false);
    }
  }, [canReadLines]);

  useEffect(() => { void load(); }, [load, liveTick]);

  const machineOptions = useMemo(() => Array.from(new Set(allRows.map(r => r.machine).filter(m => m && m !== '-'))).sort(), [allRows]);
  const statusOptions = useMemo(() => Array.from(new Set(allRows.map(r => r.status).filter(Boolean))).sort(), [allRows]);

  const filteredRows = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return allRows.filter(r => {
      if (kw && !(r.lineName || '').toLowerCase().includes(kw) && !(r.lineId || '').toLowerCase().includes(kw)) return false;
      if (machine && r.machine !== machine) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      return true;
    });
  }, [allRows, search, machine, statusFilter]);

  useEffect(() => { setPage(1); }, [search, machine, statusFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / Math.max(1, pageSize)));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(() => filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize), [filteredRows, safePage, pageSize]);

  const metric = useMemo(() => {
    const acc = { committedIn: 0, committedOut: 0, reservedIn: 0, reservedOut: 0, surplusIn: 0, surplusOut: 0, gapIn: 0, gapOut: 0 };
    for (const r of allRows) {
      // 汇总只计权威可售时窗；展示兜底行不计入可承诺与剩余可售。
      acc.gapIn += r.gapIn; acc.gapOut += r.gapOut;
      if (!r.authoritative) continue;
      acc.committedIn += r.committedIn; acc.committedOut += r.committedOut;
      acc.reservedIn += r.lockedIn; acc.reservedOut += r.lockedOut;
      acc.surplusIn += r.sellableIn; acc.surplusOut += r.sellableOut;
    }
    return acc;
  }, [allRows]);

  const trendGroups = useMemo(() => {
    const map = new Map<string, { key: string; start: string; end: string; committedIn: number; committedOut: number; reservedIn: number; reservedOut: number; surplusIn: number; surplusOut: number; rows: number }>();
    for (const r of allRows) {
      const key = `${r.windowStart || '-'}|${r.windowEnd || '-'}`;
      let g = map.get(key);
      if (!g) {
        g = { key, start: r.windowStart || '', end: r.windowEnd || '', committedIn: 0, committedOut: 0, reservedIn: 0, reservedOut: 0, surplusIn: 0, surplusOut: 0, rows: 0 };
        map.set(key, g);
      }
      g.committedIn += r.committedIn; g.committedOut += r.committedOut;
      if (!r.authoritative) continue;
      g.reservedIn += r.lockedIn; g.reservedOut += r.lockedOut;
      g.surplusIn += r.sellableIn; g.surplusOut += r.sellableOut;
      g.rows += 1;
    }
    return Array.from(map.values()).sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  }, [allRows]);

  const openLockModal = () => {
    setLockConflict(null);
    setLockForm({ contractId: '', serviceItemId: '', windowStart: '', windowEnd: '', inputTps: '', outputTps: '', reason: '' });
    lockKeyRef.current = '';
    setLockOpen(true);
  };

  const submitLock = async () => {
    const f = lockForm;
    if (!f.contractId.trim() || !f.serviceItemId.trim() || !f.windowStart || !f.windowEnd || !f.reason.trim()) {
      notify('合同、服务项、起止时间与原因必填', 'warn');
      return;
    }
    const inTps = Number(f.inputTps);
    const outTps = Number(f.outputTps);
    if (f.inputTps !== '' && (!Number.isFinite(inTps) || inTps < 0) || f.outputTps !== '' && (!Number.isFinite(outTps) || outTps < 0)) {
      notify('输入/输出吞吐需为非负数值', 'warn');
      return;
    }
    const ws = toIsoLocal(f.windowStart);
    const we = toIsoLocal(f.windowEnd);
    if (ws && we && !(new Date(ws) < new Date(we))) {
      notify('结束时间必须晚于开始时间', 'warn');
      return;
    }
    setLockBusy(true);
    setLockConflict(null);
    try {
      await m2Write('/api/v2/reservations', {
        contractId: f.contractId.trim(), serviceItemId: f.serviceItemId.trim(),
        windowStart: ws, windowEnd: we,
        inputTps: Number.isFinite(inTps) ? inTps : 0,
        outputTps: Number.isFinite(outTps) ? outTps : 0,
        reason: f.reason.trim(),
      }, { idempotencyKey: lockKeyRef.current || (lockKeyRef.current = genIdempotencyKey()) });
      lockKeyRef.current = '';
      notify('产能锁定成功（已写入台账与锁定记录）', 'ok');
      setLockOpen(false);
      setTab('lines');
      setReservationTick(t => t + 1);
      await load();
    } catch (e) {
      const cf = parseConflict(e);
      if (cf) {
        setLockConflict(cf);
        notify('产能不足，最早冲突窗口已展示', 'warn');
      } else if (isConflict(e)) {
        notify(errText(e) + '（请刷新后人工重试）', 'warn');
      } else {
        notify(errText(e), 'err');
      }
    } finally {
      setLockBusy(false);
    }
  };

  const fmtNum = (v: number) => (Number.isFinite(v) ? Math.round(v).toLocaleString('zh-CN') : '0');
  const canOpenCacheStress = canAccess ? canAccess('m2-lowhit') : true;

  return (
    <>
      <div className="page-head capacity-head">
        <div>
          <div className="ph-t">产能台账</div>
          <div className="ph-d">按产线与时间窗展示可承诺、已锁定、剩余可售与保障缺口（输入/输出双维度，Token/s）；同一供给只计一份台账</div>
        </div>
        <div className="ph-a">
          {canOpenCacheStress && (
            <button className="btn" onClick={() => go('m2-lowhit')} title="进入缓存压力测试">缓存压力测试</button>
          )}
          {canReserve && (
            <button className="btn pri" onClick={openLockModal}>
              <Icon name="plus" size={15} /> 锁定产能
            </button>
          )}
        </div>
      </div>

      <div className="mb12"><M1Tag kind="mock" text="模拟环境" /> <span className="sub">本页数据来自隔离模拟底座，非实机权威数据（A-CONTRACTS §6 证据口径）</span></div>

      <div className="cap-metrics" aria-label="产能汇总指标">
        <div className="cap-metric">
          <div className="cm-label" title="可承诺产能 C（输入/输出）：取自已核定的容量快照，已扣除维护窗口；仅汇总权威可售时窗">可承诺产能 <span>(Token/s)</span></div>
          <div className="cm-vals">
            <div className="cm-v"><b>{fmtNum(metric.committedIn)}</b><span>输入</span></div>
            <div className="cm-v"><b>{fmtNum(metric.committedOut)}</b><span>输出</span></div>
          </div>
        </div>
        <div className="cap-metric">
          <div className="cm-label" title="台账已锁定产能（输入/输出，已锁定分片合计）">已锁定产能 <span>(Token/s)</span></div>
          <div className="cm-vals">
            <div className="cm-v"><b>{fmtNum(metric.reservedIn)}</b><span>输入</span></div>
            <div className="cm-v"><b>{fmtNum(metric.reservedOut)}</b><span>输出</span></div>
          </div>
        </div>
        <div className="cap-metric">
          <div className="cm-label" title="剩余可售产能 S = max(可承诺 − 已锁定, 0)，最小为 0；超出部分单列为保障缺口">剩余可售 <span>(Token/s)</span></div>
          <div className="cm-vals">
            <div className="cm-v"><b>{fmtNum(metric.surplusIn)}</b><span>输入</span></div>
            <div className="cm-v"><b>{fmtNum(metric.surplusOut)}</b><span>输出</span></div>
          </div>
        </div>
        <div className="cap-metric">
          <div className="cm-label" title="保障缺口 = max(已锁定 − 可承诺, 0)：已承诺但当前无供给可覆盖的量">保障缺口 <span>(Token/s)</span></div>
          <div className="cm-vals">
            <div className={`cm-v ${metric.gapIn > 0 ? 'neg' : ''}`}><b>{fmtNum(metric.gapIn)}</b><span>输入</span></div>
            <div className={`cm-v ${metric.gapOut > 0 ? 'neg' : ''}`}><b>{fmtNum(metric.gapOut)}</b><span>输出</span></div>
          </div>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="产能台账视图">
        <button type="button" role="tab" aria-selected={tab === 'lines'} className={tab === 'lines' ? 'on' : ''} onClick={() => setTab('lines')}>产线明细</button>
        <button type="button" role="tab" aria-selected={tab === 'reservations'} className={tab === 'reservations' ? 'on' : ''} onClick={() => setTab('reservations')}>锁定记录</button>
        <button type="button" role="tab" aria-selected={tab === 'trend'} className={tab === 'trend' ? 'on' : ''} onClick={() => setTab('trend')}>变化趋势</button>
      </div>

      {err && <ErrorBox err={err} retry onRetry={load} />}

      {tab === 'lines' && (
        <>
          {maintenance.length > 0 && (
            <div className="cap-maint">
              <span className="tag warn">维护窗口</span>
              {maintenance.slice(0, 6).map(w => (
                <span key={w.id}>
                  {w.lineId || '全工厂'} · {new Date(w.windowStart).toLocaleString('zh-CN')} ~ {new Date(w.windowEnd).toLocaleString('zh-CN')} · {w.reason || '-'} · {w.status}
                </span>
              ))}
              {maintenance.length > 6 && <span>等 {maintenance.length} 个</span>}
            </div>
          )}
          <div className="cap-filters">
            <div className="search-inp">
              <Icon name="search" size={15} />
              <input placeholder="搜索产线" value={search} onChange={e => setSearch(e.target.value)} aria-label="搜索产线" />
            </div>
            <select value={machine} onChange={e => setMachine(e.target.value)} aria-label="按机型筛选">
              <option value="">全部机型</option>
              {machineOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label="按状态筛选">
              <option value="">全部状态</option>
              {statusOptions.map(st => <option key={st} value={st}>{st}</option>)}
            </select>
          </div>

          {loading && !allRows.length && !err ? (
            <div className="empty">正在读取产能台账…</div>
          ) : (!loading && filteredRows.length === 0 && !err) ? (
            <EmptyBox icon="📊" title="暂无产能台账" desc="当前筛选范围内无可承诺产能记录；可通过「锁定产能」创建台账，或调整搜索/筛选条件。" action={canReserve ? <button className="btn pri" onClick={openLockModal}><Icon name="plus" size={14} /> 锁定产能</button> : undefined} />
          ) : (
            <>
              <div className="cap-table-wrap">
                <div className="tbl-wrap">
                  <table className="tbl cap-table">
                    <thead>
                      <tr>
                        <th>产线名称</th>
                        <th>机型</th>
                        <th>部署方式</th>
                        <th>时间窗</th>
                        <th className="num">可承诺 输入 / 输出 (Token/s)</th>
                        <th className="num">已锁定 输入 / 输出</th>
                        <th className="num">可售输入 (Token/s)</th>
                        <th className="num">可售输出 (Token/s)</th>
                        <th className="num">保障缺口 输入 / 输出</th>
                        <th>状态</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedRows.map(r => (
                        <tr key={r.key}>
                          <td>
                            <div className="cell-main">{r.lineName}</div>
                            <div className="cell-sub">{r.lineId}{r.source === 'snapshot' ? ' · 已核定容量快照' : ''}{r.windowStart ? ` · ${windowLabel(r.windowStart, r.windowEnd)}` : ''}</div>
                          </td>
                          <td>{r.machine === '-' ? <span className="sub" title="当前未读取到产线机型（需产线查看权限）">-</span> : r.machine}</td>
                          <td>{r.topology}</td>
                          <td className="sub">{windowLabel(r.windowStart, r.windowEnd)}</td>
                          <td className="num">{fmtNum(r.committedIn)} / {fmtNum(r.committedOut)}</td>
                          <td className="num">{fmtNum(r.lockedIn)} / {fmtNum(r.lockedOut)}</td>
                          <td className="num" colSpan={r.authoritative ? 1 : 2}>{r.authoritative ? fmtNum(r.sellableIn) : <span className="sub" title={r.eligible ? '当前时窗无核定容量快照，不可售' : '资格失效或维护中，不可售'}>不可售</span>}</td>
                          {r.authoritative && <td className="num">{fmtNum(r.sellableOut)}</td>}
                          <td className={`num ${r.gapIn > 0 || r.gapOut > 0 ? 'cap-gap' : ''}`}>{fmtNum(r.gapIn)} / {fmtNum(r.gapOut)}</td>
                          <td>
                            <span className={`status-inline ${r.statusTone}`}><i className="sdot" />{r.status}</span>
                          </td>
                          <td>
                            <div className="cap-actions">
                              <button className="link" onClick={() => setDetail(r)}>详情</button>
                              <div className="cap-more-wrap">
                                <button type="button" className="cap-more-btn" title="更多操作" aria-label="更多操作" onClick={() => setMoreOpen(moreOpen === r.key ? null : r.key)}>⋯</button>
                                {moreOpen === r.key && (
                                  <div className="cap-more-menu" role="menu">
                                    <button type="button" role="menuitem" onClick={() => { setMoreOpen(null); setDetail(r); }}>查看台账详情</button>
                                    <button type="button" role="menuitem" onClick={() => { setMoreOpen(null); setTab('reservations'); }}>查看锁定记录</button>
                                    {canReserve && <button type="button" role="menuitem" onClick={() => { setMoreOpen(null); openLockModal(); }}>锁定产能</button>}
                                    {canOpenCacheStress && <button type="button" role="menuitem" onClick={() => { setMoreOpen(null); go('m2-lowhit'); }}>缓存压力测试</button>}
                                    <button type="button" role="menuitem" onClick={() => { setMoreOpen(null); void load(); }}>刷新台账</button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <Pagination total={filteredRows.length} page={safePage} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />
            </>
          )}
        </>
      )}

      {tab === 'reservations' && (
        <ReservationPage embedded notify={notify} go={go} liveTick={liveTick + reservationTick} can={can} canAccess={canAccess} onChanged={load} />
      )}

      {tab === 'trend' && (
        <div className="cap-trend-card">
          {trendGroups.length === 0 ? (
            <EmptyBox icon="📈" title="暂无趋势样本" desc="暂无可用时窗台账数据，无法生成变化趋势。" />
          ) : (
            <>
              {trendGroups.length >= 2 ? (
                <Card title="变化趋势（按时窗汇总）" className="mb16">
                  <MultiLineChart
                    series={[
                      { name: '可承诺输入', color: '#1f6bff', data: trendGroups.map(g => g.committedIn) },
                      { name: '已锁定输入', color: '#e0912c', data: trendGroups.map(g => g.reservedIn) },
                      { name: '剩余可售输入', color: '#16a058', data: trendGroups.map(g => g.surplusIn) },
                    ]}
                    labels={trendGroups.map(g => windowLabel(g.start, g.end))}
                    height={220}
                  />
                </Card>
              ) : (
                <div className="alert info">
                  <span className="ai" />
                  <div>当前仅有 {trendGroups.length} 个时窗台账记录，样本不足，暂不绘制趋势线，下方展示真实时窗汇总。</div>
                </div>
              )}
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>时窗</th>
                      <th className="num">台账记录数</th>
                      <th className="num">可承诺输入</th>
                      <th className="num">已锁定输入</th>
                      <th className="num">剩余可售输入</th>
                      <th className="num">可承诺输出</th>
                      <th className="num">已锁定输出</th>
                      <th className="num">剩余可售输出</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trendGroups.map(g => (
                      <tr key={g.key}>
                        <td>{windowLabel(g.start, g.end)}</td>
                        <td className="num">{g.rows}</td>
                        <td className="num">{fmtNum(g.committedIn)}</td>
                        <td className="num">{fmtNum(g.reservedIn)}</td>
                        <td className="num">{fmtNum(g.surplusIn)}</td>
                        <td className="num">{fmtNum(g.committedOut)}</td>
                        <td className="num">{fmtNum(g.reservedOut)}</td>
                        <td className="num">{fmtNum(g.surplusOut)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="sub mt8">数据来源：产能台账按时窗汇总（可承诺 = 台账承诺，已锁定 = 已锁定，剩余可售 = 可承诺 − 已锁定）；暂无连续历史数据源，不绘制推测曲线。</div>
            </>
          )}
        </div>
      )}

      <Drawer
        open={!!detail}
        title="产能台账详情"
        sub={detail ? `${detail.lineName} · ${detail.lineId}` : undefined}
        onClose={() => setDetail(null)}
        footer={<><button className="btn" onClick={() => setDetail(null)}>关闭</button>{detail?.source === 'ledger' && <button className="btn pri" onClick={() => { setDetail(null); setTab('reservations'); }}>查看锁定记录</button>}</>}
      >
        {detail && (
          <>
            <div className="cap-detail-grid">
              <div className="cap-detail-cell"><div className="k">可承诺·输入 / 输出</div><div className="v">{fmtNum(detail.committedIn)} / {fmtNum(detail.committedOut)}</div></div>
              <div className="cap-detail-cell"><div className="k">已锁定·输入 / 输出</div><div className="v">{fmtNum(detail.reservedIn)} / {fmtNum(detail.reservedOut)}</div></div>
              <div className="cap-detail-cell"><div className="k">剩余可售·输入 / 输出</div><div className="v">{detail.authoritative ? `${fmtNum(detail.sellableIn)} / ${fmtNum(detail.sellableOut)}` : '不可售'}</div></div>
              <div className="cap-detail-cell"><div className="k">保障缺口·输入 / 输出</div><div className={`v ${detail.gapIn > 0 || detail.gapOut > 0 ? 'cap-gap' : ''}`}>{fmtNum(detail.gapIn)} / {fmtNum(detail.gapOut)}</div></div>
            </div>
            <div className="dl">
              <dt>产线</dt><dd>{detail.lineName} <span className="mono sub">{detail.lineId}</span></dd>
              <dt>机型</dt><dd>{detail.machine}</dd>
              <dt>部署方式</dt><dd>{detail.topology}</dd>
              <dt>状态</dt><dd><span className={`status-inline ${detail.statusTone}`}><i className="sdot" />{detail.status}</span></dd>
              <dt>时间窗</dt><dd className="sub">{windowLabel(detail.windowStart, detail.windowEnd)}</dd>
              <dt>核定·输入 / 输出</dt><dd>{fmtNum(detail.certifiedIn)} / {fmtNum(detail.certifiedOut)} Token/s</dd>
              <dt>冗余·输入</dt><dd>{fmtNum(detail.redundantIn)} Token/s</dd>
              <dt>台账版本</dt><dd>{detail.source === 'ledger' ? detail.version : '-'}</dd>
              <dt>数据来源</dt><dd>{detail.source === 'ledger' ? '产能台账' : '已核定容量快照（尚未建立台账锁定）'}{!detail.authoritative && <span className="tag warn ml8">展示值·不可售</span>}</dd>
              <dt>供给版本</dt><dd className="mono sub">{detail.supplyVersion || '-'}</dd>
              <dt>可售资格</dt><dd>{detail.eligible ? (detail.authoritative ? '有效' : '无当前核定快照') : '已失效（维护/故障）'}</dd>
            </div>
            {maintenance.filter(w => w.lineId === detail.lineId || !w.lineId).length > 0 && (
              <div className="alert warn mt16">
                <span className="ai" />
                <div>
                  <b>维护窗口</b>
                  {maintenance.filter(w => w.lineId === detail.lineId || !w.lineId).map(w => (
                    <div className="sub mt4" key={w.id}>{windowLabel(w.windowStart, w.windowEnd)} · {w.reason || '-'} · {w.status}</div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </Drawer>

      <Modal
        open={lockOpen}
        title="锁定产能"
        size="lg"
        onClose={() => { setLockOpen(false); setLockConflict(null); }}
        footer={<>
          <button className="btn" onClick={() => { setLockOpen(false); setLockConflict(null); }}>取消</button>
          <button className="btn pri" disabled={lockBusy} onClick={submitLock}>{lockBusy ? '提交中…' : '确认锁定'}</button>
        </>}
      >
        <div className="cap-lock-form">
          <div className="sub mb12">按时间窗为合同服务项锁定产能；提交时按当前供给版本与资格复核，累计锁定须落在同一联合可行点内。产能不足、供给版本过期、资格失效或可售量为 0 时不会产生部分占用，也不会改动已确认的锁定。</div>
          {lockConflict && <ConflictBox c={lockConflict} />}
          <div className="form-grid">
            <Field label="合同 ID" req><input className="inp w-full" value={lockForm.contractId} onChange={e => setLockForm({ ...lockForm, contractId: e.target.value })} placeholder="请输入合同 ID" /></Field>
            <Field label="服务项 ID" req><input className="inp w-full" value={lockForm.serviceItemId} onChange={e => setLockForm({ ...lockForm, serviceItemId: e.target.value })} placeholder="请输入服务项 ID" /></Field>
            <Field label="开始时间" req><input className="inp w-full" type="datetime-local" value={lockForm.windowStart} onChange={e => setLockForm({ ...lockForm, windowStart: e.target.value })} /></Field>
            <Field label="结束时间" req><input className="inp w-full" type="datetime-local" value={lockForm.windowEnd} onChange={e => setLockForm({ ...lockForm, windowEnd: e.target.value })} /></Field>
            <Field label="输入 Token/s" req><input className="inp w-full" type="number" min={0} value={lockForm.inputTps} onChange={e => setLockForm({ ...lockForm, inputTps: e.target.value })} placeholder="请输入输入吞吐量" /></Field>
            <Field label="输出 Token/s" req><input className="inp w-full" type="number" min={0} value={lockForm.outputTps} onChange={e => setLockForm({ ...lockForm, outputTps: e.target.value })} placeholder="请输入输出吞吐量" /></Field>
            <Field label="操作原因" req><textarea className="inp w-full" rows={2} value={lockForm.reason} onChange={e => setLockForm({ ...lockForm, reason: e.target.value })} placeholder="锁定原因（必填）" /></Field>
          </div>
        </div>
      </Modal>
    </>
  );
}

export function ReservationPage({ notify, embedded, onChanged }: PageProps & { embedded?: boolean; onChanged?: () => void }) {
  const [items, setItems] = useState<Reservation[] | null>(null);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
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
    m2List<Reservation>('/api/v2/reservations' + buildQuery({ status, limit: 100 })).then(r => setItems(Array.isArray(r?.items) ? r.items : [])).catch(e => setErr(errText(e)));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (id: string) => {
    try {
      const r = await m2Get<Reservation>(`/api/v2/reservations/${id}`);
      setDetail(r);
      m2List<CapacitySlice>(`/api/v2/reservations/${id}/slices`).then(s => setSlices(s.items)).catch(() => setSlices(null));
    } catch (e) { notify(errText(e), 'err'); }
  };

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return (items || []).filter(r => !kw || [r.id, r.contractId, r.serviceItemId].some(x => String(x || '').toLowerCase().includes(kw)));
  }, [items, keyword]);
  useEffect(() => { setPage(1); }, [status, keyword, pageSize]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / Math.max(1, pageSize)));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const release = async (r: string) => {
    if (!detail) return;
    setBusy(true);
    try {
      await m2Write(`/api/v2/reservations/${detail.id}/release`, { reason: r }, { ifMatch: detail.version, idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; setRisk(null); setReason(''); notify('锁定已释放（分片回 idle）', 'ok'); load(); onChanged?.(); setDetail(null);
    } catch (e) { if (isConflict(e)) notify(errText(e) + '（版本冲突，请刷新后人工重试）', 'warn'); else notify(errText(e), 'err'); setRisk(null); }
    finally { setBusy(false); }
  };

  const move = async (r: string) => {
    if (!detail) return;
    if (!moveTarget.trim()) { notify('目标分片/时窗必填', 'warn'); return; }
    setConflict(null); setBusy(true);
    try {
      await m2Write(`/api/v2/reservations/${detail.id}/move`, { targetSliceIds: [moveTarget], reason: r }, { ifMatch: detail.version, idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; setRisk(null); setReason(''); notify('迁移成功（整套分配为单位切换）', 'ok'); load(); onChanged?.();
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
      {!embedded && <M2Head title="产能锁定" desc="锁定列表/详情/移动/释放；迁移与释放校验版本，受限成本/利润字段按授权展示" />}
      <Card title="锁定列表" desc="按状态/合同/服务项筛选" noPad>
        <div className="flex gap8 wrap" style={{ padding: '10px 14px' }}>
          <input className="inp" style={{ width: 220 }} placeholder="搜索合同 / 服务项 / 锁定 ID" value={keyword} onChange={e => setKeyword(e.target.value)} />
          <select className="inp" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            {['pending', 'locked', 'active', 'released'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🔒" title="暂无锁定" desc="合同开通成功后生成锁定记录" />}
        {items && items.length > 0 && filtered.length === 0 && (
          <EmptyBox icon="🔒" title="无匹配锁定记录" desc="调整搜索关键字或状态筛选。" />
        )}
        {items && items.length > 0 && filtered.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>合同</th><th>服务项</th><th>时窗</th><th>锁定量</th><th className="num">版本</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>{paged.map(r => (
              <tr key={r.id}>
                <td className="mono">{r.contractId}</td><td className="mono">{r.serviceItemId}</td>
                <td className="sub">{new Date(r.windowStart).toLocaleDateString('zh-CN')} ~ {new Date(r.windowEnd).toLocaleDateString('zh-CN')}</td>
                <td><DualSpec inputTps={r.lockedInputTps} outputTps={r.lockedOutputTps} compact /></td>
                <td className="num">{r.version}</td><td><StatusTag status={r.status} /></td>
                <td><button className="link" onClick={() => openDetail(r.id)}>详情</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {(items || []).length > 0 && <Pagination total={filtered.length} page={safePage} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />}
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
          {slices && slices.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>分片时窗</th><th className="num">输入</th><th className="num">输出</th><th>状态</th><th className="num">版本</th></tr></thead>
              <tbody>{slices.map(s => (
                <tr key={s.id}><td className="sub">{new Date(s.windowStart).toLocaleString('zh-CN')}~{new Date(s.windowEnd).toLocaleString('zh-CN')}</td><td className="num">{s.inputTps.toLocaleString()}</td><td className="num">{s.outputTps.toLocaleString()}</td><td><SliceState state={s.state} /></td><td className="num">{s.version}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      )}

      <RiskModal open={!!risk} risk={risk ? RISK_TEMPLATES[risk] : null} reason={reason} busy={busy} onReason={setReason}
        onClose={() => { setRisk(null); setReason(''); }}
        onConfirm={(r) => { if (risk === 'release') release(r); else if (risk === 'move') move(r); }} />
    </>
  );
}