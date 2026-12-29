/** V3.0 时间工具：统一 Asia/Shanghai（固定 UTC+8，无夏令时）。 */
export const SH_OFFSET_MS = 8 * 3600 * 1000;
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 3600 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export function parseMs(iso: string): number {
  return Date.parse(iso);
}

/** 输出 `YYYY-MM-DDTHH:mm:ss+08:00` 形式的模拟时间字符串。 */
export function toShIso(ms: number): string {
  return new Date(ms + SH_OFFSET_MS).toISOString().slice(0, 19) + '+08:00';
}

export function toShDay(ms: number): string {
  return new Date(ms + SH_OFFSET_MS).toISOString().slice(0, 10);
}

export interface ShParts {
  y: number; m: number; d: number; h: number; min: number; s: number;
  date: string; time: string;
}

export function shParts(ms: number): ShParts {
  const dt = new Date(ms + SH_OFFSET_MS);
  const date = dt.toISOString().slice(0, 10);
  const time = dt.toISOString().slice(11, 19);
  return {
    y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(),
    h: dt.getUTCHours(), min: dt.getUTCMinutes(), s: dt.getUTCSeconds(), date, time,
  };
}

export function dayStartMs(day: string): number {
  return Date.parse(day + 'T00:00:00+08:00');
}

export function dayEndMs(day: string): number {
  return dayStartMs(day) + DAY_MS;
}

export function addDays(day: string, n: number): string {
  return toShDay(dayStartMs(day) + n * DAY_MS);
}

export function addMinutesIso(iso: string, mins: number): string {
  return toShIso(parseMs(iso) + mins * MINUTE_MS);
}

export function formatShDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : parseMs(isoOrMs);
  const p = shParts(ms);
  return `${p.date} ${p.time.slice(0, 5)}`;
}

export function formatShDate(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : parseMs(isoOrMs);
  return shParts(ms).date;
}

export function formatShTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : parseMs(isoOrMs);
  return shParts(ms).time.slice(0, 5);
}

/** 将 time string 'HH:mm' 转为当日分钟数；'24:00' => 1440。 */
export function dayMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

/**
 * 05 规定的昨日小时趋势拆分：00–08 20%、08–16 50%、16–24 30%，
 * 段内均分，每个时段最后一小时补齐舍入差（取整误差放入该段末小时）。
 */
export function splitHourly(total: number, ratio: [number, number, number] = [0.2, 0.5, 0.3]): number[] {
  const out = new Array<number>(24).fill(0);
  const shares = [ratio[0], ratio[1], ratio[2]];
  const segStarts = [0, 8, 16];
  const segTotals: number[] = [];
  let acc = 0;
  for (let s = 0; s < 2; s++) {
    const v = Math.round(total * shares[s]);
    segTotals.push(v);
    acc += v;
  }
  segTotals.push(total - acc);
  for (let s = 0; s < 3; s++) {
    const per = Math.floor(segTotals[s] / 8);
    for (let i = 0; i < 8; i++) out[segStarts[s] + i] = per;
    out[segStarts[s] + 7] = segTotals[s] - per * 7;
  }
  return out;
}