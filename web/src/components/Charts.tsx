import React from 'react';

function alignLabels(labels: string[], n: number): string[] {
  if (!labels.length) return Array(n).fill('');
  if (labels.length === n) return labels;
  if (labels.length > n) return labels.slice(0, n);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const idx = Math.round((i * (labels.length - 1)) / Math.max(1, n - 1));
    out.push(labels[Math.min(idx, labels.length - 1)]);
  }
  return out;
}

export function Sparkline({ data, color = '#2f6bff' }: { data: number[]; color?: string }) {
  const W = 116;
  const H = 36;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const rng = max - min || 1;
  const path = data
    .map((v, i) => {
      const x = i * (W / Math.max(1, data.length - 1));
      const y = H - 3 - ((v - min) / rng) * (H - 8);
      return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg className="spark" width={W} height={H}>
      <path d={path} fill="none" stroke={color} strokeWidth="1.8" opacity=".75" />
    </svg>
  );
}

export function LineChart({
  data,
  labels,
  color = '#2f6bff',
  height = 200,
}: {
  data: number[];
  labels: string[];
  color?: string;
  height?: number;
}) {
  const W = 640;
  const H = height;
  const pad = { l: 44, r: 12, t: 14, b: 26 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const aligned = alignLabels(labels, data.length);
  const max = Math.max(1, ...data) * 1.12;
  const pts = data.map((v, i) => [
    pad.l + (i * iw) / Math.max(1, data.length - 1),
    pad.t + ih - (v / max) * ih,
  ]);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const area = `${path} L${pts[pts.length - 1][0]} ${pad.t + ih} L${pts[0][0]} ${pad.t + ih} Z`;
  const gid = 'g' + color.replace('#', '');
  const step = Math.max(1, Math.ceil((data.length - 1) / 6));

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".22" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 1, 2, 3, 4].map((i) => {
        const y = pad.t + ih - i * (ih / 4);
        const v = Math.round((max * i) / 4);
        return (
          <g key={i}>
            <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} stroke="#eef0f5" />
            <text x={pad.l - 6} y={y + 4} textAnchor="end" fontSize="10.5" fill="#86909c">{v}</text>
          </g>
        );
      })}
      <path d={area} fill={`url(#${gid})`} />
      <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
      {pts.map((p, i) => (
        <circle key={i} cx={p[0]} cy={p[1]} r="2.5" fill="#fff" stroke={color} strokeWidth="2" />
      ))}
      {aligned.map((l, i) => {
        if (!l || (i % step !== 0 && i !== data.length - 1)) return null;
        return (
          <text key={i} x={pts[i][0]} y={H - 8} textAnchor="middle" fontSize="10.5" fill="#86909c">
            {l}
          </text>
        );
      })}
    </svg>
  );
}

