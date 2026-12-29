import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, navigate, queryOf } from '../../router';
import { MONITOR_RANGE_OPTIONS, type MonitorRangeKind, type MonitorWindow, type MonitorCoverage } from '../../mock/ops';
import { Badge, Btn } from '../../components/ui';
import { beijingParts, parseTime, toBeijingIso } from '../../mock/time';
import './monitoring.css';

export interface RangeState {
  kind: MonitorRangeKind;
  startIso: string;
  endIso: string;
}

export function useMonitoringRange(defaultKind: MonitorRangeKind = '5m'): {
  range: RangeState;
  setRange: (r: RangeState) => void;
  query: URLSearchParams;
} {
  const loc = useLocation();
  const query = useMemo(() => queryOf(loc.search), [loc.search]);
  const fromQuery = query.get('mstart');
  const toQuery = query.get('mend');
  const kindQuery = query.get('mrange') as MonitorRangeKind | null;
  const [range, setRangeState] = useState<RangeState>(() => ({
    kind: kindQuery && MONITOR_RANGE_OPTIONS.some((o) => o.key === kindQuery) ? kindQuery : defaultKind,
    startIso: fromQuery || '',
    endIso: toQuery || '',
  }));
  // 仅首次挂载从 query 读取，切换时间范围保留页面内筛选
  useEffect(() => {
    if (kindQuery && MONITOR_RANGE_OPTIONS.some((o) => o.key === kindQuery) && kindQuery !== range.kind) {
      setRangeState((cur) => ({ ...cur, kind: kindQuery, startIso: fromQuery || cur.startIso, endIso: toQuery || cur.endIso }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setRange = (r: RangeState) => setRangeState(r);
  return { range, setRange, query };
}

export function queryParam(query: URLSearchParams, key: string): string {
  return query.get(key) || '';
}

export function RangeBar({
  range,
  onChange,
  resolved,
  clockIso,
  extra,
}: {
  range: RangeState;
  onChange: (r: RangeState) => void;
  resolved: MonitorWindow;
  clockIso: string;
  extra?: ReactNode;
}) {
  const defaultStart = toBeijingIso(parseTime(clockIso) - 60 * 60 * 1000).slice(0, 16);
  const defaultEnd = clockIso.slice(0, 16);
  const [customStart, setCustomStart] = useState(range.startIso || defaultStart);
  const [customEnd, setCustomEnd] = useState(range.endIso || defaultEnd);
  const choose = (kind: MonitorRangeKind) => {
    if (kind === 'custom') {
      onChange({ kind, startIso: customStart, endIso: customEnd });
    } else {
      onChange({ kind, startIso: '', endIso: '' });
    }
  };
  const applyCustom = () => {
    onChange({ kind: 'custom', startIso: customStart, endIso: customEnd });
  };
  return (
    <div className="ma-range-bar" data-testid="monitor-range-bar">
      <div className="ma-range-seg" role="group" aria-label="监控时间范围">
        {MONITOR_RANGE_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            className={`ma-range-btn ${range.kind === opt.key ? 'is-active' : ''}`.trim()}
            onClick={() => choose(opt.key)}
            data-testid={`monitor-range-${opt.key}`}
            aria-pressed={range.kind === opt.key}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {range.kind === 'custom' ? (
        <div className="ma-custom-range">
          <label>
            开始
            <input
              className="v4-input ma-dt"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              placeholder="2026-12-29T07:00"
              data-testid="monitor-custom-start"
            />
          </label>
          <label>
            结束
            <input
              className="v4-input ma-dt"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              placeholder="2026-12-29T08:00"
              data-testid="monitor-custom-end"
            />
          </label>
          <Btn size="sm" variant="primary" onClick={applyCustom} data-testid="monitor-custom-apply">
            应用
          </Btn>
        </div>
      ) : null}
      <div className="ma-range-meta">
        <span className="v4-muted">
          窗口 {beijingParts(resolved.startIso).dateStr} {beijingParts(resolved.startIso).timeStr} –{' '}
          {beijingParts(resolved.endIso).dateStr} {beijingParts(resolved.endIso).timeStr}（{resolved.label}）
        </span>
        <Badge tone="blue" dot>
          快照时刻 {beijingParts(clockIso).dateStr} {beijingParts(clockIso).timeStr}
        </Badge>
        {extra}
      </div>
    </div>
  );
}

export function MissingValue({ reason, testId }: { reason?: string; testId?: string }) {
  return (
    <span className="ma-missing" title={reason || '缺测'} data-testid={testId}>
      —{reason ? <span className="ma-missing-why">（{reason}）</span> : null}
    </span>
  );
}

export function MissingBanner({ coverage }: { coverage: MonitorCoverage }) {
  if (!coverage.missing && coverage.sampleCount > 0) {
    return (
      <div className="ma-coverage-note" data-testid="monitor-coverage">
        监控覆盖：样本 {coverage.sampleCount} 条 · 覆盖 {Math.round(coverage.coveredSeconds)} 秒 / 窗口 {Math.round(coverage.totalSeconds)} 秒
        {coverage.coverageRatio != null ? `（${(coverage.coverageRatio * 100).toFixed(1)}%）` : ''}
        ；最近样本 {coverage.lastSampleAt ? `${beijingParts(coverage.lastSampleAt).dateStr} ${beijingParts(coverage.lastSampleAt).timeStr}` : '—'}
      </div>
    );
  }
  return (
    <div className="ma-coverage-note ma-coverage-missing" data-testid="monitor-coverage-missing">
      <Badge tone="amber">缺测</Badge> {coverage.missingReason || '窗口内无监控样本'}；所有监控值显示 “—” 与原因，不以零值替代。
    </div>
  );
}

/** 简单 SVG 折线与柱状图（无第三方依赖）；空值断开显示。 */
export function MiniChart({
  points,
  unit,
  tone = 'blue',
  height = 120,
  testId,
}: {
  points: Array<{ label: string; value: number | null }>;
  unit?: string;
  tone?: 'blue' | 'green' | 'amber' | 'red';
  height?: number;
  testId?: string;
}) {
  const width = 560;
  const padX = 44;
  const padY = 16;
  const valid = points.map((p) => p.value).filter((v): v is number => v != null && Number.isFinite(v));
  const max = valid.length > 0 ? Math.max(...valid) : 0;
  const min = valid.length > 0 ? Math.min(...valid) : 0;
  const span = max - min || Math.max(1, Math.abs(max) || 1);
  const color = tone === 'green' ? '#16a06a' : tone === 'amber' ? '#c47a12' : tone === 'red' ? '#d64545' : '#2366e8';
  const xOf = (i: number) => padX + (points.length > 1 ? (i * (width - padX * 2)) / (points.length - 1) : 0);
  const yOf = (v: number) => height - padY - ((v - min) / span) * (height - padY * 2);
  let path = '';
  let pen = false;
  points.forEach((p, i) => {
    if (p.value == null || !Number.isFinite(p.value)) {
      pen = false;
      return;
    }
    const x = xOf(i);
    const y = yOf(p.value);
    path += `${pen ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
    pen = true;
  });
  return (
    <div className="ma-chart" data-testid={testId}>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label="监控趋势图">
        <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#e5e9f0" />
        <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="#eef1f6" strokeDasharray="3 3" />
        <text x={4} y={padY + 4} fontSize="10" fill="#7b8598">
          {valid.length ? max.toFixed(1) : '—'}
        </text>
        <text x={4} y={height - padY} fontSize="10" fill="#7b8598">
          {valid.length ? min.toFixed(1) : '—'}
        </text>
        <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {points.map((p, i) =>
          p.value != null && Number.isFinite(p.value) ? <circle key={i} cx={xOf(i)} cy={yOf(p.value)} r="2.6" fill={color} /> : null,
        )}
        {points.length > 0 ? (
          <>
            <text x={padX} y={height - 3} fontSize="10" fill="#7b8598">
              {points[0].label}
            </text>
            <text x={width - padX} y={height - 3} fontSize="10" fill="#7b8598" textAnchor="end">
              {points[points.length - 1].label}
            </text>
          </>
        ) : null}
      </svg>
      {unit ? <div className="ma-chart-unit v4-muted">单位：{unit}</div> : null}
    </div>
  );
}

export function go(path: string, params?: Record<string, string | undefined | null>): void {
  const sp = new URLSearchParams();
  if (params) {
    Object.keys(params).forEach((k) => {
      const v = params[k];
      if (v != null && v !== '') sp.set(k, v);
    });
  }
  const q = sp.toString();
  navigate(q ? `${path}?${q}` : path);
}

export function focusRowClass(active: boolean): string {
  return active ? 'ma-row-focus' : '';
}

export function monoTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const p = beijingParts(iso);
  return `${p.monthDay} ${p.timeStr}`;
}