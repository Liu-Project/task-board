import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ForwardedRef
} from 'react';
import { Tooltip } from 'antd';
import dayjs from 'dayjs';
import type { ApiGroup, ApiUser, StageSummary, TaskListItem } from '../types';
import { STATUS_HEX } from '../taskStatus';
import { compareWbs, stageNumberMap } from '../stageNumbering';
import { dayBadge, isWorkday } from '../workdays';
import { useScrollingClass } from '../useScrollingClass';

const WEEK_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
const LEFT_W = 220;
const BAR_H = 20;
const LANE_H = 24;
const ROW_PAD = 7;
const MIN_PX_DAY = 10;
const MAX_PX_DAY = 120;
const DEFAULT_PX_DAY = 26;

const TASK_STATUS_LABEL: Record<string, string> = {
  todo: '待开始',
  in_progress: '进行中',
  done: '已完成',
  revoked: '已撤销'
};

const STAGE_STATUS_LABEL: Record<string, string> = {
  pending: '待开始',
  in_progress: '进行中',
  done: '已完成'
};

interface ResBar {
  key: string;
  userId: number;
  taskId: number;
  stageId: number | null;
  title: string;
  taskTitle: string;
  /** 阶段层级编号（1 / 1.1 / 1.1.1），任务整体为空 */
  number: string;
  /** 阶段层级深度：根阶段 1，子阶段 2…；任务整体为 0 */
  depth: number;
  start: number;
  end: number;
  startIdx: number;
  endIdx: number;
  color: string;
  statusLabel: string;
  progress: number;
  note: string;
  handlers: string[];
  overdue: boolean;
}

interface ResRow {
  key: string;
  label: string;
  sub?: string;
  isLeader?: boolean;
  unassigned?: boolean;
  bars: ResBar[];
}

interface ResSection {
  key: string;
  label: string;
  sub?: string;
  rows: ResRowData[];
}

interface BarLayout {
  bar: ResBar;
  lane: number;
}

interface ResRowData extends ResRow {
  placed: BarLayout[];
  laneCount: number;
  height: number;
}

function withLayout(row: ResRow): ResRowData {
  const { placed, laneCount } = layoutLanes(row.bars);
  return {
    ...row,
    placed,
    laneCount,
    height: Math.max(36, ROW_PAD * 2 + laneCount * LANE_H)
  };
}

function layoutLanes(bars: ResBar[]): { placed: BarLayout[]; laneCount: number } {
  const sorted = [...bars].sort(
    (a, b) => compareWbs(a.number, b.number) || a.start - b.start || a.end - b.end
  );
  const laneEnds: number[] = [];
  const placed: BarLayout[] = [];
  for (const bar of sorted) {
    let lane = laneEnds.findIndex((end) => end < bar.start);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(bar.end);
    } else {
      laneEnds[lane] = bar.end;
    }
    placed.push({ bar, lane });
  }
  return { placed, laneCount: laneEnds.length };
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

function stageRange(
  task: TaskListItem,
  stage: StageSummary,
  stageMap: Map<number, StageSummary>
): { start: dayjs.Dayjs; end: dayjs.Dayjs } {
  const dep = stage.dependsOnStageId != null ? stageMap.get(stage.dependsOnStageId) : undefined;
  const rawStart =
    stage.startDate ?? dep?.dueDate ?? task.dependsOnTask?.dueDate ?? task.startDate ?? task.createdAt;
  const rawEnd = stage.dueDate ?? task.dueDate ?? task.createdAt;
  let start = dayjs(rawStart).startOf('day');
  let end = dayjs(rawEnd).startOf('day');
  if (!start.isValid()) start = dayjs(task.createdAt).startOf('day');
  if (!end.isValid()) end = dayjs(task.createdAt).startOf('day');
  if (start.isAfter(end)) [start, end] = [end, start];
  return { start, end };
}

function dayIndex(d: dayjs.Dayjs, windowStart: dayjs.Dayjs): number {
  return d.startOf('day').diff(windowStart.startOf('day'), 'day');
}

function fmtDate(d: dayjs.Dayjs): string {
  return d.format('YYYY-MM-DD');
}

