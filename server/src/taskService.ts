import { db, formatDateTime, nowStr, normalizeDateTime, audit, transaction } from './db.js';
import type { SQLInputValue } from 'node:sqlite';
import { sendToUsers } from './sse.js';
import { createNotification } from './notificationService.js';
import { addDays, countWorkdays, parseDate, startOfDay } from './workday.js';
import {
  AppError,
  type ApiUser,
  type HistoryDto,
  type HistoryRow,
  type MyParticipationDto,
  type MyStatus,
  type ParticipantDto,
  type ParticipationRow,
  type Priority,
  type StageDto,
  type StageRow,
  type StageStatus,
  type TaskDetailDto,
  type TaskDependencyRef,
  type TaskListItemDto,
  type TaskRow,
  type TaskStatus,
  type UserRow
} from './types.js';

const PRIORITIES: Priority[] = ['low', 'medium', 'high', 'urgent'];
const MY_STATUSES: MyStatus[] = ['pending', 'in_progress', 'done', 'blocked'];

function assert(cond: unknown, status: number, message: string, errorCode?: string): asserts cond {
  if (!cond) throw new AppError(status, message, errorCode);
}

function toApiUser(row: Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_color'>): ApiUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarColor: row.avatar_color
  };
}

function computeOverdue(deadline: string | null, status: string, now = nowStr()): boolean {
  return !!deadline && status !== 'done' && now > deadline;
}

function uniqueNumbers(list: unknown): number[] {
  if (!Array.isArray(list)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const v of list) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function userExists(id: number): boolean {
  return !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
}

function isAdminUser(id: number): boolean {
  const row = db.prepare('SELECT role FROM users WHERE id = ?').get(id) as
    | { role: string }
    | undefined;
  return row?.role === 'admin';
}

const HOURS_PER_WORKDAY = 8;
const MAX_STAGE_HOURS = 100000;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** 展示用进度：精确值向下取整；只有精确值达到 100 才展示 100 */
export function floorProgress(value: number): number {
  if (value >= 100 - 1e-9) return 100;
  return Math.max(0, Math.min(99, Math.floor(value + 1e-9)));
}

/** 解析叶子阶段工时：留空返回 null（回退工作日×8），允许 0 与 1 位小数 */
export function parseHours(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  assert(Number.isFinite(n) && n >= 0, 400, '工时需为不小于 0 的数字');
  const rounded = Math.round(n * 10) / 10;
  assert(rounded <= MAX_STAGE_HOURS, 400, `工时不能超过 ${MAX_STAGE_HOURS} 小时`);
  return rounded;
}

interface StageTree {
  byId: Map<number, StageRow>;
  childrenByParent: Map<number, StageRow[]>;
  parentIds: Set<number>;
  roots: StageRow[];
  ancestorsOf: (stageId: number) => number[];
  depthOf: (stageId: number) => number;
}

function buildStageTree(stages: StageRow[]): StageTree {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const childrenByParent = new Map<number, StageRow[]>();
  for (const s of stages) {
    if (s.parent_stage_id == null) continue;
    const list = childrenByParent.get(s.parent_stage_id) ?? [];
    list.push(s);
    childrenByParent.set(s.parent_stage_id, list);
  }
  const parentIds = new Set(childrenByParent.keys());
  const roots = stages.filter((s) => s.parent_stage_id == null);
  const ancestorsOf = (stageId: number): number[] => {
    const out: number[] = [];
    const seen = new Set<number>([stageId]);
    let cur = byId.get(stageId);
    while (cur?.parent_stage_id != null) {
      const parent = byId.get(cur.parent_stage_id);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      out.push(parent.id);
      cur = parent;
    }
    return out;
  };
  const depthOf = (stageId: number): number => ancestorsOf(stageId).length;
  return { byId, childrenByParent, parentIds, roots, ancestorsOf, depthOf };
}

/** 工时留空时的兜底：阶段/任务日期跨度内工作日 × 8，缺日期按 1 个工作日 */
function stageFallbackHours(stage: StageRow, task: TaskRow, tree: StageTree): number {
  const dep = stage.depends_on_stage_id != null ? tree.byId.get(stage.depends_on_stage_id) : undefined;
  const depDue = dep?.due_date ? parseDate(dep.due_date.slice(0, 10)) : null;
  const taskStart = task.start_date ? parseDate(task.start_date.slice(0, 10)) : null;
  const taskEnd = task.due_date ? parseDate(task.due_date.slice(0, 10)) : null;
  const stageStart = stage.start_date ? parseDate(stage.start_date.slice(0, 10)) : null;
  const start = stageStart ?? (depDue ? addDays(depDue, 1) : taskStart);
  const end = stage.due_date ? parseDate(stage.due_date.slice(0, 10)) : taskEnd;
  if (start && end) {
    return Math.max(1, countWorkdays(startOfDay(start), addDays(startOfDay(end), 1))) * HOURS_PER_WORKDAY;
  }
  return HOURS_PER_WORKDAY;
}

/** 阶段总工时：叶子取手工工时或兜底，父阶段为直接子阶段之和（只读） */
function stageTotalHours(
  stage: StageRow,
  task: TaskRow,
  tree: StageTree,
  memo: Map<number, number>
): number {
  const cached = memo.get(stage.id);
  if (cached != null) return cached;
  const children = tree.childrenByParent.get(stage.id) ?? [];
  let value: number;
  if (children.length > 0) {
    value = children.reduce((sum, child) => sum + stageTotalHours(child, task, tree, memo), 0);
  } else {
    value = stage.estimated_hours != null ? stage.estimated_hours : stageFallbackHours(stage, task, tree);
  }
  memo.set(stage.id, value);
  return value;
}

interface StageProgressCalc {
  task: TaskRow;
  tree: StageTree;
  partsByStage: Map<number, { status: string }[]>;
  hoursMemo: Map<number, number>;
  progressMemo: Map<number, number>;
}

function leafProgressPrecise(stage: StageRow, parts: { status: string }[]): number {
  if (parts.length === 0) {
    if (stage.status === 'done' || stage.progress >= 100) return 100;
    return stage.progress > 0 ? stage.progress : 0;
  }
  const done = parts.filter((p) => p.status === 'done').length;
  if (done === 0 && stage.progress > 0) {
    // 尚无人完成时保留导入的历史进度（参与人可能已置为进行中）
    return stage.progress;
  }
  return (done / parts.length) * 100;
}

/** 阶段精确进度：叶子按完成人数比例，父阶段按直接子阶段工时加权（全 0 时按数量平均） */
function stageProgressPrecise(stage: StageRow, calc: StageProgressCalc): number {
  const cached = calc.progressMemo.get(stage.id);
  if (cached != null) return cached;
  const children = calc.tree.childrenByParent.get(stage.id) ?? [];
  let value: number;
  if (children.length === 0) {
    value = leafProgressPrecise(stage, calc.partsByStage.get(stage.id) ?? []);
  } else {
    let totalWeight = 0;
    let weighted = 0;
    for (const child of children) {
      const weight = stageTotalHours(child, calc.task, calc.tree, calc.hoursMemo);
      totalWeight += weight;
      weighted += stageProgressPrecise(child, calc) * weight;
    }
    value =
      totalWeight > 0
        ? weighted / totalWeight
        : children.reduce((sum, child) => sum + stageProgressPrecise(child, calc), 0) / children.length;
  }
  calc.progressMemo.set(stage.id, value);
  return value;
}

/** 阶段已完成工时（精确值） */
function stageDoneHours(stage: StageRow, calc: StageProgressCalc): number {
  const children = calc.tree.childrenByParent.get(stage.id) ?? [];
  if (children.length > 0) {
    return children.reduce((sum, child) => sum + stageDoneHours(child, calc), 0);
  }
  return (
    (leafProgressPrecise(stage, calc.partsByStage.get(stage.id) ?? []) / 100) *
    stageTotalHours(stage, calc.task, calc.tree, calc.hoursMemo)
  );
}

/** 任务精确进度：有阶段按根阶段工时加权，无阶段按全程参与人完成比例或手动 0/100 */
function taskProgressPrecise(
  task: TaskRow,
  stages: StageRow[],
  tree: StageTree,
  partsByStage: Map<number, { status: string }[]>,
  taskParts: { status: string }[]
): number {
  if (stages.length === 0) {
    if (taskParts.length > 0) {
      const done = taskParts.filter((p) => p.status === 'done').length;
      return (done / taskParts.length) * 100;
    }
    return task.status === 'done' ? 100 : 0;
  }
  const calc: StageProgressCalc = {
    task,
    tree,
    partsByStage,
    hoursMemo: new Map(),
    progressMemo: new Map()
  };
  let totalWeight = 0;
  let weighted = 0;
  for (const root of tree.roots) {
    const weight = stageTotalHours(root, task, tree, calc.hoursMemo);
    totalWeight += weight;
    weighted += stageProgressPrecise(root, calc) * weight;
  }
  if (totalWeight > 0) return weighted / totalWeight;
  return (
    tree.roots.reduce((sum, root) => sum + stageProgressPrecise(root, calc), 0) / tree.roots.length
  );
}

interface StagePermissions {
  privileged: boolean;
  isParent: (stageId: number) => boolean;
  isMilestone: (stageId: number) => boolean;
  canManageSubtree: (stageId: number) => boolean;
  canEditParticipants: (stageId: number) => boolean;
  canDelete: (stageId: number) => boolean;
  canForceComplete: (stageId: number) => boolean;
  canMarkMilestone: (stageId: number) => boolean;
}

/** 阶段权限：发布者/管理员全量；父阶段管理人管理整个子树，但不能改自己阶段的管理人名单 */
function buildStagePermissions(
  task: TaskRow,
  me: number,
  tree: StageTree,
  stagePartCounts: Map<number, number>,
  myStageIds: Set<number>,
  isAdmin: boolean
): StagePermissions {
  const privileged = task.owner_id === me || isAdmin;
  const isParent = (stageId: number) => tree.parentIds.has(stageId);
  const isManagerOf = (stageId: number) => isParent(stageId) && myStageIds.has(stageId);
  const hasManagerAncestor = (stageId: number) =>
    tree.ancestorsOf(stageId).some((ancestorId) => isManagerOf(ancestorId));
  const canManageSubtree = (stageId: number) =>
    privileged || isManagerOf(stageId) || hasManagerAncestor(stageId);
  const isMilestone = (stageId: number) =>
    !isParent(stageId) && (stagePartCounts.get(stageId) ?? 0) === 0;
  return {
    privileged,
    isParent,
    isMilestone,
    canManageSubtree,
    canEditParticipants: (stageId: number) =>
      privileged || (!isParent(stageId) && hasManagerAncestor(stageId)),
    canDelete: (stageId: number) => canManageSubtree(stageId) && !isParent(stageId),
    canForceComplete: (stageId: number) => privileged || canManageSubtree(stageId),
    canMarkMilestone: (stageId: number) => isMilestone(stageId) && canManageSubtree(stageId)
  };
}

interface ManageContext {
  task: TaskRow;
  stages: StageRow[];
  tree: StageTree;
  parts: ParticipationRow[];
  partsByStage: Map<number, ParticipationRow[]>;
  taskParts: ParticipationRow[];
  permissions: StagePermissions;
}

/** 加载任务阶段树、参与记录与当前用户的阶段权限 */
function loadManageContext(task: TaskRow, me: number): ManageContext {
  const stages = db
    .prepare('SELECT * FROM task_stages WHERE task_id = ? ORDER BY sort_order, id')
    .all(task.id) as unknown as StageRow[];
  const tree = buildStageTree(stages);
  const parts = db
    .prepare('SELECT * FROM participations WHERE task_id = ? ORDER BY stage_id IS NOT NULL, stage_id, id')
    .all(task.id) as unknown as ParticipationRow[];
  const partsByStage = new Map<number, ParticipationRow[]>();
  const taskParts: ParticipationRow[] = [];
  const stagePartCounts = new Map<number, number>();
  const myStageIds = new Set<number>();
  for (const p of parts) {
    if (p.stage_id == null) {
      taskParts.push(p);
      continue;
    }
    const list = partsByStage.get(p.stage_id) ?? [];
    list.push(p);
    partsByStage.set(p.stage_id, list);
    stagePartCounts.set(p.stage_id, (stagePartCounts.get(p.stage_id) ?? 0) + 1);
    if (p.user_id === me) myStageIds.add(p.stage_id);
  }
  const permissions = buildStagePermissions(
    task,
    me,
    tree,
    stagePartCounts,
    myStageIds,
    isAdminUser(me)
  );
  return { task, stages, tree, parts, partsByStage, taskParts, permissions };
}

function collectSubtreeStageIds(tree: StageTree, stageId: number): Set<number> {
  const ids = new Set<number>();
  const queue = [stageId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (ids.has(id)) continue;
    ids.add(id);
    for (const child of tree.childrenByParent.get(id) ?? []) queue.push(child.id);
  }
  return ids;
}

interface ForceDependency {
  type: 'task' | 'stage';
  id: number;
  title?: string;
  name?: string;
  status: string;
  fromStage?: string;
}

/** 收集强制完成会忽略的未完成依赖（子树外阶段依赖、任务前序） */
function collectForceDependencies(
  task: TaskRow,
  tree: StageTree,
  subtreeIds: Set<number>
): ForceDependency[] {
  const issues: ForceDependency[] = [];
  if (task.depends_on_task_id != null) {
    const dep = db
      .prepare('SELECT id, title, status, deleted_at FROM tasks WHERE id = ?')
      .get(task.depends_on_task_id) as
      | { id: number; title: string; status: TaskStatus; deleted_at: string | null }
      | undefined;
    if (dep && !dep.deleted_at && dep.status !== 'done') {
      issues.push({ type: 'task', id: dep.id, title: dep.title, status: dep.status });
    }
  }
  for (const stageId of subtreeIds) {
    const stage = tree.byId.get(stageId);
    if (!stage || stage.depends_on_stage_id == null) continue;
    if (subtreeIds.has(stage.depends_on_stage_id)) continue;
    const dep = tree.byId.get(stage.depends_on_stage_id);
    if (!dep || dep.status !== 'done') {
      issues.push({
        type: 'stage',
        id: dep?.id ?? stage.depends_on_stage_id,
        name: dep?.name ?? '(已删除阶段)',
        status: dep?.status ?? 'missing',
        fromStage: stage.name
      });
    }
  }
  return issues;
}

export function relatedUserIds(taskId: number, excludeUserId?: number): Set<number> {
  const rows = db
    .prepare('SELECT DISTINCT user_id FROM participations WHERE task_id = ?')
    .all(taskId) as { user_id: number }[];
  const set = new Set(rows.map((r) => r.user_id));
  const owner = db.prepare('SELECT owner_id FROM tasks WHERE id = ?').get(taskId) as
    | { owner_id: number }
    | undefined;
  if (owner) set.add(owner.owner_id);
  if (excludeUserId) set.delete(excludeUserId);
  return set;
}

/** 获取用户可见的任务（active 或自己发布的 revoked），不可见返回 null */
export function getTaskForUser(taskId: number, userId: number): TaskRow | null {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!task || task.deleted_at) return null;
  if (task.owner_id === userId) return task;
  if (task.status === 'revoked') return null;
  const part = db
    .prepare('SELECT 1 FROM participations WHERE task_id = ? AND user_id = ?')
    .get(taskId, userId);
  return part ? task : null;
}

