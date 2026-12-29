import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import type { BorrowRecord, GuaranteeRecord, LineRecord, V3State } from '../../mock/types';
import { useV3Store } from '../../mock/store';
import {
  addDays, dayEndMs, dayMinutes, dayStartMs, formatShDateTime, parseMs, toShDay,
} from '../../mock/time';
import { fmtInt, fmtPercent, fmtRmbInt } from '../../format';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, Modal,
  PageHeader, Tabs, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  StatusTag, guaranteePeriodLabel, freeNodeIdsForLine, lineModelLabel, modelVersionLabel,
  serviceLabel, serviceShort, supplyStatus, todayOf, yesterdayOf,
  demandDept, guaranteeDept, lenderDept, borrowerDept, grantDept, formatGrantId,
} from './shared';
import { guaranteeCoversAt, labelStatus } from '../../mock/selectors';

type TabKey = 'lines' | 'guarantees' | 'borrows';
type WinMode = 'today' | 'yesterday' | 'custom';

const WINDOW_TABS: Array<{ key: string; label: string }> = [
  { key: 'lines', label: '产线明细' },
  { key: 'guarantees', label: '保障记录' },
  { key: 'borrows', label: '借用记录' },
];

function miniTimeOptions(with24: boolean): string[] {
  const out: string[] = [];
  for (let h = 0; h < 24; h++) { out.push(`${String(h).padStart(2, '0')}:00`); out.push(`${String(h).padStart(2, '0')}:30`); }
  if (with24) out.push('24:00');
  return out;
}
const T_FROM = miniTimeOptions(false);
const T_TO = miniTimeOptions(true);

function makeRange(state: V3State, mode: WinMode, fromDate: string, toDate: string, tFrom: string, tTo: string): { fromMs: number; toMs: number; label: string; error: string } {
  const today = todayOf(state);
  if (mode === 'today') {
    return { fromMs: dayStartMs(today), toMs: dayEndMs(today), label: `今日 ${today}`, error: '' };
  }
  if (mode === 'yesterday') {
    const y = yesterdayOf(state);
    return { fromMs: dayStartMs(y), toMs: dayEndMs(y), label: `昨日 ${y}`, error: '' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
    return { fromMs: dayStartMs(today), toMs: dayEndMs(today), label: '自定义', error: '请选择合法的起止日期（YYYY-MM-DD）' };
  }
  if (toDate < fromDate) {
    return { fromMs: dayStartMs(today), toMs: dayEndMs(today), label: '自定义', error: '结束日期须不早于开始日期' };
  }
  const fromMs = dayStartMs(fromDate) + dayMinutes(tFrom) * 60000;
  const toMs = tTo === '24:00' ? dayEndMs(toDate) : dayStartMs(toDate) + dayMinutes(tTo) * 60000;
  if (toMs <= fromMs) {
    return { fromMs: dayStartMs(today), toMs: dayEndMs(today), label: '自定义', error: '结束时间须晚于开始时间' };
  }
  return { fromMs, toMs, label: `${fromDate} ${tFrom} 至 ${toDate} ${tTo}`, error: '' };
}

function winRangeText(w: { date: string; start: string; end: string }): string {
  return `${w.date} ${w.start}–${w.end}`;
}

/* ==================== 折线趋势 ==================== */

function TrendChart({ state, serviceId, lineId, day, onPickYesterday }: {
  state: V3State; serviceId: string; lineId: string; day: string; onPickYesterday: () => void;
}) {
  const { selectors } = useV3Store();
  const hourly = useMemo(
    () => selectors.computeHourlyUsage(state, day, { serviceIds: [serviceId], lineId: lineId || undefined }) as { points: Array<{ hour: number; input: number; output: number; accepted: number }>; simulated: boolean; hasData: boolean },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, serviceId, lineId, day],
  );
  if (!hourly.hasData) {
    return (
      <div data-testid="ledger-trend-empty">
        <AlertBar tone="info">
          <strong>{day} 暂无调用样本</strong>，无法绘制折线趋势。请选择有数据的时间（例如“昨日”），或推进模拟时钟并产生调用后再查看。
        </AlertBar>
        <button className="v3-btn ghost sm" onClick={onPickYesterday} data-testid="btn-trend-yesterday">查看昨日趋势</button>
      </div>
    );
  }
  const maxVal = Math.max(1, ...hourly.points.map((p) => Math.max(p.input, p.output)));
  const w = 720; const h = 150; const padX = 34; const padY = 14;
  const x = (i: number) => padX + (i / 23) * (w - padX - 10);
  const y = (v: number) => padY + (1 - v / maxVal) * (h - padY - 26);
  const line = (key: 'input' | 'output') => hourly.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
  return (
    <div data-testid="ledger-trend">
      <div className="v3-flex-between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="v3-btn-row">
          <Tag tone="info">输入</Tag><Tag tone="ok">输出</Tag>
          {hourly.simulated && <Tag tone="ghost">历史模拟样本</Tag>}
          <span className="v3-muted v3-small">{day} 每小时 Token 量（峰值 {fmtInt(maxVal)}）</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label={`${day} 输入输出趋势`} style={{ display: 'block', marginTop: 6 }}>
        {[0, 4, 8, 12, 16, 20, 23].map((hr) => (
          <g key={hr}>
            <line x1={x(hr)} x2={x(hr)} y1={padY} y2={h - 24} stroke="#eef0f5" />
            <text x={x(hr)} y={h - 8} textAnchor="middle" fontSize="10" fill="#86909c">{hr}:00</text>
          </g>
        ))}
        <line x1={padX} x2={w - 10} y1={y(0)} y2={y(0)} stroke="#e5e7eb" />
        <text x={4} y={y(maxVal) + 9} fontSize="10" fill="#86909c">{fmtInt(maxVal)}</text>
        <text x={4} y={y(0)} fontSize="10" fill="#86909c">0</text>
        <path d={line('input')} fill="none" stroke="#2f6bff" strokeWidth="2" />
        <path d={line('output')} fill="none" stroke="#00b578" strokeWidth="2" />
      </svg>
    </div>
  );
}

/* ==================== 页面 ==================== */

