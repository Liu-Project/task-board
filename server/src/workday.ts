import data from './workdayData.json' with { type: 'json' };

const holidaySet = new Set<string>(data.holidays);
const makeupSet = new Set<string>(data.makeupWorkdays);

/** 以本地日历日换算的“天序号”（UTC 零点），用于常数级工作日计算 */
function dayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function dayNumberOf(d: Date): number {
  return dayNumber(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

function isWeekdayNumber(day: number): boolean {
  const weekday = (((day + 4) % 7) + 7) % 7; // 1970-01-01 为周四
  return weekday !== 0 && weekday !== 6;
}

const holidayDays: number[] = [];
const holidayDaySet = new Set<number>();
for (const key of holidaySet) {
  const [y, m, d] = key.split('-').map(Number);
  const n = dayNumber(y, m, d);
  holidayDays.push(n);
  holidayDaySet.add(n);
}
holidayDays.sort((a, b) => a - b);

const makeupDaySet = new Set<number>();
for (const key of makeupSet) {
  const [y, m, d] = key.split('-').map(Number);
  makeupDaySet.add(dayNumber(y, m, d));
}

const PARSE_CACHE_MAX = 4096;
const parseCache = new Map<string, number | null>();

export function formatDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseDate(value: string): Date | null {
  const key = value.trim();
  const cached = parseCache.get(key);
  if (cached !== undefined) {
    if (cached === null) return null;
    // 命中后刷新插入顺序，近似 LRU
    parseCache.delete(key);
    parseCache.set(key, cached);
    return new Date(cached);
  }
  let ms: number | null = null;
  const len = key.length;
  if (len >= 10 && key.charCodeAt(4) === 45 && key.charCodeAt(7) === 45) {
    const y =
      (key.charCodeAt(0) - 48) * 1000 +
      (key.charCodeAt(1) - 48) * 100 +
      (key.charCodeAt(2) - 48) * 10 +
      (key.charCodeAt(3) - 48);
    const m = (key.charCodeAt(5) - 48) * 10 + (key.charCodeAt(6) - 48);
    const d = (key.charCodeAt(8) - 48) * 10 + (key.charCodeAt(9) - 48);
    if (y >= 0 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const dt = new Date(y, m - 1, d);
      if (!Number.isNaN(dt.getTime())) ms = dt.getTime();
    }
  } else {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(key);
    if (m) {
      const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (!Number.isNaN(dt.getTime())) ms = dt.getTime();
    }
  }
  if (parseCache.size >= PARSE_CACHE_MAX) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  parseCache.set(key, ms);
  return ms === null ? null : new Date(ms);
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

export function isWorkday(d: Date): boolean {
  const n = dayNumberOf(d);
  if (makeupDaySet.has(n)) return true;
  if (holidayDaySet.has(n)) return false;
  return isWeekdayNumber(n);
}

/** 统计 [start, end) 区间内的工作日数量（end 为排他边界） */
export function countWorkdays(start: Date, end: Date): number {
  const s = dayNumberOf(start);
  const e = dayNumberOf(end);
  if (e <= s) return 0;
  const days = e - s;
  const fullWeeks = Math.floor(days / 7);
  let count = fullWeeks * 5;
  for (let i = fullWeeks * 7; i < days; i += 1) {
    if (isWeekdayNumber(s + i)) count += 1;
  }
  // 节假日落在工作日且未被调休覆盖时扣减
  for (const h of holidayDays) {
    if (h >= e) break;
    if (h >= s && isWeekdayNumber(h) && !makeupDaySet.has(h)) count -= 1;
  }
  // 调休日落在周末时补回
  for (const m of makeupDaySet) {
    if (m >= s && m < e && !isWeekdayNumber(m)) count += 1;
  }
  return count;
}

/** 从 start 起前进 n 个工作日（n 可为负），返回排他边界 */
export function addWorkdays(start: Date, n: number): Date {
  const cur = startOfDay(start);
  let left = Math.round(n);
  if (left === 0) return cur;
  const step = left > 0 ? 1 : -1;
  left = Math.abs(left);
  while (left > 0) {
    cur.setDate(cur.getDate() + step);
    if (isWorkday(cur)) left -= 1;
  }
  return cur;
}
