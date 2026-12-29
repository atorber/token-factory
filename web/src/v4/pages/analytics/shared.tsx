import { useMemo, useState, type ReactNode } from 'react';
import { useLocation, navigate, queryOf } from '../../router';
import { ANALYTICS_RANGE_OPTIONS, type AnalyticsRangeKind, type AnalyticsWindow } from '../../mock/ops';
import { Badge, Btn } from '../../components/ui';
import { can, ROLE_LABEL, type Role } from '../../permissions';
import { beijingParts, parseTime, toBeijingIso } from '../../mock/time';
import './analytics.css';

export interface ARangeState {
  kind: AnalyticsRangeKind;
  startIso: string;
  endIso: string;
}

export function useAnalyticsRange(defaultKind: AnalyticsRangeKind = 'day'): { range: ARangeState; setRange: (r: ARangeState) => void; query: URLSearchParams } {
  const loc = useLocation();
  const query = useMemo(() => queryOf(loc.search), [loc.search]);
  const [range, setRange] = useState<ARangeState>(() => {
    const k = query.get('arange') as AnalyticsRangeKind | null;
    return {
      kind: k && ANALYTICS_RANGE_OPTIONS.some((o) => o.key === k) ? k : defaultKind,
      startIso: query.get('astart') || '',
      endIso: query.get('aend') || '',
    };
  });
  return { range, setRange, query };
}

export function AnalyticsRangeBar({
  range,
  onChange,
  resolved,
  clockIso,
  extra,
}: {
  range: ARangeState;
  onChange: (r: ARangeState) => void;
  resolved: AnalyticsWindow;
  clockIso: string;
  extra?: ReactNode;
}) {
  const defaultStart = toBeijingIso(parseTime(clockIso) - 60 * 60 * 1000).slice(0, 16);
  const defaultEnd = clockIso.slice(0, 16);
  const [customStart, setCustomStart] = useState(range.startIso || defaultStart);
  const [customEnd, setCustomEnd] = useState(range.endIso || defaultEnd);
  const choose = (kind: AnalyticsRangeKind) => {
    if (kind === 'custom') onChange({ kind, startIso: customStart, endIso: customEnd });
    else onChange({ kind, startIso: '', endIso: '' });
  };
  return (
    <div className="an-range-bar" data-testid="analytics-range-bar">
      <div className="an-range-seg" role="group" aria-label="分析时间范围">
        {ANALYTICS_RANGE_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            className={`an-range-btn ${range.kind === opt.key ? 'is-active' : ''}`.trim()}
            onClick={() => choose(opt.key)}
            data-testid={`analytics-range-${opt.key}`}
            aria-pressed={range.kind === opt.key}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {range.kind === 'custom' ? (
        <div className="an-custom-range">
          <label>
            开始
            <input className="v4-input an-dt" value={customStart} onChange={(e) => setCustomStart(e.target.value)} placeholder="2026-12-29T08:00" data-testid="analytics-custom-start" />
          </label>
          <label>
            结束
            <input className="v4-input an-dt" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} placeholder="2026-12-29T09:00" data-testid="analytics-custom-end" />
          </label>
          <Btn size="sm" variant="primary" onClick={() => onChange({ kind: 'custom', startIso: customStart, endIso: customEnd })} data-testid="analytics-custom-apply">
            应用
          </Btn>
        </div>
      ) : null}
      <div className="an-range-meta">
        <span className="v4-muted">
          时间 {beijingParts(resolved.startIso).dateStr} {beijingParts(resolved.startIso).timeStr} –{' '}
          {beijingParts(resolved.endIso).dateStr} {beijingParts(resolved.endIso).timeStr}（{resolved.label}）
        </span>
        <Badge tone="blue" dot>时钟快照 {beijingParts(clockIso).dateStr} {beijingParts(clockIso).timeStr}</Badge>
        {extra}
      </div>
    </div>
  );
}

export function MissingCell({ reason }: { reason?: string }) {
  return (
    <span className="an-missing" title={reason || '无数据'}>
      —{reason ? <span className="an-missing-why">（{reason}）</span> : null}
    </span>
  );
}

export function CompareHint({ children }: { children?: ReactNode }) {
  return (
    <div className="an-compare" data-testid="analytics-compare-hint">
      <Badge tone="amber">口径提示</Badge>{' '}
      {children || '跨场景/跨机型/跨配方比较提示：不同测试环境、负载场景与统计时段存在差异，仅同口径可直接比较；首期不做等效算力换算。'}
    </div>
  );
}

export function ExportControls({
  filenameBase,
  role,
  filters,
  unit,
  timeText,
  coverage,
  headers,
  rows,
  testIdPrefix = 'export',
}: {
  filenameBase: string;
  role: Role;
  filters: string;
  unit: string;
  timeText: string;
  coverage: string;
  headers: string[];
  rows: Array<Array<string | number | null | undefined>>;
  testIdPrefix?: string;
}) {
  const [lastExport, setLastExport] = useState('');
  const allowed = can(role, 'view');
  const build = (format: 'csv' | 'txt'): string => {
    const metaLines = [
      `导出时间（模拟时钟）：${timeText}`,
      `筛选条件：${filters}`,
      `单位：${unit}`,
      `覆盖率：${coverage}`,
      `角色：${ROLE_LABEL[role]}`,
    ];
    const cell = (v: string | number | null | undefined) => (v == null || v === '' ? '—' : String(v));
    if (format === 'txt') {
      const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => cell(r[i]).length)));
      const pad = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - s.length));
      const head = headers.map((h, i) => pad(h, widths[i])).join(' | ');
      const body = rows.map((r) => headers.map((_, i) => pad(cell(r[i]), widths[i])).join(' | '));
      return [...metaLines, '', head, '-'.repeat(head.length), ...body].join('\n');
    }
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const meta = metaLines.map((l) => `# ${esc(l)}`).join('\n');
    const head = headers.map(esc).join(',');
    const body = rows.map((r) => headers.map((_, i) => esc(cell(r[i]))).join(','));
    return `${meta}\n${head}\n${body.join('\n')}\n`;
  };
  const download = (format: 'csv' | 'txt') => {
    try {
      const content = build(format);
      const name = `${filenameBase}-${beijingParts(timeText).dateStr || 'export'}.${format}`;
      const blob = new Blob([format === 'csv' ? '\ufeff' : '', content], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setLastExport(`已导出 ${name}（含筛选、单位、时间、覆盖率）`);
    } catch (e) {
      setLastExport(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return (
    <div className="an-export" data-testid={`${testIdPrefix}-controls`}>
      <div className="an-inline-actions">
        <Btn size="sm" disabled={!allowed} onClick={() => download('csv')} data-testid={`${testIdPrefix}-csv`}>
          导出 CSV
        </Btn>
        <Btn size="sm" variant="ghost" disabled={!allowed} onClick={() => download('txt')} data-testid={`${testIdPrefix}-txt`}>
          导出文本
        </Btn>
        {!allowed ? <span className="v4-muted">无导出权限</span> : <span className="v4-muted">按当前角色权限导出当前结果（含筛选/单位/时间/覆盖率）</span>}
      </div>
      {lastExport ? <div className="an-export-note" data-testid={`${testIdPrefix}-note`}>{lastExport}</div> : null}
    </div>
  );
}

export function goAnalytics(path: string, params?: Record<string, string | undefined | null>): void {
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

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const p = beijingParts(iso);
  return `${p.monthDay} ${p.timeStr}`;
}