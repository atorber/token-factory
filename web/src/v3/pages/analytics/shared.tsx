import React, { useMemo, useState } from 'react';
import type { V3State } from '../../mock/types';
import { overviewRange } from '../../mock/selectors';
import { addDays, dayEndMs, dayStartMs, formatShDateTime, parseMs, toShDay, toShIso } from '../../mock/time';
import { fmtTokens } from '../../format';
import './shared.css';

export type Period = 'today' | 'yesterday' | '7d' | '30d';

export const PERIOD_OPTIONS: Array<{ key: Period; label: string }> = [
  { key: 'today', label: '今日' },
  { key: 'yesterday', label: '昨日' },
  { key: '7d', label: '近7天' },
  { key: '30d', label: '近30天' },
];

export const PERIOD_LABEL: Record<Period, string> = {
  today: '今日',
  yesterday: '昨日',
  '7d': '近7天',
  '30d': '近30天',
};

export function parsePeriod(query: URLSearchParams, fallback: Period = 'yesterday'): Period {
  const p = query.get('period');
  if (p === 'today' || p === 'yesterday' || p === '7d' || p === '30d') return p;
  return fallback;
}

export function rangeOf(state: V3State, period: Period): { fromMs: number; toMs: number } {
  const r = overviewRange(state, period);
  return { fromMs: r.from, toMs: r.to };
}

export function periodCutoffText(state: V3State, period: Period): string {
  if (period === 'yesterday') {
    return `${addDays(toShDay(parseMs(state.clock)), -1)} 24:00`;
  }
  return formatShDateTime(state.clock);
}

export function periodRangeText(state: V3State, period: Period): string {
  const { fromMs, toMs } = rangeOf(state, period);
  const fromDay = toShDay(fromMs);
  const toDay = toShDay(Math.max(fromMs, toMs - 1));
  if (period === 'today') return `${fromDay} 00:00 – 当前 ${formatShDateTime(state.clock)}`;
  if (period === 'yesterday') return `${fromDay} 00:00 – 24:00（完整自然日）`;
  return `${fromDay} 00:00 – ${toDay}（含今日至 ${formatShDateTime(state.clock)}）`;
}

/** 把毫秒区间格式化成简短文本：01-01 08:00 → 01-02 00:00 */
export function fmtInterval(from: string | number, to: string | number): string {
  const a = typeof from === 'number' ? from : parseMs(from);
  const b = typeof to === 'number' ? to : parseMs(to);
  const pa = formatShDateTime(a);
  const pb = formatShDateTime(b);
  return `${pa.slice(5)} → ${pb.slice(5)}`;
}

