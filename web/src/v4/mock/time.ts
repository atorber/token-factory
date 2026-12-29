/**
 * V4 时间工具：统一按北京时间（UTC+8）处理模拟时钟、时间窗与时间桶。
 * 所有模拟时钟字符串均为带 +08:00 的 ISO 格式。
 */

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export type TimeInput = string | number | Date;

export function parseTime(input: TimeInput): number {
  if (typeof input === 'number') return input;
  if (input instanceof Date) return input.getTime();
  const raw = String(input).trim();
  // 支持 "YYYY-MM-DD HH:mm" 或纯 "HH:mm"（落到当前模拟日由调用方处理）
  const t = Date.parse(raw);
  if (!Number.isNaN(t)) return t;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (m) {
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +(m[6] || 0));
  }
  throw new Error(`无法解析时间：${raw}`);
}

function pad(n: number, len = 2): string {
  return String(n).padStart(len, '0');
}

/** 毫秒时间戳 → 北京时间 ISO 字符串（YYYY-MM-DDTHH:mm:ss+08:00）。 */
export function toBeijingIso(ms: number): string {
  const d = new Date(ms + BEIJING_OFFSET_MS);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}

export interface BeijingParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string;
  timeStr: string;
  weekday: number;
  monthDay: string;
}

export function beijingParts(input: TimeInput): BeijingParts {
  const ms = parseTime(input);
  const d = new Date(ms + BEIJING_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
    timeStr: `${pad(hour)}:${pad(minute)}`,
    weekday: d.getUTCDay(),
    monthDay: `${pad(month)}-${pad(day)}`,
  };
}

/** 指定北京时间日期的 00:00:00+08:00。 */
export function dateStrToDayStartMs(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new Error(`日期格式错误：${dateStr}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], 0, 0, 0) - BEIJING_OFFSET_MS;
}

export function dayStartMs(input: TimeInput): number {
  const p = beijingParts(input);
  return dateStrToDayStartMs(p.dateStr);
}

export function dayEndMs(input: TimeInput): number {
  return dayStartMs(input) + DAY_MS;
}

export function dayStartIso(input: TimeInput): string {
  return toBeijingIso(dayStartMs(input));
}

export function dayEndIso(input: TimeInput): string {
  return toBeijingIso(dayEndMs(input));
}

export function hourStartMs(input: TimeInput): number {
  return Math.floor(parseTime(input) / HOUR_MS) * HOUR_MS;
}

export function hourStartIso(input: TimeInput): string {
  return toBeijingIso(hourStartMs(input));
}

export function addMs(input: TimeInput, deltaMs: number): string {
  return toBeijingIso(parseTime(input) + deltaMs);
}

export function addHours(input: TimeInput, deltaHours: number): string {
  return addMs(input, deltaHours * HOUR_MS);
}

export function addMinutes(input: TimeInput, deltaMinutes: number): string {
  return addMs(input, deltaMinutes * MINUTE_MS);
}

export function diffMs(a: TimeInput, b: TimeInput): number {
  return parseTime(b) - parseTime(a);
}

export function diffHours(a: TimeInput, b: TimeInput): number {
  return diffMs(a, b) / HOUR_MS;
}

/** 令日期 dateStr 的 HH:mm 落到北京时间 ISO（支持 endTime "24:00"）。 */
export function atBeijingTime(dateStr: string, hhmm: string): string {
  if (hhmm === '24:00') {
    return toBeijingIso(dateStrToDayStartMs(dateStr) + DAY_MS);
  }
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`时间格式错误：${hhmm}`);
  return toBeijingIso(dateStrToDayStartMs(dateStr) + (+m[1]) * HOUR_MS + (+m[2]) * MINUTE_MS);
}

export function fmtClock(iso: string): string {
  const p = beijingParts(iso);
  return `${p.dateStr} ${p.timeStr}`;
}

export function fmtMonthDayTime(iso: string): string {
  const p = beijingParts(iso);
  return `${p.monthDay} ${p.timeStr}`;
}

export function fmtTime(iso: string): string {
  return beijingParts(iso).timeStr;
}

/** 列出 [start, end) 覆盖的北京时间日期字符串。 */
export function datesBetween(startIso: string, endIso: string): string[] {
  const out: string[] = [];
  let cur = dayStartMs(parseTime(startIso));
  const end = parseTime(endIso);
  let guard = 0;
  while (cur < end && guard < 400) {
    out.push(beijingParts(cur).dateStr);
    cur += DAY_MS;
    guard += 1;
  }
  return out;
}

/** 时间窗按小时切桶（左闭右开）。 */
export function hourlyBuckets(startIso: string, endIso: string): Array<{ startIso: string; endIso: string }> {
  const out: Array<{ startIso: string; endIso: string }> = [];
  let cur = parseTime(startIso);
  const end = parseTime(endIso);
  let guard = 0;
  while (cur < end && guard < 24 * 400) {
    const next = Math.min(cur + HOUR_MS, end);
    out.push({ startIso: toBeijingIso(cur), endIso: toBeijingIso(next) });
    cur = next;
    guard += 1;
  }
  return out;
}