function userMapOf(groups: ApiGroup[]): Map<number, ApiUser> {
  const map = new Map<number, ApiUser>();
  for (const g of groups) {
    if (g.leader) map.set(g.leader.id, g.leader);
    for (const m of g.members) map.set(m.id, m);
  }
  return map;
}

function ResTip({ bar }: { bar: ResBar }) {
  return (
    <div className="gantt-tip-body">
      <div className="gantt-tip-grid">
        <div className="gantt-tip-row">
          <span className="gantt-tip-label">任务：</span>
          <span className="gantt-tip-value">
            <span className="gantt-tip-strong">{bar.taskTitle}</span>
          </span>
        </div>
        <div className="gantt-tip-row">
          <span className="gantt-tip-label">类型：</span>
          <span className="gantt-tip-value">
            {bar.stageId == null
              ? `任务整体${bar.number ? ` · WBS ${bar.number}` : ''}`
              : `阶段 · ${bar.number ? `${bar.number} ` : ''}${bar.title}`}
          </span>
        </div>
        <div className="gantt-tip-row">
          <span className="gantt-tip-label">状态：</span>
          <span className="gantt-tip-value">
            <span
              className="gantt-tip-status"
              style={{ color: bar.color, background: `${bar.color}1f` }}
            >
              {bar.statusLabel}
            </span>
          </span>
        </div>
        <div className="gantt-tip-row">
          <span className="gantt-tip-label">进度：</span>
          <span className="gantt-tip-value">
            <span className="gantt-tip-badge gantt-tip-progress">{bar.progress}%</span>
          </span>
        </div>
        <div className="gantt-tip-row">
          <span className="gantt-tip-label">时间：</span>
          <span className="gantt-tip-value">
            {fmtDate(dayjs(bar.start))} ~ {fmtDate(dayjs(bar.end))}
          </span>
        </div>
        <div className="gantt-tip-row">
          <span className="gantt-tip-label">处理人：</span>
          <span className="gantt-tip-value">
            <span className="gantt-tip-handlers">
              {bar.handlers.map((name, i) => (
                <span className="gantt-tip-badge" key={`${name}-${i}`}>
                  {name}
                </span>
              ))}
            </span>
          </span>
        </div>
      </div>
      {bar.note.trim() ? <div className="gantt-tip-note">{bar.note.trim()}</div> : null}
    </div>
  );
}


interface ResourceRowViewProps {
  row: ResRowData;
  dayW: number;
  totalWidth: number;
  showTip: boolean;
  hoveredBar: ResBar | null;
  onHover: (rowKey: string, bar: ResBar) => void;
  onHoverEnd: () => void;
  onOpenTask: (taskId: number, stageId?: number | null) => void;
}

/** 人员泳道行（memo）：悬浮提示全局仅挂载 1 个，hover 只重渲染受影响的行 */
const ResourceRowView = memo(function ResourceRowView({
  row,
  dayW,
  totalWidth,
  showTip,
  hoveredBar,
  onHover,
  onHoverEnd,
  onOpenTask
}: ResourceRowViewProps) {
  const hoverTip = useMemo(() => {
    if (!showTip || !hoveredBar) return null;
    const hit = row.placed.find((p) => p.bar.key === hoveredBar.key);
    if (!hit) return null;
    const left = hoveredBar.startIdx * dayW + 1;
    const width = Math.max(dayW - 2, (hoveredBar.endIdx - hoveredBar.startIdx + 1) * dayW - 2);
    return {
      anchor: { left, top: ROW_PAD + hit.lane * LANE_H, width, height: BAR_H },
      content: <ResTip bar={hoveredBar} />
    };
  }, [showTip, hoveredBar, row.placed, dayW]);

  return (
    <div
      className={`rv-row${row.unassigned ? ' rv-row-unassigned' : ''}`}
      style={{ height: row.height }}
    >
      <div className="rv-label">
        <span className="rv-label-name">{row.label}</span>
        {row.sub && (
          <span className={`rv-label-sub${row.sub === '负责人' ? ' is-leader' : ''}`}>
            {row.sub}
          </span>
        )}
      </div>
      <div className="rv-track" style={{ width: totalWidth }}>
        {row.placed.map(({ bar, lane }) => {
          const left = bar.startIdx * dayW + 1;
          const width = Math.max(dayW - 2, (bar.endIdx - bar.startIdx + 1) * dayW - 2);
          return (
            <div
              key={bar.key}
              className={`rv-bar${bar.overdue ? ' overdue' : ''}`}
              style={{
                left,
                width,
                top: ROW_PAD + lane * LANE_H,
                background: `${bar.color}26`,
                borderLeftColor: bar.color,
                color: bar.color
              }}
              onClick={() => onOpenTask(bar.taskId, bar.stageId)}
              onMouseEnter={() => onHover(row.key, bar)}
              onMouseLeave={onHoverEnd}
            >
              <span className="rv-bar-label">
                {bar.number && <span className="rv-bar-no">{bar.number}</span>}
                {bar.title} · {bar.progress}%
              </span>
            </div>
          );
        })}
        {hoverTip && (
          <Tooltip
            open
            arrow={false}
            classNames={{ root: 'gantt-tip', container: 'gantt-tip-container' }}
            title={hoverTip.content}
          >
            <span className="chart-tip-anchor" style={hoverTip.anchor} />
          </Tooltip>
        )}
      </div>
    </div>
  );
});

