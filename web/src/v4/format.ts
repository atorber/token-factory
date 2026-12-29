/** V4 展示格式化辅助（数值/比例/金额/时间；不改变业务口径）。 */
import type { Vec } from './mock/types';
import { fmtClock, fmtMonthDayTime, fmtTime } from './mock/time';

export { fmtClock, fmtMonthDayTime, fmtTime };

export function formatInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

export function formatDecimal(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatMoney(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `¥${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatMoneyShort(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `¥${Math.round(n).toLocaleString('en-US')}`;
}

/** 单位成本：元/百万 Token；零处理量为空显示“—”。 */
export function formatUnitCost(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `¥${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPercent(ratio: number | null | undefined, digits = 1): string {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatPercentValue(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)}%`;
}

export function formatVec(v: Vec | null | undefined, withUnit = true): string {
  if (!v) return '—';
  const text = `${formatInt(v.in)} / ${formatInt(v.out)}`;
  return withUnit ? `${text} Token/s` : text;
}

/** 大数缩写：1.20 亿 / 12.3 万。 */
export function formatTokens(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿`;
  if (Math.abs(n) >= 10_000) return `${(n / 10_000).toFixed(1)} 万`;
  return formatInt(n);
}

export function formatMs(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${Math.round(n)} ms`;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec} 秒`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
  return `${(sec / 3600).toFixed(1)} 小时`;
}

export function shortId(s: string, head = 8): string {
  return s.length > head ? `${s.slice(0, head)}…` : s;
}

export function statusTone(status: string): 'green' | 'amber' | 'red' | 'blue' | 'gray' | 'neutral' {
  if (['正常', '健康', '成功', '已启用', '运行中', '生产中', '已接管', '通过', '已发布', '生效', '已确认', '已恢复', '已校验', '已关闭', '空闲'].includes(status)) return 'green';
  if (['警告', '提示', '待确认', '待接管', '草稿', '待评测', '待评估', '待满足', '可确认', '预热中', '部署中', '降级', '未来生效', '已暂停', '待部署', '待核对', '接管中', '分配中'].includes(status)) return 'amber';
  if (['故障', '失败', '异常', '停用', '已停产', '已释放', '已取消', '停用', '拒绝', '超时', '中断', '不通过', '紧急', '严重'].includes(status)) return 'red';
  if (['已占用', '处理中', '已预留', '运行', '生效', '待复核', '待生效', '已恢复'].includes(status)) return 'blue';
  if (['已到期', '已归档', '历史', '未分配', '未知', '停用'].includes(status)) return 'gray';
  return 'neutral';
}

export function strategyLabel(s: string): string {
  if (s === 'round_robin') return '轮询';
  if (s === 'weighted') return '加权轮询';
  if (s === 'pinned') return '指定生产线';
  return s;
}

export function demandModeLabel(m: string): string {
  return m === 'guaranteed' ? '保障' : '共享';
}

export function categoryLabel(c: string): string {
  const map: Record<string, string> = {
    maintenance: '维护',
    fault: '故障',
    qa: '评测',
    production: '生产',
    idle: '闲置',
    unverified: '待核对',
  };
  return map[c] || c;
}