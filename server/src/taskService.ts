import { db, nowStr, normalizeDateTime, audit, transaction } from './db.js';
import type { SQLInputValue } from 'node:sqlite';
import { sendToUsers } from './sse.js';
import { createNotification } from './notificationService.js';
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

function computeOverdue(deadline: string | null, status: string): boolean {
  return !!deadline && status !== 'done' && nowStr() > deadline;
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
function isDependencyOverdue(dep: TaskDependencyRef | null): boolean {
  return !!dep && dep.status !== 'done' && !!dep.dueDate && nowStr() > dep.dueDate;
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
      `SELECT p.*, u.display_name, u.username, u.avatar_color, s.name AS stage_name
       FROM participations p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN task_stages s ON s.id = p.stage_id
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
    const taskDepBlocked = isDependencyOverdue(depRef);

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
          nowStr() > depStageDeadline;
        const blockedByDependency =
          p.status === 'pending' && (taskDepBlocked || stageDepBlocked);
        return {
          id: p.id,
          stageId: p.stage_id,
          stageName: p.stage_name,
          status: blockedByDependency ? 'blocked' : p.status,
          statusChangedAt: p.status_changed_at,
          overdueReason: p.overdue_reason,
          overdue: computeOverdue(deadline, p.status),
          deadline,
          blockedByDependency
        };
      });

    const seenUsers = new Set<number>();
    const participants: ApiUser[] = [];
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
    }

    const isOwner = task.owner_id === me;
    const myOverdue =
      myParticipations.some((p) => p.overdue) ||
      (isOwner &&
        myParticipations.length === 0 &&
        !!task.due_date &&
        task.status !== 'done' &&
        nowStr() > task.due_date);
    const adminOverdue =
      adminAll &&
      !!task.due_date &&
      task.status !== 'done' &&
      nowStr() > task.due_date;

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
      overdue: myOverdue || adminOverdue,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
      revokedAt: task.revoked_at,
      isOwner,
      dependsOnTaskId: task.depends_on_task_id,
      dependsOnTask: depRef,
      myParticipations,
      stageCount: stages.length,
      stageDoneCount: stages.filter((s) => s.status === 'done').length,
      participantCount: seenUsers.size,
      participants,
      ...(includeStages
        ? {
            stages: stages.map((s) => ({
              id: s.id,
              name: s.name,
              sortOrder: s.sort_order,
              status: s.status,
              dueDate: s.due_date,
              dependsOnStageId: s.depends_on_stage_id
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
  /** 管理员视角：查看全部任务（未指定 user 时生效） */
  isAdmin?: boolean;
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
  const adminAll = !!opts.isAdmin && !viewingUser;

  const where: string[] = ['t.deleted_at IS NULL'];
  const params: Record<string, SQLInputValue> = {};
  const usesMe =
    !!opts.revokedOnly ||
    !adminAll ||
    opts.role === 'owner' ||
    opts.role === 'participant' ||
    (!!opts.status && opts.status !== 'all');
  if (usesMe) params.me = ownerId;

  if (opts.revokedOnly) {
    where.push("t.status = 'revoked'", 't.owner_id = :me');
  } else {
    where.push("t.status <> 'revoked'");
    if (!adminAll) {
      where.push(
        '(t.owner_id = :me OR t.id IN (SELECT task_id FROM participations WHERE user_id = :me))'
      );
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
      blockedByDependency
    };
  });

  const stageNameById = new Map(stageRows.map((s) => [s.id, s.name]));
  const stages: StageDto[] = stageRows.map((s) => ({
    id: s.id,
    name: s.name,
    sortOrder: s.sort_order,
    status: s.status,
    dueDate: s.due_date,
    overdue: !!s.due_date && s.status !== 'done' && nowStr() > s.due_date,
    dependsOnStageId: s.depends_on_stage_id,
    dependsOnStageName:
      s.depends_on_stage_id != null ? (stageNameById.get(s.depends_on_stage_id) ?? null) : null,
    participants: participants.filter((p) => p.stageId === s.id)
  }));

  return { ...base, stages, participations: participants };
}

export interface StageInput {
  id?: number;
  name: string;
  dueDate?: string | null;
  dependsOnIndex?: number | null;
  participants?: number[];
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  priority?: string;
  startDate?: string | null;
  dueDate?: string | null;
  dependsOnTaskId?: number | null;
  stages?: StageInput[];
  participants?: number[];
}

function validateStageInputs(
  stages: StageInput[]
): {
  id?: number;
  name: string;
  dueDate: string | null;
  dependsOnIndex: number | null;
  participants: number[];
}[] {
  assert(stages.length <= 20, 400, '阶段数量不能超过 20 个');
  return stages.map((s, index) => {
    const name = String(s?.name ?? '').trim();
    assert(name.length >= 1 && name.length <= 40, 400, '阶段名称长度需为 1-40 个字符');
    const dueDate = normalizeDateTime(s?.dueDate);
    assert(s?.dueDate == null || s?.dueDate === '' || dueDate !== null, 400, '阶段截止时间格式不正确');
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
    const participants = uniqueNumbers(s?.participants);
    assert(participants.length <= 200, 400, '单个阶段参与者不能超过 200 人');
    for (const uid of participants) assert(userExists(uid), 400, `参与者不存在（ID: ${uid}）`);
    const rawId = Number(s?.id);
    const id = Number.isInteger(rawId) && rawId > 0 ? rawId : undefined;
    return { id, name, dueDate, dependsOnIndex, participants };
  });
}

export function createTask(ownerId: number, input: CreateTaskInput): TaskDetailDto {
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
  const dependsOnTaskId = resolveTaskDependency(input.dependsOnTaskId, null);
  const stages = validateStageInputs(Array.isArray(input.stages) ? input.stages : []);
  const participants = uniqueNumbers(input.participants);
  assert(participants.length <= 200, 400, '参与者不能超过 200 人');
  for (const uid of participants) assert(userExists(uid), 400, `参与者不存在（ID: ${uid}）`);

  const now = nowStr();
  const taskId = transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO tasks (title, description, priority, status, owner_id, start_date, due_date, depends_on_task_id, created_at, updated_at)
         VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?)`
      )
      .run(title, description, priority, ownerId, startDate, dueDate, dependsOnTaskId, now, now);
    const taskId = Number(info.lastInsertRowid);

    const stageIds: number[] = [];
    stages.forEach((s, idx) => {
      const dependsOnStageId =
        s.dependsOnIndex != null ? (stageIds[s.dependsOnIndex] ?? null) : null;
      const si = db
        .prepare(
          `INSERT INTO task_stages (task_id, name, sort_order, status, due_date, depends_on_stage_id, created_at)
           VALUES (?, ?, ?, 'pending', ?, ?, ?)`
        )
        .run(taskId, s.name, idx, s.dueDate, dependsOnStageId, now);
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
  });

  audit(ownerId, 'create', taskId, { title });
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

  transaction(() => {
    db.prepare(
      `UPDATE tasks SET title = ?, description = ?, priority = ?, start_date = ?, due_date = ?, depends_on_task_id = ?, updated_at = ? WHERE id = ?`
    ).run(title, description, priority, startDate, dueDate, dependsOnTaskId, now, taskId);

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
        db.prepare(
          `UPDATE task_stages SET name = ?, sort_order = ?, due_date = ?, depends_on_stage_id = ? WHERE id = ?`
        ).run(s.name, idx, s.dueDate, dependsOnStageId, stageId);
      } else {
        const si = db
          .prepare(
            `INSERT INTO task_stages (task_id, name, sort_order, status, due_date, depends_on_stage_id, created_at)
             VALUES (?, ?, ?, 'pending', ?, ?, ?)`
          )
          .run(taskId, s.name, idx, s.dueDate, dependsOnStageId, now);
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

export function revokeTask(taskId: number, me: number): TaskDetailDto {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  assert(task && !task.deleted_at, 404, '任务不存在');
  assert(task.owner_id === me, 403, '只有发布者可以撤销任务');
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
  assert(task.owner_id === me, 403, '只有发布者可以删除任务');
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
  const task = getTaskForUser(taskId, me);
  assert(task, 404, '任务不存在');
  assert(task!.status !== 'revoked', 409, '任务已撤销，无法更新状态');
  const newStatus = status as MyStatus;
  assert(MY_STATUSES.includes(newStatus), 400, '状态不合法');

  const part = (
    stageId == null
      ? db
          .prepare('SELECT * FROM participations WHERE task_id = ? AND user_id = ? AND stage_id IS NULL')
          .get(taskId, me)
      : db
          .prepare('SELECT * FROM participations WHERE task_id = ? AND user_id = ? AND stage_id = ?')
          .get(taskId, me, stageId)
  ) as ParticipationRow | undefined;
  assert(part, 404, stageId == null ? '你不是该任务的全程参与者' : '你不是该阶段的参与者');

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
      `UPDATE participations SET status = ?, note = ?, status_changed_at = ?, overdue_reason = ?, updated_at = ?
       WHERE id = ?`
    ).run(newStatus, trimmedNote, now, overdue ? trimmedNote : null, now, part!.id);
    db.prepare(
      `INSERT INTO status_history (participation_id, task_id, stage_id, user_id, from_status, to_status, is_overdue, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(part!.id, taskId, part!.stage_id, me, part!.status, newStatus, overdue ? 1 : 0, trimmedNote, now);
    refreshProgress(taskId, me);
  });

  audit(me, 'status_change', taskId, {
    stageId: part!.stage_id,
    from: part!.status,
    to: newStatus,
    overdue
  });
  sendToUsers(relatedUserIds(taskId, me), 'status.changed', {
    taskId,
    userId: me,
    status: newStatus,
    statusChangedAt: now,
    isOverdue: overdue
  });
  return getTaskDetail(taskId, me)!;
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

/** 根据参与者状态自动推导阶段状态与任务整体状态，并触发消息通知 */
function refreshProgress(taskId: number, actorId?: number): void {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as TaskRow | undefined;
  if (!task || task.status === 'revoked') return;
  const now = nowStr();

  const stages = db.prepare('SELECT * FROM task_stages WHERE task_id = ?').all(taskId) as unknown as StageRow[];
  const allParts = db
    .prepare('SELECT stage_id, user_id, status FROM participations WHERE task_id = ?')
    .all(taskId) as { stage_id: number | null; user_id: number; status: string }[];
  const partsByStage = new Map<number, { user_id: number; status: string }[]>();
  const nullParts: { user_id: number; status: string }[] = [];
  for (const p of allParts) {
    if (p.stage_id == null) {
      nullParts.push({ user_id: p.user_id, status: p.status });
    } else {
      const list = partsByStage.get(p.stage_id) ?? [];
      list.push({ user_id: p.user_id, status: p.status });
      partsByStage.set(p.stage_id, list);
    }
  }
  const justDoneStages: StageRow[] = [];
  const stageMap = new Map(stages.map((s) => [s.id, s]));
  const desired = new Map<number, 'pending' | 'in_progress' | 'done'>();
  for (const s of stages) {
    const parts = partsByStage.get(s.id) ?? [];
    let st: 'pending' | 'in_progress' | 'done' = 'pending';
    if (parts.length > 0) {
      if (parts.every((p) => p.status === 'done')) st = 'done';
      else if (parts.some((p) => p.status !== 'pending')) st = 'in_progress';
    }
    desired.set(s.id, st);
  }
  // 串行一致性守卫：前置阶段未完成时，后继阶段不得处于进行中/已完成
  for (const s of stages) {
    const st = desired.get(s.id)!;
    if (st === 'pending' || s.depends_on_stage_id == null) continue;
    const depStage = stageMap.get(s.depends_on_stage_id);
    const depStatus = depStage ? (desired.get(depStage.id) ?? depStage.status) : null;
    if (depStatus !== 'done') {
      throw new AppError(
        409,
        `阶段「${s.name}」的前置阶段尚未完成，不能处于${st === 'done' ? '已完成' : '进行中'}状态`,
        'STAGE_DEPENDENCY_NOT_DONE'
      );
    }
  }
  for (const s of stages) {
    const st = desired.get(s.id)!;
    if (st !== s.status) {
      db.prepare('UPDATE task_stages SET status = ? WHERE id = ?').run(st, s.id);
      if (st === 'done') {
        justDoneStages.push(s);
      } else if (st === 'in_progress' && s.status === 'pending') {
        for (const p of partsByStage.get(s.id) ?? []) {
          if (p.user_id === actorId) continue;
          createNotification({
            userId: p.user_id,
            type: 'stage_started',
            title: '阶段已开始',
            body: `任务「${task.title}」的阶段「${s.name}」已开始，请及时处理。`,
            taskId,
            stageId: s.id,
            dedupeKey: `stage_started:${s.id}:${p.user_id}`
          });
        }
      }
      s.status = st;
    }
  }

  let newStatus: TaskStatus | null = null;
  if (stages.length > 0) {
    if (stages.every((s) => s.status === 'done')) newStatus = 'done';
    else if (stages.some((s) => s.status !== 'pending')) newStatus = 'in_progress';
    else newStatus = 'todo';
  } else {
    const parts = nullParts;
    if (parts.length > 0) {
      if (parts.every((p) => p.status === 'done')) newStatus = 'done';
      else if (parts.some((p) => p.status !== 'pending')) newStatus = 'in_progress';
      else newStatus = 'todo';
    }
    if (newStatus === 'in_progress' && task.status === 'todo') {
      for (const p of parts) {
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
  }
  if (newStatus && newStatus !== task.status) {
    if (task.status === 'done' && newStatus !== 'done') assertTaskReopenAllowed(taskId);
    db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(newStatus, now, taskId);
  }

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
  } else if (stages.length === 0 && newStatus === 'done' && task.status !== 'done') {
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
