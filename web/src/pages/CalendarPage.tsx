import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Badge, Button, Segmented, Skeleton, Space } from 'antd';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { TaskListItem } from '../types';
import { TaskDetailDrawer } from '../components/LazyTaskDetailDrawer';
import { displayMyStatus, isTaskDone, STATUS_HEX, statusHex } from '../taskStatus';
import { dayBadge, isWorkday } from '../workdays';

const WEEK_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const DAY_CHIP_LIMIT = 6;

function dayKey(day: dayjs.Dayjs): string {
  return day.format('YYYY-MM-DD');
}

function startOfWeek(d: dayjs.Dayjs): dayjs.Dayjs {
  const day = d.day();
  const diff = day === 0 ? -6 : 1 - day;
  return d.add(diff, 'day').startOf('day');
}

function taskSpan(task: TaskListItem): { start: dayjs.Dayjs; end: dayjs.Dayjs } | null {
  const startStr =
    task.dependsOnTask?.dueDate ?? task.startDate ?? task.dueDate ?? task.createdAt;
  const endStr =
    task.dueDate ?? task.startDate ?? task.dependsOnTask?.dueDate ?? task.createdAt;
  if (!startStr || !endStr) return null;
  let start = dayjs(startStr).startOf('day');
  let end = dayjs(endStr).startOf('day');
  if (start.isAfter(end)) [start, end] = [end, start];
  return { start, end };
}

/** 任务整体是否与至少一个工作日有交集（用于休息日是否展示） */
function taskHasWorkday(task: TaskListItem): boolean {
  const span = taskSpan(task);
  if (!span) return false;
  const spanDays = span.end.diff(span.start, 'day');
  if (spanDays > 366) return true;
  for (let d = span.start; !d.isAfter(span.end); d = d.add(1, 'day')) {
    if (isWorkday(d)) return true;
  }
  return false;
}