export function MultiLineChart({
  series,
  labels,
  height = 205,
}: {
  series: Array<{ name: string; color: string; data: number[] }>;
  labels: string[];
  height?: number;
}) {
  const W = 640;
  const H = height;
  const pad = { l: 46, r: 12, t: 14, b: 26 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const len = series[0]?.data.length || 1;
  const aligned = alignLabels(labels, len);
  const all = series.flatMap((s) => s.data);
  const max = Math.max(1, ...all) * 1.12;
  const step = Math.max(1, Math.ceil((len - 1) / 6));

  return (
    <>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}>
        {[0, 1, 2, 3, 4].map((i) => {
          const y = pad.t + ih - i * (ih / 4);
          const v = Math.round((max * i) / 4);
          return (
            <g key={i}>
              <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} stroke="#eef0f5" />
              <text x={pad.l - 6} y={y + 4} textAnchor="end" fontSize="10.5" fill="#86909c">{v}</text>
            </g>
          );
        })}
        {series.map((s) => {
          const d = s.data
            .map((v, i) => {
              const x = pad.l + (i * iw) / Math.max(1, s.data.length - 1);
              const y = pad.t + ih - (v / max) * ih;
              return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
            })
            .join(' ');
          return <path key={s.name} d={d} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" />;
        })}
        {aligned.map((l, i) => {
          if (!l || (i % step !== 0 && i !== len - 1)) return null;
          const x = pad.l + (i * iw) / Math.max(1, len - 1);
          return (
            <text key={i} x={x} y={H - 8} textAnchor="middle" fontSize="10.5" fill="#86909c">
              {l}
            </text>
          );
        })}
      </svg>
      <div className="chart-legend">
        {series.map((s) => (
          <span key={s.name}>
            <i style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
    </>
  );
}

export function BarChart({
  data,
  labels,
  color = '#2f6bff',
  height = 200,
}: {
  data: number[];
  labels: string[];
  color?: string;
  height?: number;
}) {
  const W = 640;
  const H = height;
  const pad = { l: 44, r: 12, t: 14, b: 28 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const aligned = alignLabels(labels, data.length);
  const max = Math.max(1, ...data) * 1.15;
  const bw = Math.min(34, (iw / Math.max(1, data.length)) * 0.6);
  const step = Math.max(1, Math.ceil(data.length / 8));

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }}>
      {[0, 1, 2, 3, 4].map((i) => {
        const y = pad.t + ih - i * (ih / 4);
        const v = Math.round((max * i) / 4);
        return (
          <g key={i}>
            <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} stroke="#eef0f5" />
            <text x={pad.l - 6} y={y + 4} textAnchor="end" fontSize="10.5" fill="#86909c">{v}</text>
          </g>
        );
      })}
      {data.map((v, i) => {
        const x = pad.l + (i + 0.5) * (iw / data.length) - bw / 2;
        const h = (v / max) * ih;
        const y = pad.t + ih - h;
        const show = (i % step === 0 || i === data.length - 1) && aligned[i];
        return (
          <g key={i}>
            <rect x={x} y={y} width={bw} height={h} rx="3" fill={color} />
            {show && (
              <>
                <text x={x + bw / 2} y={y - 5} textAnchor="middle" fontSize="10" fill="#4e5969">{v}</text>
                <text x={x + bw / 2} y={H - 10} textAnchor="middle" fontSize="10.5" fill="#86909c">{aligned[i]}</text>
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function DonutChart({
  data,
  size = 144,
  center,
  sub = '合计',
}: {
  data: Array<{ v: number; c: string }>;
  size?: number;
  center: string | number;
  sub?: string;
}) {
  const r = size / 2 - 12;
  const cx = size / 2;
  const cy = size / 2;
  const total = Math.max(0.0001, data.reduce((a, b) => a + b.v, 0));
  let acc = 0;
  const arcs = data.map((d, idx) => {
    const a1 = (acc / total) * Math.PI * 2 - Math.PI / 2;
    const a2 = ((acc + d.v) / total) * Math.PI * 2 - Math.PI / 2;
    const large = a2 - a1 > Math.PI ? 1 : 0;
    const x1 = cx + r * Math.cos(a1);
    const y1 = cy + r * Math.sin(a1);
    const x2 = cx + r * Math.cos(a2);
    const y2 = cy + r * Math.sin(a2);
    acc += d.v;
    if (d.v <= 0) return null;
    if (d.v >= total * 0.999) {
      return <circle key={idx} cx={cx} cy={cy} r={r} fill={d.c} />;
    }
    return (
      <path
        key={idx}
        d={`M${cx} ${cy} L${x1} ${y1} A${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`}
        fill={d.c}
        stroke="#fff"
        strokeWidth="2"
      />
    );
  });
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {arcs}
      <circle cx={cx} cy={cy} r={r * 0.62} fill="#fff" />
      <text x={cx} y={cy - 2} textAnchor="middle" fontSize="16" fontWeight="600" fill="#1d2129">{center}</text>
      <text x={cx} y={cy + 13} textAnchor="middle" fontSize="10.5" fill="#86909c">{sub}</text>
    </svg>
  );
}