/** 管理操作获取任务：管理员可跨任务操作，其余按发布/参与关系校验 */
function getTaskForManage(taskId: number, userId: number): TaskRow | null {
  if (isAdminUser(userId)) {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
    return task && !task.deleted_at ? task : null;
  }
  return getTaskForUser(taskId, userId);
}

/** 只读获取任务：登录用户可查看未撤销任务详情（供个人甘特分享页），撤销任务仅发布者可见 */
export function getTaskForRead(taskId: number, userId: number): TaskRow | null {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!task || task.deleted_at) return null;
  if (task.status === 'revoked' && task.owner_id !== userId) return null;
  return task;
}

interface TaskDependencyRow {
  id: number;
  title: string;
  status: TaskStatus;
  due_date: string | null;
  deleted_at: string | null;
}

/** 批量加载前序任务引用（供列表/详情返回，避免 N+1） */
function loadDependencyRows(depIds: number[]): Map<number, TaskDependencyRow> {
  const map = new Map<number, TaskDependencyRow>();
  if (depIds.length === 0) return map;
  const placeholders = depIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, title, status, due_date, deleted_at FROM tasks WHERE id IN (${placeholders})`
    )
    .all(...depIds) as unknown as TaskDependencyRow[];
  for (const row of rows) map.set(row.id, row);
  return map;
}

function toDependencyRef(row: TaskDependencyRow | undefined): TaskDependencyRef | null {
  if (!row || row.deleted_at) return null;
  return { id: row.id, title: row.title, status: row.status, dueDate: row.due_date };
}

/** 前序任务未完成且已超期 → 后继任务的待处理成员读时派生为「阻塞」 */
function isDependencyOverdue(dep: TaskDependencyRef | null, now = nowStr()): boolean {
  return !!dep && dep.status !== 'done' && !!dep.dueDate && now > dep.dueDate;
}

/** 校验任务级串行依赖：存在、未删除/撤销、无环；返回规范化后的前序任务 ID */
function resolveTaskDependency(raw: unknown, selfId: number | null): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const depId = Number(raw);
  assert(Number.isInteger(depId) && depId > 0, 400, '前序任务 ID 不合法');
  if (selfId != null) assert(depId !== selfId, 400, '任务不能依赖自身');
  const dep = db
    .prepare('SELECT id, status, deleted_at, depends_on_task_id FROM tasks WHERE id = ?')
    .get(depId) as
    | {
        id: number;
        status: TaskStatus;
        deleted_at: string | null;
        depends_on_task_id: number | null;
      }
    | undefined;
  assert(dep && !dep.deleted_at, 400, '前序任务不存在或已删除');
  assert(dep!.status !== 'revoked', 400, '前序任务已撤销，不能作为依赖');
  const seen = new Set<number>([depId]);
  let cursor = dep!.depends_on_task_id;
  let hops = 0;
  while (cursor != null) {
    if (selfId != null && cursor === selfId) {
      throw new AppError(400, '任务依赖不能形成环', 'TASK_DEPENDENCY_CYCLE');
    }
    assert(!seen.has(cursor), 400, '任务依赖链已存在环，无法设置', 'TASK_DEPENDENCY_CYCLE');
    seen.add(cursor);
    hops += 1;
    assert(hops <= 100, 400, '任务依赖链过深');
    const next = db
      .prepare('SELECT depends_on_task_id FROM tasks WHERE id = ?')
      .get(cursor) as { depends_on_task_id: number | null } | undefined;
    cursor = next?.depends_on_task_id ?? null;
  }
  return depId;
}

/** 回退已完成阶段前校验：所有直接/间接后继串行阶段必须仍为 pending */
function assertStageReopenAllowed(taskId: number, stage: StageRow): void {
  const rows = db
    .prepare('SELECT id, name, status, depends_on_stage_id FROM task_stages WHERE task_id = ?')
    .all(taskId) as unknown as StageRow[];
  const children = new Map<number, StageRow[]>();
  for (const s of rows) {
    if (s.depends_on_stage_id == null) continue;
    const list = children.get(s.depends_on_stage_id) ?? [];
    list.push(s);
    children.set(s.depends_on_stage_id, list);
  }
  const queue = [...(children.get(stage.id) ?? [])];
  const seen = new Set<number>([stage.id]);
  while (queue.length > 0) {
    const child = queue.shift()!;
    if (seen.has(child.id)) continue;
    seen.add(child.id);
    if (child.status !== 'pending') {
      throw new AppError(
        409,
        `后续串行阶段「${child.name}」已开始或完成，不能回退当前阶段`,
        'STAGE_REOPEN_BLOCKED'
      );
    }
    queue.push(...(children.get(child.id) ?? []));
  }
}

/** 回退已完成任务前校验：不得存在已开始/完成的下游依赖任务 */
function assertTaskReopenAllowed(taskId: number): void {
  const dep = db
    .prepare(
      `SELECT id, title FROM tasks
       WHERE depends_on_task_id = ? AND deleted_at IS NULL
         AND status NOT IN ('todo', 'revoked')
       LIMIT 1`
    )
    .get(taskId) as { id: number; title: string } | undefined;
  if (dep) {
    throw new AppError(
      409,
      `依赖该任务的任务「${dep.title}」已开始，不能回退已完成状态`,
      'TASK_REOPEN_BLOCKED'
    );
  }
}

function loadTaskBundle(
  taskIds: number[],
  me: number,
  includeStages = false,
  adminAll = false
): Map<number, TaskListItemDto> {
  const result = new Map<number, TaskListItemDto>();
  if (taskIds.length === 0) return result;
  const now = nowStr();

  const placeholders = taskIds.map(() => '?').join(',');
  const taskRows = db
    .prepare(
      `SELECT t.*, u.display_name AS owner_display_name, u.username AS owner_username,
              u.avatar_color AS owner_avatar_color
       FROM tasks t JOIN users u ON u.id = t.owner_id
       WHERE t.id IN (${placeholders})`
    )
    .all(...taskIds) as unknown as (TaskRow & {
    owner_display_name: string;
    owner_username: string;
    owner_avatar_color: string;
  })[];

  const stageRows = db
    .prepare(`SELECT * FROM task_stages WHERE task_id IN (${placeholders}) ORDER BY sort_order, id`)
    .all(...taskIds) as unknown as StageRow[];

  const depIds = [
    ...new Set(
      taskRows
        .map((t) => t.depends_on_task_id)
        .filter((v): v is number => typeof v === 'number' && v > 0)
    )
  ];
  const depRows = loadDependencyRows(depIds);

  const partRows = db
    .prepare(
      `SELECT p.id, p.task_id, p.user_id, p.stage_id, p.status, p.status_changed_at,
              p.overdue_reason, u.display_name, u.username, u.avatar_color
       FROM participations p
       JOIN users u ON u.id = p.user_id
       WHERE p.task_id IN (${placeholders})
       ORDER BY p.stage_id IS NOT NULL, p.stage_id, p.id`
    )
    .all(...taskIds) as unknown as (ParticipationRow & {
    display_name: string;
    username: string;
    avatar_color: string;
    stage_name: string | null;
  })[];

  const stagesByTask = new Map<number, StageRow[]>();
  for (const s of stageRows) {
    const list = stagesByTask.get(s.task_id) ?? [];
    list.push(s);
    stagesByTask.set(s.task_id, list);
  }
  const stageNameById = new Map<number, string>();
  for (const s of stageRows) stageNameById.set(s.id, s.name);
  for (const p of partRows) {
    p.stage_name = p.stage_id != null ? (stageNameById.get(p.stage_id) ?? null) : null;
  }
  const partsByTask = new Map<number, typeof partRows>();
  for (const p of partRows) {
    const list = partsByTask.get(p.task_id) ?? [];
    list.push(p);
    partsByTask.set(p.task_id, list);
  }

  for (const task of taskRows) {
    const stages = stagesByTask.get(task.id) ?? [];
    const parts = partsByTask.get(task.id) ?? [];
    const stageMap = new Map(stages.map((s) => [s.id, s]));
    const depRef = toDependencyRef(
      task.depends_on_task_id != null ? depRows.get(task.depends_on_task_id) : undefined
    );
    const taskDepBlocked = isDependencyOverdue(depRef, now);

    const myParticipations: MyParticipationDto[] = parts
      .filter((p) => p.user_id === me)
      .map((p) => {
        const stage = p.stage_id != null ? stageMap.get(p.stage_id) : undefined;
        const deadline = stage?.due_date ?? task.due_date;
        const depStage =
          stage?.depends_on_stage_id != null ? stageMap.get(stage.depends_on_stage_id) : undefined;
        const depStageDeadline = depStage ? (depStage.due_date ?? task.due_date) : null;
        const stageDepBlocked =
          !!depStage &&
          depStage.status !== 'done' &&
          !!depStageDeadline &&
          now > depStageDeadline;
        const blockedByDependency =
          p.status === 'pending' && (taskDepBlocked || stageDepBlocked);
        return {
          id: p.id,
          stageId: p.stage_id,
          stageName: p.stage_name,
          status: blockedByDependency ? 'blocked' : p.status,
          statusChangedAt: p.status_changed_at,
          overdueReason: p.overdue_reason,
          overdue: computeOverdue(deadline, p.status, now),
          deadline,
          blockedByDependency
        };
      });

    const seenUsers = new Set<number>();
    const participants: ApiUser[] = [];
    const taskParticipants: ApiUser[] = [];
    for (const p of parts) {
      if (!seenUsers.has(p.user_id)) {
        seenUsers.add(p.user_id);
        participants.push({
          id: p.user_id,
          username: p.username,
          displayName: p.display_name,
          avatarColor: p.avatar_color
        });
      }
      if (p.stage_id == null && !taskParticipants.some((u) => u.id === p.user_id)) {
        taskParticipants.push({
          id: p.user_id,
          username: p.username,
          displayName: p.display_name,
          avatarColor: p.avatar_color
        });
      }
    }

    const stageParticipants = new Map<number, ApiUser[]>();
    for (const p of parts) {
      if (p.stage_id == null) continue;
      const list = stageParticipants.get(p.stage_id) ?? [];
      if (!list.some((u) => u.id === p.user_id)) {
        list.push({
          id: p.user_id,
          username: p.username,
          displayName: p.display_name,
          avatarColor: p.avatar_color
        });
      }
      stageParticipants.set(p.stage_id, list);
    }

    const isOwner = task.owner_id === me;
    const metrics = computeProgressMetrics(task, stages, parts);
    const parentIds = new Set(
      stages.map((s) => s.parent_stage_id).filter((v): v is number => v != null)
    );
    const leafStages = stages.filter((s) => !parentIds.has(s.id));
    const myOverdue =
      myParticipations.some((p) => p.overdue) ||
      (isOwner &&
        myParticipations.length === 0 &&
        !!task.due_date &&
        task.status !== 'done' &&
        now > task.due_date);
    const adminOverdue =
      adminAll &&
      !!task.due_date &&
      task.status !== 'done' &&
      now > task.due_date;

    result.set(task.id, {
      id: task.id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      status: task.status,
      owner: {
        id: task.owner_id,
        username: task.owner_username,
        displayName: task.owner_display_name,
        avatarColor: task.owner_avatar_color
      },
      dueDate: task.due_date,
      startDate: task.start_date,
      progress: stages.length > 0 ? metrics.progress : task.progress,
      progressDoneHours: metrics.doneHours,
      progressTotalHours: metrics.totalHours,
      wbs: task.wbs,
      overdue: myOverdue || adminOverdue,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
      revokedAt: task.revoked_at,
      isOwner,
      dependsOnTaskId: task.depends_on_task_id,
      dependsOnTask: depRef,
      myParticipations,
      stageCount: stages.length > 0 ? leafStages.length : 0,
      stageDoneCount: leafStages.filter((s) => s.status === 'done').length,
      participantCount: seenUsers.size,
      participants,
      taskParticipants,
      ...(includeStages
        ? {
            stages: stages.map((s) => ({
              id: s.id,
              name: s.name,
              note: s.note,
              sortOrder: s.sort_order,
              status: s.status,
              dueDate: s.due_date,
              startDate: s.start_date,
              progress: s.progress,
              wbs: s.wbs,
              dependsOnStageId: s.depends_on_stage_id,
              parentStageId: s.parent_stage_id,
              participants: stageParticipants.get(s.id) ?? []
            }))
          }
        : {})
    });
  }

  return result;
}

export interface ListTasksOptions {
  role?: 'owner' | 'participant' | 'all';
  status?: MyStatus | 'all';
  keyword?: string;
  page: number;
  pageSize: number;
  revokedOnly?: boolean;
  from?: string | null;
  to?: string | null;
  includeStages?: boolean;
  /** 指定登录名：按该用户的可见范围与参与状态返回（用于个人甘特分享页） */
  user?: string;
  /** 指定群组：返回群组成员的发布/参与任务（用于甘特群组视图） */
  group?: number;
  /** 管理员视角：查看全部任务（未指定 user 时生效） */
  isAdmin?: boolean;
  /** 团队视角：普通用户也可查看全部任务（用于资源视图，未指定 user 时生效） */
  scope?: 'all';
}

export function listTasks(
  me: number,
  opts: ListTasksOptions
): { items: TaskListItemDto[]; total: number; page: number; pageSize: number } {
  let ownerId = me;
  let viewingUser = false;
  if (opts.user) {
    const target = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(opts.user) as { id: number } | undefined;
    assert(target, 404, `用户「${opts.user}」不存在`);
    ownerId = target!.id;
    viewingUser = true;
  }
  const groupId = opts.group != null ? Number(opts.group) : null;
  if (groupId != null) {
    const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(groupId);
    assert(group, 404, '群组不存在');
  }
  const groupFilter = groupId != null && !opts.user;
  const adminAll = !!opts.isAdmin && !viewingUser && !groupFilter;
  const teamAll = (adminAll || opts.scope === 'all') && !viewingUser && !groupFilter;

  const where: string[] = ['t.deleted_at IS NULL'];
  const params: Record<string, SQLInputValue> = {};
  const usesMe =
    !!opts.revokedOnly ||
    (!teamAll && !groupFilter) ||
    opts.role === 'owner' ||
    opts.role === 'participant' ||
    (!!opts.status && opts.status !== 'all');
  if (usesMe) params.me = ownerId;

  if (opts.revokedOnly) {
    where.push("t.status = 'revoked'", 't.owner_id = :me');
  } else {
    where.push("t.status <> 'revoked'");
    if (!teamAll && !groupFilter) {
      where.push(
        '(t.owner_id = :me OR t.id IN (SELECT task_id FROM participations WHERE user_id = :me))'
      );
    }
    if (groupFilter) {
      where.push(
        `(t.owner_id IN (SELECT user_id FROM group_members WHERE group_id = :group)
          OR t.id IN (SELECT task_id FROM participations
                      WHERE user_id IN (SELECT user_id FROM group_members WHERE group_id = :group)))`
      );
      params.group = groupId;
    }
  }

  if (opts.role === 'owner') where.push('t.owner_id = :me');
  if (opts.role === 'participant') {
    where.push('t.id IN (SELECT task_id FROM participations WHERE user_id = :me)');
  }
  if (opts.status && opts.status !== 'all') {
    where.push(
      't.id IN (SELECT task_id FROM participations WHERE user_id = :me AND status = :mystatus)'
    );
    params.mystatus = opts.status;
  }
  if (opts.keyword) {
    where.push("t.title LIKE :kw ESCAPE '\\'");
    params.kw = `%${opts.keyword.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  }
  const from = normalizeDateTime(opts.from);
  const to = normalizeDateTime(opts.to);
  if (from) {
    where.push('COALESCE(t.due_date, t.start_date, t.created_at) >= :from');
    params.from = from;
  }
  if (to) {
    where.push('COALESCE(t.start_date, t.due_date, t.created_at) <= :to');
    params.to = to;
  }

  const whereSql = where.join(' AND ');
  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE ${whereSql}`).get(params) as { n: number }
  ).n;

  const page = Math.max(1, opts.page);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize));
  const rows = db
    .prepare(
      `SELECT t.id FROM tasks t WHERE ${whereSql}
       ORDER BY t.updated_at DESC, t.id DESC LIMIT :limit OFFSET :offset`
    )
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as { id: number }[];

  const bundle = loadTaskBundle(
    rows.map((r) => r.id),
    ownerId,
    !!opts.includeStages,
    adminAll
  );
  const items = rows.map((r) => bundle.get(r.id)!).filter(Boolean);
  return { items, total, page, pageSize };
}

/** 管理员全局任务统计（不含已撤销 / 已删除） */
export function getAdminTaskStats(): {
  total: number;
  pending: number;
  in_progress: number;
  done: number;
  blocked: number;
  overdue: number;
} {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN t.status = 'todo' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN t.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
         SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS done,
         SUM(CASE WHEN t.status <> 'done'
                  AND t.depends_on_task_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM tasks d
                              WHERE d.id = t.depends_on_task_id
                                AND d.deleted_at IS NULL
                                AND d.status <> 'done'
                                AND d.due_date IS NOT NULL
                                AND d.due_date < :now)
                  THEN 1 ELSE 0 END) AS blocked,
         SUM(CASE WHEN t.status <> 'done' AND t.due_date IS NOT NULL AND t.due_date < :now
                  THEN 1 ELSE 0 END) AS overdue
       FROM tasks t
       WHERE t.deleted_at IS NULL AND t.status <> 'revoked'`
    )
    .get({ now: nowStr() }) as {
    total: number;
    pending: number | null;
    in_progress: number | null;
    done: number | null;
    blocked: number | null;
    overdue: number | null;
  };
  return {
    total: row.total,
    pending: row.pending ?? 0,
    in_progress: row.in_progress ?? 0,
    done: row.done ?? 0,
    blocked: row.blocked ?? 0,
    overdue: row.overdue ?? 0
  };
}

