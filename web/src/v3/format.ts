/** V3 展示格式化工具（人民币两位小数；缺失显示“—”，真实零值保留 0）。 */

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

export function fmtRmb(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return '¥' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtRmbInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const rounded = Math.round(n);
  if (Math.abs(n - rounded) < 0.005) return '¥' + rounded.toLocaleString('en-US');
  return fmtRmb(n);
}

/** Token 数量：≥1 亿显示“x 亿”，≥1 万显示“x 万”，否则整数。 */
export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e8) {
    const v = n / 1e8;
    const s = Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2);
    return `${s.replace(/\.?0+$/, '')} 亿`;
  }
  if (abs >= 1e4) {
    const v = n / 1e4;
    const s = Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2);
    return `${s.replace(/\.?0+$/, '')} 万`;
  }
  return Math.round(n).toLocaleString('en-US');
}

export function fmtTokensShort(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return fmtTokens(n);
}

export function fmtRate(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `${Math.round(n).toLocaleString('en-US')}`;
}

export function fmtPercent(ratio: number | null | undefined, digits = 2): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits).replace(/\.?0+$/, '')}%`;
}

export function fmtPercentRaw(pct: number | null | undefined, digits = 1): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—';
  return `${pct.toFixed(digits).replace(/\.?0+$/, '')}%`;
}

export function fmtUnitCost(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `¥${n.toFixed(2)}`;
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)} 分钟`;
  return `${(seconds / 3600).toFixed(2)} 小时`;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  return `${Math.round(ms)} ms`;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function sum(nums: number[]): number {
  return nums.reduce((a, b) => a + b, 0);
}