export default function CapacityLedgerPage({ navigate, notify, query }: PageProps) {
  const { state, actions, selectors } = useV3Store();

  const firstService = state.services.find((s) => s.status === 'enabled')?.id || state.services[0]?.id || '';
  const [serviceId, setServiceId] = useState<string>(() => {
    const q = query.get('service');
    return q && state.services.some((s) => s.id === q) ? q : firstService;
  });
  const [mode, setMode] = useState<WinMode>(() => {
    const w = query.get('window');
    return w === 'yesterday' || w === 'custom' ? w : 'today';
  });
  const [tab, setTab] = useState<TabKey>(() => {
    const t = query.get('tab');
    return t === 'guarantees' || t === 'borrows' ? t : 'lines';
  });
  const [lineFilter, setLineFilter] = useState<string>(() => query.get('lineId') || '');
  const today = todayOf(state);
  const [fromDate, setFromDate] = useState<string>(() => query.get('from') || today);
  const [toDate, setToDate] = useState<string>(() => query.get('to') || today);
  const [tFrom, setTFrom] = useState<string>(() => query.get('timeFrom') || '00:00');
  const [tTo, setTTo] = useState<string>(() => query.get('timeTo') || '24:00');

  // gap / affected modal
  const [gapOpen, setGapOpen] = useState(false);

  // guarantee adjust
  const [adjustTarget, setAdjustTarget] = useState<GuaranteeRecord | null>(null);
  const [adjInput, setAdjInput] = useState('');
  const [adjOutput, setAdjOutput] = useState('');
  const [adjStart, setAdjStart] = useState('00:00');
  const [adjEnd, setAdjEnd] = useState('24:00');
  const [adjStartDate, setAdjStartDate] = useState('');
  const [adjEndDate, setAdjEndDate] = useState('');
  const [adjError, setAdjError] = useState('');
  const [adjBusy, setAdjBusy] = useState(false);
  const adjBusyRef = useRef(false);

  // guarantee release
  const [releaseTarget, setReleaseTarget] = useState<GuaranteeRecord | null>(null);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseError, setReleaseError] = useState('');

  const qstr = query.toString();
  const lastQ = useRef('');
  useEffect(() => {
    if (lastQ.current === qstr) return;
    lastQ.current = qstr;
    const svcQ = query.get('service');
    if (svcQ && state.services.some((s) => s.id === svcQ) && svcQ !== serviceId) setServiceId(svcQ);
    const wq = query.get('window');
    if ((wq === 'today' || wq === 'yesterday' || wq === 'custom') && wq !== mode) setMode(wq);
    const tq = query.get('tab');
    if ((tq === 'lines' || tq === 'guarantees' || tq === 'borrows') && tq !== tab) setTab(tq);
    const lq = query.get('lineId') || '';
    if (lq !== lineFilter) setLineFilter(lq);
    if (query.get('from')) setFromDate(query.get('from') as string);
    if (query.get('to')) setToDate(query.get('to') as string);
    if (query.get('timeFrom')) setTFrom(query.get('timeFrom') as string);
    if (query.get('timeTo')) setTTo(query.get('timeTo') as string);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qstr]);

  const syncQuery = (patch: Record<string, string>) => {
    const qs = new URLSearchParams(query.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) qs.set(k, v); else qs.delete(k);
    }
    const s = qs.toString();
    navigate(`/capacity/ledger${s ? `?${s}` : ''}`, { replace: true });
  };

  const svc = state.services.find((s) => s.id === serviceId) || null;
  if (serviceId && !svc) {
    // 服务不存在时回退首个可用服务
  }

  const range = useMemo(
    () => makeRange(state, mode, fromDate, toDate, tFrom, tTo),
    [state, mode, fromDate, toDate, tFrom, tTo],
  );
  const effectiveService = svc ? serviceId : firstService;
  const ledger = useMemo(
    () => selectors.computeLedger(state, { serviceId: effectiveService, fromMs: range.fromMs, toMs: range.toMs, lineId: lineFilter || undefined }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, effectiveService, range.fromMs, range.toMs, lineFilter],
  );
  const cap = useMemo(
    () => selectors.computeServiceCapacity(state, effectiveService),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, effectiveService],
  );
  const cur = ledger.current || ledger.windows[0] || null;
  const curGuaranteeIds = cur?.activeGuaranteeIds || [];
  const serviceGuarantees = ledger.guarantees;
  const activeGuarantees = serviceGuarantees.filter((g) => g.status === 'active');
  const currentGuarantees = activeGuarantees.filter((g) => curGuaranteeIds.includes(g.id) || (cur && guaranteeCoversAt(g, parseMs(`${cur.date}T${cur.start === '24:00' ? '00:00' : cur.start}:00+08:00`))));
  const borrows = ledger.borrows;
  const linesOfService = (svc?.lineIds || []).map((id) => state.lines.find((l) => l.id === id)).filter(Boolean) as LineRecord[];
  const supply = supplyStatus(state, effectiveService);
  const xfDeptUsage = state.realtimeUsage['客服部'] || Object.values(state.realtimeUsage)[0] || { input: 0, output: 0 };
  const parts = currentGuarantees.map((g) => ({ g, dept: guaranteeDept(state, g) }));

  const gapValue = cur ? Math.max(cur.gInput, cur.gOutput) : 0;
  const hasGap = !!cur && (cur.gInput > 0 || cur.gOutput > 0);
  const noRemaining = !!cur && cur.sInput === 0 && cur.sOutput === 0 && !hasGap;

  const serviceTrendDay = toShDay(range.fromMs);
  const allLines = ledger.lines;

  const goExpandFromLedger = (lineId?: string) => {
    const target = lineId
      ? state.lines.find((l) => l.id === lineId)
      : linesOfService.find((l) => l.status === 'running' && freeNodeIdsForLine(state, l).length > 0) || linesOfService.find((l) => l.id === 'L02') || linesOfService[0];
    const qs = new URLSearchParams();
    if (target) { qs.set('expand', target.id); qs.set('scale', '1'); }
    qs.set('service', effectiveService);
    if (svc) qs.set('model', svc.modelId);
    navigate(`/production-line/lines?${qs.toString()}`);
  };

  // ===== 保障调整 =====
  const openAdjust = (g: GuaranteeRecord) => {
    setAdjustTarget(g);
    setAdjInput(String(g.input));
    setAdjOutput(String(g.output));
    setAdjStart(g.dailyStart);
    setAdjEnd(g.dailyEnd);
    setAdjStartDate(g.startDate);
    setAdjEndDate(g.endDate || '');
    setAdjError('');
  };
  const adjustPreview = useMemo(() => {
    if (!adjustTarget) return null;
    const input = Number(adjInput); const output = Number(adjOutput);
    if (!Number.isFinite(input) || input <= 0 || !Number.isFinite(output) || output <= 0) return null;
    const svcObj = state.services.find((s) => s.id === adjustTarget.serviceId);
    if (!svcObj) return null;
    const todayStr = todayOf(state);
    const startDate = adjStartDate || adjustTarget.startDate;
    const endDate = adjEndDate.trim() || null;
    const evalStart = startDate > todayStr ? startDate : todayStr;
    const evalEnd = endDate || addDays(todayStr, 6);
    if (evalEnd < evalStart) return { error: '结束日期不早于开始日期' } as const;
    const res = selectors.evaluateDemand(state, {
      dept: guaranteeDept(state, adjustTarget), modelId: svcObj.modelId, versionId: svcObj.versionId, serviceId: adjustTarget.serviceId,
      input, output, hitRatePct: adjustTarget.hitRatePct, startDate: evalStart, endDate: evalEnd,
      dailyStart: adjStart, dailyEnd: adjEnd,
    }, adjustTarget.id);
    return { evalResult: res } as const;
  }, [adjustTarget, adjInput, adjOutput, adjStart, adjEnd, adjStartDate, adjEndDate, state, selectors]);

  const doAdjust = () => {
    if (!adjustTarget || adjBusyRef.current) return;
    const input = Number(adjInput); const output = Number(adjOutput);
    if (!Number.isFinite(input) || input <= 0 || !Number.isFinite(output) || output <= 0) {
      setAdjError('保障量必须为正数');
      return;
    }
    if (dayMinutes(adjEnd) > 1440 || dayMinutes(adjStart) >= dayMinutes(adjEnd)) {
      setAdjError('每日时段需满足 开始 < 结束 且位于 00:00–24:00');
      return;
    }
    adjBusyRef.current = true;
    setAdjBusy(true);
    setAdjError('');
    const res = actions.adjustGuarantee({
      guaranteeId: adjustTarget.id,
      patch: {
        input, output, dailyStart: adjStart, dailyEnd: adjEnd,
        startDate: adjStartDate || adjustTarget.startDate,
        endDate: adjEndDate.trim() || null,
      },
    });
    adjBusyRef.current = false;
    setAdjBusy(false);
    if (!res.ok) {
      setAdjError(res.error || '调整失败，旧保障已保留');
      notify(`${res.error || '调整失败'}（旧保障 ${adjustTarget.id} 保持不变）`, 'err');
      return;
    }
    const g = res.data as GuaranteeRecord;
    setAdjustTarget(null);
    notify(`保障 ${g.id} 已调整并排除自身重评：${fmtInt(g.input)} / ${fmtInt(g.output)}，每日 ${g.dailyStart}–${g.dailyEnd}；记录未新增副本`, 'ok');
  };

  const doRelease = () => {
    if (!releaseTarget || releaseBusy) return;
    setReleaseBusy(true);
    setReleaseError('');
    const g = releaseTarget;
    const res = actions.releaseGuarantee({ guaranteeId: g.id });
    setReleaseBusy(false);
    if (!res.ok) {
      setReleaseError(res.error || '释放失败');
      notify(res.error || '释放失败', 'err');
      return;
    }
    setReleaseTarget(null);
    notify(`已释放保障 ${g.id}${g.demandId ? `，关联需求 ${g.demandId} 置为已结束` : ''}；保障记录保持同一条，不重复增加`, 'ok');
  };

  return (
    <div className="v3-page" data-testid="page-P10">
      <PageHeader
        title="产能台账"
        subtitle={(
          <span>
            P10 · 服务 {svc ? serviceShort(state, effectiveService) : '—'} · 当前模拟时间 {state.clock.replace('T', ' ').replace('+08:00', '')} · 单位 Token/s；C=可用，L=已保障，S=剩余可分配，G=缺口
          </span>
        )}
        actions={(
          <button className="v3-btn primary" onClick={() => goExpandFromLedger()} data-testid="btn-ledger-expand"><Icon name="plus" size={16} />进入扩产</button>
        )}
      />

      {supply.pendingConfirm && (
        <AlertBar tone="warn">
          <strong>共享上限/基线待确认，暂停新增保障：</strong>{supply.reasons.join('；')}。当前无法超额承诺新增保障，请先确认有效基线与共享上限。
        </AlertBar>
      )}
      {range.error && <AlertBar tone="err">{range.error}（已回退到今日范围）</AlertBar>}

      {/* 顶部筛选 */}
      <div className="v3-card">
        <div className="v3-card-b">
          <FilterBar
            actions={(
              <button className="v3-btn ghost sm" onClick={() => { setMode('today'); setLineFilter(''); setFromDate(today); setToDate(today); setTFrom('00:00'); setTTo('24:00'); syncQuery({ window: 'today', lineId: '', from: '', to: '', timeFrom: '', timeTo: '' }); }}>重置筛选</button>
            )}
          >
            <select className="v3-select" aria-label="选择服务" data-testid="ledger-service-select" value={effectiveService} onChange={(e) => { setServiceId(e.target.value); setLineFilter(''); syncQuery({ service: e.target.value, lineId: '' }); }}>
              {state.services.map((s) => <option key={s.id} value={s.id}>{s.displayName}（{s.id} / {s.callId}）</option>)}
            </select>
            <div className="v3-seg" style={{ marginBottom: 0, gridTemplateColumns: 'repeat(3, auto)', padding: 3 }} role="tablist" aria-label="时间窗">
              {(['today', 'yesterday', 'custom'] as WinMode[]).map((m) => (
                <button key={m} type="button" className={`v3-seg-btn ${mode === m ? 'active' : ''}`} style={{ height: 30, padding: '0 12px' }}
                  data-testid={`ledger-window-${m}`}
                  onClick={() => { setMode(m); syncQuery({ window: m }); }}
                >{m === 'today' ? '今日' : m === 'yesterday' ? '昨日' : '自定义'}</button>
              ))}
            </div>
            <select className="v3-select" aria-label="选择产线" data-testid="ledger-line-select" value={lineFilter} onChange={(e) => { setLineFilter(e.target.value); syncQuery({ lineId: e.target.value }); }}>
              <option value="">全部产线</option>
              {linesOfService.map((l) => <option key={l.id} value={l.id}>{l.id}（{lineModelLabel(state, l)}）</option>)}
            </select>
            {mode === 'custom' && (
              <>
                <input type="date" className="v3-input" aria-label="开始日期" data-testid="ledger-from-date" value={fromDate} onChange={(e) => { setFromDate(e.target.value); syncQuery({ from: e.target.value }); }} />
                <input type="date" className="v3-input" aria-label="结束日期" data-testid="ledger-to-date" value={toDate} onChange={(e) => { setToDate(e.target.value); syncQuery({ to: e.target.value }); }} />
                <select className="v3-select" style={{ minWidth: 100 }} aria-label="开始时段" value={tFrom} onChange={(e) => { setTFrom(e.target.value); syncQuery({ timeFrom: e.target.value }); }}>
                  {T_FROM.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <select className="v3-select" style={{ minWidth: 100 }} aria-label="结束时段" value={tTo} onChange={(e) => { setTTo(e.target.value); syncQuery({ timeTo: e.target.value }); }}>
                  {T_TO.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </>
            )}
          </FilterBar>

          <div className="v3-flex-between" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <div>
              <span className="v3-strong">当前窗口：</span>
              {cur ? `${winRangeText(cur)}（Asia/Shanghai）` : '—'}
              <span className="v3-muted"> · 查询范围 {range.label}</span>
              {lineFilter && <span className="v3-muted"> · 已按产线 {lineFilter} 计算可用 C（L 为服务级保障量）</span>}
            </div>
            <div className="v3-muted v3-small">
              服务可用（未扣保障）{fmtInt(cap.availableInput)} / {fmtInt(cap.availableOutput)} Token/s · 可调度产线 {cap.schedulableLineIds.join('、') || '无'}
            </div>
          </div>

          {/* 四组输入/输出指标 */}
          <div className="v3-metric-row" data-testid="ledger-metrics">
            <div className="v3-metric" data-testid="metric-c">
              <div className="v3-metric-label">可用 C（Token/s）</div>
              <div className="v3-metric-value" data-testid="ledger-c-input">{fmtInt(cur?.cInput ?? 0)}</div>
              <div className="v3-metric-sub">输出 <span data-testid="ledger-c-output">{fmtInt(cur?.cOutput ?? 0)}</span> · 合格产线可用量</div>
            </div>
            <div className="v3-metric" data-testid="metric-l">
              <div className="v3-metric-label">已保障 L（Token/s）</div>
              <div className="v3-metric-value" data-testid="ledger-l-input">{fmtInt(cur?.lInput ?? 0)}</div>
              <div className="v3-metric-sub">输出 <span data-testid="ledger-l-output">{fmtInt(cur?.lOutput ?? 0)}</span> · 生效/确定生效保障</div>
            </div>
            <button
              type="button"
              className="v3-metric"
              style={{ textAlign: 'left', cursor: 'pointer' }}
              data-testid="ledger-s"
              onClick={() => setGapOpen(true)}
              title="点击查看具体服务、剩余与受影响部门"
            >
              <div className="v3-metric-label">剩余 S（Token/s） · 点击查看分配</div>
              <div className="v3-metric-value" data-testid="ledger-s-input" style={{ color: (cur?.sInput ?? 0) <= 0 ? 'var(--v3-orange)' : undefined }}>{fmtInt(cur?.sInput ?? 0)}</div>
              <div className="v3-metric-sub">输出 <span data-testid="ledger-s-output">{fmtInt(cur?.sOutput ?? 0)}</span> · max(C−L, 0)</div>
            </button>
            <button
              type="button"
              className="v3-metric"
              style={{ textAlign: 'left', cursor: 'pointer', borderColor: hasGap ? 'var(--v3-red)' : undefined, background: hasGap ? '#fff7f6' : undefined }}
              data-testid="ledger-gap"
              onClick={() => setGapOpen(true)}
              title="点击查看缺口服务与受影响部门"
            >
              <div className="v3-metric-label" style={{ color: hasGap ? 'var(--v3-red)' : undefined }}>缺口 G（Token/s） · 点击查看受影响部门</div>
              <div className="v3-metric-value" data-testid="ledger-g-input" style={{ color: hasGap ? 'var(--v3-red)' : undefined }}>{fmtInt(cur?.gInput ?? 0)}</div>
              <div className="v3-metric-sub">输出 <span data-testid="ledger-g-output">{fmtInt(cur?.gOutput ?? 0)}</span> · max(L−C, 0)</div>
            </button>
          </div>

          {hasGap && (
            <AlertBar tone="err">
              <strong>当前窗口存在保障缺口 {fmtInt(cur?.gInput ?? 0)} / {fmtInt(cur?.gOutput ?? 0)} Token/s：</strong>
              {parts.length ? `受影响部门：${parts.map((p) => `${p.dept}（${p.g.id}）`).join('、')}` : '服务可用供给低于已保障量'}。
              <button className="v3-link" onClick={() => setGapOpen(true)} data-testid="ledger-gap-link">查看具体服务与受影响部门 →</button>
            </AlertBar>
          )}
          {noRemaining && (
            <AlertBar tone="warn">
              当前窗口剩余可分配 S 为 0 / 0：新增保障或上调保障将被拒绝，不能超额承诺（即使评估后发生故障/并发变更，开通与变更会重新校验）。
              <button className="v3-link" onClick={() => setGapOpen(true)}>查看当前保障占用 →</button>
            </AlertBar>
          )}

          <div style={{ marginTop: 4 }}>
            <Tabs
              tabs={WINDOW_TABS.map((t) => ({
                ...t,
                count: t.key === 'lines' ? allLines.length : t.key === 'guarantees' ? serviceGuarantees.length : borrows.length,
              }))}
              value={tab}
              onChange={(k) => { setTab(k as TabKey); syncQuery({ tab: k }); }}
              testIdPrefix="ledger-tab"
            />
          </div>
        </div>
      </div>

      {/* ===== Tabs 内容 ===== */}
      <div style={{ height: 14 }} />
      {tab === 'lines' && (
        <div data-testid="ledger-tab-panel-lines">
          <div className="v3-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">逐窗台账（C / L / S / G）</div>
                <div className="v3-card-desc">按每日时段、保障起止与跨日边界切窗；当前窗口高亮。点击缺口值可查看受影响部门。</div>
              </div>
            </div>
            <div className="v3-card-b">
              {ledger.windows.length === 0 ? (
                <EmptyState icon="calendar" title="所选时间窗内没有可计算窗口" desc="请调整自定义日期/时段或选择今日/昨日。" />
              ) : (
                <div style={{ maxHeight: 420, overflowY: 'auto', overflowX: 'auto' }}>
                  <table className="v3-table" data-testid="ledger-windows-table">
                    <thead>
                      <tr>
                        <th>时间窗（Asia/Shanghai）</th>
                        <th className="num">可用 C 输入/输出</th>
                        <th className="num">已保障 L 输入/输出</th>
                        <th className="num">剩余 S 输入/输出</th>
                        <th className="num">缺口 G 输入/输出</th>
                        <th>生效保障</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.windows.map((w, i) => {
                        const isCur = !!cur && w.from === cur.from && w.to === cur.to;
                        const gap = w.gInput > 0 || w.gOutput > 0;
                        return (
                          <tr key={`${w.from}-${w.to}-${i}`} style={isCur ? { background: '#f7faff' } : undefined} data-current={isCur ? '1' : undefined}>
                            <td>
                              <div className="v3-strong">{w.date} {w.start}–{w.end}</div>
                              {isCur && <Tag tone="info">当前窗口</Tag>}
                            </td>
                            <td className="num">{fmtInt(w.cInput)} / {fmtInt(w.cOutput)}</td>
                            <td className="num">{fmtInt(w.lInput)} / {fmtInt(w.lOutput)}</td>
                            <td className="num">{fmtInt(w.sInput)} / {fmtInt(w.sOutput)}</td>
                            <td className="num" style={{ color: gap ? 'var(--v3-red)' : undefined, fontWeight: gap ? 600 : undefined }}>
                              {gap ? (
                                <button className="v3-link" style={{ color: 'var(--v3-red)', fontWeight: 600 }} data-testid={`ledger-window-gap-${i}`} onClick={() => setGapOpen(true)}>
                                  {fmtInt(w.gInput)} / {fmtInt(w.gOutput)}
                                </button>
                              ) : `${fmtInt(w.gInput)} / ${fmtInt(w.gOutput)}`}
                            </td>
                            <td>{w.activeGuaranteeIds.length ? w.activeGuaranteeIds.map((id) => {
                              const g = state.guarantees.find((x) => x.id === id);
                              return <Tag key={id} tone="info">{id}{g ? ` · ${guaranteeDept(state, g)}` : ''}</Tag>;
                            }) : <span className="v3-muted">—</span>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div style={{ height: 14 }} />
          <div className="v3-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">产线明细</div>
                <div className="v3-card-desc">服务 {serviceShort(state, effectiveService)} 绑定产线：标准 vs 可用双维吞吐、健康/故障/停机原因；可进入扩产。</div>
              </div>
              <div className="v3-card-actions">
                <button className="v3-btn ghost sm" onClick={() => goExpandFromLedger()} data-testid="btn-line-tab-expand">进入扩产 →</button>
              </div>
            </div>
            <div className="v3-card-b">
              {allLines.length === 0 ? (
                <EmptyState icon="server" title="服务暂未绑定产线" desc="请先在 P12 模型服务绑定同版本运行中产线。" />
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table" data-testid="ledger-lines-table">
                    <thead>
                      <tr>
                        <th>产线</th>
                        <th>模型 / 配方</th>
                        <th>集群 / 拓扑</th>
                        <th className="num">节点 / 卡数</th>
                        <th className="num">标准输入/输出</th>
                        <th className="num">可用输入/输出</th>
                        <th>健康 / 故障 / 停机原因</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allLines.filter((lc) => !lineFilter || lc.lineId === lineFilter).map((lc) => {
                        const line = state.lines.find((l) => l.id === lc.lineId);
                        if (!line) return null;
                        const fault = selectors.lineFaultInfo(state, line);
                        const endpointOk = selectors.lineEndpointHealthy(state, line);
                        const reason = fault.faulted ? fault.reason : (!endpointOk ? '端点异常（已从调度候选排除）' : (!lc.schedulable ? lc.reason : ''));
                        const recipe = state.recipes.find((r) => r.id === line.recipeId);
                        return (
                          <tr key={line.id} data-testid={`ledger-line-${line.id}`}>
                            <td>
                              <div className="v3-strong">{line.name}</div>
                              <div className="v3-muted v3-small">{line.status === 'running' ? '运行中' : labelStatus(line.status)}</div>
                            </td>
                            <td>
                              <div>{lineModelLabel(state, line)}</div>
                              <div className="v3-muted v3-small">{recipe?.name || line.recipeId} · 基线 {line.baselineSnapshot?.code || '—'}</div>
                            </td>
                            <td>{line.clusterId}<div className="v3-muted v3-small">{line.topology === 'pd' ? 'PD 分离' : '混合部署'}</div></td>
                            <td className="num">{line.assignments.length} / {lc.breakdown.validNodes}</td>
                            <td className="num">{fmtInt(lc.standardInput)} / {fmtInt(lc.standardOutput)}</td>
                            <td className="num">{fmtInt(lc.availableInput)} / {fmtInt(lc.availableOutput)}</td>
                            <td>
                              {reason ? <Tag tone="err">{reason}</Tag> : <Tag tone="ok" dot>健康</Tag>}
                              <div className="v3-muted v3-small">标准 {lc.configuredUnits} 单元 · 可用 {lc.availableUnits} 单元</div>
                            </td>
                            <td>
                              <button className="v3-btn ghost sm" onClick={() => goExpandFromLedger(line.id)} data-testid={`ledger-expand-${line.id}`}>进入扩产</button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div style={{ height: 14 }} />
          <div className="v3-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">调用趋势（折线）</div>
                <div className="v3-card-desc">{serviceTrendDay} 输入/输出每小时样本；无样本时提示选择有数据的时间。</div>
              </div>
            </div>
            <div className="v3-card-b">
              <TrendChart
                state={state}
                serviceId={effectiveService}
                lineId={lineFilter}
                day={serviceTrendDay}
                onPickYesterday={() => { setMode('yesterday'); syncQuery({ window: 'yesterday' }); }}
              />
            </div>
          </div>
        </div>
      )}

      {tab === 'guarantees' && (
        <div className="v3-card" data-testid="ledger-tab-panel-guarantees">
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">部门保障记录（与 P09 共用同一记录，不重复增加）</div>
              <div className="v3-card-desc">调整保障先排除自身重评，不可行拒绝并保留旧记录；释放保障同步结束关联需求；同一需求不会生成第二份保障。</div>
            </div>
          </div>
          <div className="v3-card-b">
            {serviceGuarantees.length === 0 ? (
              <EmptyState icon="shield" title="暂无保障记录" desc="可在 P09 生产需求开通保障，或由部门授权服务时配置保障。" action={<button className="v3-btn primary" onClick={() => navigate('/planning/demands')}>前往生产需求</button>} />
            ) : (
              <div className="v3-table-wrap">
                <table className="v3-table" data-testid="ledger-guarantees-table">
                  <thead>
                    <tr>
                      <th>保障号</th>
                      <th>部门</th>
                      <th>服务</th>
                      <th>原需求</th>
                      <th>分配产线</th>
                      <th>开始 / 结束时间</th>
                      <th>借用许可</th>
                      <th>生效状态</th>
                      <th className="num">输入 / 输出（Token/s）</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {serviceGuarantees.slice().sort((a, b) => {
                      const rank = (s: string) => s === 'active' ? 0 : s === 'pending' ? 1 : s === 'released' ? 3 : 2;
                      return rank(a.status) - rank(b.status) || b.createdAt.localeCompare(a.createdAt);
                    }).map((g) => {
                      const demand = g.demandId ? state.demands.find((d) => d.id === g.demandId) : null;
                      const coveredNow = g.status === 'active' && cur ? curGuaranteeIds.includes(g.id) : false;
                      const extract = !g.allDay;
                      const statusLabel = g.status === 'active'
                        ? (coveredNow ? '生效中（当前窗口覆盖）' : (extract || g.startDate > cur?.date || (g.endDate && cur?.date && cur.date > g.endDate) ? '生效中（当前窗口外）' : '生效中'))
                        : labelStatus(g.status);
                      const service = state.services.find((s) => s.id === g.serviceId);
                      return (
                        <tr key={g.id} data-testid={`guarantee-row-${g.id}`}>
                          <td>
                            <div className="v3-strong">{g.id}</div>
                            <div className="v3-muted v3-small">v{g.version} · {formatGrantId(state, g.grantId, guaranteeDept(state, g))}</div>
                          </td>
                          <td>
                            <div className="v3-strong">{guaranteeDept(state, g)}</div>
                            <div className="v3-muted v3-small">{g.mode === 'guarantee' ? '保障模式' : g.mode}</div>
                          </td>
                          <td>
                            <div>{service ? `${service.displayName}` : g.serviceId}</div>
                            <div className="v3-muted v3-small">{service ? `${service.id} · ${service.callId}` : g.serviceId}</div>
                          </td>
                          <td>
                            {demand ? (
                              <>
                                <button className="v3-link" onClick={() => navigate(`/planning/demands?demand=${demand.id}`)} data-testid={`guarantee-demand-${g.id}`}>{demand.id} · {demand.name}</button>
                                <div className="v3-muted v3-small">部门 {demandDept(state, demand)} · 模式 {demand.mode === 'guarantee' ? '保障' : '共享'} · {demand.status === 'active' ? '已开通' : labelStatus(demand.status)}</div>
                              </>
                            ) : <span className="v3-muted">—（授权直接保障）</span>}
                          </td>
                          <td>
                            {(service?.lineIds || []).join('、') || '—'}
                            <div className="v3-muted v3-small">{(service?.lineIds || []).map((id) => {
                              const l = state.lines.find((x) => x.id === id);
                              return l ? `${l.id}(${l.baselineSnapshot?.code || '—'})` : id;
                            }).join(' · ')}</div>
                          </td>
                          <td>
                            <div>{g.startDate} 至 {g.endDate || '长期'}</div>
                            <div className="v3-muted v3-small">每日 {g.allDay ? '全天' : `${g.dailyStart}–${g.dailyEnd}`}</div>
                          </td>
                          <td>{g.allowBorrow ? <Tag tone="ok">允许借用</Tag> : <Tag tone="ghost">禁止借用</Tag>}</td>
                          <td>
                            <StatusTag status={g.status} label={statusLabel} />
                          </td>
                          <td className="num">{fmtInt(g.input)} / {fmtInt(g.output)}</td>
                          <td>
                            <div className="v3-row-actions">
                              {(g.status === 'active' || g.status === 'pending') && (
                                <>
                                  <button className="v3-btn ghost sm" onClick={() => openAdjust(g)} data-testid={`btn-adjust-guarantee-${g.id}`}>调整</button>
                                  <button className="v3-btn ghost sm" onClick={() => { setReleaseError(''); setReleaseTarget(g); }} data-testid={`btn-release-guarantee-${g.id}`}>释放</button>
                                </>
                              )}
                              {g.demandId && (
                                <button className="v3-btn ghost sm" onClick={() => navigate(`/planning/demands?change=${g.id}`)} data-testid={`btn-guarantee-change-${g.id}`}>变更</button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="v3-help" style={{ marginTop: 10 }}>
              记录总数 {serviceGuarantees.length} 条（生效 {serviceGuarantees.filter((g) => g.status === 'active').length} 条）；开通需求时只锁定一次并写入 1 份保障，窗口外沿用部门原共享授权，不会重复增加保障记录。
            </div>
          </div>
        </div>
      )}

      {tab === 'borrows' && (
        <div data-testid="ledger-tab-panel-borrows">
          {state.faults.guaranteeRecover && (
            <div data-testid="borrow-recover-alert">
              <AlertBar tone="warn">
                <strong>保障流量回升：</strong>已停止新增借用（客服部 maxBorrow = 0 / 0）；活动借用置为“回收中”，不新增保障（保障记录仍为 {serviceGuarantees.length} 条）；流式请求完成后归还。推进模拟时钟 ≥15 分钟自动归还。
              </AlertBar>
            </div>
          )}
          <div className="v3-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">借用上限（M09）</div>
                <div className="v3-card-desc">借用仅在部门显式允许、无保障缺口时开放；借出量不增加 S，也不重复记作新保障。客服部可借上限 30,000 / 6,000；产品部禁借（未开启借用许可）。</div>
              </div>
            </div>
            <div className="v3-card-b">
              <div className="v3-table-wrap">
                <table className="v3-table" data-testid="ledger-borrow-caps-table">
                  <thead>
                    <tr>
                      <th>部门</th>
                      <th>保障 / 未使用</th>
                      <th className="num">可借上限 输入/输出</th>
                      <th className="num">在借 / 回收中</th>
                      <th className="num">当前可借</th>
                      <th>借用许可 / 状态原因</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from(new Set(state.grants.filter((g) => g.serviceId === effectiveService && g.status === 'active').map((g) => grantDept(state, g)))).map((dept) => {
                      const bc = selectors.computeBorrowCap(state, dept, effectiveService);
                      return (
                        <tr key={dept} data-testid={`borrow-cap-${dept}`} data-dept={dept}>
                          <td>
                            <div className="v3-strong">{dept}</div>
                            <div className="v3-muted v3-small">授权 {formatGrantId(state, state.grants.find((g) => g.serviceId === effectiveService && g.status === 'active' && grantDept(state, g) === dept)?.id, dept)}</div>
                          </td>
                          <td>
                            {bc.guaranteeId ? <>{fmtInt(bc.guaranteeInput)} / {fmtInt(bc.guaranteeOutput)}<div className="v3-muted v3-small">未使用 {fmtInt(bc.unusedInput)} / {fmtInt(bc.unusedOutput)}</div></> : <span className="v3-muted">无生效保障</span>}
                          </td>
                          <td className="num" data-testid={`borrow-max-${dept}`}>
                            <span className="v3-strong">{fmtInt(bc.maxBorrowInput)} / {fmtInt(bc.maxBorrowOutput)}</span>
                          </td>
                          <td className="num">
                            {fmtInt(bc.activeBorrowInput)} / {fmtInt(bc.activeBorrowOutput)}
                            {(bc.reclaimingInput > 0 || bc.reclaimingOutput > 0) && <div className="v3-muted v3-small">回收中 {fmtInt(bc.reclaimingInput)} / {fmtInt(bc.reclaimingOutput)}</div>}
                          </td>
                          <td className="num">{fmtInt(bc.availableNowInput)} / {fmtInt(bc.availableNowOutput)}</td>
                          <td>
                            {!bc.allowBorrow
                              ? <Tag tone="ghost">{bc.guaranteeId ? '禁借' : '不可借'}</Tag>
                              : bc.stopNewBorrow
                                ? <Tag tone="warn">停止新增借用</Tag>
                                : <Tag tone="ok">允许借用</Tag>}
                            <div className="v3-muted v3-small">{!bc.allowBorrow && bc.guaranteeId ? `${dept} 未开启借用许可（禁借）` : bc.reason}</div>
                          </td>
                        </tr>
                      );
                    })}
                    {state.grants.filter((g) => g.serviceId === effectiveService && g.status === 'active').length === 0 && (
                      <tr><td colSpan={6}><span className="v3-muted">该服务暂无有效授权部门。</span></td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div style={{ height: 14 }} />
          <div className="v3-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">部门借用记录</div>
                <div className="v3-card-desc">借出部门（客服部）、借入部门、实际占用与回收结果 active / reclaiming / returned；回收中显示进度，保障记录不重复增加。</div>
              </div>
            </div>
            <div className="v3-card-b">
              {borrows.length === 0 ? (
                <EmptyState icon="repeat" title="暂无借用记录" desc="当允许借用的保障存在未使用余量且服务无缺口时，可由部门借用；原部门需求回升时停止新增借用并回收。" />
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table" data-testid="ledger-borrows-table">
                    <thead>
                      <tr>
                        <th>借用号</th>
                        <th>借出部门</th>
                        <th>借入部门</th>
                        <th className="num">实际占用 输入/输出</th>
                        <th>状态</th>
                        <th>回收结果 / 进度</th>
                        <th>开始 / 归还时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {borrows.map((b: BorrowRecord) => {
                        const lDept = lenderDept(state, b);
                        const bDept = borrowerDept(state, b);
                        const elapsedMin = b.reclaimStartedAt ? Math.max(0, (parseMs(state.clock) - parseMs(b.reclaimStartedAt)) / 60000) : 0;
                        const pct = b.status === 'reclaiming' ? Math.min(100, Math.round((elapsedMin / 15) * 100)) : b.status === 'returned' ? 100 : 0;
                        return (
                          <tr key={b.id} data-testid={`borrow-row-${b.id}`}>
                            <td><span className="v3-strong">{b.id}</span><div className="v3-muted v3-small">保障 {b.lenderGuaranteeId} · 授权 {formatGrantId(state, b.borrowerGrantId, bDept)}</div></td>
                            <td><span className="v3-strong">{lDept}</span><div className="v3-muted v3-small">借出部门</div></td>
                            <td><span className="v3-strong">{bDept}</span><div className="v3-muted v3-small">借入部门 · {serviceShort(state, b.serviceId)}</div></td>
                            <td className="num">
                              {fmtInt(b.input)} / {fmtInt(b.output)}
                              <div className="v3-muted v3-small">未归还 {fmtInt(Math.max(b.input - b.returnedInput, 0))} / {fmtInt(Math.max(b.output - b.returnedOutput, 0))}</div>
                            </td>
                            <td>
                              <StatusTag status={b.status} label={b.status === 'active' ? '借出中（active）' : b.status === 'reclaiming' ? '回收中（reclaiming）' : '已归还（returned）'} />
                              {state.faults.guaranteeRecover && b.status !== 'returned' && <div className="v3-muted v3-small">保障流量回升：停止新增借用</div>}
                            </td>
                            <td>
                              {b.status === 'active' && <div>借出中，待原部门需求回升后回收；不新增保障。</div>}
                              {b.status === 'reclaiming' && (
                                <>
                                  <div className="v3-strong">回收中：已停止新增借用，流式请求完成后归还</div>
                                  <div className="v3-progress" style={{ marginTop: 4, maxWidth: 180 }}><i style={{ width: `${pct}%` }} /></div>
                                  <div className="v3-muted v3-small">已回收 {pct}% · 已回收 {fmtInt(b.returnedInput)} / {fmtInt(b.returnedOutput)} Token/s（模拟时钟推进 ≥15 分钟归还）</div>
                                </>
                              )}
                              {b.status === 'returned' && (
                                <div>已归还 {fmtInt(b.returnedInput)} / {fmtInt(b.returnedOutput)} Token/s；未增加保障记录</div>
                              )}
                            </td>
                            <td>
                              <div className="v3-small">借出 {formatShDateTime(b.startedAt)}</div>
                              {b.reclaimStartedAt && <div className="v3-muted v3-small">回收开始 {formatShDateTime(b.reclaimStartedAt)}</div>}
                              {b.returnedAt && <div className="v3-muted v3-small">归还 {formatShDateTime(b.returnedAt)}</div>}
                              {!b.returnedAt && <div className="v3-muted v3-small">尚未归还</div>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="v3-help" style={{ marginTop: 10 }}>
                保障记录 {serviceGuarantees.length} 条不因借用新增；客服部实时用量 {fmtInt(xfDeptUsage.input)} / {fmtInt(xfDeptUsage.output)} Token/s（保障 50,000 / 10,000）。
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== 缺口/异常明细弹窗 ===== */}
      <Modal
        open={gapOpen}
        title={`${effectiveService} 服务影响明细 · ${cur ? winRangeText(cur) : ''}`}
        onClose={() => setGapOpen(false)}
        width={720}
        testId="ledger-gap-modal"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setGapOpen(false)}>关闭</button>
            <button className="v3-btn ghost" onClick={() => { setGapOpen(false); navigate(`/planning/demands`); }}>前往生产需求</button>
            <button className="v3-btn primary" onClick={() => { setGapOpen(false); goExpandFromLedger(); }} data-testid="btn-gap-expand">进入扩产</button>
          </>
        )}
      >
        <KeyValue
          items={[
            { label: '服务', value: serviceLabel(state, effectiveService) },
            { label: '窗口', value: cur ? winRangeText(cur) : '—' },
            { label: '可用 C', value: `${fmtInt(cur?.cInput ?? 0)} / ${fmtInt(cur?.cOutput ?? 0)} Token/s` },
            { label: '已保障 L', value: `${fmtInt(cur?.lInput ?? 0)} / ${fmtInt(cur?.lOutput ?? 0)} Token/s` },
            { label: '剩余 S', value: `${fmtInt(cur?.sInput ?? 0)} / ${fmtInt(cur?.sOutput ?? 0)} Token/s` },
            { label: '缺口 G', value: <span style={{ color: hasGap ? 'var(--v3-red)' : undefined, fontWeight: 650 }}>{fmtInt(cur?.gInput ?? 0)} / {fmtInt(cur?.gOutput ?? 0)} Token/s</span> },
          ]}
        />
        {supply.pendingConfirm && (
          <AlertBar tone="warn">共享上限/基线待确认：{supply.reasons.join('；')}。暂停新增保障，避免超额承诺。</AlertBar>
        )}
        <div className="v3-section-title" style={{ marginTop: 14 }}>受影响部门（当前窗口生效保障）</div>
        {parts.length === 0 ? (
          <div className="v3-muted">当前窗口没有生效保障记录；若 S=0 表示剩余可分配为 0，无法新增保障。</div>
        ) : (
          <div className="v3-table-wrap">
            <table className="v3-table">
              <thead><tr><th>部门</th><th>服务</th><th>保障记录</th><th>来源需求</th><th className="num">输入 / 输出</th><th>当前覆盖</th></tr></thead>
              <tbody>
                {parts.map(({ g, dept }) => (
                  <tr key={g.id}>
                    <td>{dept}</td>
                    <td>{serviceShort(state, g.serviceId)}<div className="v3-muted v3-small">{g.mode === 'guarantee' ? '保障模式' : g.mode}</div></td>
                    <td>{g.id}</td>
                    <td>{g.demandId ? <button className="v3-link" onClick={() => { setGapOpen(false); navigate(`/planning/demands?demand=${g.demandId}`); }}>{g.demandId}</button> : <span className="v3-muted">授权直接保障</span>}</td>
                    <td className="num">{fmtInt(g.input)} / {fmtInt(g.output)}</td>
                    <td>{guaranteePeriodLabel(g)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(hasGap || noRemaining) && parts.length > 0 && (
          <AlertBar tone="err">
            当前窗口可用 C 低于已保障 L，受影响部门：{parts.map((p) => `${p.dept}（${p.g.id}）`).join('、')}；请扩产或调整/释放保障，不能超额承诺。
          </AlertBar>
        )}
        <div className="v3-section-title" style={{ marginTop: 14 }}>产线可用与故障/停机原因</div>
        <div className="v3-table-wrap">
          <table className="v3-table">
            <thead><tr><th>产线</th><th className="num">标准输入/输出</th><th className="num">可用输入/输出</th><th>原因</th></tr></thead>
            <tbody>
              {allLines.map((lc) => {
                const line = state.lines.find((l) => l.id === lc.lineId);
                if (!line) return null;
                const fault = selectors.lineFaultInfo(state, line);
                const ep = selectors.lineEndpointHealthy(state, line);
                const reason = fault.faulted ? fault.reason : (!ep ? '端点异常（已从调度候选排除）' : (!lc.schedulable ? lc.reason : '正常'));
                return (
                  <tr key={line.id}>
                    <td>{line.id} · {lineModelLabel(state, line)}</td>
                    <td className="num">{fmtInt(lc.standardInput)} / {fmtInt(lc.standardOutput)}</td>
                    <td className="num">{fmtInt(lc.availableInput)} / {fmtInt(lc.availableOutput)}</td>
                    <td>{lc.schedulable ? <Tag tone="ok">{reason}</Tag> : <Tag tone="err">{reason}</Tag>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Modal>

      {/* ===== 保障调整 ===== */}
      <Modal
        open={!!adjustTarget}
        title={`调整保障 ${adjustTarget?.id || ''}`}
        onClose={() => { if (!adjBusy) setAdjustTarget(null); }}
        width={620}
        testId="adjust-guarantee-modal"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setAdjustTarget(null)} disabled={adjBusy}>取消</button>
            <LoadingButton busy={adjBusy} onClick={doAdjust} data-testid="btn-adjust-confirm">确认调整（排除自身重评）</LoadingButton>
          </>
        )}
      >
        {adjustTarget && (
          <>
            {adjError && <AlertBar tone="err">{adjError}</AlertBar>}
            <AlertBar tone="info">
              {adjustTarget.id} · 部门 {guaranteeDept(state, adjustTarget)} · {serviceShort(state, adjustTarget.serviceId)}；调整前先排除自身保障重新评估，不可行将拒绝并保留旧记录。
            </AlertBar>
            <div className="v3-form-grid">
              <div className="v3-field">
                <label className="v3-label">输入保障量（Token/s）<span className="req">*</span></label>
                <input type="number" min={1} className="v3-input" data-testid="adjust-input" value={adjInput} disabled={adjBusy} onChange={(e) => setAdjInput(e.target.value)} />
              </div>
              <div className="v3-field">
                <label className="v3-label">输出保障量（Token/s）<span className="req">*</span></label>
                <input type="number" min={1} className="v3-input" data-testid="adjust-output" value={adjOutput} disabled={adjBusy} onChange={(e) => setAdjOutput(e.target.value)} />
              </div>
              <div className="v3-field">
                <label className="v3-label">每日开始</label>
                <select className="v3-select" value={adjStart} disabled={adjBusy} onChange={(e) => setAdjStart(e.target.value)}>{T_FROM.map((t) => <option key={t} value={t}>{t}</option>)}</select>
              </div>
              <div className="v3-field">
                <label className="v3-label">每日结束</label>
                <select className="v3-select" value={adjEnd} disabled={adjBusy} onChange={(e) => setAdjEnd(e.target.value)}>{T_TO.map((t) => <option key={t} value={t}>{t}</option>)}</select>
              </div>
              <div className="v3-field">
                <label className="v3-label">开始日期</label>
                <input type="date" className="v3-input" value={adjStartDate} disabled={adjBusy} onChange={(e) => setAdjStartDate(e.target.value)} />
              </div>
              <div className="v3-field">
                <label className="v3-label">结束日期（留空=长期）</label>
                <input type="date" className="v3-input" value={adjEndDate} disabled={adjBusy} onChange={(e) => setAdjEndDate(e.target.value)} />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              {adjustPreview && 'error' in adjustPreview ? (
                <AlertBar tone="err">{adjustPreview.error}</AlertBar>
              ) : adjustPreview && 'evalResult' in adjustPreview ? (
                <AlertBar tone={adjustPreview.evalResult.feasible ? 'ok' : 'warn'}>
                  预览（排除自身 {adjustTarget.id} 重评）：{adjustPreview.evalResult.summary}
                </AlertBar>
              ) : (
                <div className="v3-muted v3-small">填写合法保障量后显示实时预览。</div>
              )}
            </div>
          </>
        )}
      </Modal>

      {/* ===== 保障释放确认 ===== */}
      <ConfirmDialog
        open={!!releaseTarget}
        title={`确认释放保障 ${releaseTarget?.id || ''}`}
        confirmLabel={releaseBusy ? '提交中…' : '确认释放'}
        cancelLabel="取消"
        tone="danger"
        busy={releaseBusy}
        onCancel={() => { if (!releaseBusy) { setReleaseTarget(null); setReleaseError(''); } }}
        onConfirm={doRelease}
        testId="confirm-release-guarantee"
        confirmTestId="btn-confirm-release"
      >
        {releaseTarget && (
          <>
            {releaseError && <AlertBar tone="err">{releaseError}</AlertBar>}
            <KeyValue
              items={[
                { label: '影响对象', value: `${releaseTarget.id} · 部门 ${guaranteeDept(state, releaseTarget)} · ${serviceShort(state, releaseTarget.serviceId)}` },
                { label: '释放保障', value: `${fmtInt(releaseTarget.input)} / ${fmtInt(releaseTarget.output)} Token/s（每日 ${releaseTarget.dailyStart}–${releaseTarget.dailyEnd}）` },
                { label: '资源变化', value: `剩余可分配 S 增加上述已保障量；容量重新可分配` },
                { label: '关联需求', value: releaseTarget.demandId ? `${releaseTarget.demandId} 同步置为已结束` : '无' },
                { label: '授权保留', value: '部门原有授权仍有效（共享模式可继续使用共享余量）' },
              ]}
            />
            <div className="v3-help">释放不删除记录（状态置为已释放），因此保障记录仍是同一条，不会新增副本。</div>
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}