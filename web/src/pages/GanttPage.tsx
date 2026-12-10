import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button, Empty, Segmented, Select, Skeleton, Space, Typography } from 'antd';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { MyStatus, TaskListItem } from '../types';
import { TaskDetailDrawer } from '../components/TaskDetailDrawer';
import { STATUS_HEX } from '../taskStatus';
import { dayBadge, isWorkday, splitWorkdayRuns } from '../workdays';

const WEEK_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
const MIN_DAY_W = 36;
const LEFT_W = 260;
const ROW_H = 48;
const LANE_H = 26;
const MINE_BAR_TOP = 12;

const STATUS_BAR_COLOR: Record<string, string> = {
  todo: STATUS_HEX.pending,
  in_progress: STATUS_HEX.in_progress,
  done: STATUS_HEX.done,
  revoked: STATUS_HEX.revoked
};

const MY_STATUS_COLOR: Record<MyStatus, string> = {
  pending: STATUS_HEX.pending,
  in_progress: STATUS_HEX.in_progress,
  done: STATUS_HEX.done,
  blocked: STATUS_HEX.blocked
};

function startOfWeek(d: dayjs.Dayjs): dayjs.Dayjs {
  const day = d.day();
  const diff = day === 0 ? -6 : 1 - day;
  return d.add(diff, 'day').startOf('day');
}

function taskRange(task: TaskListItem): { start: dayjs.Dayjs; end: dayjs.Dayjs } {
  const startStr =
    task.dependsOnTask?.dueDate ?? task.startDate ?? task.dueDate ?? task.createdAt;
  const endStr = task.dueDate ?? task.startDate ?? task.createdAt;
  const start = dayjs(startStr).startOf('day');
  const end = dayjs(endStr).startOf('day');
  if (start.isAfter(end)) return { start: end, end: start };
  return { start, end };
}

interface GanttRun {
  left: number;
  width: number;
}

interface GanttSegment {
  key: string;
  color: string;
  label: string;
  runs: GanttRun[];
  start: number;
  end: number;
  lane: number;
}

interface GanttRowData {
  task: TaskListItem;
  color: string;
  progress: number;
  runs: GanttRun[] | null;
  spanRuns: GanttRun[] | null;
  segments: GanttSegment[] | null;
  rowH: number;
}

/** 任务/阶段整体跨度是否与至少一个工作日有交集 */
function hasWorkdayInSpan(start: dayjs.Dayjs, end: dayjs.Dayjs): boolean {
  const spanDays = end.diff(start, 'day');
  if (spanDays > 366) return true;
  for (let d = start; !d.isAfter(end); d = d.add(1, 'day')) {
    if (isWorkday(d)) return true;
  }
  return false;
}

/**
 * 按工作日切段并裁剪到当前时间窗口，段间留 3px 间隙。
 * 仅当整体跨度完全不含工作日时（holidayOnly），才回退原始区间显示；
 * 含工作日的任务即使在窗口内只剩休息日也不显示。
 */
function clampRuns(
  start: dayjs.Dayjs,
  end: dayjs.Dayjs,
  windowStart: dayjs.Dayjs,
  windowEnd: dayjs.Dayjs,
  dayW: number,
  holidayOnly: boolean
): GanttRun[] {
  const runs: GanttRun[] = [];
  for (const run of splitWorkdayRuns(start, end)) {
    if (run.end.isBefore(windowStart) || run.start.isAfter(windowEnd)) continue;
    const cs = run.start.isBefore(windowStart) ? windowStart : run.start;
    const ce = run.end.isAfter(windowEnd) ? windowEnd : run.end;
    const si = cs.diff(windowStart, 'day');
    const ei = ce.diff(windowStart, 'day');
    runs.push({
      left: si * dayW + 3,
      width: Math.max(dayW - 6, (ei - si + 1) * dayW - 6)
    });
  }
  if (
    runs.length === 0 &&
    holidayOnly &&
    !end.isBefore(windowStart) &&
    !start.isAfter(windowEnd)
  ) {
    const cs = start.isBefore(windowStart) ? windowStart : start;
    const ce = end.isAfter(windowEnd) ? windowEnd : end;
    const si = cs.diff(windowStart, 'day');
    const ei = ce.diff(windowStart, 'day');
    runs.push({
      left: si * dayW + 3,
      width: Math.max(dayW - 6, (ei - si + 1) * dayW - 6)
    });
  }
  return runs;
}

function widestRun(runs: GanttRun[]): GanttRun {
  return runs.reduce((a, b) => (b.width > a.width ? b : a), runs[0]);
}