/**
 * 顶栏待办徽标计数（轻量接口）。
 * 与前端 AppLayout 原逻辑保持一致：取当前用户可见的前 100 个任务（updated_at 倒序），
 * 按「我的参与状态聚合（含依赖阻塞派生）」统计 pending + blocked 数量；管理员按任务 status=todo 统计。
 * 相比拉取 100 条完整任务（含阶段/参与人）可显著降低 CPU 与网络开销。
 */
export function getBadgeCount(me: number, isAdmin: boolean): { pending: number } {
  if (isAdmin) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT t.status FROM tasks t
           WHERE t.deleted_at IS NULL AND t.status <> 'revoked'
           ORDER BY t.updated_at DESC, t.id DESC LIMIT 100
         ) WHERE status = 'todo'`
      )
      .get() as { n: number };
    return { pending: row.n };
  }

  const tasks = db
    .prepare(
      `SELECT t.id, t.status, t.due_date, t.depends_on_task_id,
              d.status AS dep_status, d.due_date AS dep_due_date
       FROM tasks t
       LEFT JOIN tasks d ON d.id = t.depends_on_task_id
       WHERE t.deleted_at IS NULL AND t.status <> 'revoked'
         AND (t.owner_id = :me OR t.id IN (SELECT task_id FROM participations WHERE user_id = :me))
       ORDER BY t.updated_at DESC, t.id DESC
       LIMIT 100`
    )
    .all({ me }) as unknown as {
    id: number;
    status: string;
    due_date: string | null;
    depends_on_task_id: number | null;
    dep_status: string | null;
    dep_due_date: string | null;
  }[];
  if (tasks.length === 0) return { pending: 0 };

  const ids = tasks.map((t) => t.id);
  const placeholders = ids.map(() => '?').join(',');
  const stages = db
    .prepare(
      `SELECT id, task_id, status, due_date, depends_on_stage_id
       FROM task_stages WHERE task_id IN (${placeholders})`
    )
    .all(...ids) as unknown as {
    id: number;
    task_id: number;
    status: string;
    due_date: string | null;
    depends_on_stage_id: number | null;
  }[];
  const parts = db
    .prepare(
      `SELECT task_id, stage_id, status FROM participations
       WHERE user_id = ? AND task_id IN (${placeholders})`
    )
    .all(me, ...ids) as unknown as {
    task_id: number;
    stage_id: number | null;
    status: string;
  }[];

  const now = nowStr();
  const stagesByTask = new Map<number, typeof stages>();
  for (const s of stages) {
    const list = stagesByTask.get(s.task_id) ?? [];
    list.push(s);
    stagesByTask.set(s.task_id, list);
  }
  const partsByTask = new Map<number, typeof parts>();
  for (const p of parts) {
    const list = partsByTask.get(p.task_id) ?? [];
    list.push(p);
    partsByTask.set(p.task_id, list);
  }

  let pending = 0;
  for (const task of tasks) {
    const taskStages = stagesByTask.get(task.id) ?? [];
    const stageMap = new Map(taskStages.map((s) => [s.id, s]));
    const taskDepBlocked =
      !!task.dep_status &&
      task.dep_status !== 'done' &&
      !!task.dep_due_date &&
      now > task.dep_due_date;

    const my = (partsByTask.get(task.id) ?? []).map((p) => {
      if (p.status !== 'pending') return p.status;
      const stage = p.stage_id != null ? stageMap.get(p.stage_id) : undefined;
      const depStage =
        stage?.depends_on_stage_id != null ? stageMap.get(stage.depends_on_stage_id) : undefined;
      const depDeadline = depStage ? (depStage.due_date ?? task.due_date) : null;
      const stageDepBlocked =
        !!depStage && depStage.status !== 'done' && !!depDeadline && now > depDeadline;
      return taskDepBlocked || stageDepBlocked ? 'blocked' : 'pending';
    });

    let status: MyStatus | null = null;
    if (my.length > 0) {
      if (my.every((s) => s === 'done')) status = 'done';
      else if (my.some((s) => s === 'blocked')) status = 'blocked';
      else if (my.some((s) => s === 'in_progress')) status = 'in_progress';
      else if (my.some((s) => s === 'done')) status = 'in_progress';
      else status = 'pending';
    } else if (task.status === 'done') {
      status = 'done';
    } else if (taskDepBlocked) {
      status = 'blocked';
    } else if (task.status === 'in_progress') {
      status = 'in_progress';
    } else {
      status = 'pending';
    }
    if (status === 'pending' || status === 'blocked') pending += 1;
  }
  return { pending };
}

export type MonthlyScope = 'me' | 'all';

export interface MonthlyStatDto {
  month: string;
  label: string;
  created: number;
  completed: number;
  onTime: number;
  overdueDone: number;
  dueTotal: number;
  dueDone: number;
}

export interface MonthlyStatsDto {
  scope: MonthlyScope;
  previous: MonthlyStatDto;
  current: MonthlyStatDto;
}

/** 月度任务完成情况：上月与当月，支持个人任务/全部任务 */
export function getMonthlyStats(me: number, scope: MonthlyScope): MonthlyStatsDto {
  const now = new Date();
  const monthRange = (offset: number) => {
    const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 1);
    const month = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`;
    return {
      month,
      label: `${start.getFullYear()} 年 ${start.getMonth() + 1} 月`,
      start: formatDateTime(start),
      end: formatDateTime(end),
      startDate: `${month}-01`,
      endDate: `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-01`
    };
  };

  const scopeSql =
    scope === 'all'
      ? '1 = 1'
      : '(t.owner_id = :me OR t.id IN (SELECT task_id FROM participations WHERE user_id = :me))';

  const query = (range: ReturnType<typeof monthRange>): MonthlyStatDto => {
    const params: Record<string, string | number> = {
      start: range.start,
      end: range.end,
      startDate: range.startDate,
      endDate: range.endDate
    };
    if (scope !== 'all') params.me = me;
    const row = db
      .prepare(
        `SELECT
           SUM(CASE WHEN t.created_at >= :start AND t.created_at < :end THEN 1 ELSE 0 END) AS created,
           SUM(CASE WHEN t.completed_at >= :start AND t.completed_at < :end AND t.status = 'done'
                    THEN 1 ELSE 0 END) AS completed,
           SUM(CASE WHEN t.completed_at >= :start AND t.completed_at < :end AND t.status = 'done'
                     AND (t.due_date IS NULL OR substr(t.completed_at, 1, 10) <= substr(t.due_date, 1, 10))
                    THEN 1 ELSE 0 END) AS onTime,
           SUM(CASE WHEN t.completed_at >= :start AND t.completed_at < :end AND t.status = 'done'
                     AND t.due_date IS NOT NULL
                     AND substr(t.completed_at, 1, 10) > substr(t.due_date, 1, 10)
                    THEN 1 ELSE 0 END) AS overdueDone,
           SUM(CASE WHEN substr(t.due_date, 1, 10) >= :startDate
                     AND substr(t.due_date, 1, 10) < :endDate THEN 1 ELSE 0 END) AS dueTotal,
           SUM(CASE WHEN substr(t.due_date, 1, 10) >= :startDate
                     AND substr(t.due_date, 1, 10) < :endDate AND t.status = 'done'
                    THEN 1 ELSE 0 END) AS dueDone
         FROM tasks t
         WHERE t.deleted_at IS NULL AND t.status <> 'revoked' AND ${scopeSql}`
      )
      .get(params) as Record<string, number | null>;
    return {
      month: range.month,
      label: range.label,
      created: row.created ?? 0,
      completed: row.completed ?? 0,
      onTime: row.onTime ?? 0,
      overdueDone: row.overdueDone ?? 0,
      dueTotal: row.dueTotal ?? 0,
      dueDone: row.dueDone ?? 0
    };
  };

  return { scope, previous: query(monthRange(-1)), current: query(monthRange(0)) };
}