export interface GanttResourceHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  goToday: () => void;
}

interface GanttResourceViewProps {
  tasks: TaskListItem[];
  groups: ApiGroup[];
  windowStart: dayjs.Dayjs;
  dayCount: number;
  showTip: boolean;
  onOpenTask: (taskId: number, stageId?: number | null) => void;
}

function GanttResourceViewImpl(
  { tasks, groups, windowStart, dayCount, showTip, onOpenTask }: GanttResourceViewProps,
  ref: ForwardedRef<GanttResourceHandle>
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pxPerDay, setPxPerDay] = useState<number | null>(null);
  const [containerW, setContainerW] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setContainerW(entries[0]?.contentRect.width ?? 0);
    });
    ro.observe(el);
    setContainerW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const autoPxPerDay = useMemo(() => {
    if (containerW <= 0) return DEFAULT_PX_DAY;
    return Math.max(
      MIN_PX_DAY,
      Math.min(MAX_PX_DAY, Math.floor((containerW - LEFT_W) / dayCount))
    );
  }, [containerW, dayCount]);

  const dayW = pxPerDay ?? autoPxPerDay;

  const days = useMemo(
    () => Array.from({ length: dayCount }, (_, i) => windowStart.add(i, 'day')),
    [windowStart, dayCount]
  );

  const { sections, unassignedRow, barCount } = useMemo(() => {
    const assignmentsByUser = new Map<number, ResBar[]>();
    const unassigned: ResBar[] = [];
    const taskWbs = new Map<number, string>();
    [...tasks]
      .sort((a, b) => {
        const ka = a.startDate ?? a.createdAt;
        const kb = b.startDate ?? b.createdAt;
        if (ka !== kb) return ka < kb ? -1 : 1;
        return a.id - b.id;
      })
      .forEach((t, i) => taskWbs.set(t.id, t.wbs ?? String(i + 1)));
    const today = dayjs().startOf('day');
    const pushBar = (bar: ResBar) => {
      const list = assignmentsByUser.get(bar.userId) ?? [];
      list.push(bar);
      assignmentsByUser.set(bar.userId, list);
    };
    const clampBar = (
      key: string,
      userId: number,
      task: TaskListItem,
      stage: StageSummary | null,
      range: { start: dayjs.Dayjs; end: dayjs.Dayjs },
      handlers: ApiUser[],
      number = '',
      depth = 0
    ): ResBar | null => {
      let startIdx = dayIndex(range.start, windowStart);
      let endIdx = dayIndex(range.end, windowStart);
      if (endIdx < 0 || startIdx > dayCount - 1) return null;
      startIdx = Math.max(0, startIdx);
      endIdx = Math.min(dayCount - 1, endIdx);
      const overdue =
        !!range.end &&
        range.end.isBefore(today) &&
        (stage ? stage.status !== 'done' : task.status !== 'done');
      const baseColor = stage
        ? stage.status === 'done'
          ? STATUS_HEX.done
          : stage.status === 'in_progress'
            ? STATUS_HEX.in_progress
            : STATUS_HEX.pending
        : task.status === 'done'
          ? STATUS_HEX.done
          : task.status === 'in_progress'
            ? STATUS_HEX.in_progress
            : STATUS_HEX.pending;
      return {
        key,
        userId,
        taskId: task.id,
        stageId: stage?.id ?? null,
        title: stage ? stage.name : task.title,
        taskTitle: task.title,
        number,
        depth: stage ? depth : 0,
        start: windowStart.add(startIdx, 'day').valueOf(),
        end: windowStart.add(endIdx, 'day').valueOf(),
        startIdx,
        endIdx,
        color: overdue ? STATUS_HEX.overdue : baseColor,
        statusLabel: overdue
          ? '超期'
          : stage
            ? (STAGE_STATUS_LABEL[stage.status] ?? stage.status)
            : (TASK_STATUS_LABEL[task.status] ?? task.status),
        progress: stage ? stage.progress : task.progress,
        note: stage?.note ?? task.description ?? '',
        handlers: handlers.map((u) => u.displayName),
        overdue
      };
    };

    for (const task of tasks) {
      const stages = task.stages ?? [];
      const stageMap = new Map(stages.map((s) => [s.id, s]));
      const stageNumbers = stageNumberMap(stages);
      const stageDepthOf = (s: StageSummary): number => {
        let depth = 1;
        let cur = s;
        const seen = new Set<number>();
        while (cur.parentStageId != null && !seen.has(cur.id)) {
          seen.add(cur.id);
          const parent = stageMap.get(cur.parentStageId);
          if (!parent) break;
          depth += 1;
          cur = parent;
        }
        return depth;
      };
      let assigned = false;
      for (const user of task.taskParticipants ?? []) {
        const bar = clampBar(
          `${task.id}-task-${user.id}`,
          user.id,
          task,
          null,
          taskRange(task),
          task.taskParticipants ?? [],
          taskWbs.get(task.id) ?? '',
          0
        );
        if (bar) pushBar(bar);
        assigned = true;
      }
      for (const stage of stages) {
        const handlers = stage.participants ?? [];
        if (handlers.length === 0) continue;
        const stageNo = stageNumbers.get(stage.id);
        const wbs = stage.wbs ?? `${taskWbs.get(task.id) ?? ''}${stageNo ? `.${stageNo}` : ''}`;
        const depth = stageDepthOf(stage);
        for (const user of handlers) {
          const bar = clampBar(
            `${task.id}-stage-${stage.id}-${user.id}`,
            user.id,
            task,
            stage,
            stageRange(task, stage, stageMap),
            handlers,
            wbs,
            depth
          );
          if (bar) pushBar(bar);
          assigned = true;
        }
      }
      if (!assigned) {
        const bar = clampBar(
          `${task.id}-unassigned`,
          -1,
          task,
          null,
          taskRange(task),
          []
        );
        if (bar) unassigned.push(bar);
      }
    }

    const users = userMapOf(groups);
    for (const task of tasks) {
      for (const user of task.taskParticipants ?? []) users.set(user.id, user);
      for (const stage of task.stages ?? []) {
        for (const user of stage.participants ?? []) users.set(user.id, user);
      }
    }
    const groupOfUser = new Map<number, number>();
    for (const group of groups) {
      for (const m of group.members) {
        if (!groupOfUser.has(m.id)) groupOfUser.set(m.id, group.id);
      }
    }

    const sections: ResSection[] = groups
      .map((group) => {
        const rows = group.members
          .filter((m) => groupOfUser.get(m.id) === group.id)
          .map((m) => ({
            key: `m-${group.id}-${m.id}`,
            label: m.displayName,
            sub: group.leaderId === m.id ? '负责人' : undefined,
            isLeader: group.leaderId === m.id,
            bars: assignmentsByUser.get(m.id) ?? []
          }))
          .filter((row) => row.bars.length > 0)
          .sort((a, b) => {
            if (!!a.isLeader !== !!b.isLeader) return a.isLeader ? -1 : 1;
            return a.label.localeCompare(b.label, 'zh-Hans-CN');
          })
          .map(withLayout);
        return {
          key: `g-${group.id}`,
          label: group.name,
          sub: `${group.leader ? `负责人 ${group.leader.displayName} · ` : ''}${rows.length} 人`,
          rows
        };
      })
      .filter((section) => section.rows.length > 0);

    const otherIds = [...assignmentsByUser.keys()].filter((id) => !groupOfUser.has(id));
    if (otherIds.length > 0) {
      sections.push({
        key: 'other',
        label: '其他',
        sub: `${otherIds.length} 人`,
        rows: otherIds
          .map((id) => ({
            key: `o-${id}`,
            label: users.get(id)?.displayName ?? `用户 ${id}`,
            bars: assignmentsByUser.get(id) ?? []
          }))
          .sort((a, b) => (a.label < b.label ? -1 : 1))
          .map(withLayout)
      });
    }

    const unassignedRow: ResRowData | null =
      unassigned.length > 0
        ? withLayout({
            key: 'unassigned',
            label: '未分配任务',
            sub: `${unassigned.length} 项`,
            unassigned: true,
            bars: unassigned
          })
        : null;

    const barCount = [...assignmentsByUser.values()].reduce((n, list) => n + list.length, 0) + unassigned.length;
    return { sections, unassignedRow, barCount };
  }, [tasks, groups, windowStart, dayCount]);

  const totalWidth = dayCount * dayW;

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

  const todayIndex = useMemo(() => {
    const idx = dayIndex(dayjs(), windowStart);
    return idx >= 0 && idx < dayCount ? idx : -1;
  }, [windowStart, dayCount]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = todayIndex >= 0 ? todayIndex : 0;
    el.scrollLeft = Math.max(0, target * dayW - el.clientWidth / 2 + LEFT_W);
  }, [windowStart, dayCount, dayW, todayIndex]);

  const zoomIn = () => setPxPerDay(Math.min(MAX_PX_DAY, Math.round(dayW * 1.4)));
  const zoomOut = () => setPxPerDay(Math.max(MIN_PX_DAY, Math.round(dayW / 1.4)));
  const goToday = () => {
    const el = scrollRef.current;
    if (!el) return;
    const target = todayIndex >= 0 ? todayIndex : 0;
    el.scrollLeft = Math.max(0, target * dayW - el.clientWidth / 2 + LEFT_W);
  };

  useImperativeHandle(ref, () => ({ zoomIn, zoomOut, goToday }));

  const [hover, setHover] = useState<{ rowKey: string; bar: ResBar } | null>(null);
  const hoverShowTimer = useRef<number | null>(null);
  const hoverHideTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!showTip) setHover(null);
  }, [showTip]);

  useEffect(
    () => () => {
      if (hoverShowTimer.current) window.clearTimeout(hoverShowTimer.current);
      if (hoverHideTimer.current) window.clearTimeout(hoverHideTimer.current);
    },
    []
  );

  const handleHover = useCallback(
    (rowKey: string, bar: ResBar) => {
      if (!showTip || scrollingRef.current) return;
      if (hoverHideTimer.current) {
        window.clearTimeout(hoverHideTimer.current);
        hoverHideTimer.current = null;
      }
      if (hoverShowTimer.current) window.clearTimeout(hoverShowTimer.current);
      hoverShowTimer.current = window.setTimeout(() => {
        hoverShowTimer.current = null;
        setHover({ rowKey, bar });
      }, 200);
    },
    [showTip]
  );

  const handleHoverEnd = useCallback(() => {
    if (hoverShowTimer.current) {
      window.clearTimeout(hoverShowTimer.current);
      hoverShowTimer.current = null;
    }
    if (hoverHideTimer.current) window.clearTimeout(hoverHideTimer.current);
    hoverHideTimer.current = window.setTimeout(() => {
      hoverHideTimer.current = null;
      setHover(null);
    }, 100);
  }, []);

  const clearHover = useCallback(() => {
    if (hoverShowTimer.current) {
      window.clearTimeout(hoverShowTimer.current);
      hoverShowTimer.current = null;
    }
    if (hoverHideTimer.current) {
      window.clearTimeout(hoverHideTimer.current);
      hoverHideTimer.current = null;
    }
    setHover(null);
  }, []);

  const scrollingRef = useScrollingClass(scrollRef, { onScrollStart: clearHover });


  return (
    <div className="rv-panel">
      <div className="rv-scroll" ref={scrollRef}>
        <div className="rv-inner" style={{ width: LEFT_W + totalWidth }}>
          <div className="rv-sticky-head">
            <div className="rv-head-months">
              <div className="rv-corner">人员 / 群组</div>
              <div className="rv-months">
                {monthSegments.map((m) => (
                  <div className="rv-month" key={m.label} style={{ width: m.span * dayW }}>
                    {m.label}
                  </div>
                ))}
              </div>
            </div>
            <div className="rv-head-days">
              <div className="rv-corner rv-corner-sub">
                <span>共 {barCount} 条任务/阶段</span>
              </div>
              <div className="rv-days">
                {days.map((d) => {
                  const isToday = d.isSame(dayjs(), 'day');
                  const workday = isWorkday(d);
                  const badge = dayBadge(d);
                  return (
                    <div
                      className={`rv-day${workday ? '' : ' weekend'}${isToday ? ' today' : ''}`}
                      key={d.format('YYYY-MM-DD')}
                      style={{ width: dayW, minWidth: dayW }}
                    >
                      <span className="rv-day-num">{d.format('D')}</span>
                      <span className="rv-day-week">{WEEK_SHORT[(d.day() + 6) % 7]}</span>
                      {badge && (
                        <span className={`rv-day-badge${badge === '班' ? ' makeup' : ''}`}>
                          {badge}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="rv-body">
            <div
              className="rv-grid"
              style={{
                left: LEFT_W,
                width: totalWidth,
                backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent ${
                  dayW - 1
                }px, rgba(120, 120, 180, 0.12) ${dayW - 1}px, rgba(120, 120, 180, 0.12) ${dayW}px)`
              }}
            />
            {days.map((d, i) =>
              isWorkday(d) ? null : (
                <div
                  className="rv-weekend-band"
                  key={`w-${i}`}
                  style={{ left: LEFT_W + i * dayW, width: dayW }}
                />
              )
            )}
            {todayIndex >= 0 && (
              <div
                className="rv-today-band"
                style={{ left: LEFT_W + todayIndex * dayW, width: dayW }}
              />
            )}
            {sections.map((section) => (
              <div className="rv-section" key={section.key}>
                <div className="rv-group-row">
                  <div className="rv-label rv-group-label">
                    <span className="rv-group-name">{section.label}</span>
                    {section.sub && <span className="rv-group-sub">{section.sub}</span>}
                  </div>
                  <div className="rv-group-track" style={{ width: totalWidth }} />
                </div>
                {section.rows.map((row) => (
                  <ResourceRowView
                    key={row.key}
                    row={row}
                    dayW={dayW}
                    totalWidth={totalWidth}
                    showTip={showTip}
                    hoveredBar={hover && hover.rowKey === row.key ? hover.bar : null}
                    onHover={handleHover}
                    onHoverEnd={handleHoverEnd}
                    onOpenTask={onOpenTask}
                  />
                ))}
              </div>
            ))}
            {unassignedRow && (
              <div className="rv-section rv-section-unassigned">
                <div className="rv-group-row">
                  <div className="rv-label rv-group-label">
                    <span className="rv-group-name">未分配任务</span>
                    {unassignedRow.sub && (
                      <span className="rv-group-sub">{unassignedRow.sub}</span>
                    )}
                  </div>
                  <div className="rv-group-track" style={{ width: totalWidth }} />
                </div>
                <ResourceRowView
                  row={unassignedRow}
                  dayW={dayW}
                  totalWidth={totalWidth}
                  showTip={showTip}
                  hoveredBar={hover && hover.rowKey === unassignedRow.key ? hover.bar : null}
                  onHover={handleHover}
                  onHoverEnd={handleHoverEnd}
                  onOpenTask={onOpenTask}
                />
              </div>
            )}
            {sections.length === 0 && !unassignedRow && (
              <div className="rv-empty">当前时间窗口内暂无任务或阶段</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export const GanttResourceView = forwardRef<GanttResourceHandle, GanttResourceViewProps>(
  GanttResourceViewImpl
);