export function GanttPage() {
  const { username } = useParams<{ username?: string }>();
  const routeUser = username ?? null;
  const navigate = useNavigate();

  const [anchor, setAnchor] = useState(() => dayjs());
  const [scale, setScale] = useState<'month' | 'week'>('week');
  const [view, setView] = useState<'task' | 'mine'>('mine');
  const [taskId, setTaskId] = useState<number | null>(null);
  const [userKeyword, setUserKeyword] = useState('');
  const userTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const isAdmin = me?.role === 'admin';
  const adminViewApplied = useRef(false);
  useEffect(() => {
    if (isAdmin && !adminViewApplied.current) {
      adminViewApplied.current = true;
      setView('task');
    }
  }, [isAdmin]);

  const { data: searchedUsers = [] } = useQuery({
    queryKey: ['users', userKeyword],
    queryFn: () => api.searchUsers(userKeyword),
    enabled: isAdmin
  });

  const userOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of searchedUsers) map.set(u.username, u.displayName);
    if (routeUser && !map.has(routeUser)) map.set(routeUser, routeUser);
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [searchedUsers, routeUser]);

  const effectiveView = routeUser ? 'mine' : view;

  const windowStart = useMemo(() => {
    if (scale === 'week') return startOfWeek(anchor);
    return startOfWeek(anchor.startOf('month'));
  }, [anchor, scale]);

  const dayCount = scale === 'week' ? 14 : 42;

  const [containerW, setContainerW] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const scrollRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setContainerW(entries[0]?.contentRect.width ?? 0);
    });
    ro.observe(el);
    observerRef.current = ro;
  }, []);

  const dayW = useMemo(() => {
    if (containerW <= 0) return MIN_DAY_W;
    return Math.max(MIN_DAY_W, Math.floor((containerW - LEFT_W) / dayCount));
  }, [containerW, dayCount]);

  const days = useMemo(
    () => Array.from({ length: dayCount }, (_, i) => windowStart.add(i, 'day')),
    [windowStart, dayCount]
  );

  const windowEnd = useMemo(() => days[days.length - 1].endOf('day'), [days]);

  const rangeFrom = windowStart.format('YYYY-MM-DD HH:mm:ss');
  const rangeTo = windowEnd.format('YYYY-MM-DD HH:mm:ss');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['tasks', 'gantt', rangeFrom, rangeTo, routeUser ?? ''],
    queryFn: () =>
      api.listTasks({
        page: 1,
        pageSize: 100,
        from: rangeFrom,
        to: rangeTo,
        includeStages: true,
        user: routeUser ?? undefined
      })
  });

  const items = useMemo(() => data?.items ?? [], [data]);

  const rows = useMemo(() => {
    const list: GanttRowData[] = [];
    for (const t of items) {
      const range = taskRange(t);
      if (range.end.isBefore(windowStart) || range.start.isAfter(windowEnd)) continue;
      const progress =
        t.stageCount > 0
          ? Math.round((t.stageDoneCount / t.stageCount) * 100)
          : t.status === 'done'
            ? 100
            : 0;
      const depBlocked =
        !!t.dependsOnTask &&
        t.dependsOnTask.status !== 'done' &&
        !!t.dependsOnTask.dueDate &&
        dayjs().isAfter(dayjs(t.dependsOnTask.dueDate));
      const taskOverdue =
        effectiveView === 'task' &&
        !!t.dueDate &&
        t.status !== 'done' &&
        t.status !== 'revoked' &&
        dayjs().isAfter(dayjs(t.dueDate));
      const color =
        depBlocked && t.status !== 'done'
          ? STATUS_HEX.blocked
          : taskOverdue
            ? STATUS_HEX.overdue
            : (STATUS_BAR_COLOR[t.status] ?? STATUS_BAR_COLOR.todo);

      const taskHolidayOnly = !hasWorkdayInSpan(range.start, range.end);

      if (effectiveView === 'task') {
        const runs = clampRuns(range.start, range.end, windowStart, windowEnd, dayW, taskHolidayOnly);
        if (runs.length === 0) continue;
        list.push({ task: t, color, progress, runs, spanRuns: null, segments: null, rowH: ROW_H });
        continue;
      }

      const spanRuns = clampRuns(range.start, range.end, windowStart, windowEnd, dayW, taskHolidayOnly);
      const myStageParts = t.myParticipations.filter((p) => p.stageId != null);
      const myStageIds = new Set(myStageParts.map((p) => p.stageId!));
      const stages = [...(t.stages ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
      const stageMap = new Map(stages.map((s) => [s.id, s]));
      const segments: GanttSegment[] = [];

      stages.forEach((s) => {
        if (!myStageIds.has(s.id)) return;
        const dep = s.dependsOnStageId != null ? stageMap.get(s.dependsOnStageId) : undefined;
        const rawStart =
          dep?.dueDate ?? t.dependsOnTask?.dueDate ?? t.startDate ?? t.createdAt;
        const rawEnd = s.dueDate ?? t.dueDate ?? t.createdAt;
        let sStart = dayjs(rawStart).startOf('day');
        let sEnd = dayjs(rawEnd).startOf('day');
        if (!sStart.isValid() || !sEnd.isValid()) return;
        if (sEnd.isBefore(sStart)) [sStart, sEnd] = [sEnd, sStart];
        const runs = clampRuns(
          sStart,
          sEnd,
          windowStart,
          windowEnd,
          dayW,
          !hasWorkdayInSpan(sStart, sEnd)
        );
        if (runs.length === 0) return;
        const part = myStageParts.find((p) => p.stageId === s.id);
        segments.push({
          key: `${t.id}-${s.id}`,
          color: part ? MY_STATUS_COLOR[part.status] : MY_STATUS_COLOR.pending,
          label: s.name,
          runs,
          start: sStart.valueOf(),
          end: sEnd.valueOf(),
          lane: 0
        });
      });

      if (stages.length === 0) {
        const part = t.myParticipations.find((p) => p.stageId == null);
        if (!part) continue;
        segments.push({
          key: `${t.id}-all`,
          color: MY_STATUS_COLOR[part.status],
          label: '全程参与',
          runs:
            spanRuns.length > 0
              ? spanRuns
              : clampRuns(
                  range.start,
                  range.end,
                  windowStart,
                  windowEnd,
                  dayW,
                  taskHolidayOnly
                ),
          start: range.start.valueOf(),
          end: range.end.valueOf(),
          lane: 0
        });
      }
      if (segments.length === 0) continue;

      const laneEnds: number[] = [];
      for (const seg of [...segments].sort((a, b) => a.start - b.start || a.end - b.end)) {
        let lane = laneEnds.findIndex((end) => end <= seg.start);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(seg.end);
        } else {
          laneEnds[lane] = seg.end;
        }
        seg.lane = lane;
      }
      const laneCount = laneEnds.length;
      const rowH = Math.max(ROW_H, MINE_BAR_TOP + laneCount * LANE_H + 4);
      list.push({ task: t, color, progress, runs: null, spanRuns, segments, rowH });
    }
    list.sort((a, b) => {
      const ra = taskRange(a.task);
      const rb = taskRange(b.task);
      const cmp = ra.start.valueOf() - rb.start.valueOf();
      return cmp !== 0 ? cmp : ra.end.valueOf() - rb.end.valueOf();
    });
    return list;
  }, [items, windowStart, windowEnd, effectiveView, dayW]);

  const monthSegments = useMemo(() => {
    const out: { label: string; span: number }[] = [];
    for (const d of days) {
      const label = d.format('YYYY 年 M 月');
      const last = out[out.length - 1];
      if (last && last.label === label) last.span += 1;
      else out.push({ label, span: 1 });
    }
    return out;
  }, [days]);

  const nonWorkdayIndexes = useMemo(
    () => days.map((d, i) => (!isWorkday(d) ? i : -1)).filter((i) => i >= 0),
    [days]
  );

  const shift = (dir: -1 | 1) => {
    setAnchor((d) => d.add(dir, scale === 'week' ? 'week' : 'month'));
  };

  const headerLabel =
    scale === 'week'
      ? `${windowStart.format('M月D日')} — ${windowStart.add(13, 'day').format('M月D日')}`
      : anchor.format('YYYY 年 M 月');

  return (
    <div className="gantt-panel">
      <div className="calendar-toolbar">
        <div className="calendar-nav">
          <div className="calendar-eyebrow">甘特图</div>
          <div className="calendar-title">{headerLabel}</div>
          <div className="calendar-subtitle">
            {routeUser ? `「${routeUser}」的个人任务 · ` : ''}
            {effectiveView === 'task'
              ? `按任务「开始 ~ 截止」时间跨度展示，共 ${rows.length} 个任务`
              : `按子阶段时间跨度展示，共 ${rows.length} 个任务`}
            {data && data.total > data.items.length
              ? `（窗口内共 ${data.total} 个，仅展示前 ${data.items.length} 个）`
              : ''}
          </div>
          <Space size={8} wrap style={{ marginTop: 2 }}>
            <Space.Compact>
              <Button
                icon={<LeftOutlined />}
                title={scale === 'week' ? '上一周' : '上一月'}
                onClick={() => shift(-1)}
              />
              <Button onClick={() => setAnchor(dayjs())}>今天</Button>
              <Button
                icon={<RightOutlined />}
                title={scale === 'week' ? '下一周' : '下一月'}
                onClick={() => shift(1)}
              />
            </Space.Compact>
          </Space>
        </div>
        <div className="calendar-toolbar-right">
          <Space size={8} wrap>
            {isAdmin && (
              <Select
                showSearch
                allowClear
                value={routeUser ?? undefined}
                placeholder="查看成员任务"
                style={{ width: 200 }}
                filterOption={false}
                onSearch={(kw) => {
                  if (userTimer.current) clearTimeout(userTimer.current);
                  userTimer.current = setTimeout(() => setUserKeyword(kw.trim()), 250);
                }}
                onChange={(v?: string) =>
                  navigate(v ? `/gantt/${encodeURIComponent(v)}` : '/gantt')
                }
                options={userOptions}
              />
            )}
            {!routeUser && !isAdmin && (
              <Segmented
                value={view}
                onChange={(v) => startTransition(() => setView(v as 'task' | 'mine'))}
                options={[
                  { label: '任务视图', value: 'task' },
                  { label: '我的任务', value: 'mine' }
                ]}
              />
            )}
            <Segmented
              value={scale}
              onChange={(v) => startTransition(() => setScale(v as 'month' | 'week'))}
              options={[
                { label: '两周', value: 'week' },
                { label: '六周', value: 'month' }
              ]}
            />
          </Space>
          <div className="calendar-legend gantt-legend">
            {effectiveView === 'task' ? (
              <>
                <span>
                  <i style={{ background: STATUS_HEX.pending }} />
                  待开始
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
              </>
            ) : (
              <>
                <span>
                  <i style={{ background: STATUS_HEX.pending }} />
                  待开始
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
                  <i style={{ background: STATUS_HEX.blocked }} />
                  阻塞
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {isLoading ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : isError ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            routeUser ? `未找到用户「${routeUser}」，或加载失败` : '加载失败，请稍后重试'
          }
          style={{ padding: '60px 0' }}
        />
      ) : rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            routeUser
              ? `当前时间窗口内暂无「${routeUser}」的任务`
              : effectiveView === 'task'
                ? '当前时间窗口内暂无带时间的任务'
                : '当前时间窗口内暂无我的任务'
          }
          style={{ padding: '60px 0' }}
        />
      ) : (
        <div className="gantt-scroll" ref={scrollRef}>
          <div className="gantt-inner" style={{ width: LEFT_W + dayCount * dayW }}>
            <div className="gantt-header">
              <div className="gantt-corner">任务</div>
              <div className="gantt-months">
                {monthSegments.map((m) => (
                  <div
                    className="gantt-month"
                    key={m.label}
                    style={{ width: m.span * dayW }}
                  >
                    {m.label}
                  </div>
                ))}
              </div>
            </div>
            <div className="gantt-header-days">
              <div className="gantt-corner gantt-corner-sub">时间轴</div>
              <div className="gantt-days">
                {days.map((d) => {
                  const isToday = d.isSame(dayjs(), 'day');
                  const workday = isWorkday(d);
                  const badge = dayBadge(d);
                  return (
                    <div
                      className={`gantt-day${workday ? '' : ' weekend'}${
                        isToday ? ' today' : ''
                      }`}
                      key={d.format('YYYY-MM-DD')}
                      style={{ width: dayW, minWidth: dayW }}
                    >
                      <span className="gantt-day-top">
                        <span className="gantt-day-num">{d.format('D')}</span>
                        {badge && (
                          <span
                            className={`gantt-day-badge${badge === '班' ? ' makeup' : ''}`}
                          >
                            {badge}
                          </span>
                        )}
                      </span>
                      <span className="gantt-day-week">{WEEK_SHORT[(d.day() + 6) % 7]}</span>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="gantt-body">
              <div
                className="gantt-grid"
                style={{
                  left: LEFT_W,
                  width: dayCount * dayW,
                  backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent ${
                    dayW - 1
                  }px, #f1f3f8 ${dayW - 1}px, #f1f3f8 ${dayW}px)`
                }}
              />
              {nonWorkdayIndexes.map((i) => (
                <div
                  className="gantt-weekend-band"
                  key={`w${i}`}
                  style={{ left: LEFT_W + i * dayW, width: dayW }}
                />
              ))}
              {rows.map(({ task, color, progress, runs, spanRuns, segments, rowH }) => {
                const overdue =
                  effectiveView === 'task'
                    ? !!task.dueDate &&
                      task.status !== 'done' &&
                      dayjs().isAfter(dayjs(task.dueDate))
                    : task.overdue && task.status !== 'done';
                const depBlocked =
                  !!task.dependsOnTask &&
                  task.dependsOnTask.status !== 'done' &&
                  !!task.dependsOnTask.dueDate &&
                  dayjs().isAfter(dayjs(task.dependsOnTask.dueDate));
                const label =
                  depBlocked && task.status !== 'done'
                    ? '阻塞'
                    : task.stageCount > 0
                      ? `${task.stageDoneCount}/${task.stageCount} 阶段`
                      : task.status === 'done'
                        ? '已完成'
                        : task.status === 'in_progress'
                          ? '进行中'
                          : '待开始';
                const labelRun = runs ? widestRun(runs) : null;
                return (
                  <div className="gantt-row" key={task.id} style={{ height: rowH }}>
                    <div className="gantt-task" onClick={() => setTaskId(task.id)}>
                      <div className="gantt-task-title">{task.title}</div>
                      <div className="gantt-task-meta">
                        <span
                          className="gantt-task-dot"
                          style={{ background: task.status === 'done' ? STATUS_HEX.done : color }}
                        />
                        <span>{task.owner.displayName}</span>
                        <span className="gantt-task-sep">·</span>
                        <span>
                          {effectiveView === 'mine'
                            ? `${
                                routeUser ? '' : '我的'
                              }阶段 ${
                                task.myParticipations.filter((p) => p.stageId != null).length || 1
                              } 个`
                            : label}
                        </span>
                        {overdue && <span className="gantt-task-overdue">超期</span>}
                      </div>
                    </div>
                    <div
                      className="gantt-track"
                      style={
                        {
                          width: dayCount * dayW,
                          height: rowH
                        } as CSSProperties
                      }
                    >
                      {spanRuns &&
                        spanRuns.map((run) => (
                          <div
                            className="gantt-task-span"
                            key={`span-${task.id}-${run.left}`}
                            style={{ left: run.left, width: run.width }}
                            title={`任务整体：${task.startDate ?? '未设置开始'} ~ ${
                              task.dueDate ?? '未设置截止'
                            }`}
                          />
                        ))}
                      {runs ? (
                        runs.map((run) => (
                          <div
                            className={`gantt-bar${overdue ? ' overdue' : ''}`}
                            key={`${task.id}-${run.left}`}
                            style={{ left: run.left, width: run.width, background: color }}
                            title={`${task.title}\n${
                              task.dependsOnTask
                                ? `前序任务：${task.dependsOnTask.title}（${
                                    task.dependsOnTask.status === 'done' ? '已完成' : '未完成'
                                  }）\n`
                                : ''
                            }${task.startDate ?? '未设置开始'} ~ ${
                              task.dueDate ?? '未设置截止'
                            }`}
                            onClick={() => setTaskId(task.id)}
                          >
                            <span
                              className="gantt-bar-fill"
                              style={{ width: `${progress}%` }}
                            />
                            {run === labelRun && (
                              <span className="gantt-bar-text">{label}</span>
                            )}
                          </div>
                        ))
                      ) : (
                        segments?.map((seg) => {
                          const segLabelRun = widestRun(seg.runs);
                          return seg.runs.map((run) => (
                            <div
                              className="gantt-bar"
                              key={`${seg.key}-${run.left}`}
                              style={{
                                left: run.left,
                                width: run.width,
                                top: MINE_BAR_TOP + seg.lane * LANE_H,
                                background: seg.color
                              }}
                              title={`${task.title} · ${seg.label}`}
                              onClick={() => setTaskId(task.id)}
                            >
                              {run === segLabelRun && (
                                <span className="gantt-bar-text">{seg.label}</span>
                              )}
                            </div>
                          ));
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 10, fontSize: 12 }}>
          提示：点击任务行或时间条可查看任务完整详情
          {effectiveView === 'mine'
            ? '；无依赖阶段从任务开始并行，有依赖阶段在前置阶段截止后开始，重叠阶段分行显示'
            : '；红色描边表示已超期'}
          ；灰色列与时间条间隙为周末/法定假日，不安排任务（整段仅落在休息日的任务除外，会完整显示）。
        </Typography.Text>
      )}

      <TaskDetailDrawer taskId={taskId} open={!!taskId} onClose={() => setTaskId(null)} />
    </div>
  );
}