export function getTaskDetail(taskId: number, me: number, isAdmin = false): TaskDetailDto | null {
  const task = getTaskForRead(taskId, me);
  if (!task) return null;
  const base = loadTaskBundle([taskId], me, false, isAdmin).get(taskId);
  if (!base) return null;

  const stageRows = db
    .prepare('SELECT * FROM task_stages WHERE task_id = ? ORDER BY sort_order, id')
    .all(taskId) as unknown as StageRow[];
  const partRows = db
    .prepare(
      `SELECT p.*, u.display_name, u.username, u.avatar_color, s.name AS stage_name
       FROM participations p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN task_stages s ON s.id = p.stage_id
       WHERE p.task_id = ?
       ORDER BY p.stage_id IS NOT NULL, p.stage_id, p.id`
    )
    .all(taskId) as unknown as (ParticipationRow & {
    display_name: string;
    username: string;
    avatar_color: string;
    stage_name: string | null;
  })[];

  const stageMap = new Map(stageRows.map((s) => [s.id, s]));
  const taskDepBlocked = isDependencyOverdue(base.dependsOnTask);
  const participants: ParticipantDto[] = partRows.map((p) => {
    const stage = p.stage_id != null ? stageMap.get(p.stage_id) : undefined;
    const deadline = stage?.due_date ?? task.due_date;
    const depStage =
      stage?.depends_on_stage_id != null ? stageMap.get(stage.depends_on_stage_id) : undefined;
    const depStageDeadline = depStage ? (depStage.due_date ?? task.due_date) : null;
    const stageDepBlocked =
      !!depStage && depStage.status !== 'done' && !!depStageDeadline && nowStr() > depStageDeadline;
    const blockedByDependency = p.status === 'pending' && (taskDepBlocked || stageDepBlocked);
    return {
      id: p.id,
      userId: p.user_id,
      displayName: p.display_name,
      username: p.username,
      avatarColor: p.avatar_color,
      stageId: p.stage_id,
      stageName: p.stage_name,
      status: blockedByDependency ? 'blocked' : p.status,
      statusChangedAt: p.status_changed_at,
      overdueReason: p.overdue_reason,
      overdue: computeOverdue(deadline, p.status),
      isMe: p.user_id === me,
      autoCompleted: p.auto_completed === 1,
      blockedByDependency
    };
  });

  const stageNameById = new Map(stageRows.map((s) => [s.id, s.name]));
  const tree = buildStageTree(stageRows);
  const myStageIds = new Set(
    partRows.filter((p) => p.user_id === me && p.stage_id != null).map((p) => p.stage_id!)
  );
  const stagePartCounts = new Map<number, number>();
  for (const p of partRows) {
    if (p.stage_id == null) continue;
    stagePartCounts.set(p.stage_id, (stagePartCounts.get(p.stage_id) ?? 0) + 1);
  }
  const isAdminView = isAdmin || isAdminUser(me);
  const permissions = buildStagePermissions(
    task,
    me,
    tree,
    stagePartCounts,
    myStageIds,
    isAdminView
  );
  const hoursMemo = new Map<number, number>();
  const stages: StageDto[] = stageRows.map((s) => ({
    id: s.id,
    name: s.name,
    note: s.note,
    sortOrder: s.sort_order,
    status: s.status,
    dueDate: s.due_date,
    startDate: s.start_date,
    progress: s.progress,
    wbs: s.wbs,
    estimatedHours: s.estimated_hours,
    totalHours: round1(stageTotalHours(s, task, tree, hoursMemo)),
    overdue: !!s.due_date && s.status !== 'done' && nowStr() > s.due_date,
    isParent: permissions.isParent(s.id),
    isMilestone: permissions.isMilestone(s.id),
    canManage: permissions.canManageSubtree(s.id),
    canEditInfo: permissions.canManageSubtree(s.id),
    canEditParticipants: permissions.canEditParticipants(s.id),
    canAddChild: permissions.canManageSubtree(s.id),
    canDelete: permissions.canDelete(s.id),
    canForceComplete: permissions.canForceComplete(s.id),
    canMarkMilestone: permissions.canMarkMilestone(s.id),
    canBulkStatus: permissions.canManageSubtree(s.id),
    dependsOnStageId: s.depends_on_stage_id,
    dependsOnStageName:
      s.depends_on_stage_id != null ? (stageNameById.get(s.depends_on_stage_id) ?? null) : null,
    parentStageId: s.parent_stage_id,
    parentStageName:
      s.parent_stage_id != null ? (stageNameById.get(s.parent_stage_id) ?? null) : null,
    participants: participants.filter((p) => p.stageId === s.id)
  }));

  const canManage = permissions.privileged;
  return {
    ...base,
    canManage,
    canForceComplete: canManage,
    canMarkComplete:
      canManage && task.status !== 'revoked' && stageRows.length === 0 && partRows.every((p) => p.stage_id != null),
    canBulkStatus: canManage,
    stages,
    participations: participants
  };
}

export interface StageInput {
  id?: number;
  name: string;
  note?: string | null;
  dueDate?: string | null;
  startDate?: string | null;
  estimatedHours?: number | string | null;
  /** 导入时的 Excel WBS 编号（如 3.2.1），用于展示与导出 */
  wbs?: string | null;
  /** 导入时写入的初始进度（0-100），后续仍由状态规则重算 */
  progress?: number | string | null;
  dependsOnIndex?: number | null;
  parentIndex?: number | null;
  participants?: number[];
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  priority?: string;
  startDate?: string | null;
  dueDate?: string | null;
  /** 工期即估算工时（小时）；留空时按日期跨度兜底 */
  estimatedHours?: number | string | null;
  /** 导入时的 Excel WBS 编号（如 3），用于展示与导出 */
  wbs?: string | null;
  /** @deprecated 进度由状态自动计算，兼容旧客户端时忽略 */
  progress?: number | string | null;
  dependsOnTaskId?: number | null;
  stages?: StageInput[];
  participants?: number[];
}

interface ValidatedStageInput {
  id?: number;
  name: string;
  note: string;
  dueDate: string | null;
  startDate: string | null;
  estimatedHours: number | null;
  wbs: string | null;
  progress: number;
  dependsOnIndex: number | null;
  parentIndex: number | null;
  participants: number[];
}

/** 解析导入进度：0-100 整数，留空为 0 */
function parseProgressInput(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  assert(Number.isFinite(n), 400, '进度需为 0-100 的数字');
  return Math.min(100, Math.max(0, Math.round(n)));
}

function validateStageInputs(stages: StageInput[]): ValidatedStageInput[] {
  assert(stages.length <= 100, 400, '阶段数量不能超过 100 个');
  return stages.map((s, index) => {
    const name = String(s?.name ?? '').trim();
    assert(name.length >= 1 && name.length <= 80, 400, '阶段名称长度需为 1-80 个字符');
    const note = String(s?.note ?? '').trim().slice(0, 2000);
    const dueDate = normalizeDateTime(s?.dueDate);
    assert(s?.dueDate == null || s?.dueDate === '' || dueDate !== null, 400, '阶段截止时间格式不正确');
    const startDate = normalizeDateTime(s?.startDate);
    assert(
      s?.startDate == null || s?.startDate === '' || startDate !== null,
      400,
      '阶段开始时间格式不正确'
    );
    assert(!startDate || !dueDate || startDate <= dueDate, 400, '阶段开始时间不能晚于截止时间');
    const estimatedHours = parseHours(s?.estimatedHours);
    const progress = parseProgressInput(s?.progress);
    const wbs = String(s?.wbs ?? '').trim().slice(0, 40) || null;
    let dependsOnIndex: number | null = null;
    const rawDep = s?.dependsOnIndex;
    if (rawDep !== null && rawDep !== undefined) {
      const dep = Number(rawDep);
      assert(
        Number.isInteger(dep) && dep >= 0 && dep < index,
        400,
        '串行依赖必须选择排在前面的阶段'
      );
      dependsOnIndex = dep;
    }
    let parentIndex: number | null = null;
    const rawParent = s?.parentIndex;
    if (rawParent !== null && rawParent !== undefined) {
      const parent = Number(rawParent);
      assert(
        Number.isInteger(parent) && parent >= 0 && parent < index,
        400,
        '父阶段必须选择排在前面的阶段'
      );
      parentIndex = parent;
    }
    if (dependsOnIndex != null) {
      const depRawParent = stages[dependsOnIndex]?.parentIndex;
      const depParent =
        depRawParent === null || depRawParent === undefined ? null : Number(depRawParent);
      assert(depParent === parentIndex, 400, '串行依赖只能选择同一层级的阶段');
    }
    const participants = uniqueNumbers(s?.participants);
    assert(participants.length <= 200, 400, '单个阶段参与者不能超过 200 人');
    for (const uid of participants) assert(userExists(uid), 400, `参与者不存在（ID: ${uid}）`);
    const rawId = Number(s?.id);
    const id = Number.isInteger(rawId) && rawId > 0 ? rawId : undefined;
    return { id, name, note, dueDate, startDate, estimatedHours, wbs, progress, dependsOnIndex, parentIndex, participants };
  });
}