export function fmtDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 秒';
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)} 分钟`;
  return `${(seconds / 3600).toFixed(2)} 小时`;
}

export function PeriodTabs({
  value, onChange, prefix = 'period',
}: { value: Period; onChange: (p: Period) => void; prefix?: string }) {
  return (
    <div className="v3x-period" role="tablist" aria-label="时间范围">
      {PERIOD_OPTIONS.map((o) => (
        <button
          key={o.key}
          role="tab"
          aria-selected={value === o.key}
          className={`v3x-period-btn ${value === o.key ? 'active' : ''}`}
          onClick={() => onChange(o.key)}
          data-testid={`${prefix}-${o.key}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SegToggle({
  options, value, onChange, testIdPrefix,
}: {
  options: Array<{ key: string; label: React.ReactNode }>;
  value: string;
  onChange: (key: string) => void;
  testIdPrefix?: string;
}) {
  return (
    <div className="v3x-seg" role="tablist">
      {options.map((o) => (
        <button
          key={o.key}
          role="tab"
          aria-selected={value === o.key}
          className={`v3x-seg-btn ${value === o.key ? 'active' : ''}`}
          onClick={() => onChange(o.key)}
          data-testid={testIdPrefix ? `${testIdPrefix}-${o.key}` : undefined}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: Array<{ label: React.ReactNode; color: string; rect?: boolean }> }) {
  return (
    <div className="v3x-legend">
      {items.map((it, i) => (
        <span className="v3x-legend-item" key={i}>
          <i className={`v3x-legend-swatch ${it.rect ? 'rect' : ''}`} style={{ background: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

function niceCeil(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  const m = v / base;
  const nice = m <= 1 ? 1 : m <= 1.2 ? 1.2 : m <= 1.5 ? 1.5 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 3 ? 3 : m <= 4 ? 4 : m <= 5 ? 5 : m <= 7.5 ? 7.5 : 10;
  return nice * base;
}

/**
 * 轻量 SVG 趋势图：支持折线（可选阶梯）、堆叠柱；悬停显示时间点与各序列值；
 * 无数据时绘制空态遮罩，不引入任何外部依赖。
 */
export function TrendChart({
  labels,
  series,
  stacked = false,
  step = false,
  height = 220,
  formatValue = fmtTokens,
  formatAxis,
  pointNotes,
  seriesNotes,
  extraRows,
  onPointClick,
  empty = false,
  emptyText = '所选期间暂无样本',
  testId,
  ariaLabel = '趋势图',
}: {
  labels: string[];
  series: ChartSeries[];
  stacked?: boolean;
  step?: boolean;
  height?: number;
  formatValue?: (n: number) => string;
  formatAxis?: (n: number) => string;
  pointNotes?: Array<string | undefined>;
  seriesNotes?: string[];
  extraRows?: (index: number) => Array<{ label: string; value: string }>;
  onPointClick?: (index: number) => void;
  empty?: boolean;
  emptyText?: string;
  testId?: string;
  ariaLabel?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 760;
  const H = height;
  const padL = 58;
  const padR = 14;
  const padT = 14;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = labels.length;
  const axisFmt = formatAxis || formatValue;

  const { maxVal } = useMemo(() => {
    let mx = 0;
    if (stacked) {
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (const se of series) s += Number(se.values[i] || 0);
        if (s > mx) mx = s;
      }
    } else {
      for (const se of series) for (let i = 0; i < n; i++) {
        const v = Number(se.values[i] || 0);
        if (v > mx) mx = v;
      }
    }
    return { maxVal: mx > 0 ? niceCeil(mx * 1.08) : 1 };
  }, [labels, series, stacked, n]);

  const xLine = (i: number) => (n <= 1 ? padL + plotW / 2 : padL + (i * plotW) / (n - 1));
  const xBand = (i: number) => padL + ((i + 0.5) * plotW) / Math.max(1, n);
  const yPos = (v: number) => padT + plotH * (1 - Math.max(0, Math.min(1, v / maxVal)));

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * maxVal);

  const xTickIdx = useMemo(() => {
    if (n <= 1) return n === 1 ? [0] : [];
    const want = 6;
    const stepI = Math.max(1, Math.ceil((n - 1) / (want - 1)));
    const out: number[] = [];
    for (let i = 0; i < n; i += stepI) out.push(i);
    if (out[out.length - 1] !== n - 1) {
      if (out.length >= want && n > 1) out[out.length - 1] = n - 1;
      else out.push(n - 1);
    }
    return out;
  }, [n]);

  if (n === 0) {
    return <div className="v3x-empty-line" data-testid={testId}>{emptyText}</div>;
  }

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const x = ((e.clientX - rect.left) / rect.width) * W;
    let idx: number;
    if (stacked) {
      idx = Math.floor(((x - padL) / plotW) * n);
    } else {
      idx = Math.round(((x - padL) / plotW) * (n - 1));
    }
    idx = Math.max(0, Math.min(n - 1, idx));
    setHover(idx);
  };

  const hoverX = hover === null ? 0 : stacked ? xBand(hover) : xLine(hover);
  const tipLeftPct = Math.max(12, Math.min(88, (hoverX / W) * 100));
  const showEmpty = empty;

  return (
    <div className="v3x-chart-wrap" data-testid={testId}>
      <svg
        className="v3x-chart-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={ariaLabel}
        onMouseMove={handleMove}
        onMouseLeave={() => setHover(null)}
        onClick={() => { if (hover !== null && onPointClick) onPointClick(hover); }}
        style={{ cursor: onPointClick ? 'pointer' : 'default' }}
      >
        {/* grid + y labels */}
        {ticks.map((t, i) => {
          const y = yPos(t);
          return (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="#eef0f5" strokeWidth="1" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="11" fill="#86909c">{axisFmt(t)}</text>
            </g>
          );
        })}
        {/* baseline */}
        <line x1={padL} x2={W - padR} y1={padT + plotH} y2={padT + plotH} stroke="#e5e7eb" strokeWidth="1" />
        {/* x labels */}
        {xTickIdx.map((i) => (
          <text
            key={`xl-${i}`}
            x={stacked ? xBand(i) : xLine(i)}
            y={H - 8}
            textAnchor="middle"
            fontSize="11"
            fill="#86909c"
          >
            {labels[i]}
          </text>
        ))}
        {/* hover column background */}
        {hover !== null && (
          <rect
            x={stacked ? xBand(hover) - plotW / n / 2 : Math.max(padL, xLine(hover) - 10)}
            y={padT}
            width={stacked ? plotW / n : 20}
            height={plotH}
            fill="rgba(47, 107, 255, 0.06)"
          />
        )}
        {/* series */}
        {stacked
          ? labels.map((_, i) => {
            const band = plotW / Math.max(1, n);
            const bw = Math.max(2, Math.min(26, band * 0.62));
            const cx = xBand(i);
            let base = padT + plotH;
            return (
              <g key={`bar-${i}`}>
                {series.map((se) => {
                  const v = Math.max(0, Number(se.values[i] || 0));
                  const h = (v / maxVal) * plotH;
                  const y = base - h;
                  base -= h;
                  if (h <= 0) return null;
                  return (
                    <rect
                      key={se.key}
                      x={cx - bw / 2}
                      y={y}
                      width={bw}
                      height={Math.max(0.5, h)}
                      fill={se.color}
                      opacity={hover === null || hover === i ? 1 : 0.55}
                      rx={n > 16 ? 1 : 2}
                    />
                  );
                })}
              </g>
            );
          })
          : series.map((se) => {
            const pts = se.values.map((v, i) => [xLine(i), yPos(Number(v) || 0)] as [number, number]);
            let d = '';
            if (step && pts.length > 0) {
              d = `M ${pts[0][0]} ${pts[0][1]}`;
              for (let i = 1; i < pts.length; i++) {
                d += ` L ${pts[i][0]} ${pts[i - 1][1]} L ${pts[i][0]} ${pts[i][1]}`;
              }
            } else {
              d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' ');
            }
            return (
              <g key={`line-${se.key}`}>
                <path d={d} fill="none" stroke={se.color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
                {n <= 31 && pts.map((p, i) => (
                  <circle
                    key={i}
                    cx={p[0]}
                    cy={p[1]}
                    r={hover === i ? 4.2 : 0}
                    fill="#fff"
                    stroke={se.color}
                    strokeWidth="2.2"
                  />
                ))}
                {hover !== null && pts[hover] && (
                  <circle cx={pts[hover][0]} cy={pts[hover][1]} r="4.5" fill={se.color} stroke="#fff" strokeWidth="2" />
                )}
              </g>
            );
          })}
        {hover !== null && (
          <line
            x1={stacked ? xBand(hover) : xLine(hover)}
            x2={stacked ? xBand(hover) : xLine(hover)}
            y1={padT}
            y2={padT + plotH}
            stroke="#2f6bff"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        )}
        {showEmpty && (
          <text x={padL + plotW / 2} y={padT + plotH / 2} textAnchor="middle" fontSize="13" fill="#86909c">{emptyText}</text>
        )}
      </svg>
      {hover !== null && !showEmpty && (
        <div className="v3x-chart-tip" style={{ left: `${tipLeftPct}%` }}>
          <div className="v3x-chart-tip-title">{labels[hover]}</div>
          {series.map((se, si) => (
            <div className="v3x-chart-tip-row" key={se.key}>
              <span className="v3x-chart-tip-key">
                <i className="v3x-legend-swatch rect" style={{ background: se.color }} />
                {se.label}
                {seriesNotes && seriesNotes[si] ? `（${seriesNotes[si]}）` : ''}
              </span>
              <span className="v3x-chart-tip-val">{formatValue(Number(se.values[hover] || 0))}</span>
            </div>
          ))}
          {pointNotes && pointNotes[hover] && <div className="v3x-chart-tip-extra">{pointNotes[hover]}</div>}
          {extraRows && extraRows(hover).map((r, i) => (
            <div className="v3x-chart-tip-row" key={i}>
              <span className="v3x-chart-tip-key">{r.label}</span>
              <span className="v3x-chart-tip-val">{r.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 期间日期列表（YYYY-MM-DD，左闭右开至 toMs-1）。 */
export function daysInRange(fromMs: number, toMs: number): string[] {
  const out: string[] = [];
  if (toMs <= fromMs) return out;
  let cur = toShDay(fromMs);
  const last = toShDay(toMs - 1);
  let guard = 0;
  while (cur <= last && guard < 400) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return out;
}

export function dayRange(day: string): { fromMs: number; toMs: number } {
  return { fromMs: dayStartMs(day), toMs: dayEndMs(day) };
}

export function rangeIsoQuery(fromMs: number, toMs: number): { from: string; to: string } {
  return { from: toShIso(fromMs), to: toShIso(toMs) };
}