import dayjs from 'dayjs';
import data from './workdayData.json';

const holidaySet = new Set<string>(data.holidays);
const makeupSet = new Set<string>(data.makeupWorkdays);

export function isHoliday(d: dayjs.Dayjs): boolean {
  return holidaySet.has(d.format('YYYY-MM-DD'));
}

export function isMakeupWorkday(d: dayjs.Dayjs): boolean {
  return makeupSet.has(d.format('YYYY-MM-DD'));
}

export function isWorkday(d: dayjs.Dayjs): boolean {
  const key = d.format('YYYY-MM-DD');
  if (makeupSet.has(key)) return true;
  if (holidaySet.has(key)) return false;
  const day = d.day();
  return day !== 0 && day !== 6;
}

export function dayBadge(d: dayjs.Dayjs): '休' | '班' | null {
  if (makeupSet.has(d.format('YYYY-MM-DD'))) return '班';
  if (holidaySet.has(d.format('YYYY-MM-DD'))) return '休';
  const day = d.day();
  return day === 0 || day === 6 ? '休' : null;
}

export interface DayRun {
  start: dayjs.Dayjs;
  end: dayjs.Dayjs;
}

/** 将时间区间按工作日切分为连续片段（跳过周末与法定假日，调休日视为工作日） */
export function splitWorkdayRuns(start: dayjs.Dayjs, end: dayjs.Dayjs): DayRun[] {
  const runs: DayRun[] = [];
  const last = end.startOf('day');
  let cursor = start.startOf('day');
  while (cursor.valueOf() <= last.valueOf()) {
    if (!isWorkday(cursor)) {
      cursor = cursor.add(1, 'day');
      continue;
    }
    const runStart = cursor;
    let runEnd = cursor;
    let next = cursor.add(1, 'day');
    while (next.valueOf() <= last.valueOf() && isWorkday(next)) {
      runEnd = next;
      next = next.add(1, 'day');
    }
    runs.push({ start: runStart, end: runEnd });
    cursor = next;
  }
  return runs;
}