/** 在调用方事务内插入任务/阶段/参与记录；不做审计与 SSE 推送 */
export function insertTaskTx(ownerId: number, input: CreateTaskInput, now: string): number {
  const title = String(input.title ?? '').trim();
  assert(title.length >= 1 && title.length <= 120, 400, '任务标题长度需为 1-120 个字符');
  const description = String(input.description ?? '').trim().slice(0, 5000);
  const priority = (input.priority ?? 'medium') as Priority;
  assert(PRIORITIES.includes(priority), 400, '优先级不合法');
  const startDate = normalizeDateTime(input.startDate);
  assert(input.startDate == null || input.startDate === '' || startDate !== null, 400, '任务开始时间格式不正确');
  const dueDate = normalizeDateTime(input.dueDate);
  assert(input.dueDate == null || input.dueDate === '' || dueDate !== null, 400, '任务截止时间格式不正确');
  assert(!startDate || !dueDate || startDate <= dueDate, 400, '开始时间不能晚于截止时间');
  const estimatedHours = parseHours(input.estimatedHours);
  const wbs = String(input.wbs ?? '').trim().slice(0, 40) || null;
  const dependsOnTaskId = resolveTaskDependency(input.dependsOnTaskId, null);
  const stages = validateStageInputs(Array.isArray(input.stages) ? input.stages : []);
  const participants = uniqueNumbers(input.participants);
  assert(participants.length <= 200, 400, '参与者不能超过 200 人');
  for (const uid of participants) assert(userExists(uid), 400, `参与者不存在（ID: ${uid}）`);

  const info = db
    .prepare(
      `INSERT INTO tasks (title, description, priority, status, owner_id, start_date, due_date, progress, estimated_hours, wbs, depends_on_task_id, created_at, updated_at)
       VALUES (?, ?, ?, 'todo', ?, ?, ?, 0, ?, ?, ?, ?, ?)`
    )
    .run(
      title,
      description,
      priority,
      ownerId,
      startDate,
      dueDate,
      estimatedHours,
      wbs,
      dependsOnTaskId,
      now,
      now
    );
  const taskId = Number(info.lastInsertRowid);

  const parentIndexSet = new Set(
    stages.map((s) => s.parentIndex).filter((v): v is number => v != null)
  );
  const stageIds: number[] = [];
  stages.forEach((s, idx) => {
    const dependsOnStageId =
      s.dependsOnIndex != null ? (stageIds[s.dependsOnIndex] ?? null) : null;
    const parentStageId = s.parentIndex != null ? (stageIds[s.parentIndex] ?? null) : null;
    const si = db
      .prepare(
        `INSERT INTO task_stages (task_id, name, note, sort_order, status, due_date, start_date, progress, estimated_hours, wbs, depends_on_stage_id, parent_stage_id, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        taskId,
        s.name,
        s.note,
        idx,
        s.dueDate,
        s.startDate,
        s.progress,
        parentIndexSet.has(idx) ? null : s.estimatedHours,
        s.wbs,
        dependsOnStageId,
        parentStageId,
        now
      );
    stageIds.push(Number(si.lastInsertRowid));
  });

  const insertPart = db.prepare(
    `INSERT INTO participations (task_id, user_id, stage_id, status, note, status_changed_at, overdue_reason, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', NULL, ?, NULL, ?, ?)`
  );
  for (const uid of participants) insertPart.run(taskId, uid, null, now, now, now);
  stages.forEach((s, idx) => {
    for (const uid of s.participants) insertPart.run(taskId, uid, stageIds[idx], now, now, now);
  });

  return taskId;
}

export function createTask(ownerId: number, input: CreateTaskInput): TaskDetailDto {
  const now = nowStr();
  const taskId = transaction(() => {
    const id = insertTaskTx(ownerId, input, now);
    refreshProgress(id, ownerId);
    return id;
  });

  audit(ownerId, 'create', taskId, { title: String(input.title ?? '').trim() });
  sendToUsers(relatedUserIds(taskId, ownerId), 'task.created', { taskId });
  return getTaskDetail(taskId, ownerId)!;
}

export function updateTask(taskId: number, me: number, input: CreateTaskInput): TaskDetailDto {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  assert(task && !task.deleted_at, 404, '任务不存在');
  assert(task.owner_id === me, 403, '只有发布者可以编辑任务');
  assert(task.status !== 'revoked', 409, '已撤销的任务不可编辑，请先重新发布');

  const title = String(input.title ?? '').trim();
  assert(title.length >= 1 && title.length <= 120, 400, '任务标题长度需为 1-120 个字符');
  const description = String(input.description ?? '').trim().slice(0, 5000);
  const priority = (input.priority ?? 'medium') as Priority;
  assert(PRIORITIES.includes(priority), 400, '优先级不合法');
  const startDate = normalizeDateTime(input.startDate);
  assert(input.startDate == null || input.startDate === '' || startDate !== null, 400, '任务开始时间格式不正确');
  const dueDate = normalizeDateTime(input.dueDate);
  assert(input.dueDate == null || input.dueDate === '' || dueDate !== null, 400, '任务截止时间格式不正确');
  assert(!startDate || !dueDate || startDate <= dueDate, 400, '开始时间不能晚于截止时间');
  const dependsOnTaskId =
    input.dependsOnTaskId === undefined
      ? task!.depends_on_task_id
      : resolveTaskDependency(input.dependsOnTaskId, taskId);
  if (dependsOnTaskId != null) {
    const dep = db
      .prepare('SELECT status FROM tasks WHERE id = ?')
      .get(dependsOnTaskId) as { status: TaskStatus } | undefined;
    assert(
      task!.status === 'todo' || dep?.status === 'done',
      409,
      '当前任务已开始或完成，不能改为依赖未完成的前序任务',
      'TASK_DEPENDENCY_NOT_DONE'
    );
  }
  const stages = validateStageInputs(Array.isArray(input.stages) ? input.stages : []);
  const participants = uniqueNumbers(input.participants);
  assert(participants.length <= 200, 400, '参与者不能超过 200 人');
  for (const uid of participants) assert(userExists(uid), 400, `参与者不存在（ID: ${uid}）`);

  const oldRelated = relatedUserIds(taskId);
  const now = nowStr();
  const parentIndexSet = new Set(
    stages.map((s) => s.parentIndex).filter((v): v is number => v != null)
  );

  transaction(() => {
    db.prepare(
      `UPDATE tasks SET title = ?, description = ?, priority = ?, start_date = ?, due_date = ?, estimated_hours = ?, depends_on_task_id = ?, updated_at = ? WHERE id = ?`
    ).run(
      title,
      description,
      priority,
      startDate,
      dueDate,
      input.estimatedHours === undefined ? task!.estimated_hours : parseHours(input.estimatedHours),
      dependsOnTaskId,
      now,
      taskId
    );

    const existing = db
      .prepare('SELECT * FROM task_stages WHERE task_id = ? ORDER BY sort_order, id')
      .all(taskId) as unknown as StageRow[];
    const existingById = new Map(existing.map((s) => [s.id, s]));
    const keptIds = new Set<number>();

    const insertPart = db.prepare(
      `INSERT INTO participations (task_id, user_id, stage_id, status, note, status_changed_at, overdue_reason, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', NULL, ?, NULL, ?, ?)`
    );

    const syncParticipants = (targetStageId: number | null, userIds: number[]) => {
      const existingParts = (
        targetStageId == null
          ? db.prepare('SELECT * FROM participations WHERE task_id = ? AND stage_id IS NULL').all(taskId)
          : db
              .prepare('SELECT * FROM participations WHERE task_id = ? AND stage_id = ?')
              .all(taskId, targetStageId)
      ) as unknown as ParticipationRow[];
      const keep = new Set(userIds);
      for (const p of existingParts) {
        if (!keep.has(p.user_id)) db.prepare('DELETE FROM participations WHERE id = ?').run(p.id);
      }
      const existingUsers = new Set(existingParts.map((p) => p.user_id));
      for (const uid of userIds) {
        if (!existingUsers.has(uid)) insertPart.run(taskId, uid, targetStageId, now, now, now);
      }
    };

    const resolvedStageIds: number[] = [];
    stages.forEach((s, idx) => {
      const dependsOnStageId =
        s.dependsOnIndex != null ? (resolvedStageIds[s.dependsOnIndex] ?? null) : null;
      let stageId: number;
      if (s.id && existingById.has(s.id)) {
        stageId = s.id;
        keptIds.add(stageId);
        const old = existingById.get(stageId)!;
        if (old.depends_on_stage_id !== dependsOnStageId && dependsOnStageId != null) {
          const depStage = db
            .prepare('SELECT name, status FROM task_stages WHERE id = ?')
            .get(dependsOnStageId) as { name: string; status: string } | undefined;
          assert(
            depStage?.status === 'done' || old.status === 'pending',
            409,
            `阶段「${old.name}」已开始或完成，不能改为依赖未完成的前置阶段「${depStage?.name ?? ''}」`,
            'STAGE_DEPENDENCY_NOT_DONE'
          );
        }
        const parentStageId =
          s.parentIndex != null
            ? (resolvedStageIds[s.parentIndex] ?? null)
            : old.parent_stage_id;
        db.prepare(
          `UPDATE task_stages SET name = ?, note = ?, sort_order = ?, due_date = ?, start_date = ?, estimated_hours = ?, depends_on_stage_id = ?, parent_stage_id = ? WHERE id = ?`
        ).run(
          s.name,
          s.note === '' && s.id ? old.note : s.note,
          idx,
          s.dueDate,
          s.startDate === undefined ? old.start_date : s.startDate,
          parentIndexSet.has(idx) ? null : s.estimatedHours,
          dependsOnStageId,
          parentStageId,
          stageId
        );
      } else {
        const parentStageId =
          s.parentIndex != null ? (resolvedStageIds[s.parentIndex] ?? null) : null;
        const si = db
          .prepare(
            `INSERT INTO task_stages (task_id, name, note, sort_order, status, due_date, start_date, progress, estimated_hours, depends_on_stage_id, parent_stage_id, created_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?, ?, ?)`
          )
          .run(
            taskId,
            s.name,
            s.note,
            idx,
            s.dueDate,
            s.startDate ?? null,
            parentIndexSet.has(idx) ? null : s.estimatedHours,
            dependsOnStageId,
            parentStageId,
            now
          );
        stageId = Number(si.lastInsertRowid);
        keptIds.add(stageId);
      }
      resolvedStageIds.push(stageId);
      syncParticipants(stageId, s.participants);
    });

    for (const s of existing) {
      if (!keptIds.has(s.id)) {
        db.prepare(
          'UPDATE task_stages SET depends_on_stage_id = NULL WHERE task_id = ? AND depends_on_stage_id = ?'
        ).run(taskId, s.id);
        db.prepare('DELETE FROM task_stages WHERE id = ?').run(s.id);
      }
    }

    syncParticipants(null, participants);

    refreshProgress(taskId, me);
  });

  audit(me, 'update', taskId, { title });
  const newRelated = relatedUserIds(taskId);
  for (const uid of oldRelated) newRelated.add(uid);
  newRelated.delete(me);
  sendToUsers(newRelated, 'task.updated', { taskId });
  return getTaskDetail(taskId, me)!;
}

export interface CreateStageInput {
  name: string;
  note?: string | null;
  dueDate?: string | null;
  startDate?: string | null;
  estimatedHours?: number | string | null;
  /** @deprecated 进度由状态自动计算，兼容旧客户端时忽略 */
  progress?: number | string | null;
  dependsOnStageId?: number | null;
  parentStageId?: number | null;
  participants?: number[];
}

export function createStage(taskId: number, me: number, input: CreateStageInput): TaskDetailDto {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  assert(task && !task.deleted_at, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '已撤销的任务不可新增阶段，请先重新发布');

  const count = db
    .prepare('SELECT COUNT(*) AS n FROM task_stages WHERE task_id = ?')
    .get(taskId) as { n: number };
  assert(count.n < 100, 400, '阶段数量不能超过 100 个');

  const parsed = validateStageInputs([
    {
      name: input.name,
      note: input.note,
      dueDate: input.dueDate,
      startDate: input.startDate,
      estimatedHours: input.estimatedHours,
      participants: input.participants
    }
  ])[0];

  const resolveStageRef = (raw: unknown, label: string): number | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    const id = Number(raw);
    assert(Number.isInteger(id) && id > 0, 400, `${label} ID 不合法`);
    const row = db
      .prepare('SELECT id FROM task_stages WHERE id = ? AND task_id = ?')
      .get(id, taskId);
    assert(row, 400, `${label}不存在或不属于该任务`);
    return id;
  };
  const parentStageId = resolveStageRef(input.parentStageId, '父阶段');
  const dependsOnStageId = resolveStageRef(input.dependsOnStageId, '前置阶段');
  assert(
    parentStageId == null || parentStageId !== dependsOnStageId,
    400,
    '父阶段与前置阶段不能是同一阶段'
  );
  if (dependsOnStageId != null) {
    const depRow = db
      .prepare('SELECT parent_stage_id FROM task_stages WHERE id = ?')
      .get(dependsOnStageId) as { parent_stage_id: number | null } | undefined;
    assert(
      (depRow?.parent_stage_id ?? null) === (parentStageId ?? null),
      400,
      '串行依赖只能选择同一层级的阶段'
    );
  }

  const context = loadManageContext(task!, me);
  assert(
    parentStageId != null
      ? context.permissions.canManageSubtree(parentStageId)
      : context.permissions.privileged,
    403,
    parentStageId != null
      ? '只有任务发布者、管理员或父阶段管理人可以新增子阶段'
      : '只有任务发布者或管理员可以新增根阶段',
    'STAGE_CREATE_FORBIDDEN'
  );

  const maxOrder = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max FROM task_stages WHERE task_id = ?')
    .get(taskId) as { max: number };
  const now = nowStr();
  let stageId = 0;
  transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO task_stages (task_id, name, note, sort_order, status, due_date, start_date, progress, estimated_hours, depends_on_stage_id, parent_stage_id, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(
        taskId,
        parsed.name,
        parsed.note,
        maxOrder.max + 1,
        parsed.dueDate,
        parsed.startDate,
        parsed.estimatedHours,
        dependsOnStageId,
        parentStageId,
        now
      );
    stageId = Number(info.lastInsertRowid);
    if (parentStageId != null) {
      db.prepare('UPDATE task_stages SET estimated_hours = NULL WHERE id = ?').run(parentStageId);
    }
    const insertPart = db.prepare(
      `INSERT INTO participations (task_id, user_id, stage_id, status, note, status_changed_at, overdue_reason, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', NULL, ?, NULL, ?, ?)`
    );
    for (const uid of parsed.participants) insertPart.run(taskId, uid, stageId, now, now, now);
    refreshProgress(taskId, me);
  });

  audit(me, 'stage_create', taskId, {
    stageId,
    name: parsed.name,
    parentStageId,
    dependsOnStageId
  });
  sendToUsers(relatedUserIds(taskId, me), 'task.updated', { taskId });
  return getTaskDetail(taskId, me, isAdminUser(me))!;
}

export function revokeTask(taskId: number, me: number): TaskDetailDto {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  assert(task && !task.deleted_at, 404, '任务不存在');
  assert(task.owner_id === me || isAdminUser(me), 403, '只有发布者或管理员可以撤销任务');
  assert(task.status !== 'revoked', 409, '任务已处于撤销状态');

  const now = nowStr();
  db.prepare(
    `UPDATE tasks SET prev_status = status, status = 'revoked', revoked_at = ?, updated_at = ? WHERE id = ?`
  ).run(now, now, taskId);
  audit(me, 'revoke', taskId);
  sendToUsers(relatedUserIds(taskId, me), 'task.revoked', { taskId });
  return getTaskDetail(taskId, me)!;
}

export function republishTask(taskId: number, me: number): TaskDetailDto {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  assert(task && !task.deleted_at, 404, '任务不存在');
  assert(task.owner_id === me, 403, '只有发布者可以重新发布任务');
  assert(task.status === 'revoked', 409, '任务未处于撤销状态');

  const now = nowStr();
  const restored = (task.prev_status as TaskStatus | null) ?? 'todo';
  db.prepare(
    `UPDATE tasks SET status = ?, prev_status = NULL, revoked_at = NULL, updated_at = ? WHERE id = ?`
  ).run(restored, now, taskId);
  audit(me, 'republish', taskId);
  sendToUsers(relatedUserIds(taskId, me), 'task.republished', { taskId });
  return getTaskDetail(taskId, me)!;
}

export function deleteTask(taskId: number, me: number): void {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  assert(task && !task.deleted_at, 404, '任务不存在');
  assert(
    task.owner_id === me || isAdminUser(me),
    403,
    '只有发布者或管理员可以删除任务'
  );
  const now = nowStr();
  transaction(() => {
    db.prepare('UPDATE tasks SET depends_on_task_id = NULL, updated_at = ? WHERE depends_on_task_id = ?').run(
      now,
      taskId
    );
    db.prepare('UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, taskId);
  });
  audit(me, 'delete', taskId);
  sendToUsers(relatedUserIds(taskId, me), 'task.deleted', { taskId });
}

export function updateMyStatus(
  taskId: number,
  me: number,
  stageId: number | null,
  status: string,
  note: string | null | undefined
): TaskDetailDto {
  return updateParticipantStatus(taskId, me, me, stageId, status, note);
}

/** 更新指定成员状态：本人、任务发布者/管理员，或该阶段所属子树的父阶段管理人 */
export function updateParticipantStatus(
  taskId: number,
  actorId: number,
  targetUserId: number,
  stageId: number | null,
  status: string,
  note: string | null | undefined
): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法更新状态');
  const newStatus = status as MyStatus;
  assert(MY_STATUSES.includes(newStatus), 400, '状态不合法');

  const part = (
    stageId == null
      ? db
          .prepare('SELECT * FROM participations WHERE task_id = ? AND user_id = ? AND stage_id IS NULL')
          .get(taskId, targetUserId)
      : db
          .prepare('SELECT * FROM participations WHERE task_id = ? AND user_id = ? AND stage_id = ?')
          .get(taskId, targetUserId, stageId)
  ) as ParticipationRow | undefined;
  assert(part, 404, stageId == null ? '该成员不是任务全程参与者' : '该成员不是该阶段参与者');

  const context = loadManageContext(task!, actorId);
  const canManageTarget =
    part!.stage_id != null
      ? context.permissions.canManageSubtree(part!.stage_id)
      : context.permissions.privileged;
  assert(
    actorId === targetUserId || canManageTarget,
    403,
    '只有本人、任务发布者/管理员或父阶段管理人可以更新该成员状态',
    'NOT_TASK_OWNER'
  );

  let stage: StageRow | undefined;
  if (part!.stage_id != null) {
    stage = db.prepare('SELECT * FROM task_stages WHERE id = ?').get(part!.stage_id) as StageRow | undefined;
  }
  if (
    stage?.depends_on_stage_id != null &&
    (newStatus === 'in_progress' || newStatus === 'done')
  ) {
    const dep = db
      .prepare('SELECT name, status FROM task_stages WHERE id = ?')
      .get(stage.depends_on_stage_id) as { name: string; status: string } | undefined;
    assert(
      dep && dep.status === 'done',
      409,
      dep ? `前置阶段「${dep.name}」尚未完成，当前阶段需串行等待` : '前置阶段不存在，无法开始当前阶段',
      'STAGE_DEPENDENCY_NOT_DONE'
    );
  }
  if (
    task!.depends_on_task_id != null &&
    (newStatus === 'in_progress' || newStatus === 'done')
  ) {
    const dep = db
      .prepare('SELECT title, status FROM tasks WHERE id = ?')
      .get(task!.depends_on_task_id) as { title: string; status: string } | undefined;
    assert(
      dep && dep.status === 'done',
      409,
      dep ? `前序任务「${dep.title}」尚未完成，当前任务需串行等待` : '前序任务不存在，无法开始当前任务',
      'TASK_DEPENDENCY_NOT_DONE'
    );
  }
  if (newStatus !== 'done' && part!.status === 'done') {
    if (stage) assertStageReopenAllowed(taskId, stage);
    if (task!.status === 'done') assertTaskReopenAllowed(taskId);
  }
  const deadline = stage?.due_date ?? task!.due_date;
  const overdue = !!deadline && nowStr() > deadline;
  const trimmedNote = typeof note === 'string' ? note.trim() || null : null;
  if (overdue && !trimmedNote) {
    throw new AppError(422, '已超过截止时间，请填写超期原因', 'OVERDUE_REASON_REQUIRED');
  }

  const now = nowStr();
  transaction(() => {
    db.prepare(
      `UPDATE participations SET status = ?, note = ?, status_changed_at = ?, overdue_reason = ?, auto_completed = 0, updated_at = ?
       WHERE id = ?`
    ).run(newStatus, trimmedNote, now, overdue ? trimmedNote : null, now, part!.id);
    db.prepare(
      `INSERT INTO status_history (participation_id, task_id, stage_id, user_id, from_status, to_status, is_overdue, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(part!.id, taskId, part!.stage_id, targetUserId, part!.status, newStatus, overdue ? 1 : 0, trimmedNote, now);
    refreshProgress(taskId, actorId);
  });

  audit(actorId, 'status_change', taskId, {
    stageId: part!.stage_id,
    targetUserId,
    from: part!.status,
    to: newStatus,
    overdue
  });
  sendToUsers(relatedUserIds(taskId, actorId), 'status.changed', {
    taskId,
    userId: targetUserId,
    actorId,
    status: newStatus,
    statusChangedAt: now,
    isOverdue: overdue
  });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

export type BulkStatusScope = 'task' | 'stage';

/** 任务发布者一键更新整个阶段或整个任务内所有成员的状态 */
export function updateBulkStatus(
  taskId: number,
  actorId: number,
  scope: BulkStatusScope,
  stageId: number | null,
  status: string,
  note: string | null | undefined
): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法更新状态');
  const newStatus = status as MyStatus;
  assert(MY_STATUSES.includes(newStatus), 400, '状态不合法');

  const stages = db
    .prepare('SELECT * FROM task_stages WHERE task_id = ? ORDER BY sort_order, id')
    .all(taskId) as unknown as StageRow[];
  const stageById = new Map(stages.map((s) => [s.id, s]));

  if (scope === 'stage') {
    assert(stageId != null && Number.isInteger(stageId), 400, '缺少阶段 ID');
    assert(stageById.has(stageId!), 404, '阶段不存在');
  }

  const context = loadManageContext(task!, actorId);
  assert(
    scope === 'stage' && stageId != null
      ? context.permissions.canManageSubtree(stageId)
      : context.permissions.privileged,
    403,
    scope === 'stage'
      ? '只有任务发布者/管理员或父阶段管理人可以批量更新该阶段成员状态'
      : '只有任务发布者或管理员可以批量更新全部成员状态',
    'NOT_TASK_OWNER'
  );

  const parts = (
    scope === 'stage'
      ? db
          .prepare('SELECT * FROM participations WHERE task_id = ? AND stage_id = ? ORDER BY id')
          .all(taskId, stageId)
      : db
          .prepare('SELECT * FROM participations WHERE task_id = ? ORDER BY stage_id IS NOT NULL, stage_id, id')
          .all(taskId)
  ) as unknown as ParticipationRow[];

  if (parts.length === 0) {
    throw new AppError(400, scope === 'stage' ? '该阶段暂无参与者' : '该任务暂无参与者', 'NO_PARTICIPANTS');
  }

  if (newStatus === 'in_progress' && scope === 'task' && stages.some((s) => s.depends_on_stage_id != null)) {
    throw new AppError(
      409,
      '串行阶段不能整体置为进行中，请按阶段顺序更新',
      'STAGE_SERIAL_BULK_CONFLICT'
    );
  }

  if (newStatus === 'in_progress' || newStatus === 'done') {
    if (task!.depends_on_task_id != null) {
      const dep = db
        .prepare('SELECT title, status FROM tasks WHERE id = ?')
        .get(task!.depends_on_task_id) as { title: string; status: string } | undefined;
      assert(
        dep && dep.status === 'done',
        409,
        dep ? `前序任务「${dep.title}」尚未完成，当前任务需串行等待` : '前序任务不存在，无法开始当前任务',
        'TASK_DEPENDENCY_NOT_DONE'
      );
    }
    const involvedStageIds = new Set(
      parts.map((p) => p.stage_id).filter((id): id is number => id != null)
    );
    for (const sid of involvedStageIds) {
      const s = stageById.get(sid);
      if (!s || s.depends_on_stage_id == null) continue;
      const dep = stageById.get(s.depends_on_stage_id);
      const depDoneInBulk =
        scope === 'task' && newStatus === 'done' && involvedStageIds.has(s.depends_on_stage_id);
      assert(
        dep && (dep.status === 'done' || depDoneInBulk),
        409,
        dep ? `阶段「${s.name}」的前置阶段「${dep.name}」尚未完成，需串行等待` : '前置阶段不存在，无法开始当前阶段',
        'STAGE_DEPENDENCY_NOT_DONE'
      );
    }
  }

  if (newStatus !== 'done') {
    for (const p of parts) {
      if (p.status !== 'done') continue;
      const stage = p.stage_id != null ? stageById.get(p.stage_id) : undefined;
      // 整任务批量回退时，后续串行阶段也在本次范围内一并回退，无需逐阶段拦截
      if (stage && scope !== 'task') assertStageReopenAllowed(taskId, stage);
      if (task!.status === 'done') assertTaskReopenAllowed(taskId);
    }
  }

  const now = nowStr();
  const trimmedNote = typeof note === 'string' ? note.trim() || null : null;
  const overdueFlags = parts.map((p) => {
    const stage = p.stage_id != null ? stageById.get(p.stage_id) : undefined;
    const deadline = stage?.due_date ?? task!.due_date;
    return !!deadline && now > deadline;
  });
  if (overdueFlags.some(Boolean) && !trimmedNote) {
    throw new AppError(422, '已超过截止时间，请填写超期原因', 'OVERDUE_REASON_REQUIRED');
  }

  transaction(() => {
    const updatePart = db.prepare(
      `UPDATE participations SET status = ?, note = ?, status_changed_at = ?, overdue_reason = ?, auto_completed = 0, updated_at = ?
       WHERE id = ?`
    );
    const insertHistory = db.prepare(
      `INSERT INTO status_history (participation_id, task_id, stage_id, user_id, from_status, to_status, is_overdue, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    parts.forEach((p, index) => {
      const overdue = overdueFlags[index];
      updatePart.run(newStatus, trimmedNote, now, overdue ? trimmedNote : null, now, p.id);
      insertHistory.run(p.id, taskId, p.stage_id, p.user_id, p.status, newStatus, overdue ? 1 : 0, trimmedNote, now);
    });
    refreshProgress(taskId, actorId);
  });

  audit(actorId, 'bulk_status_change', taskId, {
    scope,
    stageId,
    to: newStatus,
    count: parts.length
  });
  sendToUsers(relatedUserIds(taskId, actorId), 'status.changed', {
    taskId,
    userId: actorId,
    bulk: true,
    scope,
    stageId,
    status: newStatus,
    statusChangedAt: now,
    isOverdue: overdueFlags.some(Boolean)
  });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

/** @deprecated 进度由状态自动计算，保留入口返回明确错误 */
export function updateTaskProgress(
  _taskId: number,
  _actorId: number,
  _progressInput: unknown
): TaskDetailDto {
  throw new AppError(
    409,
    '任务进度由参与人状态与阶段工时自动计算，不再支持手工调整',
    'PROGRESS_AUTO_MANAGED'
  );
}

/** @deprecated 进度由状态自动计算，保留入口返回明确错误 */
export function updateStageProgress(
  _taskId: number,
  _actorId: number,
  _stageId: number,
  _progressInput: unknown
): TaskDetailDto {
  throw new AppError(
    409,
    '阶段进度由参与人状态自动计算，不再支持手工调整；里程碑请使用「标记完成」',
    'PROGRESS_AUTO_MANAGED'
  );
}

export function getHistory(
  taskId: number,
  me: number,
  page: number,
  pageSize: number
): { items: HistoryDto[]; total: number; page: number; pageSize: number } {
  assert(getTaskForRead(taskId, me), 404, '任务不存在');
  const size = Math.min(100, Math.max(1, pageSize));
  const p = Math.max(1, page);
  const total = (
    db.prepare('SELECT COUNT(*) AS n FROM status_history WHERE task_id = ?').get(taskId) as { n: number }
  ).n;
  const rows = db
    .prepare(
      `SELECT h.*, u.display_name, u.avatar_color, s.name AS stage_name
       FROM status_history h
       JOIN users u ON u.id = h.user_id
       LEFT JOIN task_stages s ON s.id = h.stage_id
       WHERE h.task_id = ?
       ORDER BY h.created_at DESC, h.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(taskId, size, (p - 1) * size) as unknown as (HistoryRow & {
    display_name: string;
    avatar_color: string;
    stage_name: string | null;
  })[];

  return {
    items: rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      displayName: r.display_name,
      avatarColor: r.avatar_color,
      stageId: r.stage_id,
      stageName: r.stage_name,
      fromStatus: r.from_status,
      toStatus: r.to_status,
      isOverdue: r.is_overdue === 1,
      note: r.note,
      createdAt: r.created_at
    })),
    total,
    page: p,
    pageSize: size
  };
}

/** 根据参与人状态、阶段树与工时推导阶段/任务状态，同步进度并触发消息通知 */
export function refreshProgress(
  taskId: number,
  actorId?: number,
  notify = true,
  options: { silent?: boolean } = {}
): void {
  const silent = !!options.silent;
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!task || task.deleted_at || task.status === 'revoked') return;
  const oldTaskStatus = task.status;
  const now = nowStr();

  const stages = db
    .prepare('SELECT * FROM task_stages WHERE task_id = ?')
    .all(taskId) as unknown as StageRow[];
  const allParts = db
    .prepare('SELECT * FROM participations WHERE task_id = ?')
    .all(taskId) as unknown as ParticipationRow[];
  const tree = buildStageTree(stages);
  const partsByStage = new Map<number, ParticipationRow[]>();
  const progressParts = new Map<number, { status: string }[]>();
  const taskParts: ParticipationRow[] = [];
  for (const p of allParts) {
    if (p.stage_id == null) {
      taskParts.push(p);
      continue;
    }
    const list = partsByStage.get(p.stage_id) ?? [];
    list.push(p);
    partsByStage.set(p.stage_id, list);
    const progressList = progressParts.get(p.stage_id) ?? [];
    progressList.push(p);
    progressParts.set(p.stage_id, progressList);
  }

  // 1. 自底向上推导阶段状态
  const desired = new Map<number, StageStatus>();
  const computing = new Set<number>();
  const computeDesired = (stage: StageRow): StageStatus => {
    const cached = desired.get(stage.id);
    if (cached) return cached;
    if (computing.has(stage.id)) return stage.status;
    computing.add(stage.id);
    const children = tree.childrenByParent.get(stage.id) ?? [];
    let st: StageStatus;
    if (children.length > 0) {
      const statuses = children.map(computeDesired);
      st = statuses.every((x) => x === 'done')
        ? 'done'
        : statuses.some((x) => x !== 'pending')
          ? 'in_progress'
          : 'pending';
    } else {
      const parts = partsByStage.get(stage.id) ?? [];
      if (parts.length > 0) {
        st = parts.every((p) => p.status === 'done')
          ? 'done'
          : parts.some((p) => p.status !== 'pending') || stage.progress > 0
            ? 'in_progress'
            : 'pending';
      } else {
        // 无参与人的叶子阶段：手动标记完成/导入进度（>0 视为进行中）
        st =
          stage.status === 'done' || stage.progress >= 100
            ? 'done'
            : stage.status === 'in_progress' || stage.progress > 0
              ? 'in_progress'
              : 'pending';
      }
    }
    computing.delete(stage.id);
    desired.set(stage.id, st);
    return st;
  };
  for (const stage of stages) computeDesired(stage);

  const insertHistory = (part: ParticipationRow, to: MyStatus, note: string) => {
    if (silent) return;
    db.prepare(
      `INSERT INTO status_history (participation_id, task_id, stage_id, user_id, from_status, to_status, is_overdue, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(part.id, taskId, part.stage_id, part.user_id, part.status, to, note, now);
  };
  const setPartStatus = (
    part: ParticipationRow,
    status: MyStatus,
    auto: boolean,
    note: string
  ) => {
    if (part.status === status && part.auto_completed === (auto ? 1 : 0)) return;
    insertHistory(part, status, note);
    db.prepare(
      'UPDATE participations SET status = ?, auto_completed = ?, status_changed_at = ?, updated_at = ? WHERE id = ?'
    ).run(status, auto ? 1 : 0, now, now, part.id);
    part.status = status;
    part.auto_completed = auto ? 1 : 0;
    part.status_changed_at = now;
  };

  // 2. 写回阶段状态、父阶段管理人自动完成/回退、进度
  const justDoneStages: StageRow[] = [];
  const orderedStages = [...stages].sort((a, b) => tree.depthOf(b.id) - tree.depthOf(a.id));
  const calc: StageProgressCalc = {
    task,
    tree,
    partsByStage: progressParts,
    hoursMemo: new Map(),
    progressMemo: new Map()
  };
  for (const stage of orderedStages) {
    const st = desired.get(stage.id)!;
    const oldStatus = stage.status;
    const children = tree.childrenByParent.get(stage.id) ?? [];
    if (st !== oldStatus) {
      db.prepare('UPDATE task_stages SET status = ? WHERE id = ?').run(st, stage.id);
      if (st === 'done' && children.length === 0) {
        justDoneStages.push(stage);
      } else if (st === 'in_progress' && oldStatus === 'pending' && notify) {
        for (const p of partsByStage.get(stage.id) ?? []) {
          if (p.user_id === actorId) continue;
          createNotification({
            userId: p.user_id,
            type: 'stage_started',
            title: '阶段已开始',
            body: `任务「${task.title}」的阶段「${stage.name}」已开始，请及时处理。`,
            taskId,
            stageId: stage.id,
            dedupeKey: `stage_started:${stage.id}:${p.user_id}`
          });
        }
      }
      stage.status = st;
    }
    if (children.length > 0) {
      const managers = partsByStage.get(stage.id) ?? [];
      if (st === 'done') {
        for (const p of managers) {
          if (p.status !== 'done') {
            setPartStatus(p, 'done', true, '系统自动完成（子阶段全部完成）');
          }
        }
      } else if (oldStatus === 'done') {
        for (const p of managers) {
          if (p.auto_completed === 1) {
            setPartStatus(p, 'in_progress', false, '系统回退（父阶段重新开始）');
          }
        }
      }
    }
    const nextProgress = floorProgress(stageProgressPrecise(stage, calc));
    if (nextProgress !== stage.progress) {
      db.prepare('UPDATE task_stages SET progress = ? WHERE id = ?').run(nextProgress, stage.id);
      stage.progress = nextProgress;
    }
  }

  // 3. 任务状态
  let newStatus: TaskStatus;
  if (stages.length > 0) {
    const rootStatuses = tree.roots.map((root) => desired.get(root.id) ?? root.status);
    newStatus = rootStatuses.every((x) => x === 'done')
      ? 'done'
      : rootStatuses.some((x) => x !== 'pending')
        ? 'in_progress'
        : 'todo';
  } else if (taskParts.length > 0) {
    newStatus = taskParts.every((p) => p.status === 'done')
      ? 'done'
      : taskParts.some((p) => p.status !== 'pending')
        ? 'in_progress'
        : 'todo';
  } else {
    // 无阶段、无参与人：只支持手动标记完成/取消完成
    newStatus = task.status === 'done' ? 'done' : 'todo';
  }

  if (stages.length > 0) {
    if (newStatus === 'done') {
      for (const p of taskParts) {
        if (p.status !== 'done') setPartStatus(p, 'done', true, '系统自动完成（任务已完成）');
      }
    } else if (oldTaskStatus === 'done') {
      for (const p of taskParts) {
        if (p.auto_completed === 1) {
          setPartStatus(p, 'in_progress', false, '系统回退（任务重新开始）');
        }
      }
    }
  }
  if (newStatus === 'in_progress' && oldTaskStatus === 'todo' && notify && stages.length === 0) {
    for (const p of taskParts) {
      if (p.user_id === actorId) continue;
      createNotification({
        userId: p.user_id,
        type: 'task_started',
        title: '任务已开始',
        body: `任务「${task.title}」已开始，请及时处理。`,
        taskId,
        stageId: null,
        dedupeKey: `task_started:${taskId}:${p.user_id}`
      });
    }
  }

  const nextTaskProgress = floorProgress(
    taskProgressPrecise(task, stages, tree, progressParts, taskParts)
  );
  const statusChanged = newStatus !== task.status;
  if (statusChanged && !silent && task.status === 'done' && newStatus !== 'done') {
    assertTaskReopenAllowed(taskId);
  }
  const nextCompletedAt =
    newStatus === 'done' ? (task.status === 'done' && task.completed_at ? task.completed_at : now) : null;
  if (statusChanged || nextTaskProgress !== task.progress || nextCompletedAt !== task.completed_at) {
    db.prepare(
      'UPDATE tasks SET status = ?, progress = ?, completed_at = ?, updated_at = ? WHERE id = ?'
    ).run(newStatus, nextTaskProgress, nextCompletedAt, now, taskId);
  }
  task.status = newStatus;
  task.progress = nextTaskProgress;
  task.completed_at = nextCompletedAt;

  if (!notify) return;
  if (justDoneStages.length > 0) {
    if (newStatus === 'done') {
      createNotification({
        userId: task.owner_id,
        type: 'task_done',
        title: '任务已完成',
        body: `任务「${task.title}」的全部阶段已完成，任务已结束。`,
        taskId,
        stageId: null,
        dedupeKey: `task_done:${taskId}`
      });
    } else {
      for (const s of justDoneStages) {
        createNotification({
          userId: task.owner_id,
          type: 'stage_done',
          title: '阶段已完成',
          body: `任务「${task.title}」的阶段「${s.name}」所有成员已完成。`,
          taskId,
          stageId: s.id,
          dedupeKey: `stage_done:${s.id}`
        });
      }
    }
  } else if (stages.length === 0 && newStatus === 'done' && oldTaskStatus !== 'done') {
    createNotification({
      userId: task.owner_id,
      type: 'task_done',
      title: '任务已完成',
      body: `任务「${task.title}」已完成。`,
      taskId,
      stageId: null,
      dedupeKey: `task_done:${taskId}`
    });
  }
}

/** 导出用：各阶段总工时（叶子为手工/兜底工时，父阶段为子阶段合计） */
export function getStageTotalHoursMap(task: TaskRow, stages: StageRow[]): Map<number, number> {
  const tree = buildStageTree(stages);
  const memo = new Map<number, number>();
  const out = new Map<number, number>();
  for (const stage of stages) out.set(stage.id, round1(stageTotalHours(stage, task, tree, memo)));
  return out;
}

/** 任务进度与工时：根阶段按工时加权，无阶段按参与人比例或手动 0/100 */
export function computeProgressMetrics(
  task: TaskRow,
  stages: StageRow[],
  parts: { stage_id: number | null; status: string }[]
): { progress: number; doneHours: number; totalHours: number } {
  const tree = buildStageTree(stages);
  const partsByStage = new Map<number, { status: string }[]>();
  const taskParts: { status: string }[] = [];
  for (const p of parts) {
    if (p.stage_id == null) {
      taskParts.push(p);
    } else {
      const list = partsByStage.get(p.stage_id) ?? [];
      list.push(p);
      partsByStage.set(p.stage_id, list);
    }
  }
  if (stages.length > 0) {
    const calc: StageProgressCalc = {
      task,
      tree,
      partsByStage,
      hoursMemo: new Map(),
      progressMemo: new Map()
    };
    let totalHours = 0;
    let doneHours = 0;
    let weighted = 0;
    for (const root of tree.roots) {
      const hours = stageTotalHours(root, task, tree, calc.hoursMemo);
      totalHours += hours;
      doneHours += stageDoneHours(root, calc);
      weighted += stageProgressPrecise(root, calc) * hours;
    }
    const precise =
      totalHours > 0
        ? weighted / totalHours
        : tree.roots.reduce((sum, root) => sum + stageProgressPrecise(root, calc), 0) /
          tree.roots.length;
    return { progress: floorProgress(precise), doneHours: round1(doneHours), totalHours: round1(totalHours) };
  }
  const start = task.start_date ? parseDate(task.start_date.slice(0, 10)) : null;
  const end = task.due_date ? parseDate(task.due_date.slice(0, 10)) : null;
  const fallbackHours =
    start && end
      ? Math.max(1, countWorkdays(startOfDay(start), addDays(startOfDay(end), 1))) *
        HOURS_PER_WORKDAY
      : HOURS_PER_WORKDAY;
  const totalHours =
    task.estimated_hours != null && task.estimated_hours >= 0
      ? task.estimated_hours
      : fallbackHours;
  const precise =
    taskParts.length > 0
      ? (taskParts.filter((p) => p.status === 'done').length / taskParts.length) * 100
      : task.status === 'done'
        ? 100
        : 0;
  return {
    progress: floorProgress(precise),
    doneHours: round1((totalHours * precise) / 100),
    totalHours: round1(totalHours)
  };
}

/** 在调用方事务内同步阶段参与人（新增为待处理，移除即删除） */
function syncStageParticipants(
  taskId: number,
  stageId: number,
  userIds: number[],
  now: string
): void {
  const existing = db
    .prepare('SELECT * FROM participations WHERE task_id = ? AND stage_id = ?')
    .all(taskId, stageId) as unknown as ParticipationRow[];
  const keep = new Set(userIds);
  for (const p of existing) {
    if (!keep.has(p.user_id)) db.prepare('DELETE FROM participations WHERE id = ?').run(p.id);
  }
  const have = new Set(existing.map((p) => p.user_id));
  const insert = db.prepare(
    `INSERT INTO participations (task_id, user_id, stage_id, status, note, status_changed_at, overdue_reason, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', NULL, ?, NULL, ?, ?)`
  );
  for (const uid of userIds) {
    if (!have.has(uid)) insert.run(taskId, uid, stageId, now, now, now);
  }
}

export interface UpdateStageInput {
  name?: string;
  note?: string | null;
  dueDate?: string | null;
  startDate?: string | null;
  estimatedHours?: number | string | null;
  dependsOnStageId?: number | string | null;
  participants?: number[];
}

/** 阶段编辑：发布者/管理员或父阶段管理人；父阶段工时只读、管理人名单仅发布者/管理员可改 */
export function updateStage(
  taskId: number,
  actorId: number,
  stageId: number,
  input: UpdateStageInput
): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法编辑阶段');
  const context = loadManageContext(task!, actorId);
  const stage = context.tree.byId.get(stageId);
  assert(stage, 404, '阶段不存在');
  assert(
    context.permissions.canManageSubtree(stageId),
    403,
    '只有任务发布者/管理员或父阶段管理人可以编辑该阶段',
    'STAGE_EDIT_FORBIDDEN'
  );
  const isParent = context.permissions.isParent(stageId);

  const name = input.name === undefined ? stage!.name : String(input.name).trim();
  assert(name.length >= 1 && name.length <= 80, 400, '阶段名称长度需为 1-80 个字符');
  const note =
    input.note === undefined ? stage!.note : String(input.note ?? '').trim().slice(0, 2000);
  const dueDate = input.dueDate === undefined ? stage!.due_date : normalizeDateTime(input.dueDate);
  assert(
    input.dueDate == null || input.dueDate === '' || dueDate !== null,
    400,
    '阶段截止时间格式不正确'
  );
  const startDate =
    input.startDate === undefined ? stage!.start_date : normalizeDateTime(input.startDate);
  assert(
    input.startDate == null || input.startDate === '' || startDate !== null,
    400,
    '阶段开始时间格式不正确'
  );
  assert(!startDate || !dueDate || startDate <= dueDate, 400, '阶段开始时间不能晚于截止时间');
  const estimatedHours = isParent
    ? null
    : input.estimatedHours === undefined
      ? stage!.estimated_hours
      : parseHours(input.estimatedHours);

  let dependsOnStageId = stage!.depends_on_stage_id;
  if (input.dependsOnStageId !== undefined) {
    const raw = input.dependsOnStageId;
    if (raw == null || raw === '') {
      dependsOnStageId = null;
    } else {
      const depId = Number(raw);
      assert(Number.isInteger(depId) && depId > 0 && depId !== stageId, 400, '前置阶段不合法');
      const dep = context.tree.byId.get(depId);
      assert(dep, 400, '前置阶段不存在或不属于该任务');
      assert(
        (dep!.parent_stage_id ?? null) === (stage!.parent_stage_id ?? null),
        400,
        '串行依赖只能选择同一层级的阶段'
      );
      let cursor: number | null = depId;
      const seen = new Set<number>();
      while (cursor != null) {
        assert(cursor !== stageId, 400, '阶段依赖不能形成环', 'STAGE_DEPENDENCY_CYCLE');
        if (seen.has(cursor)) break;
        seen.add(cursor);
        cursor = context.tree.byId.get(cursor)?.depends_on_stage_id ?? null;
      }
      if (stage!.status !== 'pending' && dep!.status !== 'done') {
        throw new AppError(
          409,
          `阶段「${stage!.name}」已开始或完成，不能改为依赖未完成的前置阶段「${dep!.name}」`,
          'STAGE_DEPENDENCY_NOT_DONE'
        );
      }
      dependsOnStageId = depId;
    }
  }

  let participants: number[] | null = null;
  if (input.participants !== undefined) {
    assert(
      context.permissions.canEditParticipants(stageId),
      403,
      isParent
        ? '父阶段管理人名单只有任务发布者/管理员可以调整'
        : '只有任务发布者/管理员或父阶段管理人可以调整该阶段参与人',
      'STAGE_PARTICIPANTS_FORBIDDEN'
    );
    participants = uniqueNumbers(input.participants);
    assert(participants.length <= 200, 400, '单个阶段参与者不能超过 200 人');
    for (const uid of participants) assert(userExists(uid), 400, `参与者不存在（ID: ${uid}）`);
  }

  const now = nowStr();
  transaction(() => {
    db.prepare(
      `UPDATE task_stages SET name = ?, note = ?, due_date = ?, start_date = ?, estimated_hours = ?, depends_on_stage_id = ? WHERE id = ?`
    ).run(name, note, dueDate, startDate, estimatedHours, dependsOnStageId, stageId);
    if (participants) syncStageParticipants(taskId, stageId, participants, now);
    refreshProgress(taskId, actorId);
  });
  audit(actorId, 'stage_update', taskId, {
    stageId,
    name,
    estimatedHours,
    participantsChanged: participants !== null
  });
  sendToUsers(relatedUserIds(taskId, actorId), 'task.updated', { taskId });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

/** 删除阶段：仅叶子阶段；删除后清理同任务内的前置引用并重算 */
export function deleteStage(taskId: number, actorId: number, stageId: number): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法删除阶段');
  const context = loadManageContext(task!, actorId);
  const stage = context.tree.byId.get(stageId);
  assert(stage, 404, '阶段不存在');
  assert(
    !context.permissions.isParent(stageId),
    409,
    '该阶段包含子阶段，请先删除子阶段或使用任务编辑页调整结构',
    'STAGE_HAS_CHILDREN'
  );
  assert(
    context.permissions.canManageSubtree(stageId),
    403,
    '只有任务发布者/管理员或父阶段管理人可以删除该阶段',
    'STAGE_DELETE_FORBIDDEN'
  );
  const now = nowStr();
  transaction(() => {
    db.prepare(
      'UPDATE task_stages SET depends_on_stage_id = NULL WHERE task_id = ? AND depends_on_stage_id = ?'
    ).run(taskId, stageId);
    db.prepare('DELETE FROM task_stages WHERE id = ?').run(stageId);
    refreshProgress(taskId, actorId);
  });
  audit(actorId, 'stage_delete', taskId, { stageId, name: stage!.name });
  sendToUsers(relatedUserIds(taskId, actorId), 'task.updated', { taskId });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

/** 里程碑标记完成/取消完成：仅无参与人的叶子阶段 */
export function markStageDone(
  taskId: number,
  actorId: number,
  stageId: number,
  done: boolean
): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法更新阶段状态');
  const context = loadManageContext(task!, actorId);
  const stage = context.tree.byId.get(stageId);
  assert(stage, 404, '阶段不存在');
  assert(!context.permissions.isParent(stageId), 409, '只有叶子阶段可以标记完成', 'STAGE_NOT_LEAF');
  assert(
    (context.partsByStage.get(stageId) ?? []).length === 0,
    409,
    '有参与人的阶段由成员状态自动推导，不能手动标记完成',
    'STAGE_HAS_PARTICIPANTS'
  );
  assert(
    context.permissions.canManageSubtree(stageId),
    403,
    '只有任务发布者/管理员或父阶段管理人可以标记该阶段',
    'STAGE_MARK_FORBIDDEN'
  );
  if (!done) assertStageReopenAllowed(taskId, stage!);
  transaction(() => {
    db.prepare('UPDATE task_stages SET status = ?, progress = ? WHERE id = ?').run(
      done ? 'done' : 'pending',
      done ? 100 : 0,
      stageId
    );
    refreshProgress(taskId, actorId);
  });
  audit(actorId, done ? 'stage_mark_done' : 'stage_mark_todo', taskId, {
    stageId,
    name: stage!.name
  });
  sendToUsers(relatedUserIds(taskId, actorId), 'task.updated', { taskId });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

/** 无阶段、无参与人的任务手动标记完成/取消完成 */
export function markTaskDone(taskId: number, actorId: number, done: boolean): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法标记完成');
  assert(
    task!.owner_id === actorId || isAdminUser(actorId),
    403,
    '只有任务发布者或管理员可以标记任务完成',
    'NOT_TASK_OWNER'
  );
  const stageCount = (
    db.prepare('SELECT COUNT(*) AS n FROM task_stages WHERE task_id = ?').get(taskId) as { n: number }
  ).n;
  const partCount = (
    db
      .prepare('SELECT COUNT(*) AS n FROM participations WHERE task_id = ?')
      .get(taskId) as { n: number }
  ).n;
  assert(stageCount === 0, 409, '任务含阶段时由阶段状态自动推导完成状态', 'TASK_HAS_STAGES');
  assert(
    partCount === 0,
    409,
    '任务有参与人时由参与人状态自动推导完成状态',
    'TASK_HAS_PARTICIPANTS'
  );
  if (!done) assertTaskReopenAllowed(taskId);
  const now = nowStr();
  db.prepare('UPDATE tasks SET status = ?, progress = ?, completed_at = ?, updated_at = ? WHERE id = ?').run(
    done ? 'done' : 'todo',
    done ? 100 : 0,
    done ? now : null,
    now,
    taskId
  );
  audit(actorId, done ? 'task_mark_done' : 'task_mark_todo', taskId, { title: task!.title });
  sendToUsers(relatedUserIds(taskId, actorId), 'task.updated', { taskId });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

/** 强制完成阶段子树：忽略未完成依赖需二次确认，审计记录强制完成 */
export function forceCompleteStage(
  taskId: number,
  actorId: number,
  stageId: number,
  confirm = false
): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法强制完成');
  const context = loadManageContext(task!, actorId);
  const stage = context.tree.byId.get(stageId);
  assert(stage, 404, '阶段不存在');
  assert(
    context.permissions.canForceComplete(stageId),
    403,
    '只有任务发布者/管理员或父阶段管理人可以强制完成该阶段',
    'STAGE_FORCE_FORBIDDEN'
  );
  const subtreeIds = collectSubtreeStageIds(context.tree, stageId);
  const dependencies = collectForceDependencies(task!, context.tree, subtreeIds);
  if (dependencies.length > 0 && !confirm) {
    throw new AppError(
      409,
      '存在未完成的依赖，请确认依赖清单后强制完成',
      'FORCE_COMPLETE_DEPENDENCIES',
      { dependencies }
    );
  }
  const now = nowStr();
  let cascadedParticipants = 0;
  transaction(() => {
    for (const id of subtreeIds) {
      db.prepare("UPDATE task_stages SET status = 'done', progress = 100 WHERE id = ?").run(id);
    }
    const parts = db
      .prepare('SELECT * FROM participations WHERE task_id = ? AND stage_id IS NOT NULL')
      .all(taskId) as unknown as ParticipationRow[];
    const insertHistory = db.prepare(
      `INSERT INTO status_history (participation_id, task_id, stage_id, user_id, from_status, to_status, is_overdue, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );
    const updatePart = db.prepare(
      "UPDATE participations SET status = 'done', auto_completed = 0, status_changed_at = ?, updated_at = ? WHERE id = ?"
    );
    for (const p of parts) {
      if (p.stage_id == null || !subtreeIds.has(p.stage_id)) continue;
      if (p.status !== 'done') {
        insertHistory.run(p.id, taskId, p.stage_id, p.user_id, p.status, 'done', '强制完成', now);
        cascadedParticipants += 1;
      }
      updatePart.run(now, now, p.id);
    }
    refreshProgress(taskId, actorId);
  });
  audit(actorId, 'force_complete', taskId, {
    scope: 'stage',
    stageId,
    stageName: stage!.name,
    cascadedParticipants,
    ignoredDependencies: dependencies
  });
  sendToUsers(relatedUserIds(taskId, actorId), 'task.updated', { taskId });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}

/** 任务级强制完成：仅发布者/管理员，全部阶段与参与人置完成 */
export function forceCompleteTask(
  taskId: number,
  actorId: number,
  confirm = false
): TaskDetailDto {
  const task = getTaskForManage(taskId, actorId);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法强制完成');
  assert(
    task!.owner_id === actorId || isAdminUser(actorId),
    403,
    '只有任务发布者或管理员可以强制完成任务',
    'NOT_TASK_OWNER'
  );
  const context = loadManageContext(task!, actorId);
  const subtreeIds = new Set(context.stages.map((s) => s.id));
  const dependencies = collectForceDependencies(task!, context.tree, subtreeIds);
  if (dependencies.length > 0 && !confirm) {
    throw new AppError(
      409,
      '存在未完成的前序任务，请确认依赖清单后强制完成',
      'FORCE_COMPLETE_DEPENDENCIES',
      { dependencies }
    );
  }
  const now = nowStr();
  let cascadedParticipants = 0;
  transaction(() => {
    for (const stage of context.stages) {
      db.prepare("UPDATE task_stages SET status = 'done', progress = 100 WHERE id = ?").run(stage.id);
    }
    const insertHistory = db.prepare(
      `INSERT INTO status_history (participation_id, task_id, stage_id, user_id, from_status, to_status, is_overdue, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );
    const updatePart = db.prepare(
      "UPDATE participations SET status = 'done', auto_completed = 0, status_changed_at = ?, updated_at = ? WHERE id = ?"
    );
    for (const p of context.parts) {
      if (p.status !== 'done') {
        insertHistory.run(p.id, taskId, p.stage_id, p.user_id, p.status, 'done', '强制完成', now);
        cascadedParticipants += 1;
      }
      updatePart.run(now, now, p.id);
    }
    if (context.stages.length === 0 && context.parts.length === 0) {
      db.prepare(
        "UPDATE tasks SET status = 'done', progress = 100, completed_at = ?, updated_at = ? WHERE id = ?"
      ).run(now, now, taskId);
    }
    refreshProgress(taskId, actorId);
  });
  audit(actorId, 'force_complete', taskId, {
    scope: 'task',
    title: task!.title,
    cascadedParticipants,
    ignoredDependencies: dependencies
  });
  sendToUsers(relatedUserIds(taskId, actorId), 'task.updated', { taskId });
  return getTaskDetail(taskId, actorId, isAdminUser(actorId))!;
}
