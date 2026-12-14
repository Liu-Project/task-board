import { db, formatDateTime, nowStr } from './db.js';
import { sendToUsers } from './sse.js';
import { purgeUserCache } from './responseCache.js';
import type { NotificationDto, NotificationRow } from './types.js';

export type NotificationType =
  | 'stage_started'
  | 'task_started'
  | 'due_soon'
  | 'overdue'
  | 'stage_done'
  | 'task_done';

interface CreateNotificationInput {
  userId: number;
  type: NotificationType;
  title: string;
  body: string;
  taskId?: number | null;
  stageId?: number | null;
  dedupeKey: string;
}

function toDto(row: NotificationRow): NotificationDto {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    taskId: row.task_id,
    stageId: row.stage_id,
    readAt: row.read_at,
    createdAt: row.created_at
  };
}

export function createNotification(input: CreateNotificationInput): void {
  const now = nowStr();
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO notifications
       (user_id, type, title, body, task_id, stage_id, dedupe_key, read_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    )
    .run(
      input.userId,
      input.type,
      input.title,
      input.body,
      input.taskId ?? null,
      input.stageId ?? null,
      input.dedupeKey,
      now
    );
  if (Number(info.changes) === 0) return;
  purgeUserCache(input.userId);
  const payload: NotificationDto = {
    id: Number(info.lastInsertRowid),
    type: input.type,
    title: input.title,
    body: input.body,
    taskId: input.taskId ?? null,
    stageId: input.stageId ?? null,
    readAt: null,
    createdAt: now
  };
  sendToUsers([input.userId], 'notification', payload);
}

export function listNotifications(
  me: number,
  page = 1,
  pageSize = 20
): {
  items: NotificationDto[];
  total: number;
  unread: number;
  page: number;
  pageSize: number;
} {
  const size = Math.min(50, Math.max(1, pageSize));
  const p = Math.max(1, page);
  const total = (
    db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?').get(me) as { n: number }
  ).n;
  const unread = (
    db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .get(me) as { n: number }
  ).n;
  const rows = db
    .prepare(
      `SELECT * FROM notifications WHERE user_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(me, size, (p - 1) * size) as unknown as NotificationRow[];
  return { items: rows.map(toDto), total, unread, page: p, pageSize: size };
}

export function markNotificationsRead(me: number, ids?: number[] | null): void {
  const now = nowStr();
  if (!ids || ids.length === 0) {
    db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(
      now,
      me
    );
    return;
  }
  const clean = ids.filter((id) => Number.isInteger(id) && id > 0);
  if (clean.length === 0) return;
  const placeholders = clean.map(() => '?').join(',');
  db.prepare(
    `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${placeholders})`
  ).run(now, me, ...clean);
}

interface DeadlineRow {
  user_id: number;
  task_id: number;
  task_title: string;
  task_due: string | null;
  stage_id: number | null;
  stage_name: string | null;
  stage_due: string | null;
}

/** 扫描 12 小时内到期与已超期的未完成参与，生成提醒（幂等去重） */
export function scanDeadlineNotifications(): void {
  const now = nowStr();
  const soon = formatDateTime(new Date(Date.now() + 12 * 3600 * 1000));

  const staged = db
    .prepare(
      `SELECT p.user_id, t.id AS task_id, t.title AS task_title, t.due_date AS task_due,
              s.id AS stage_id, s.name AS stage_name, s.due_date AS stage_due
       FROM participations p
       JOIN tasks t ON t.id = p.task_id
       JOIN task_stages s ON s.id = p.stage_id
       WHERE p.status <> 'done'
         AND t.deleted_at IS NULL
         AND t.status NOT IN ('done', 'revoked')
         AND s.status <> 'done'
         AND COALESCE(s.due_date, t.due_date) IS NOT NULL
         AND COALESCE(s.due_date, t.due_date) <= ?`
    )
    .all(soon) as unknown as DeadlineRow[];

  const simple = db
    .prepare(
      `SELECT p.user_id, t.id AS task_id, t.title AS task_title, t.due_date AS task_due,
              NULL AS stage_id, NULL AS stage_name, NULL AS stage_due
       FROM participations p
       JOIN tasks t ON t.id = p.task_id
       WHERE p.stage_id IS NULL
         AND p.status <> 'done'
         AND t.deleted_at IS NULL
         AND t.status NOT IN ('done', 'revoked')
         AND t.due_date IS NOT NULL
         AND t.due_date <= ?`
    )
    .all(soon) as unknown as DeadlineRow[];

  for (const row of [...staged, ...simple]) {
    const deadline = row.stage_due ?? row.task_due;
    if (!deadline) continue;
    const scope = row.stage_id != null ? 'stage' : 'task';
    const subject = row.stage_name
      ? `任务「${row.task_title}」的阶段「${row.stage_name}」`
      : `任务「${row.task_title}」`;
    if (deadline <= now) {
      createNotification({
        userId: row.user_id,
        type: 'overdue',
        title: row.stage_id != null ? '阶段已超期' : '任务已超期',
        body: `${subject}已于 ${deadline} 截止，你仍未完成，请尽快处理。`,
        taskId: row.task_id,
        stageId: row.stage_id,
        dedupeKey: `overdue:${scope}:${row.stage_id ?? row.task_id}:${row.user_id}`
      });
    } else if (deadline <= soon) {
      createNotification({
        userId: row.user_id,
        type: 'due_soon',
        title: row.stage_id != null ? '阶段即将截止' : '任务即将截止',
        body: `${subject}将于 ${deadline} 截止（不足 12 小时），你仍未完成，请及时处理。`,
        taskId: row.task_id,
        stageId: row.stage_id,
        dedupeKey: `due12:${scope}:${row.stage_id ?? row.task_id}:${row.user_id}`
      });
    }
  }
}

let reminderTimer: NodeJS.Timeout | null = null;

export function startReminderLoop(intervalMs = 5 * 60 * 1000): void {
  if (reminderTimer) return;
  const tick = () => {
    try {
      scanDeadlineNotifications();
    } catch {
      // 提醒扫描失败不影响主服务
    }
  };
  reminderTimer = setInterval(tick, intervalMs);
  reminderTimer.unref?.();
  const first = setTimeout(tick, 10 * 1000);
  first.unref?.();
}
