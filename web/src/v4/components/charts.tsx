/**
 * V4 轻量响应式 SVG 图表组件（零第三方依赖）。
 * - TrendChart：面积/折线趋势图，叠加虚线参考线，诚实留空缺测时段，悬停展示采样区间与缺测说明
 * - BarTrendChart：分桶柱状图（累计处理量），缺测桶以浅虚框标记
 * - DonutChart：环形分布图与右侧明细列表
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

function useContainerWidth(defaultWidth = 640): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) setWidth(next);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return [ref, width];
}

export interface TrendPoint {
  label: string;
  interval: string;
  value: number | null;
  refValue?: number | null;
  missingReason?: string;
  extra?: ReactNode;
}

export interface TrendChartProps {
  points: TrendPoint[];
  height?: number;
  unit?: string;
  primaryLabel?: string;
  refLabel?: string;
  strokeColor?: string;
  refColor?: string;
  yMaxOverride?: number;
  formatValue?: (v: number) => string;
  formatTick?: (v: number) => string;
  testId?: string;
}

function niceMax(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 100;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const scaled = raw / pow;
  if (scaled <= 1.2) return 1.2 * pow;
  if (scaled <= 2) return 2 * pow;
  if (scaled <= 2.5) return 2.5 * pow;
  if (scaled <= 5) return 5 * pow;
  if (scaled <= 8) return 8 * pow;
  return 10 * pow;
}

export function TrendChart({
  points,
  height = 205,
  unit = '',
  primaryLabel = '实际值',
  refLabel = '参考值',
  strokeColor = '#276df2',
  refColor = '#8da2bd',
  yMaxOverride,
  formatValue = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 1 }),
  formatTick = (v) => (v >= 10000 ? `${+(v / 10000).toFixed(1)}w` : String(Math.round(v * 10) / 10)),
  testId,
}: TrendChartProps) {
  const [boxRef, width] = useContainerWidth(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useRef(`v4-grad-${Math.random().toString(36).slice(2, 8)}`).current;

  const padLeft = 46;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 28;
  const innerW = Math.max(80, width - padLeft - padRight);
  const innerH = Math.max(60, height - padTop - padBottom);
  const baseline = padTop + innerH;

  let dataMax = 0;
  points.forEach((p) => {
    if (p.value != null && p.value > dataMax) dataMax = p.value;
    if (p.refValue != null && p.refValue > dataMax) dataMax = p.refValue;
  });
  const yMax = yMaxOverride ?? niceMax(dataMax * 1.12 || 100);
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMax * f);

  const count = points.length;
  const xAt = (i: number) => (count <= 1 ? padLeft + innerW / 2 : padLeft + (i * innerW) / (count - 1));
  const yAt = (v: number) => baseline - Math.max(0, Math.min(1.08, v / yMax)) * innerH;

  // 将连续非空值拆分成段（诚实断开缺测时段，不跨缺测连线）
  const segments: Array<Array<{ i: number; x: number; y: number; v: number }>> = [];
  let current: Array<{ i: number; x: number; y: number; v: number }> = [];
  points.forEach((p, i) => {
    if (p.value == null || !Number.isFinite(p.value)) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
    } else {
      current.push({ i, x: xAt(i), y: yAt(p.value), v: p.value });
    }
  });
  if (current.length > 0) segments.push(current);

  const refPoints = points
    .map((p, i) => (p.refValue != null && Number.isFinite(p.refValue) ? { x: xAt(i), y: yAt(p.refValue) } : null))
    .filter((x): x is { x: number; y: number } => Boolean(x));

  // X 轴等距刻度稀疏化（避免出现 1h/2h 混排）
  const tickIndices = new Set<number>();
  if (count > 0) {
    const maxTicks = Math.max(2, Math.floor(innerW / 86));
    if (count <= maxTicks) {
      for (let i = 0; i < count; i += 1) tickIndices.add(i);
    } else {
      const step = Math.ceil((count - 1) / (maxTicks - 1));
      for (let i = 0; i < count; i += step) tickIndices.add(i);
      tickIndices.add(count - 1);
    }
  }

  const slotW = count > 1 ? innerW / (count - 1) : innerW;
  const activePoint = hoverIdx != null && hoverIdx >= 0 && hoverIdx < count ? points[hoverIdx] : null;
  const lastValid = segments.length > 0 ? segments[segments.length - 1][segments[segments.length - 1].length - 1] : null;

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    if (count === 1) {
      setHoverIdx(0);
      return;
    }
    const idx = Math.max(0, Math.min(count - 1, Math.round(((relX - padLeft) / innerW) * (count - 1))));
    setHoverIdx(idx);
  };

  return (
    <div
      ref={boxRef}
      className="v4-chartbox"
      style={{ height }}
      onMouseMove={handleMove}
      onMouseLeave={() => setHoverIdx(null)}
      data-testid={testId}
    >
      <svg width={width} height={height} role="img" aria-label={primaryLabel}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.2" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.015" />
          </linearGradient>
        </defs>

        {/* 缺测时段底纹 */}
        {points.map((p, i) => {
          if (p.value != null && Number.isFinite(p.value)) return null;
          const half = Math.max(4, slotW * 0.42);
          const x1 = Math.max(padLeft, xAt(i) - half);
          const x2 = Math.min(padLeft + innerW, xAt(i) + half);
          return (
            <rect
              key={`miss-${i}`}
              x={x1}
              y={padTop}
              width={Math.max(2, x2 - x1)}
              height={innerH}
              fill="#f5f7fa"
              opacity={0.78}
            />
          );
        })}

        {/* 水平网格与 Y 轴刻度 */}
        {yTicks.map((t, idx) => {
          const y = yAt(t);
          const isTop = idx === yTicks.length - 1;
          return (
            <g key={`yt-${idx}`}>
              <path
                d={`M${padLeft} ${y}H${padLeft + innerW}`}
                stroke={isTop && yMaxOverride ? '#91a8c8' : '#e7edf5'}
                strokeDasharray={isTop && yMaxOverride ? '6 5' : idx === 0 ? 'none' : '3 3'}
              />
              <text x={padLeft - 8} y={y + 4} fill="#8290a5" fontSize="11" textAnchor="end">
                {formatTick(t)}
              </text>
            </g>
          );
        })}

        {/* X 轴标签 */}
        {Array.from(tickIndices).map((i) => {
          const anchor = i === 0 && count > 1 ? 'start' : i === count - 1 && count > 1 ? 'end' : 'middle';
          return (
            <text key={`xt-${i}`} x={xAt(i)} y={height - 8} fill="#8290a5" fontSize="11" textAnchor={anchor}>
              {points[i].label}
            </text>
          );
        })}

        {/* 参考线（有效产能 / 满载线，阶梯折线反映左闭右开时间窗变化） */}
        {refPoints.length >= 2 ? (
          <path
            d={refPoints.reduce((acc, pt, idx) => (idx === 0 ? `M${pt.x} ${pt.y}` : `${acc} H${pt.x} V${pt.y}`), '')}
            fill="none"
            stroke={refColor}
            strokeWidth="1.6"
            strokeDasharray="6 5"
          />
        ) : refPoints.length === 1 ? (
          <path
            d={`M${padLeft} ${refPoints[0].y}H${padLeft + innerW}`}
            stroke={refColor}
            strokeWidth="1.6"
            strokeDasharray="6 5"
          />
        ) : null}

        {/* 实际值折线与面积 */}
        {segments.map((seg, si) => {
          if (seg.length === 1) {
            return (
              <g key={`seg-${si}`}>
                <line x1={seg[0].x} y1={seg[0].y} x2={seg[0].x} y2={baseline} stroke={strokeColor} strokeOpacity="0.22" strokeWidth="10" strokeLinecap="round" />
                <circle cx={seg[0].x} cy={seg[0].y} r="5" fill={strokeColor} stroke="#fff" strokeWidth="2" />
              </g>
            );
          }
          const lineStr = seg.map((pt) => `${pt.x},${pt.y}`).join(' ');
          const areaStr = `${seg[0].x},${baseline} ${lineStr} ${seg[seg.length - 1].x},${baseline}`;
          return (
            <g key={`seg-${si}`}>
              <polygon points={areaStr} fill={`url(#${gradId})`} />
              <polyline points={lineStr} fill="none" stroke={strokeColor} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
              {seg.length <= 12
                ? seg.map((pt) => (
                    <circle key={`pt-${pt.i}`} cx={pt.x} cy={pt.y} r="3" fill="#fff" stroke={strokeColor} strokeWidth="1.8" />
                  ))
                : null}
            </g>
          );
        })}

        {/* 最新有效点高亮 */}
        {lastValid && hoverIdx == null ? (
          <circle cx={lastValid.x} cy={lastValid.y} r="4.5" fill={strokeColor} stroke="#fff" strokeWidth="2" />
        ) : null}

        {/* 悬停准星 */}
        {activePoint && hoverIdx != null ? (
          <g>
            <line x1={xAt(hoverIdx)} y1={padTop} x2={xAt(hoverIdx)} y2={baseline} stroke="#9fb3cc" strokeDasharray="3 3" />
            {activePoint.value != null ? (
              <circle cx={xAt(hoverIdx)} cy={yAt(activePoint.value)} r="5" fill={strokeColor} stroke="#fff" strokeWidth="2" />
            ) : null}
          </g>
        ) : null}
      </svg>

      {activePoint && hoverIdx != null ? (
        <div
          className="v4-chart-tip"
          style={{
            left: Math.max(8, Math.min(width - 210, xAt(hoverIdx) + (xAt(hoverIdx) > width * 0.62 ? -206 : 12))),
          }}
        >
          <div className="v4-chart-tip-title">{activePoint.interval}</div>
          {activePoint.value != null ? (
            <div className="v4-chart-tip-row">
              <span>
                <i className="v4-tip-swatch" style={{ background: strokeColor }} />
                {primaryLabel}
              </span>
              <strong>
                {formatValue(activePoint.value)} {unit}
              </strong>
            </div>
          ) : (
            <div className="v4-chart-tip-miss">{activePoint.missingReason || '缺测：无采样数据'}</div>
          )}
          {activePoint.refValue != null ? (
            <div className="v4-chart-tip-row">
              <span>
                <i className="v4-tip-swatch is-dash" style={{ borderColor: refColor }} />
                {refLabel}
              </span>
              <strong>
                {formatValue(activePoint.refValue)} {unit}
              </strong>
            </div>
          ) : null}
          {activePoint.extra ? <div className="v4-chart-tip-extra">{activePoint.extra}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

export interface BarTrendPoint {
  label: string;
  interval: string;
  value: number | null;
  secondaryValue?: number | null;
  missingReason?: string;
}

export interface BarTrendChartProps {
  points: BarTrendPoint[];
  height?: number;
  barColor?: string;
  secondaryColor?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  unit?: string;
  formatValue?: (v: number) => string;
  formatTick?: (v: number) => string;
  testId?: string;
}

export function BarTrendChart({
  points,
  height = 178,
  barColor = '#3b82f6',
  secondaryColor = '#93c5fd',
  primaryLabel = '处理量',
  secondaryLabel,
  unit = '',
  formatValue = (v) => v.toLocaleString('en-US'),
  formatTick = (v) => (v >= 100_000_000 ? `${+(v / 100_000_000).toFixed(1)}亿` : v >= 10_000 ? `${+(v / 10_000).toFixed(0)}万` : String(Math.round(v))),
  testId,
}: BarTrendChartProps) {
  const [boxRef, width] = useContainerWidth(480);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const padLeft = 46;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 26;
  const innerW = Math.max(80, width - padLeft - padRight);
  const innerH = Math.max(60, height - padTop - padBottom);
  const baseline = padTop + innerH;

  let dataMax = 0;
  points.forEach((p) => {
    if (p.value != null && p.value > dataMax) dataMax = p.value;
  });
  const hasAnyValue = points.some((p) => p.value != null && Number.isFinite(p.value));
  const yMax = niceMax(dataMax * 1.15 || 100);
  const yTicks = hasAnyValue ? [0, 0.5, 1].map((f) => yMax * f) : [];

  const count = Math.max(1, points.length);
  const slotW = innerW / count;
  const barW = Math.max(4, Math.min(28, slotW * 0.58));
  const xCenter = (i: number) => padLeft + slotW * i + slotW / 2;
  const yAt = (v: number) => baseline - Math.max(0, Math.min(1, v / yMax)) * innerH;

  const tickIndices = new Set<number>();
  if (points.length > 0) {
    const maxTicks = Math.max(2, Math.floor(innerW / 72));
    if (points.length <= maxTicks) {
      points.forEach((_, i) => tickIndices.add(i));
    } else {
      const step = Math.ceil((points.length - 1) / (maxTicks - 1));
      for (let i = 0; i < points.length; i += step) tickIndices.add(i);
      tickIndices.add(points.length - 1);
    }
  }

  const activePoint = hoverIdx != null && hoverIdx >= 0 && hoverIdx < points.length ? points[hoverIdx] : null;

  return (
    <div
      ref={boxRef}
      className="v4-chartbox"
      style={{ height }}
      onMouseMove={(e) => {
        if (points.length === 0) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const relX = e.clientX - rect.left - padLeft;
        const idx = Math.max(0, Math.min(points.length - 1, Math.floor(relX / slotW)));
        setHoverIdx(idx);
      }}
      onMouseLeave={() => setHoverIdx(null)}
      data-testid={testId}
    >
      <svg width={width} height={height} role="img" aria-label={primaryLabel}>
        {yTicks.map((t, idx) => {
          const y = yAt(t);
          return (
            <g key={`by-${idx}`}>
              <path d={`M${padLeft} ${y}H${padLeft + innerW}`} stroke="#e7edf5" strokeDasharray={idx === 0 ? 'none' : '3 3'} />
              <text x={padLeft - 8} y={y + 4} fill="#8290a5" fontSize="11" textAnchor="end">
                {formatTick(t)}
              </text>
            </g>
          );
        })}

        {points.map((p, i) => {
          const cx = xCenter(i);
          const isHover = hoverIdx === i;
          if (p.value == null) {
            return (
              <rect
                key={`b-${i}`}
                x={cx - barW / 2}
                y={baseline - 6}
                width={barW}
                height={6}
                rx={2}
                fill={isHover ? '#e2e8f0' : '#f1f5f9'}
                stroke="#cbd5e1"
                strokeDasharray="2 2"
                strokeWidth="0.8"
              />
            );
          }
          const h = Math.max(2, baseline - yAt(p.value));
          const sh = p.secondaryValue != null && p.value > 0 ? Math.max(0, Math.min(h, (p.secondaryValue / p.value) * h)) : 0;
          return (
            <g key={`b-${i}`}>
              {isHover ? <rect x={cx - slotW / 2 + 1} y={padTop} width={slotW - 2} height={innerH} fill="#f4f8ff" rx={4} /> : null}
              <rect x={cx - barW / 2} y={baseline - h} width={barW} height={h} rx={3} fill={barColor} opacity={isHover ? 1 : 0.88} />
              {sh > 0 ? (
                <rect x={cx - barW / 2} y={baseline - sh} width={barW} height={sh} rx={2} fill={secondaryColor} opacity={0.95} />
              ) : null}
            </g>
          );
        })}

        {Array.from(tickIndices).map((i) => (
          <text key={`bx-${i}`} x={xCenter(i)} y={height - 7} fill="#8290a5" fontSize="11" textAnchor="middle">
            {points[i].label}
          </text>
        ))}
      </svg>

      {activePoint && hoverIdx != null ? (
        <div
          className="v4-chart-tip"
          style={{
            left: Math.max(8, Math.min(width - 205, xCenter(hoverIdx) + (xCenter(hoverIdx) > width * 0.62 ? -202 : 12))),
          }}
        >
          <div className="v4-chart-tip-title">{activePoint.interval}</div>
          {activePoint.value != null ? (
            <>
              <div className="v4-chart-tip-row">
                <span>
                  <i className="v4-tip-swatch" style={{ background: barColor }} />
                  {primaryLabel}
                </span>
                <strong>
                  {formatValue(activePoint.value)} {unit}
                </strong>
              </div>
              {secondaryLabel && activePoint.secondaryValue != null ? (
                <div className="v4-chart-tip-row">
                  <span>
                    <i className="v4-tip-swatch" style={{ background: secondaryColor }} />
                    {secondaryLabel}
                  </span>
                  <strong>
                    {formatValue(activePoint.secondaryValue)} {unit}
                  </strong>
                </div>
              ) : null}
            </>
          ) : (
            <div className="v4-chart-tip-miss">{activePoint.missingReason || '缺测：无采样桶'}</div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export interface DonutSegment {
  key: string;
  label: string;
  value: number;
  color: string;
  unit?: string;
}

export interface DonutChartProps {
  segments: DonutSegment[];
  centerValue: ReactNode;
  centerLabel: ReactNode;
  size?: number;
  onSegmentClick?: (key: string) => void;
  testId?: string;
}

export function DonutChart({ segments, centerValue, centerLabel, size = 126, onSegmentClick, testId }: DonutChartProps) {
  const total = segments.reduce((s, seg) => s + seg.value, 0);
  let offset = 0;

  return (
    <div className="v4-dist" data-testid={testId}>
      <div className="v4-donut" style={{ width: size }}>
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="51" fill="none" stroke="#eef2f7" strokeWidth="12" />
          {total > 0
            ? segments.map((seg) => {
                if (seg.value <= 0) return null;
                const pct = (seg.value / total) * 100;
                const dash = Math.max(0.4, pct - (segments.filter((s) => s.value > 0).length > 1 ? 0.55 : 0));
                const curOffset = -offset;
                offset += pct;
                return (
                  <circle
                    key={seg.key}
                    cx="60"
                    cy="60"
                    r="51"
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="12"
                    pathLength="100"
                    strokeDasharray={`${dash} 100`}
                    strokeDashoffset={curOffset}
                  />
                );
              })
            : null}
        </svg>
        <div className="v4-donut-center">
          <b>{centerValue}</b>
          <small>{centerLabel}</small>
        </div>
      </div>

      <div className="v4-donut-keys">
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.value / total) * 1000) / 10 : 0;
          const clickable = Boolean(onSegmentClick && seg.value > 0);
          return (
            <button
              key={seg.key}
              type="button"
              className={`v4-donut-key ${clickable ? 'is-clickable' : ''}`.trim()}
              disabled={!clickable}
              onClick={clickable ? () => onSegmentClick?.(seg.key) : undefined}
            >
              <i className="v4-dot" style={{ background: seg.color }} />
              <span>{seg.label}</span>
              <b>
                {seg.value} {seg.unit || '卡'}
              </b>
              <small>{total > 0 ? `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%` : '—'}</small>
            </button>
          );
        })}
      </div>
    </div>
  );
}
