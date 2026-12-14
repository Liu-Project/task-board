import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { App, Badge, Button, DatePicker, Empty, Segmented, Select, Skeleton, Space, Tooltip } from 'antd';
import {
  DownloadOutlined,
  InfoCircleOutlined,
  LeftOutlined,
  MinusOutlined,
  PlusOutlined,
  RightOutlined,
  UploadOutlined
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { MyStatus, StageSummary, TaskListItem } from '../types';
import { TaskDetailDrawer } from '../components/LazyTaskDetailDrawer';
import { TaskImportModal } from '../components/TaskImportModal';
import { GanttResourceView, type GanttResourceHandle } from '../components/GanttResourceView';
import { downloadBlob } from '../download';
import { useScrollingClass } from '../useScrollingClass';
import { STATUS_HEX } from '../taskStatus';
import { dayBadge, isWorkday } from '../workdays';
import { compareWbs, stageNumberMap } from '../stageNumbering';

const WEEK_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
const VIEW_DAYS = 14;
const MIN_DAY_W = 36;
const LEFT_W = 260;
const ROW_H = 48;
const LANE_H = 26;
const MINE_BAR_TOP = 12;

type StageDepthChoice = 'all' | 1 | 2 | 3;
type TaskDepthChoice = 'inherit' | StageDepthChoice;

const STAGE_DEPTH_OPTIONS: { value: StageDepthChoice; label: string }[] = [
  { value: 'all', label: '全部层级' },
  { value: 1, label: '仅 1 级' },
  { value: 2, label: '至 2 级' },
  { value: 3, label: '至 3 级' }
];

const TASK_DEPTH_OPTIONS: { value: TaskDepthChoice; label: string }[] = [
  { value: 'inherit', label: '跟随全局' },
  ...STAGE_DEPTH_OPTIONS
];

const BAR_HEIGHTS: Record<number, number> = { 1: 22, 2: 19, 3: 16 };
const MIN_BAR_H = 14;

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

const STAGE_STATUS_COLOR: Record<string, string> = {
  pending: STATUS_HEX.pending,
  in_progress: STATUS_HEX.in_progress,
  done: STATUS_HEX.done
};

const STAGE_STATUS_LABEL: Record<string, string> = {
  pending: '待开始',
  in_progress: '进行中',
  done: '已完成'
};

const MY_STATUS_LABEL: Record<MyStatus, string> = {
  pending: '待处理',
  in_progress: '进行中',
  done: '已完成',
  blocked: '阻塞'
};

const TASK_STATUS_LABEL: Record<string, string> = {
  todo: '待开始',
  in_progress: '进行中',
  done: '已完成',
  revoked: '已撤销'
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
  startIndex: number;
  dayCount: number;
}

interface GanttRestBlock {
  left: number;
  width: number;
}

interface GanttSegment {
  key: string;
  stageId: number | null;
  number: string;
  depth: number;
  color: string;
  label: string;
  note: string;
  statusLabel: string;
  progress: number;
  inProgress: boolean;
  overdue: boolean;
  handlers: string;
  handlerNames: string[];
  runs: GanttRun[];
  restBlocks: GanttRestBlock[];
  labelOffsets: number[];
  start: number;
  end: number;
  lane: number;
}

interface GanttRowData {
  task: TaskListItem;
  color: string;
  progress: number;
  runs: GanttRun[] | null;
  restBlocks: GanttRestBlock[] | null;
  labelOffsets: number[] | null;
  spanRuns: GanttRun[] | null;
  segments: GanttSegment[] | null;
  rowH: number;
  wbs: string;
  overdue: boolean;
  depBlocked: boolean;
  stageBlocked: boolean;
  metaLabel: string;
  taskHandlers: string;
  taskHandlerNames: string[];
  hasChildStages: boolean;
  depthValue: TaskDepthChoice;
  myStageCount: number;
  hasBlockedPart: boolean;
}

/** 将任务/阶段跨度裁剪到当前时间窗口，作为一个连续条显示 */
function clampSpan(
  start: dayjs.Dayjs,
  end: dayjs.Dayjs,
  windowStart: dayjs.Dayjs,
  windowEnd: dayjs.Dayjs,
  dayW: number
): GanttRun | null {
  if (end.isBefore(windowStart) || start.isAfter(windowEnd)) return null;
  const cs = start.isBefore(windowStart) ? windowStart : start;
  const ce = end.isAfter(windowEnd) ? windowEnd : end;
  const si = cs.diff(windowStart, 'day');
  const ei = ce.diff(windowStart, 'day');
  return {
    left: si * dayW + 3,
    width: Math.max(dayW - 6, (ei - si + 1) * dayW - 6),
    startIndex: si,
    dayCount: ei - si + 1
  };
}

/** 连续条内部标出周末/法定假日对应的列，渲染时叠一层浅色，视觉上仍是一个整块 */
function buildRestBlocks(
  run: GanttRun,
  workdays: boolean[],
  dayW: number
): GanttRestBlock[] {
  const blocks: GanttRestBlock[] = [];
  let restStart = -1;
  for (let i = 0; i < run.dayCount; i += 1) {
    if (!workdays[run.startIndex + i]) {
      if (restStart === -1) restStart = i;
    } else if (restStart !== -1) {
      blocks.push({ left: restStart * dayW - 3, width: (i - restStart) * dayW });
      restStart = -1;
    }
  }
  if (restStart !== -1) {
    blocks.push({ left: restStart * dayW - 3, width: (run.dayCount - restStart) * dayW });
  }
  return blocks;
}

/**
 * 长条名称按周隔周重复：以当前周为基准，周差为偶数的周显示名称（当前周、±2 周…），
 * 周差为奇数的周不显示；覆盖不超过两周的短条只在起点显示一次。
 * 返回相对条左边缘的偏移（px），标签落在该周段内第一个工作日上。
 * weekDiffs / workdays 为按天预计算的数组，避免逐条创建 dayjs 对象。
 */
function buildBarLabels(
  run: GanttRun,
  weekDiffs: number[],
  workdays: boolean[],
  dayW: number
): number[] {
  const weeks: { diff: number; index: number }[] = [];
  let currentDiff: number | null = null;
  for (let i = 0; i < run.dayCount; i += 1) {
    const diff = weekDiffs[run.startIndex + i];
    if (currentDiff === null || diff !== currentDiff) {
      weeks.push({ diff, index: i });
      currentDiff = diff;
    }
  }
  if (weeks.length <= 2) return [5];
  const offsets: number[] = [];
  for (const week of weeks) {
    if (Math.abs(week.diff) % 2 !== 0) continue;
    let index = week.index;
    while (index < run.dayCount) {
      const dayIdx = run.startIndex + index;
      if (workdays[dayIdx] || weekDiffs[dayIdx] !== week.diff) break;
      index += 1;
    }
    offsets.push(Math.min(index, run.dayCount - 1) * dayW + 5);
  }
  if (offsets.length === 0) offsets.push(5);
  return offsets;
}

/** 阶段按层级先序排列：1、1.1、1.1.1、1.2、2、2.1…，同级按 sortOrder */
function sortStagesHierarchically(stages: StageSummary[]): StageSummary[] {
  const byParent = new Map<number | null, StageSummary[]>();
  for (const stage of stages) {
    const key = stage.parentStageId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(stage);
    byParent.set(key, list);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.sortOrder - b.sortOrder);
  const ordered: StageSummary[] = [];
  const walk = (parentId: number | null) => {
    for (const stage of byParent.get(parentId) ?? []) {
      ordered.push(stage);
      walk(stage.id);
    }
  };
  walk(null);
  for (const stage of stages) {
    if (!ordered.includes(stage)) ordered.push(stage);
  }
  return ordered;
}

/** 每个阶段的层级深度：根阶段 1，子阶段 2，孙阶段 3… */
function stageDepthMap(stages: StageSummary[]): Map<number, number> {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const depths = new Map<number, number>();
  const depthOf = (stage: StageSummary): number => {
    const cached = depths.get(stage.id);
    if (cached != null) return cached;
    let depth = 1;
    let cur = stage;
    const seen = new Set<number>();
    while (cur.parentStageId != null && !seen.has(cur.id)) {
      seen.add(cur.id);
      const parent = byId.get(cur.parentStageId);
      if (!parent) break;
      depth += 1;
      cur = parent;
    }
    depths.set(stage.id, depth);
    return depth;
  };
  for (const stage of stages) depthOf(stage);
  return depths;
}

function fmtTipDate(value: string | number | null | undefined, fallback: string): string {
  if (value == null || value === '') return fallback;
  const d = dayjs(value);
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm:ss') : fallback;
}

/** 处理人徽标列表 */
function HandlerBadges({ names }: { names: string[] }) {
  if (names.length === 0) return <>未设置</>;
  return (
    <span className="gantt-tip-handlers">
      {names.map((name, i) => (
        <span className="gantt-tip-badge" key={`${name}-${i}`}>
          {name}
        </span>
      ))}
    </span>
  );
}

/** 甘特条悬浮提示：统一的大字号结构化信息（含备注） */
function GanttTipBody({
  rows,
  note
}: {
  rows: { label: string; value: ReactNode }[];
  note?: string | null;
}) {
  return (
    <div className="gantt-tip-body">
      <div className="gantt-tip-grid">
        {rows.map((row) => (
          <div className="gantt-tip-row" key={row.label}>
            <span className="gantt-tip-label">{row.label}：</span>
            <span className="gantt-tip-value">{row.value}</span>
          </div>
        ))}
      </div>
      {note && note.trim() ? <div className="gantt-tip-note">{note.trim()}</div> : null}
    </div>
  );
}

function TaskTipBody({
  task,
  color,
  progress,
  handlerNames
}: {
  task: TaskListItem;
  color: string;
  progress: number;
  handlerNames: string[];
}) {
  return (
    <GanttTipBody
      rows={[
        {
          label: '任务',
          value: <span className="gantt-tip-strong">{task.title}</span>
        },
        {
          label: '状态',
          value: (
            <span className="gantt-tip-status" style={{ color, background: `${color}1f` }}>
              {TASK_STATUS_LABEL[task.status] ?? task.status}
            </span>
          )
        },
        {
          label: '进度',
          value: <span className="gantt-tip-badge gantt-tip-progress">{progress}%</span>
        },
        {
          label: '时间',
          value: `${fmtTipDate(task.startDate, '未设置开始')} ~ ${fmtTipDate(
            task.dueDate,
            '未设置截止'
          )}`
        },
        { label: '处理人', value: <HandlerBadges names={handlerNames} /> },
        ...(task.dependsOnTask
          ? [
              {
                label: '前序任务',
                value: `${task.dependsOnTask.title}（${
                  task.dependsOnTask.status === 'done' ? '已完成' : '未完成'
                }）`
              }
            ]
          : [])
      ]}
      note={task.description}
    />
  );
}

function StageTipBody({ task, seg }: { task: TaskListItem; seg: GanttSegment }) {
  return (
    <GanttTipBody
      rows={[
        {
          label: '任务',
          value: <span className="gantt-tip-strong">{task.title}</span>
        },
        {
          label: '阶段',
          value: (
            <span className="gantt-tip-stage">
              {seg.number ? `${seg.number} ` : ''}
              {seg.label}
            </span>
          )
        },
        {
          label: '状态',
          value: (
            <span className="gantt-tip-status" style={{ color: seg.color, background: `${seg.color}1f` }}>
              {seg.statusLabel}
            </span>
          )
        },
        {
          label: '进度',
          value: <span className="gantt-tip-badge gantt-tip-progress">{seg.progress}%</span>
        },
        {
          label: '时间',
          value: `${dayjs(seg.start).format('YYYY-MM-DD')} ~ ${dayjs(seg.end).format(
            'YYYY-MM-DD'
          )}`
        },
        { label: '处理人', value: <HandlerBadges names={seg.handlerNames} /> }
      ]}
      note={seg.note}
    />
  );
}

interface GanttRowViewProps {
  row: GanttRowData;
  dayW: number;
  dayCount: number;
  showTip: boolean;
  hoveredKey: string | null;
  effectiveView: 'task' | 'mine';
  routeUser: string | null;
  onOpenTask: (taskId: number, stageId?: number | null) => void;
  onDepthChange: (taskId: number, value: TaskDepthChoice) => void;
  onHover: (rowId: number, kind: 'task' | 'stage', key: string) => void;
  onHoverEnd: () => void;
}

/** 单行甘特（memo）：hover 仅重渲染受影响的行，悬浮提示全局仅挂载 1 个 */
const GanttRowView = memo(function GanttRowView({
  row,
  dayW,
  dayCount,
  showTip,
  hoveredKey,
  effectiveView,
  routeUser,
  onOpenTask,
  onDepthChange,
  onHover,
  onHoverEnd
}: GanttRowViewProps) {
  const { task, color, progress, runs, restBlocks, labelOffsets, spanRuns, segments, rowH } = row;

  const hoverTip = useMemo(() => {
    if (!showTip || !hoveredKey) return null;
    if (runs) {
      const run = runs.find((r) => `${task.id}-${r.left}` === hoveredKey);
      if (run) {
        return {
          anchor: { left: run.left, top: 13, width: run.width, height: 22 },
          content: (
            <TaskTipBody
              task={task}
              color={color}
              progress={progress}
              handlerNames={row.taskHandlerNames}
            />
          )
        };
      }
    }
    if (segments) {
      for (const seg of segments) {
        for (const run of seg.runs) {
          if (`${seg.key}-${run.left}` === hoveredKey) {
            const barH = BAR_HEIGHTS[seg.depth] ?? MIN_BAR_H;
            const barTop = MINE_BAR_TOP + seg.lane * LANE_H + (22 - barH) / 2;
            return {
              anchor: { left: run.left, top: barTop, width: run.width, height: barH },
              content: <StageTipBody task={task} seg={seg} />
            };
          }
        }
      }
    }
    return null;
  }, [showTip, hoveredKey, runs, segments, task, color, progress, row.taskHandlerNames]);

  return (
    <div className="gantt-row" style={{ height: rowH }}>
      <div
        className="gantt-task"
        title={`${task.title}\n当前处理人：${row.taskHandlers}`}
        onClick={() => onOpenTask(task.id)}
      >
        <div className="gantt-task-title-row">
          <div className="gantt-task-title">
            <span className="gantt-wbs-badge">{row.wbs}</span>
            {task.title}
          </div>
          {row.hasChildStages && (
            <span
              className="gantt-task-depth"
              title="该任务的甘特图阶段显示层级"
              onClick={(e) => e.stopPropagation()}
            >
              <Select
                size="small"
                value={row.depthValue}
                options={TASK_DEPTH_OPTIONS}
                onChange={(v: TaskDepthChoice) => onDepthChange(task.id, v)}
                popupMatchSelectWidth={false}
              />
            </span>
          )}
        </div>
        <div className="gantt-task-meta">
          <span
            className="gantt-task-dot"
            style={{ background: task.status === 'done' ? STATUS_HEX.done : color }}
          />
          <span>{task.owner.displayName}</span>
          <span className="gantt-task-sep">·</span>
          {effectiveView === 'mine' ? (
            <>
              <span>
                {routeUser ? '' : '我的'}阶段{' '}
                <span className="gantt-meta-badge">{row.myStageCount || 1}</span> 个
              </span>
              {(row.depBlocked || row.hasBlockedPart) && task.status !== 'done' && (
                <span className="status-badge blocked">阻塞</span>
              )}
            </>
          ) : (row.depBlocked || row.stageBlocked) && task.status !== 'done' ? (
            <span className="status-badge blocked">阻塞</span>
          ) : (
            <span>{row.metaLabel}</span>
          )}
          {row.overdue && <span className="gantt-task-overdue">超期</span>}
          <span className="gantt-task-sep">·</span>
          <span className="gantt-task-progress gantt-meta-badge" title={`进度 ${progress}%`}>
            {progress}%
          </span>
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
            />
          ))}
        {runs
          ? runs.map((run) => (
              <div
                className={`gantt-bar${row.overdue ? ' overdue' : ''}`}
                key={`${task.id}-${run.left}`}
                style={{ left: run.left, width: run.width, background: color }}
                onClick={() => {
                  if (window.getSelection()?.toString()) return;
                  onOpenTask(task.id);
                }}
                onMouseEnter={() => onHover(task.id, 'task', `${task.id}-${run.left}`)}
                onMouseLeave={onHoverEnd}
              >
                {restBlocks?.map((block, i) => (
                  <span
                    className="gantt-bar-rest"
                    key={`rest-${i}`}
                    style={{ left: block.left, width: block.width }}
                  />
                ))}
                <span className="gantt-bar-fill" style={{ width: `${progress}%` }} />
                {labelOffsets?.map((offset, i) => (
                  <span
                    className="gantt-bar-label"
                    key={`label-${i}`}
                    style={{
                      left: offset,
                      maxWidth: `calc(100% - ${offset + 8}px)`
                    }}
                  >
                    {task.status === 'in_progress' ? `${progress}%` : ''}
                    {row.taskHandlers !== '未设置' ? ` ${row.taskHandlers}` : ''}
                  </span>
                ))}
              </div>
            ))
          : segments?.map((seg) => {
              const barH = BAR_HEIGHTS[seg.depth] ?? MIN_BAR_H;
              const barTop = MINE_BAR_TOP + seg.lane * LANE_H + (22 - barH) / 2;
              return seg.runs.map((run) => (
                <div
                  className={`gantt-bar${seg.overdue ? ' overdue' : ''}`}
                  key={`${seg.key}-${run.left}`}
                  style={{
                    left: run.left,
                    width: run.width,
                    top: barTop,
                    height: barH,
                    background: seg.color
                  }}
                  onClick={() => {
                    if (window.getSelection()?.toString()) return;
                    onOpenTask(task.id, seg.stageId);
                  }}
                  onMouseEnter={() => onHover(task.id, 'stage', `${seg.key}-${run.left}`)}
                  onMouseLeave={onHoverEnd}
                >
                  {seg.restBlocks.map((block, i) => (
                    <span
                      className="gantt-bar-rest"
                      key={`rest-${i}`}
                      style={{ left: block.left, width: block.width }}
                    />
                  ))}
                  <span className="gantt-bar-fill" style={{ width: `${seg.progress}%` }} />
                  {seg.labelOffsets.map((offset, i) => (
                    <span
                      className="gantt-bar-label"
                      key={`label-${i}`}
                      style={{
                        left: offset,
                        maxWidth: `calc(100% - ${offset + 8}px)`
                      }}
                    >
                      {seg.number && <span className="gantt-bar-stage-no">{seg.number}</span>}
                      {seg.label}
                      {seg.inProgress ? ` ${seg.progress}%` : ''}
                      {seg.handlers && seg.handlers !== '未设置' ? ` ${seg.handlers}` : ''}
                    </span>
                  ))}
                </div>
              ));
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

export function GanttPage() {
  const { username } = useParams<{ username?: string }>();
  const routeUser = username ?? null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message } = App.useApp();

  const [rangeStart, setRangeStart] = useState(() => dayjs().startOf('month'));
  const [rangeEnd, setRangeEnd] = useState(() => dayjs().endOf('month'));
  const [mode, setMode] = useState<'timeline' | 'resources'>('timeline');
  const [groupId, setGroupId] = useState<number | null>(null);
  const [stageDepth, setStageDepth] = useState<StageDepthChoice>('all');
  const [taskStageDepth, setTaskStageDepth] = useState<Record<number, TaskDepthChoice>>({});
  const [taskId, setTaskId] = useState<number | null>(null);
  const [focusStageId, setFocusStageId] = useState<number | null>(null);
  const [userKeyword, setUserKeyword] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [showTip, setShowTip] = useState(() => localStorage.getItem('gantt-tip') !== '0');
  const userTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resourceRef = useRef<GanttResourceHandle | null>(null);

  useEffect(() => {
    localStorage.setItem('gantt-tip', showTip ? '1' : '0');
  }, [showTip]);

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const isAdmin = me?.role === 'admin';
  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: api.getGroups,
    staleTime: 60000
  });
  const userPreselectApplied = useRef(false);
  // 已进入具体用户视图（含预选重定向完成）后，标记预选已生效
  useEffect(() => {
    if (routeUser) userPreselectApplied.current = true;
  }, [routeUser]);
  useEffect(() => {
    if (!me || isAdmin || userPreselectApplied.current) return;
    if (routeUser || groupId != null) return;
    navigate(`/gantt/${encodeURIComponent(me.username)}`, { replace: true });
  }, [me, isAdmin, routeUser, groupId, navigate]);

  /**
   * 首屏即按“预选自己”查询：预选重定向只负责更新 URL，
   * 数据查询从一开始就使用目标用户，避免先渲染全部任务再切换造成闪烁。
   */
  const preselectUser =
    !userPreselectApplied.current && !isAdmin && me && !routeUser && groupId == null
      ? me.username
      : null;
  const effectiveUser = routeUser ?? preselectUser ?? undefined;
  /** 身份未确定且无筛选条件时暂不请求任务，避免发出“全部任务”查询 */
  const waitingPreselect = !routeUser && groupId == null && !me;

  const { data: searchedUsers = [] } = useQuery({
    queryKey: ['users', userKeyword],
    queryFn: () => api.searchUsers(userKeyword),
    enabled: true
  });

  const userOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of searchedUsers) map.set(u.username, u.displayName);
    if (effectiveUser && !map.has(effectiveUser)) map.set(effectiveUser, effectiveUser);
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [searchedUsers, effectiveUser]);

  const effectiveView = effectiveUser ? 'mine' : 'task';

  const baseWindowStart = useMemo(() => rangeStart.startOf('day'), [rangeStart]);

  const baseDayCount = useMemo(
    () =>
      Math.max(1, rangeEnd.startOf('day').diff(rangeStart.startOf('day'), 'day') + 1),
    [rangeStart, rangeEnd]
  );

  const [containerW, setContainerW] = useState(0);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const scrollElRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    scrollElRef.current = el;
    setScrollEl(el);
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setContainerW(entries[0]?.contentRect.width ?? 0);
    });
    ro.observe(el);
    observerRef.current = ro;
  }, []);

  const rangeFrom = baseWindowStart.format('YYYY-MM-DD HH:mm:ss');
  const rangeTo = baseWindowStart
    .add(baseDayCount - 1, 'day')
    .endOf('day')
    .format('YYYY-MM-DD HH:mm:ss');

  const resourceMode = mode === 'resources';
  // 未指定用户/群组时展示整个项目（资源视图与清空筛选后的甘特视图一致）
  const allScope = resourceMode || (!effectiveUser && groupId == null);
  const { data, isLoading, isError } = useQuery({
    queryKey: [
      'tasks',
      'gantt',
      rangeFrom,
      rangeTo,
      resourceMode ? 'all' : (effectiveUser ?? ''),
      resourceMode ? '' : (groupId ?? '')
    ],
    enabled: !waitingPreselect,
    queryFn: () =>
      api.listTasks({
        page: 1,
        pageSize: 100,
        from: rangeFrom ?? undefined,
        to: rangeTo ?? undefined,
        includeStages: true,
        user: resourceMode ? undefined : effectiveUser,
        group: resourceMode ? undefined : (groupId ?? undefined),
        scope: allScope ? 'all' : undefined
      })
  });

  const items = useMemo(() => data?.items ?? [], [data]);

  const taskWbs = useMemo(() => {
    const map = new Map<number, string>();
    [...items]
      .sort((a, b) => {
        const ka = a.startDate ?? a.createdAt;
        const kb = b.startDate ?? b.createdAt;
        if (ka !== kb) return ka < kb ? -1 : 1;
        return a.id - b.id;
      })
      .forEach((t, i) => map.set(t.id, t.wbs ?? String(i + 1)));
    return map;
  }, [items]);

  const windowStart = baseWindowStart;
  const dayCount = baseDayCount;

  const days = useMemo(
    () => Array.from({ length: dayCount }, (_, i) => windowStart.add(i, 'day')),
    [windowStart, dayCount]
  );

  const windowEnd = useMemo(() => days[days.length - 1].endOf('day'), [days]);

  /** 按天预计算工作日与相对当前周的周差，避免逐条创建 dayjs 对象 */
  const dayMeta = useMemo(() => {
    const todayWeekStart = startOfWeek(dayjs());
    return {
      workdays: days.map((d) => isWorkday(d)),
      weekDiffs: days.map((d) => startOfWeek(d).diff(todayWeekStart, 'week'))
    };
  }, [days]);

  const dayW = useMemo(() => {
    if (containerW <= 0) return MIN_DAY_W;
    return Math.max(MIN_DAY_W, Math.floor((containerW - LEFT_W) / VIEW_DAYS));
  }, [containerW]);

  const rows = useMemo(() => {
    const list: GanttRowData[] = [];
    const now = dayjs();
    for (const t of items) {
      const range = taskRange(t);
      const progress = t.progress;
      const depBlocked =
        !!t.dependsOnTask &&
        t.dependsOnTask.status !== 'done' &&
        !!t.dependsOnTask.dueDate &&
        now.isAfter(dayjs(t.dependsOnTask.dueDate));
      const taskOverdue =
        effectiveView === 'task' &&
        !!t.dueDate &&
        t.status !== 'done' &&
        t.status !== 'revoked' &&
        now.isAfter(dayjs(t.dueDate));
      const color =
        depBlocked && t.status !== 'done'
          ? STATUS_HEX.blocked
          : taskOverdue
            ? STATUS_HEX.overdue
            : (STATUS_BAR_COLOR[t.status] ?? STATUS_BAR_COLOR.todo);

      const spanRun = clampSpan(range.start, range.end, windowStart, windowEnd, dayW);
      if (!spanRun) continue;
      const spanRuns = [spanRun];
      const spanRestBlocks = buildRestBlocks(spanRun, dayMeta.workdays, dayW);

      const stages = sortStagesHierarchically(t.stages ?? []);
      const stageMap = new Map(stages.map((s) => [s.id, s]));
      const stageNumbers = stageNumberMap(stages);
      stages.sort((a, b) =>
        compareWbs(a.wbs ?? stageNumbers.get(a.id), b.wbs ?? stageNumbers.get(b.id))
      );
      const depths = stageDepthMap(stages);
      const hasChildStages = stages.some((s) => s.parentStageId != null);
      const depthOverride = taskStageDepth[t.id];
      const depthChoice: StageDepthChoice =
        depthOverride === undefined || depthOverride === 'inherit'
          ? stageDepth
          : depthOverride;
      const includeByDepth = (s: StageSummary) =>
        depthChoice === 'all' || (depths.get(s.id) ?? 1) <= depthChoice;
      const baseRowH = hasChildStages ? 60 : ROW_H;
      const myStageParts = t.myParticipations.filter((p) => p.stageId != null);
      const myStageIds = new Set(myStageParts.map((p) => p.stageId!));

      const taskHandlerNames = t.participants.map((p) => p.displayName);
      const stageBlocked = (t.stages ?? []).some((s) => {
        if (s.status === 'done') return false;
        const dep =
          s.dependsOnStageId != null ? stageMap.get(s.dependsOnStageId) : undefined;
        return !!dep && dep.status !== 'done' && !!dep.dueDate && now.isAfter(dayjs(dep.dueDate));
      });
      const rowBase = {
        wbs: taskWbs.get(t.id) ?? '',
        overdue: effectiveView === 'task' ? taskOverdue : t.overdue && t.status !== 'done',
        depBlocked,
        stageBlocked,
        metaLabel:
          depBlocked && t.status !== 'done'
            ? '阻塞'
            : t.stageCount > 0
              ? `${t.stageDoneCount}/${t.stageCount} 阶段`
              : t.status === 'done'
                ? '已完成'
                : t.status === 'in_progress'
                  ? '进行中'
                  : '待开始',
        taskHandlers: taskHandlerNames.join(' ') || '未设置',
        taskHandlerNames,
        hasChildStages,
        depthValue: taskStageDepth[t.id] ?? 'inherit',
        myStageCount: myStageParts.length,
        hasBlockedPart: t.myParticipations.some((p) => p.status === 'blocked')
      };

      const buildSegments = (
        include: (s: StageSummary) => boolean,
        resolve: (s: StageSummary) => {
          color: string;
          statusLabel: string;
          progress: number;
          inProgress: boolean;
          overdue: boolean;
        }
      ): GanttSegment[] => {
        const segments: GanttSegment[] = [];
        stages.forEach((s) => {
          if (!include(s)) return;
          const dep =
            s.dependsOnStageId != null ? stageMap.get(s.dependsOnStageId) : undefined;
          const rawStart =
            s.startDate ?? dep?.dueDate ?? t.dependsOnTask?.dueDate ?? t.startDate ?? t.createdAt;
          const rawEnd = s.dueDate ?? t.dueDate ?? t.createdAt;
          let sStart = dayjs(rawStart).startOf('day');
          let sEnd = dayjs(rawEnd).startOf('day');
          if (!sStart.isValid() || !sEnd.isValid()) return;
          if (sEnd.isBefore(sStart)) [sStart, sEnd] = [sEnd, sStart];
          const run = clampSpan(sStart, sEnd, windowStart, windowEnd, dayW);
          if (!run) return;
          const info = resolve(s);
          const stageNo = stageNumbers.get(s.id);
          const wbsNo = s.wbs ?? (stageNo ? `${taskWbs.get(t.id) ?? ''}.${stageNo}` : '');
          segments.push({
            key: `${t.id}-${s.id}`,
            stageId: s.id,
            number: wbsNo,
            depth: depths.get(s.id) ?? 1,
            color: info.color,
            label: s.name,
            note: s.note ?? '',
            statusLabel: info.statusLabel,
            progress: info.progress,
            inProgress: info.inProgress,
            overdue: info.overdue,
            handlers: (s.participants ?? []).map((p) => p.displayName).join(' ') || '未设置',
            handlerNames: (s.participants ?? []).map((p) => p.displayName),
            runs: [run],
            restBlocks: buildRestBlocks(run, dayMeta.workdays, dayW),
            labelOffsets: buildBarLabels(run, dayMeta.weekDiffs, dayMeta.workdays, dayW),
            start: sStart.valueOf(),
            end: sEnd.valueOf(),
            lane: 0
          });
        });
        return segments;
      };

      const assignLanes = (segments: GanttSegment[]): number => {
        const laneEnds: number[] = [];
        for (const seg of segments) {
          let lane = laneEnds.findIndex((end) => end <= seg.start);
          if (lane === -1) {
            lane = laneEnds.length;
            laneEnds.push(seg.end);
          } else {
            laneEnds[lane] = seg.end;
          }
          seg.lane = lane;
        }
        return laneEnds.length;
      };

      if (effectiveView === 'task') {
        if (stages.length === 0) {
          list.push({
            task: t,
            ...rowBase,
            color,
            progress,
            runs: spanRuns,
            restBlocks: spanRestBlocks,
            labelOffsets: buildBarLabels(spanRun, dayMeta.weekDiffs, dayMeta.workdays, dayW),
            spanRuns: null,
            segments: null,
            rowH: ROW_H
          });
          continue;
        }
        const segments = buildSegments(
          includeByDepth,
          (s) => {
            const dep =
              s.dependsOnStageId != null ? stageMap.get(s.dependsOnStageId) : undefined;
            const blocked =
              !!dep &&
              dep.status !== 'done' &&
              !!dep.dueDate &&
              now.isAfter(dayjs(dep.dueDate));
            const overdue =
              !!s.dueDate && s.status !== 'done' && now.isAfter(dayjs(s.dueDate));
            return {
              color: blocked
                ? STATUS_HEX.blocked
                : overdue
                  ? STATUS_HEX.overdue
                  : (STAGE_STATUS_COLOR[s.status] ?? STAGE_STATUS_COLOR.pending),
              statusLabel: blocked
                ? '阻塞'
                : overdue
                  ? '超期'
                  : (STAGE_STATUS_LABEL[s.status] ?? s.status),
              progress: s.progress,
              inProgress: s.status === 'in_progress',
              overdue: overdue && !blocked
            };
          }
        );
        if (segments.length === 0) {
          list.push({
            task: t,
            ...rowBase,
            color,
            progress,
            runs: spanRuns,
            restBlocks: spanRestBlocks,
            labelOffsets: buildBarLabels(spanRun, dayMeta.weekDiffs, dayMeta.workdays, dayW),
            spanRuns: null,
            segments: null,
            rowH: baseRowH
          });
          continue;
        }
        const laneCount = assignLanes(segments);
        const rowH = Math.max(baseRowH, MINE_BAR_TOP + laneCount * LANE_H + 4);
        list.push({
          task: t,
          ...rowBase,
          color,
          progress,
          runs: null,
          restBlocks: null,
          labelOffsets: null,
          spanRuns,
          segments,
          rowH
        });
        continue;
      }

      const segments = buildSegments(
        (s) => myStageIds.has(s.id) && includeByDepth(s),
        (s) => {
          const part = myStageParts.find((p) => p.stageId === s.id);
          const status = part?.status ?? 'pending';
          const overdue =
            !!s.dueDate && s.status !== 'done' && now.isAfter(dayjs(s.dueDate));
          return {
            color: MY_STATUS_COLOR[status],
            statusLabel: MY_STATUS_LABEL[status],
            progress: s.progress,
            inProgress: status === 'in_progress',
            overdue
          };
        }
      );

      if (stages.length === 0) {
        const part = t.myParticipations.find((p) => p.stageId == null);
        if (!part) continue;
        segments.push({
          key: `${t.id}-all`,
          stageId: null,
          number: '',
          depth: 1,
          color: MY_STATUS_COLOR[part.status],
          label: '全程参与',
          note: t.description ?? '',
          statusLabel: MY_STATUS_LABEL[part.status],
          progress: t.progress,
          inProgress: part.status === 'in_progress',
          overdue: false,
          handlers: t.participants.map((p) => p.displayName).join(' ') || '未设置',
          handlerNames: t.participants.map((p) => p.displayName),
          runs: spanRuns,
          restBlocks: spanRestBlocks,
          labelOffsets: buildBarLabels(spanRun, dayMeta.weekDiffs, dayMeta.workdays, dayW),
          start: range.start.valueOf(),
          end: range.end.valueOf(),
          lane: 0
        });
      }
      if (segments.length === 0) continue;
      const laneCount = assignLanes(segments);
      const rowH = Math.max(baseRowH, MINE_BAR_TOP + laneCount * LANE_H + 4);
      list.push({
        task: t,
        ...rowBase,
        color,
        progress,
        runs: null,
        restBlocks: null,
        labelOffsets: null,
        spanRuns,
        segments,
        rowH
      });
    }
    list.sort((a, b) => {
      const cmp = compareWbs(taskWbs.get(a.task.id), taskWbs.get(b.task.id));
      if (cmp !== 0) return cmp;
      const created = dayjs(a.task.createdAt).valueOf() - dayjs(b.task.createdAt).valueOf();
      return created !== 0 ? created : a.task.id - b.task.id;
    });
    return list;
  }, [items, taskWbs, dayMeta, windowStart, windowEnd, effectiveView, dayW, stageDepth, taskStageDepth]);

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

  const todayIndex = days.findIndex((d) => d.isSame(dayjs(), 'day'));

  const rangeScrollKey = useRef('');

  const [hover, setHover] = useState<{ rowId: number; kind: 'task' | 'stage'; key: string } | null>(
    null
  );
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
    (rowId: number, kind: 'task' | 'stage', key: string) => {
      if (!showTip || scrollingRef.current) return;
      if (hoverHideTimer.current) {
        window.clearTimeout(hoverHideTimer.current);
        hoverHideTimer.current = null;
      }
      if (hoverShowTimer.current) window.clearTimeout(hoverShowTimer.current);
      hoverShowTimer.current = window.setTimeout(() => {
        hoverShowTimer.current = null;
        setHover({ rowId, kind, key });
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

  const scrollingRef = useScrollingClass(scrollEl, { onScrollStart: clearHover });


  /**
   * 自定义区间：每天宽度保持与两周视图一致，默认滚动定位到当前周（区间包含当前周时显示当前周+下一周），
   * 其余情况从区间起点开始，之后可左右滑动浏览整个区间。
   */
  useEffect(() => {
    const el = scrollElRef.current;
    if (!el || containerW <= 0 || isLoading || rows.length === 0) return;
    const key = `${rangeStart.valueOf()}-${rangeEnd.valueOf()}`;
    if (rangeScrollKey.current === key) return;
    rangeScrollKey.current = key;
    const start = rangeStart.startOf('day');
    const end = rangeEnd.startOf('day');
    const weekStart = startOfWeek(dayjs());
    const weekEnd = weekStart.add(6, 'day');
    if (end.isBefore(weekStart) || start.isAfter(weekEnd)) {
      el.scrollTo({ left: 0 });
      return;
    }
    const anchorDay = weekStart.isBefore(start) ? start : weekStart;
    el.scrollTo({ left: Math.max(0, anchorDay.diff(start, 'day') * dayW) });
  }, [rangeStart, rangeEnd, dayW, containerW, isLoading, rows.length]);

  const shift = (dir: -1 | 1) => {
    scrollElRef.current?.scrollBy({ left: dir * VIEW_DAYS * dayW, behavior: 'smooth' });
  };

  const goToday = () => {
    const today = dayjs().startOf('day');
    const start = rangeStart.startOf('day');
    const end = rangeEnd.startOf('day');
    if (!today.isBefore(start) && !today.isAfter(end)) {
      if (mode === 'resources') {
        resourceRef.current?.goToday();
        return;
      }
      const offset = today.diff(start, 'day') * dayW;
      const visibleW = Math.max(0, containerW - LEFT_W);
      scrollElRef.current?.scrollTo({
        left: Math.max(0, offset - (visibleW - dayW) / 2),
        behavior: 'smooth'
      });
      return;
    }
    const span = dayCount;
    const newStart = today.subtract(Math.floor((span - 1) / 2), 'day');
    setRangeStart(newStart);
    setRangeEnd(newStart.add(span - 1, 'day'));
  };

  const changeRange = (vals: [dayjs.Dayjs | null, dayjs.Dayjs | null] | null) => {
    const start = vals?.[0];
    const end = vals?.[1];
    if (!start || !end) return;
    let s = start.startOf('day');
    let e = end.startOf('day');
    if (e.isBefore(s)) [s, e] = [e, s];
    if (e.diff(s, 'day') > 365) {
      e = s.add(365, 'day');
      message.warning('自定义区间最长支持 366 天');
    }
    setRangeStart(s);
    setRangeEnd(e);
  };

  const openTask = useCallback((id: number, stageId: number | null = null) => {
    setTaskId(id);
    setFocusStageId(stageId);
  }, []);

  const closeTask = () => {
    setTaskId(null);
    setFocusStageId(null);
  };

  const handleDepthChange = useCallback((taskIdValue: number, value: TaskDepthChoice) => {
    setTaskStageDepth((prev) => ({ ...prev, [taskIdValue]: value }));
  }, []);

  const exportExcel = async () => {
    setExporting(true);
    try {
      const blob = await api.exportTasks();
      downloadBlob(blob, `任务看板-${dayjs().format('YYYY-MM-DD')}.xlsx`);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const tipButton = (
    <Button
      icon={<InfoCircleOutlined />}
      type={showTip ? 'primary' : 'default'}
      title={showTip ? '关闭悬浮提示' : '开启悬浮提示'}
      onClick={() => setShowTip((v) => !v)}
    >
      悬浮提示
    </Button>
  );

  return (
    <div className="gantt-panel">
      <div className="gantt-toolbar">
        <div className="gantt-toolbar-side">
          <Segmented
            value={mode}
            onChange={(v) => startTransition(() => setMode(v as 'timeline' | 'resources'))}
            options={[
              { label: '甘特视图', value: 'timeline' },
              { label: '资源视图', value: 'resources' }
            ]}
          />
          {tipButton}
          {mode === 'timeline' && (
            <Select
              showSearch
              allowClear
              value={groupId != null ? `group:${groupId}` : effectiveUser ? `user:${effectiveUser}` : undefined}
              placeholder="查看成员/群组任务"
              style={{ width: 180 }}
              optionFilterProp="label"
              onSearch={(kw) => {
                if (userTimer.current) clearTimeout(userTimer.current);
                userTimer.current = setTimeout(() => setUserKeyword(kw.trim()), 250);
              }}
              onChange={(v?: string) => {
                if (!v) {
                  // 用户主动清空筛选：保持“整个项目”视图，不再自动预选自己
                  userPreselectApplied.current = true;
                  setGroupId(null);
                  navigate('/gantt');
                  return;
                }
                if (v.startsWith('group:')) {
                  setGroupId(Number(v.slice(6)));
                  navigate('/gantt');
                } else if (v.startsWith('user:')) {
                  setGroupId(null);
                  navigate(`/gantt/${encodeURIComponent(v.slice(5))}`);
                }
              }}
              options={[
                ...(groups.length > 0
                  ? [
                      {
                        label: '群组',
                        options: groups.map((g) => ({
                          value: `group:${g.id}`,
                          label: `群组 · ${g.name}`
                        }))
                      }
                    ]
                  : []),
                ...(userOptions.length > 0

                  ? [
                      {
                        label: '成员',
                        options: userOptions.map((o) => ({
                          value: `user:${o.value}`,
                          label: o.label
                        }))
                      }
                    ]
                  : [])
              ]}
            />
          )}
        </div>
        <div className="gantt-toolbar-actions">
          {mode === 'resources' ? (
            <Space.Compact>
              <Button
                icon={<MinusOutlined />}
                title="缩小"
                onClick={() => resourceRef.current?.zoomOut()}
              />
              <Button onClick={goToday}>今天</Button>
              <Button
                icon={<PlusOutlined />}
                title="放大"
                onClick={() => resourceRef.current?.zoomIn()}
              />
            </Space.Compact>
          ) : (
            <Space.Compact>
              <Button
                icon={<LeftOutlined />}
                title={`向前滑动 ${VIEW_DAYS} 天`}
                onClick={() => shift(-1)}
              />
              <Button onClick={goToday}>今天</Button>
              <Button
                icon={<RightOutlined />}
                title={`向后滑动 ${VIEW_DAYS} 天`}
                onClick={() => shift(1)}
              />
            </Space.Compact>
          )}
          <DatePicker.RangePicker
            allowClear={false}
            allowEmpty={false}
            value={[rangeStart, rangeEnd]}
            onChange={(vals) =>
              changeRange(vals as [dayjs.Dayjs | null, dayjs.Dayjs | null] | null)
            }
            placeholder={['开始日期', '结束日期']}
            style={{ width: 240 }}
          />
          <Button
            icon={<DownloadOutlined />}
            onClick={exportExcel}
            loading={exporting}
            title="导出当前可见任务为 Excel"
          >
            导出
          </Button>
          <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)} title="从 Excel 导入任务">
            导入
          </Button>
        </div>
      </div>

      {isLoading || waitingPreselect ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : isError ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            effectiveUser
              ? `未找到用户「${effectiveUser}」，或加载失败`
              : groupId != null
                ? '群组任务加载失败，请稍后重试'
                : '加载失败，请稍后重试'
          }
          style={{ padding: '60px 0' }}
        />
      ) : mode === 'resources' ? (
        <GanttResourceView
          ref={resourceRef}
          tasks={items}
          groups={groups}
          windowStart={windowStart}
          dayCount={dayCount}
          showTip={showTip}
          onOpenTask={openTask}
        />
      ) : rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            effectiveUser
              ? `当前时间窗口内暂无「${effectiveUser}」的任务`
              : effectiveView === 'task'
                ? '当前时间窗口内暂无带时间的任务'
                : '当前时间窗口内暂无我的任务'
          }
          style={{ padding: '60px 0' }}
        />
      ) : (
        <div className="gantt-scroll" ref={scrollRef}>
          <div className="gantt-inner" style={{ width: LEFT_W + dayCount * dayW }}>
            <div className="gantt-sticky-head">
              <div className="gantt-header">
              <div className="gantt-corner">
                <span>任务</span>
                <Badge
                  className="gantt-corner-count"
                  size="small"
                  count={rows.length}
                  title={`当前显示 ${rows.length} 个任务`}
                />
                <span className="gantt-corner-depth" title="所有任务的甘特图阶段显示层级">
                  <Select
                    size="small"
                    value={stageDepth}
                    options={STAGE_DEPTH_OPTIONS}
                    onChange={(v: StageDepthChoice) => setStageDepth(v)}
                    popupMatchSelectWidth={false}
                  />
                </span>
              </div>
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
              <div className="gantt-corner gantt-corner-sub">
                <div className="gantt-corner-legend">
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
              {todayIndex >= 0 && (
                <div
                  className="gantt-today-band"
                  style={{ left: LEFT_W + todayIndex * dayW, width: dayW }}
                />
              )}
              {rows.map((row) => (
                <GanttRowView
                  key={row.task.id}
                  row={row}
                  dayW={dayW}
                  dayCount={dayCount}
                  showTip={showTip}
                  hoveredKey={hover && hover.rowId === row.task.id ? hover.key : null}
                  effectiveView={effectiveView}
                  routeUser={effectiveUser ?? null}
                  onOpenTask={openTask}
                  onDepthChange={handleDepthChange}
                  onHover={handleHover}
                  onHoverEnd={handleHoverEnd}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {taskId != null && (
        <TaskDetailDrawer
          taskId={taskId}
          open
          onClose={closeTask}
          focusStageId={focusStageId}
        />
      )}
      <TaskImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['tasks'] });
          queryClient.invalidateQueries({ queryKey: ['task'] });
        }}
      />
    </div>
  );
}