function tint(hex: string, alpha: number): string {
  const v = hex.replace('#', '');
  const r = parseInt(v.slice(0, 2), 16);
  const g = parseInt(v.slice(2, 4), 16);
  const b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function CalendarPage() {
  const [mode, setMode] = useState<'week' | 'month'>('month');
  const [anchor, setAnchor] = useState(() => dayjs());
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<number | null>(null);

  useEffect(() => {
    setExpandedDay(null);
  }, [mode, anchor]);

  const weekStart = useMemo(() => startOfWeek(anchor), [anchor]);
  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => weekStart.add(i, 'day')),
    [weekStart]
  );

  const monthGridStart = useMemo(
    () => startOfWeek(anchor.startOf('month')),
    [anchor]
  );
  const monthCells = useMemo(
    () => Array.from({ length: 42 }, (_, i) => monthGridStart.add(i, 'day')),
    [monthGridStart]
  );

  const rangeStart = mode === 'week' ? weekStart : monthGridStart;
  const rangeDays = mode === 'week' ? 7 : 42;
  const rangeFrom = rangeStart.format('YYYY-MM-DD HH:mm:ss');
  const rangeTo = rangeStart.add(rangeDays - 1, 'day').endOf('day').format('YYYY-MM-DD HH:mm:ss');

  const { data, isLoading } = useQuery({
    queryKey: ['tasks', 'calendar', rangeFrom, rangeTo],
    queryFn: () =>
      api.listTasks({ page: 1, pageSize: 100, from: rangeFrom, to: rangeTo })
  });

  const items = useMemo(() => data?.items ?? [], [data]);

  const taskSpans = useMemo(() => {
    const map = new Map<number, { start: string; end: string; hasWorkday: boolean }>();
    for (const t of items) {
      const span = taskSpan(t);
      if (!span) continue;
      map.set(t.id, {
        start: span.start.format('YYYY-MM-DD'),
        end: span.end.format('YYYY-MM-DD'),
        hasWorkday: taskHasWorkday(t)
      });
    }
    return map;
  }, [items]);

  const dayWorkday = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const d of monthCells) map.set(dayKey(d), isWorkday(d));
    for (const d of weekDays) map.set(dayKey(d), isWorkday(d));
    return map;
  }, [monthCells, weekDays]);

  const showOnDay = (task: TaskListItem, key: string) => {
    const span = taskSpans.get(task.id);
    if (!span) return false;
    if (!dayWorkday.get(key) && span.hasWorkday) return false;
    return span.start <= key && span.end >= key;
  };

  const tasksOfDay = (day: dayjs.Dayjs) => {
    const key = dayKey(day);
    return items.filter((t) => showOnDay(t, key));
  };

  const visibleTasks = useMemo(() => {
    const days =
      mode === 'week' ? weekDays : monthCells.filter((d) => d.month() === anchor.month());
    const keys = days.map(dayKey);
    const map = new Map<number, TaskListItem>();
    for (const key of keys) {
      for (const t of items) {
        if (showOnDay(t, key)) map.set(t.id, t);
      }
    }
    return [...map.values()];
  }, [mode, weekDays, monthCells, anchor, items, taskSpans, dayWorkday]);

  const categorize = (list: TaskListItem[]) => {
    const done = list.filter(isTaskDone).length;
    const overdue = list.filter((t) => t.overdue && !isTaskDone(t)).length;
    const blocked = list.filter(
      (t) => !isTaskDone(t) && !t.overdue && displayMyStatus(t) === 'blocked'
    ).length;
    const inProgress = list.filter(
      (t) => !isTaskDone(t) && !t.overdue && displayMyStatus(t) === 'in_progress'
    ).length;
    const pending = list.length - done - overdue - blocked - inProgress;
    return { done, overdue, blocked, inProgress, pending, attention: overdue + blocked };
  };

  const visibleStats = useMemo(() => categorize(visibleTasks), [visibleTasks]);

  const shift = (dir: -1 | 1) => {
    setAnchor((d) => d.add(dir, mode === 'week' ? 'week' : 'month'));
  };

  const toggleDay = (day: dayjs.Dayjs) => {
    const key = dayKey(day);
    setExpandedDay((prev) => (prev === key ? null : key));
  };

  const renderDayChips = (list: TaskListItem[], day: dayjs.Dayjs) => {
    const expanded = expandedDay === dayKey(day);
    const shown = expanded ? list : list.slice(0, DAY_CHIP_LIMIT);
    const hidden = list.length - shown.length;
    return (
      <>
        {shown.map((t) => {
          const color = statusHex(t);
          const display = displayMyStatus(t);
          return (
            <div
              key={t.id}
              className="calendar-chip"
              title={t.title}
              style={
                { '--chip-color': color, '--chip-soft': tint(color, 0.1) } as CSSProperties
              }
              onClick={(e) => {
                e.stopPropagation();
                setTaskId(t.id);
              }}
            >
              <span className="calendar-chip-dot" style={{ background: color }} />
              <span className="calendar-chip-title">{t.title}</span>
              {t.overdue && display !== 'done' && (
                <span className="calendar-chip-overdue">超期</span>
              )}
              {display === 'blocked' && (
                <span className="calendar-chip-blocked">阻塞</span>
              )}
            </div>
          );
        })}
        {!expanded && hidden > 0 && (
          <button
            type="button"
            className="calendar-more"
            onClick={(e) => {
              e.stopPropagation();
              toggleDay(day);
            }}
          >
            还有 {hidden} 项
          </button>
        )}
        {expanded && list.length > DAY_CHIP_LIMIT && (
          <button
            type="button"
            className="calendar-more"
            onClick={(e) => {
              e.stopPropagation();
              toggleDay(day);
            }}
          >
            收起
          </button>
        )}
      </>
    );
  };

  const headerLabel =
    mode === 'week'
      ? `${weekStart.format('M月D日')} — ${weekStart.add(6, 'day').format('M月D日')}`
      : anchor.format('YYYY 年 M 月');

  const statsText =
    visibleTasks.length === 0
      ? '当前范围内暂无任务'
      : `共 ${visibleTasks.length} 个任务 · 待处理 ${visibleStats.pending} · 进行中 ${visibleStats.inProgress} · 已完成 ${visibleStats.done}${
          visibleStats.overdue > 0 ? ` · 超期 ${visibleStats.overdue}` : ''
        }${visibleStats.blocked > 0 ? ` · 阻塞 ${visibleStats.blocked}` : ''}`;

  return (
    <div className="calendar-panel">
      <div className="calendar-toolbar">
        <div className="calendar-nav">
          <div className="calendar-eyebrow">任务日历</div>
          <div className="calendar-title">{headerLabel}</div>
          <div className="calendar-subtitle">{statsText}</div>
          <Space size={8} wrap style={{ marginTop: 2 }}>
            <Space.Compact>
              <Button
                icon={<LeftOutlined />}
                title={mode === 'week' ? '上一周' : '上一月'}
                onClick={() => shift(-1)}
              />
              <Button onClick={() => setAnchor(dayjs())}>今天</Button>
              <Button
                icon={<RightOutlined />}
                title={mode === 'week' ? '下一周' : '下一月'}
                onClick={() => shift(1)}
              />
            </Space.Compact>
          </Space>
        </div>
        <div className="calendar-toolbar-right">
          <Segmented
            value={mode}
            onChange={(v) => setMode(v as 'week' | 'month')}
            options={[
              { label: '周视图', value: 'week' },
              { label: '月视图', value: 'month' }
            ]}
          />
          <div className="calendar-legend">
            <span>
              <i style={{ background: STATUS_HEX.pending }} />
              待处理
            </span>
            <span>
              <i style={{ background: STATUS_HEX.in_progress }} />
              进行中
            </span>
            <span>
              <i style={{ background: STATUS_HEX.done }} />
              已完成
            </span>
            <span>
              <i style={{ background: STATUS_HEX.overdue }} />
              超期
            </span>
            <span>
              <i style={{ background: STATUS_HEX.blocked }} />
              阻塞
            </span>
          </div>
        </div>
      </div>

      {isLoading ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : mode === 'week' ? (
        <div className="calendar-week">
          {weekDays.map((day, idx) => {
            const list = tasksOfDay(day);
            const doneCount = list.filter(isTaskDone).length;
            const overdueCount = list.filter((t) => t.overdue && !isTaskDone(t)).length;
            const blockedCount = list.filter(
              (t) => !isTaskDone(t) && !t.overdue && displayMyStatus(t) === 'blocked'
            ).length;
            const attentionCount = overdueCount + blockedCount;
            const activeCount = list.length - doneCount - attentionCount;
            const isToday = day.isSame(dayjs(), 'day');
            const workday = isWorkday(day);
            const badge = dayBadge(day);
            return (
              <div
                key={day.format('YYYY-MM-DD')}
                className={`calendar-day${isToday ? ' today' : ''}${
                  !workday ? ' non-workday' : ''
                }${badge === '班' ? ' makeup' : ''}${
                  attentionCount > 0
                    ? ' has-overdue'
                    : list.length > 0 && activeCount === 0
                      ? ' all-done'
                      : activeCount > 0
                        ? ' has-active'
                        : ''
                }`}
                onClick={() => toggleDay(day)}
              >
                <div className="calendar-day-head">
                  <span className="calendar-day-label">
                    {WEEK_LABELS[idx]}
                    {badge && (
                      <span className={`calendar-day-badge${badge === '班' ? ' makeup' : ''}`}>
                        {badge}
                      </span>
                    )}
                  </span>
                  <Badge
                    count={list.length}
                    showZero
                    style={{
                      background: 'rgba(120,120,180,0.16)',
                      color: '#5b6274',
                      boxShadow: 'none',
                      fontWeight: 600
                    }}
                  />
                </div>
                <div className="calendar-day-date">
                  <span className="calendar-day-num">{day.format('D')}</span>
                  <span className="calendar-day-month">{day.format('M月')}</span>
                  {isToday && <span className="calendar-today-tag">今天</span>}
                </div>
                {list.length > 0 && (
                  <div
                    className="calendar-day-bar"
                    title={`进行中 ${activeCount} · 已完成 ${doneCount} · 超期 ${overdueCount}${
                      blockedCount > 0 ? ` · 阻塞 ${blockedCount}` : ''
                    }`}
                  >
                    {activeCount > 0 && (
                      <i
                        style={{ width: `${(activeCount / list.length) * 100}%`, background: STATUS_HEX.in_progress }}
                      />
                    )}
                    {doneCount > 0 && (
                      <i
                        style={{ width: `${(doneCount / list.length) * 100}%`, background: STATUS_HEX.done }}
                      />
                    )}
                    {attentionCount > 0 && (
                      <i
                        style={{
                          width: `${(attentionCount / list.length) * 100}%`,
                          background: STATUS_HEX.overdue
                        }}
                      />
                    )}
                  </div>
                )}
                <div className="calendar-day-list">
                  {list.length === 0 ? (
                    <div className="calendar-day-empty">{workday ? '无任务' : '休息日'}</div>
                  ) : (
                    renderDayChips(list, day)
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="calendar-month">
          {WEEK_LABELS.map((w) => (
            <div className="calendar-weekday" key={w}>
              {w}
            </div>
          ))}
          {monthCells.map((day) => {
            const list = tasksOfDay(day);
            const isToday = day.isSame(dayjs(), 'day');
            const inMonth = day.month() === anchor.month();
            const workday = isWorkday(day);
            const badge = dayBadge(day);
            return (
              <div
                key={day.format('YYYY-MM-DD')}
                className={`calendar-month-cell${isToday ? ' today' : ''}${
                  inMonth ? '' : ' other'
                }${!workday ? ' non-workday' : ''}${badge === '班' ? ' makeup' : ''}`}
                onClick={() => toggleDay(day)}
              >
                <div className="calendar-month-date">
                  <span className={`calendar-date-num${isToday ? ' is-today' : ''}`}>
                    {day.format('D')}
                  </span>
                  <span className="calendar-month-right">
                    {badge && (
                      <span className={`calendar-day-badge${badge === '班' ? ' makeup' : ''}`}>
                        {badge}
                      </span>
                    )}
                    {list.length > 0 && (
                      <span className="calendar-month-count">{list.length} 个</span>
                    )}
                  </span>
                </div>
                <div className="calendar-month-chips">{renderDayChips(list, day)}</div>
              </div>
            );
          })}
        </div>
      )}


      {taskId != null && (
        <TaskDetailDrawer taskId={taskId} open onClose={() => setTaskId(null)} />
      )}
    </div>
  );
}
