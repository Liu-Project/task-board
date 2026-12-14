import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA cache_size = -32000;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec('PRAGMA mmap_size = 268435456;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  avatar_color  TEXT NOT NULL DEFAULT '#4F46E5',
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority    TEXT NOT NULL DEFAULT 'medium'
              CHECK (priority IN ('low','medium','high','urgent')),
  status      TEXT NOT NULL DEFAULT 'todo'
              CHECK (status IN ('todo','in_progress','done','revoked')),
  prev_status TEXT,
  owner_id    INTEGER NOT NULL REFERENCES users(id),
  start_date  TEXT,
  due_date    TEXT,
  progress    INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  depends_on_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  revoked_at  TEXT,
  completed_at TEXT,
  deleted_at  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_stages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending','in_progress','done')),
  due_date   TEXT,
  start_date TEXT,
  progress   INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  parent_stage_id INTEGER REFERENCES task_stages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS participations (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id          INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  stage_id         INTEGER REFERENCES task_stages(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','in_progress','done','blocked')),
  note             TEXT,
  status_changed_at TEXT NOT NULL,
  overdue_reason   TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_part_all ON participations(task_id, user_id)
  WHERE stage_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_part_stage ON participations(task_id, user_id, stage_id)
  WHERE stage_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS status_history (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  participation_id INTEGER NOT NULL REFERENCES participations(id) ON DELETE CASCADE,
  task_id          INTEGER NOT NULL,
  stage_id         INTEGER,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  is_overdue       INTEGER NOT NULL DEFAULT 0,
  note             TEXT,
  created_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  action     TEXT NOT NULL,
  task_id    INTEGER,
  detail     TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  task_id    INTEGER,
  stage_id   INTEGER,
  dedupe_key TEXT NOT NULL UNIQUE,
  read_at    TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  leader_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_tasks_owner  ON tasks(owner_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS ix_part_user    ON participations(user_id, status);
CREATE INDEX IF NOT EXISTS ix_part_task    ON participations(task_id);
CREATE INDEX IF NOT EXISTS ix_part_stage_status ON participations(stage_id, status);
CREATE INDEX IF NOT EXISTS ix_part_task_null ON participations(task_id) WHERE stage_id IS NULL;
CREATE INDEX IF NOT EXISTS ix_stages_task  ON task_stages(task_id, sort_order);
CREATE INDEX IF NOT EXISTS ix_history_task ON status_history(task_id, created_at);
CREATE INDEX IF NOT EXISTS ix_history_user ON status_history(user_id, created_at);
CREATE INDEX IF NOT EXISTS ix_audit_task   ON audit_logs(task_id, created_at);
CREATE INDEX IF NOT EXISTS ix_notif_user   ON notifications(user_id, read_at, created_at);
CREATE INDEX IF NOT EXISTS ix_tasks_due    ON tasks(due_date);
CREATE INDEX IF NOT EXISTS ix_stages_due   ON task_stages(due_date);
CREATE INDEX IF NOT EXISTS ix_tasks_span_end
  ON tasks(COALESCE(due_date, start_date, created_at));
CREATE INDEX IF NOT EXISTS ix_tasks_span_start
  ON tasks(COALESCE(start_date, due_date, created_at));
`);

const taskColumns = db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[];
if (!taskColumns.some((c) => c.name === 'start_date')) {
  db.exec('ALTER TABLE tasks ADD COLUMN start_date TEXT;');
}
if (!taskColumns.some((c) => c.name === 'depends_on_task_id')) {
  db.exec(
    'ALTER TABLE tasks ADD COLUMN depends_on_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL;'
  );
}
if (!taskColumns.some((c) => c.name === 'progress')) {
  db.exec('ALTER TABLE tasks ADD COLUMN progress INTEGER NOT NULL DEFAULT 0;');
  db.exec(
    "UPDATE tasks SET progress = CASE status WHEN 'done' THEN 100 WHEN 'in_progress' THEN 50 ELSE 0 END;"
  );
}
if (!taskColumns.some((c) => c.name === 'completed_at')) {
  db.exec('ALTER TABLE tasks ADD COLUMN completed_at TEXT;');
  db.exec("UPDATE tasks SET completed_at = updated_at WHERE status = 'done';");
}
if (!taskColumns.some((c) => c.name === 'estimated_hours')) {
  db.exec('ALTER TABLE tasks ADD COLUMN estimated_hours REAL;');
}
if (!taskColumns.some((c) => c.name === 'wbs')) {
  db.exec('ALTER TABLE tasks ADD COLUMN wbs TEXT;');
}
db.exec('CREATE INDEX IF NOT EXISTS ix_tasks_dep ON tasks(depends_on_task_id);');
db.exec('CREATE INDEX IF NOT EXISTS ix_tasks_completed ON tasks(completed_at);');

const stageColumns = db.prepare('PRAGMA table_info(task_stages)').all() as { name: string }[];
if (!stageColumns.some((c) => c.name === 'depends_on_stage_id')) {
  db.exec(
    'ALTER TABLE task_stages ADD COLUMN depends_on_stage_id INTEGER REFERENCES task_stages(id) ON DELETE SET NULL;'
  );
}
if (!stageColumns.some((c) => c.name === 'progress')) {
  db.exec('ALTER TABLE task_stages ADD COLUMN progress INTEGER NOT NULL DEFAULT 0;');
  db.exec(
    "UPDATE task_stages SET progress = CASE status WHEN 'done' THEN 100 WHEN 'in_progress' THEN 50 ELSE 0 END;"
  );
  db.exec(
    `UPDATE tasks SET progress = COALESCE(
       (SELECT CAST(ROUND(AVG(progress)) AS INTEGER) FROM task_stages WHERE task_id = tasks.id),
       progress
     )
     WHERE EXISTS (SELECT 1 FROM task_stages WHERE task_id = tasks.id)`
  );
}
if (!stageColumns.some((c) => c.name === 'note')) {
  db.exec("ALTER TABLE task_stages ADD COLUMN note TEXT NOT NULL DEFAULT '';");
}
if (!stageColumns.some((c) => c.name === 'parent_stage_id')) {
  db.exec(
    'ALTER TABLE task_stages ADD COLUMN parent_stage_id INTEGER REFERENCES task_stages(id) ON DELETE SET NULL;'
  );
}
if (!stageColumns.some((c) => c.name === 'start_date')) {
  db.exec('ALTER TABLE task_stages ADD COLUMN start_date TEXT;');
}
if (!stageColumns.some((c) => c.name === 'estimated_hours')) {
  db.exec('ALTER TABLE task_stages ADD COLUMN estimated_hours REAL;');
}
if (!stageColumns.some((c) => c.name === 'wbs')) {
  db.exec('ALTER TABLE task_stages ADD COLUMN wbs TEXT;');
}
db.exec('CREATE INDEX IF NOT EXISTS ix_stages_parent ON task_stages(parent_stage_id);');

const partColumns = db.prepare('PRAGMA table_info(participations)').all() as { name: string }[];
if (!partColumns.some((c) => c.name === 'auto_completed')) {
  db.exec('ALTER TABLE participations ADD COLUMN auto_completed INTEGER NOT NULL DEFAULT 0;');
}

const groupColumns = db.prepare('PRAGMA table_info(groups)').all() as { name: string }[];
if (!groupColumns.some((c) => c.name === 'leader_id')) {
  db.exec('ALTER TABLE groups ADD COLUMN leader_id INTEGER REFERENCES users(id) ON DELETE SET NULL;');
}
if (!groupColumns.some((c) => c.name === 'sort_order')) {
  db.exec('ALTER TABLE groups ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;');
}


function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 统一使用本地时间字符串 YYYY-MM-DD HH:mm:ss（字典序可比） */
export function formatDateTime(d: Date): string {
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

export function nowStr(): string {
  return formatDateTime(new Date());
}

/** 接受 ISO / 'YYYY-MM-DD HH:mm(:ss)' / Date 输入，输出统一格式；非法返回 null */
export function normalizeDateTime(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return null;
  const d = new Date(value as string | number | Date);
  if (Number.isNaN(d.getTime())) return null;
  return formatDateTime(d);
}

/** 事务包装（node:sqlite 无内置事务助手） */
export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback error */
    }
    throw err;
  }
}

export function audit(userId: number, action: string, taskId: number | null, detail?: unknown): void {
  db.prepare(
    'INSERT INTO audit_logs (user_id, action, task_id, detail, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, action, taskId, detail ? JSON.stringify(detail) : null, nowStr());
}

