import * as XLSX from 'xlsx';
import { audit, db, nowStr, transaction } from './db.js';
import { AppError, type StageRow, type TaskRow, type UserRow } from './types.js';
import {
  getStageTotalHoursMap,
  insertTaskTx,
  refreshProgress,
  relatedUserIds,
  type CreateTaskInput,
  type StageInput
} from './taskService.js';
import { sendToUsers } from './sse.js';
import { addDays, addWorkdays, countWorkdays, formatDate, parseDate, startOfDay } from './workday.js';

export const EXCEL_HEADER = [
  'WBS',
  '任务',
  '开始日期',
  '结束日期',
  '工期',
  '进度',
  '负责人',
  '备注'
] as const;

type ExcelHeader = (typeof EXCEL_HEADER)[number];

export interface ImportSkippedRow {
  row: number;
  task: string;
  reason: string;
}

export interface ImportResult {
  addedTasks: number;
  addedStages: number;
  skipped: ImportSkippedRow[];
  unmatchedOwners: string[];
  warnings: string[];
  taskIds: number[];
}

interface ParsedRow {
  rowNumber: number;
  wbs: string;
  parts: number[] | null;
  text: string;
  start: Date | null;
  end: Date | null;
  /** 工期列即估算工时（小时） */
  duration: number | null;
  progress: number;
  owners: string[];
  note: string;
}

interface UserIndex {
  byName: Map<string, number[]>;
  byUsername: Map<string, number[]>;
}

interface ExportBundle {
  task: TaskRow & { owner_name: string };
  stages: StageRow[];
  participations: { stage_id: number | null; display_name: string }[];
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === '';
}

function parseExcelDate(value: unknown): Date | null {
  if (value instanceof Date) return startOfDay(value);
  if (typeof value === 'number') {
    const code = XLSX.SSF.parse_date_code(value);
    if (!code) return null;
    return new Date(code.y, code.m - 1, code.d);
  }
  if (isBlank(value)) return null;
  const raw = String(value).trim();
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(raw);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : startOfDay(d);
}

/** 工期列即估算工时（小时）：严格按 Excel 数值导入，允许 0 与 1 位小数 */
function parseDuration(value: unknown): number | null {
  if (isBlank(value)) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10) / 10;
}

/** 缺失日期时按 8 小时/工作日换算工作日数用于排期（仅排期，工时仍取工期原值） */
function workdaysFromHours(hours: number | null): number {
  return Math.max(1, Math.ceil((hours ?? 8) / 8));
}

function parseProgressValue(value: unknown): number {
  if (isBlank(value)) return 0;
  let n: number;
  if (typeof value === 'string' && value.includes('%')) {
    n = Number(value.replace('%', '').trim());
  } else {
    n = Number(value);
    if (Number.isFinite(n) && n > 0 && n < 1) n *= 100;
  }
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function splitOwners(value: unknown): string[] {
  if (isBlank(value)) return [];
  return String(value)
    .split(/[;；,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseWbs(value: unknown): number[] | null {
  if (isBlank(value)) return null;
  const parts = String(value)
    .trim()
    .split('.')
    .map((p) => Number.parseInt(p, 10));
  if (parts.length === 0 || parts.some((p) => !Number.isInteger(p) || p < 1)) return null;
  return parts;
}

function compareWbs(a: number[] | null, b: number[] | null): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function parseWorkbook(buffer: Buffer): ParsedRow[] {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '', raw: true });
  return rows
    .map((r, index) => {
      const get = (key: ExcelHeader): unknown => {
        for (const k of Object.keys(r)) {
          if (k.trim() === key) return r[k];
        }
        return '';
      };
      const text = String(get('任务') ?? '').trim();
      return {
        rowNumber: index + 2,
        wbs: String(get('WBS') ?? '').trim(),
        parts: parseWbs(get('WBS')),
        text,
        start: parseExcelDate(get('开始日期')),
        end: parseExcelDate(get('结束日期')),
        duration: parseDuration(get('工期')),
        progress: parseProgressValue(get('进度')),
        owners: splitOwners(get('负责人')),
        note: String(get('备注') ?? '').trim()
      } satisfies ParsedRow;
    })
    .filter((r) => r.text !== '');
}

function buildUserIndex(): UserIndex {
  const rows = db
    .prepare('SELECT id, username, display_name FROM users')
    .all() as unknown as Pick<UserRow, 'id' | 'username' | 'display_name'>[];
  const byName = new Map<string, number[]>();
  const byUsername = new Map<string, number[]>();
  for (const row of rows) {
    const name = row.display_name.trim().toLowerCase();
    const username = row.username.trim().toLowerCase();
    const nameList = byName.get(name) ?? [];
    nameList.push(row.id);
    byName.set(name, nameList);
    const usernameList = byUsername.get(username) ?? [];
    usernameList.push(row.id);
    byUsername.set(username, usernameList);
  }
  return { byName, byUsername };
}

function matchOwners(
  names: string[],
  index: UserIndex
): { ids: number[]; unmatched: string[]; ambiguous: string[] } {
  const ids: number[] = [];
  const seen = new Set<number>();
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  for (const name of names) {
    const key = name.trim().toLowerCase();
    const candidates = [...(index.byName.get(key) ?? []), ...(index.byUsername.get(key) ?? [])];
    const unique = [...new Set(candidates)];
    if (unique.length === 1) {
      if (!seen.has(unique[0])) {
        seen.add(unique[0]);
        ids.push(unique[0]);
      }
    } else if (unique.length > 1) {
      ambiguous.push(name);
      unmatched.push(name);
    } else {
      unmatched.push(name);
    }
  }
  return { ids, unmatched, ambiguous };
}

function dueFromExclusiveEnd(start: Date, end: Date): Date {
  const last = startOfDay(addDays(end, -1));
  return last < startOfDay(start) ? startOfDay(start) : last;
}

function startDateTime(d: Date): string {
  return `${formatDate(d)} 09:00:00`;
}

function dueDateTime(d: Date): string {
  return `${formatDate(d)} 18:00:00`;
}

function progressStatus(progress: number): 'pending' | 'in_progress' | 'done' {
  if (progress >= 100) return 'done';
  if (progress > 0) return 'in_progress';
  return 'pending';
}

function clampText(value: string, max: number): { text: string; truncated: boolean } {
  if (value.length <= max) return { text: value, truncated: false };
  return { text: value.slice(0, max), truncated: true };
}

export function importTasksFromExcel(ownerId: number, buffer: Buffer): ImportResult {
  const rows = parseWorkbook(buffer);
  if (rows.length === 0) {
    throw new AppError(400, '文件中没有有效数据（任务名为空的行已跳过）');
  }

  const skipped: ImportSkippedRow[] = [];
  const warnings: string[] = [];
  const unmatchedOwners = new Set<string>();
  const ambiguousOwners = new Set<string>();
  const userIndex = buildUserIndex();

  const groups = new Map<string, { top: number; firstRow: number; rows: ParsedRow[] }>();
  rows.forEach((row, index) => {
    const key = row.parts ? String(row.parts[0]) : `__row_${index}`;
    const top = row.parts ? row.parts[0] : Number.MAX_SAFE_INTEGER;
    const group = groups.get(key) ?? { top, firstRow: row.rowNumber, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  });
  const orderedGroups = [...groups.values()].sort(
    (a, b) => a.top - b.top || a.firstRow - b.firstRow
  );

  const inputs: {
    input: CreateTaskInput;
    stageCount: number;
    stageProgress: number[];
    taskProgress: number;
  }[] = [];

  for (const group of orderedGroups) {
    const topRows = group.rows.filter((r) => r.parts && r.parts.length === 1);
    if (topRows.length > 1) {
      warnings.push(`WBS 顶层编号重复：第 ${topRows.map((r) => r.rowNumber).join('、')} 行`);
    }
    const taskRow = topRows[0] ?? group.rows[0];
    if (!topRows[0]) {
      warnings.push(`WBS ${taskRow.wbs || '(空)'} 缺少顶层任务行，已用第 ${taskRow.rowNumber} 行作为任务`);
    }
    const stageRows = group.rows
      .filter((r) => r !== taskRow)
      .sort((a, b) => compareWbs(a.parts, b.parts) || a.rowNumber - b.rowNumber);

    const starts = group.rows.map((r) => r.start).filter((d): d is Date => !!d);
    const ends = group.rows.map((r) => r.end).filter((d): d is Date => !!d);
    const groupStart = starts.length > 0 ? new Date(Math.min(...starts.map((d) => d.valueOf()))) : null;
    const groupEnd = ends.length > 0 ? new Date(Math.max(...ends.map((d) => d.valueOf()))) : null;

    let taskStart = taskRow.start ?? groupStart;
    let taskEnd = taskRow.end ?? groupEnd;
    if (!taskStart && taskEnd) {
      taskStart = addWorkdays(taskEnd, -workdaysFromHours(taskRow.duration));
    }
    if (!taskStart) {
      skipped.push({ row: taskRow.rowNumber, task: taskRow.text, reason: '缺少开始日期' });
      continue;
    }
    if (!taskEnd) {
      taskEnd = addWorkdays(taskStart, workdaysFromHours(taskRow.duration));
    }
    if (taskEnd <= taskStart) {
      taskEnd = addWorkdays(taskStart, workdaysFromHours(taskRow.duration));
    }

    const titleResult = clampText(taskRow.text, 120);
    if (titleResult.truncated) {
      warnings.push(`第 ${taskRow.rowNumber} 行任务标题超过 120 字，已截断`);
    }

    const taskOwnerMatch = matchOwners(taskRow.owners, userIndex);
    taskOwnerMatch.unmatched.forEach((n) => unmatchedOwners.add(n));
    taskOwnerMatch.ambiguous.forEach((n) => ambiguousOwners.add(n));

    const stageInputs: StageInput[] = [];
    const stageProgress: number[] = [];
    const stageIndexByWbs = new Map<string, number>();
    let addedStageCount = 0;
    for (const stageRow of stageRows) {
      if (stageInputs.length >= 100) {
        skipped.push({ row: stageRow.rowNumber, task: stageRow.text, reason: '单个任务阶段超过 100 个' });
        continue;
      }
      const nameResult = clampText(stageRow.text, 80);
      if (nameResult.truncated) {
        warnings.push(`第 ${stageRow.rowNumber} 行阶段名称超过 80 字，已截断`);
      }
      const stageOwnerMatch = matchOwners(stageRow.owners, userIndex);
      stageOwnerMatch.unmatched.forEach((n) => unmatchedOwners.add(n));
      stageOwnerMatch.ambiguous.forEach((n) => ambiguousOwners.add(n));

      let stageStart = stageRow.start ?? taskStart;
      let stageEnd = stageRow.end;
      if (!stageEnd) {
        stageEnd = addWorkdays(stageStart, workdaysFromHours(stageRow.duration));
      }
      if (stageEnd <= stageStart) {
        stageEnd = addWorkdays(stageStart, workdaysFromHours(stageRow.duration));
      }
      const stageDue = dueFromExclusiveEnd(stageStart, stageEnd);

      let parentIndex: number | null = null;
      if (stageRow.parts && stageRow.parts.length > 2) {
        for (let depth = stageRow.parts.length - 1; depth >= 2; depth -= 1) {
          const parentKey = stageRow.parts.slice(0, depth).join('.');
          if (stageIndexByWbs.has(parentKey)) {
            parentIndex = stageIndexByWbs.get(parentKey)!;
            break;
          }
        }
      }

      const stageNote = [
        stageRow.note,
        stageOwnerMatch.unmatched.length > 0
          ? `未匹配负责人：${stageOwnerMatch.unmatched.join('、')}`
          : ''
      ]
        .filter(Boolean)
        .join('\n');

      stageInputs.push({
        name: nameResult.text,
        note: stageNote,
        dueDate: dueDateTime(stageDue),
        startDate: startDateTime(stageStart),
        estimatedHours: stageRow.duration,
        wbs: stageRow.wbs || null,
        progress: stageRow.progress,
        dependsOnIndex: null,
        parentIndex,
        participants: stageOwnerMatch.ids
      });
      stageProgress.push(stageRow.progress);
      if (stageRow.parts) stageIndexByWbs.set(stageRow.parts.join('.'), stageInputs.length - 1);
      addedStageCount += 1;
    }

    const noteParts = [taskRow.note];
    if (taskOwnerMatch.unmatched.length > 0) {
      noteParts.push(`未匹配负责人：${taskOwnerMatch.unmatched.join('、')}`);
    }
    const description = clampText(noteParts.filter(Boolean).join('\n\n'), 5000);
    if (description.truncated) {
      warnings.push(`第 ${taskRow.rowNumber} 行备注超过 5000 字，已截断`);
    }

    inputs.push({
      input: {
        title: titleResult.text,
        description: description.text,
        priority: 'medium',
        startDate: startDateTime(taskStart),
        dueDate: dueDateTime(dueFromExclusiveEnd(taskStart, taskEnd)),
        estimatedHours: taskRow.duration,
        wbs: taskRow.parts ? String(taskRow.parts[0]) : null,
        dependsOnTaskId: null,
        stages: stageInputs,
        participants: taskOwnerMatch.ids
      },
      stageCount: addedStageCount,
      stageProgress,
      taskProgress: taskRow.progress
    });
  }

  if (inputs.length === 0) {
    throw new AppError(400, '没有可导入的任务，请检查开始日期与任务名称');
  }

  const now = nowStr();
  const taskIds = transaction(() => {
    const ids: number[] = [];
    for (const item of inputs) {
      const id = insertTaskTx(ownerId, item.input, now);
      const stages = db
        .prepare(
          `SELECT s.id, s.parent_stage_id,
                  (SELECT COUNT(*) FROM participations p
                   WHERE p.task_id = s.task_id AND p.stage_id = s.id) AS part_count,
                  (SELECT COUNT(*) FROM task_stages c WHERE c.parent_stage_id = s.id) AS child_count
           FROM task_stages s WHERE s.task_id = ? ORDER BY s.sort_order, s.id`
        )
        .all(id) as unknown as {
        id: number;
        parent_stage_id: number | null;
        part_count: number;
        child_count: number;
      }[];
      if (stages.length === 0) {
        const taskStatus = progressStatus(item.taskProgress);
        db.prepare(
          `UPDATE participations SET status = ?, status_changed_at = ?, updated_at = ?
           WHERE task_id = ? AND stage_id IS NULL`
        ).run(taskStatus, now, now, id);
        if (item.input.participants?.length === 0 && item.taskProgress >= 100) {
          db.prepare(
            "UPDATE tasks SET status = 'done', progress = 100, completed_at = ?, updated_at = ? WHERE id = ?"
          ).run(now, now, id);
        }
      } else {
        stages.forEach((stage, index) => {
          const progress = item.stageProgress[index] ?? 0;
          if (progress <= 0) return;
          if (stage.part_count > 0) {
            const status = progressStatus(progress);
            db.prepare(
              `UPDATE participations SET status = ?, status_changed_at = ?, updated_at = ?
               WHERE task_id = ? AND stage_id = ?`
            ).run(status, now, now, id, stage.id);
          } else if (progress >= 100 && stage.child_count === 0) {
            db.prepare("UPDATE task_stages SET status = 'done', progress = 100 WHERE id = ?").run(
              stage.id
            );
          }
        });
      }
      refreshProgress(id, ownerId, false);
      ids.push(id);
    }
    return ids;
  });

  for (const id of taskIds) {
    const row = db.prepare('SELECT title FROM tasks WHERE id = ?').get(id) as
      | { title: string }
      | undefined;
    audit(ownerId, 'import_create', id, { title: row?.title ?? '', source: 'excel' });
  }
  for (const id of taskIds) {
    const related = relatedUserIds(id, ownerId);
    if (related.size > 0) sendToUsers(related, 'task.created', { taskId: id });
  }

  return {
    addedTasks: taskIds.length,
    addedStages: inputs.reduce((sum, item) => sum + item.stageCount, 0),
    skipped,
    unmatchedOwners: [...unmatchedOwners].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    warnings: [
      ...warnings,
      ...([...ambiguousOwners].length > 0
        ? [`以下负责人存在重名，未自动匹配：${[...ambiguousOwners].join('、')}`]
        : [])
    ],
    taskIds
  };
}

function loadExportBundles(me: number, isAdmin: boolean): ExportBundle[] {
  const where = ['t.deleted_at IS NULL', "t.status <> 'revoked'"];
  const params: Record<string, number> = {};
  if (!isAdmin) {
    where.push(
      '(t.owner_id = :me OR t.id IN (SELECT task_id FROM participations WHERE user_id = :me))'
    );
    params.me = me;
  }
  const sql = `SELECT t.*, u.display_name AS owner_name
       FROM tasks t JOIN users u ON u.id = t.owner_id
       WHERE ${where.join(' AND ')}
       ORDER BY COALESCE(t.start_date, t.created_at), t.id`;
  const tasks = (
    isAdmin ? db.prepare(sql).all() : db.prepare(sql).all(params)
  ) as unknown as (TaskRow & { owner_name: string })[];
  if (tasks.length === 0) return [];

  const placeholders = tasks.map(() => '?').join(',');
  const taskIds = tasks.map((t) => t.id);
  const stages = db
    .prepare(
      `SELECT * FROM task_stages WHERE task_id IN (${placeholders}) ORDER BY sort_order, id`
    )
    .all(...taskIds) as unknown as StageRow[];
  const parts = db
    .prepare(
      `SELECT p.task_id, p.stage_id, u.display_name
       FROM participations p JOIN users u ON u.id = p.user_id
       WHERE p.task_id IN (${placeholders})
       ORDER BY p.stage_id IS NOT NULL, p.stage_id, p.id`
    )
    .all(...taskIds) as unknown as {
    task_id: number;
    stage_id: number | null;
    display_name: string;
  }[];

  const stagesByTask = new Map<number, StageRow[]>();
  for (const stage of stages) {
    const list = stagesByTask.get(stage.task_id) ?? [];
    list.push(stage);
    stagesByTask.set(stage.task_id, list);
  }
  const partsByTask = new Map<number, ExportBundle['participations']>();
  for (const part of parts) {
    const list = partsByTask.get(part.task_id) ?? [];
    list.push({ stage_id: part.stage_id, display_name: part.display_name });
    partsByTask.set(part.task_id, list);
  }

  return tasks.map((task) => ({
    task,
    stages: stagesByTask.get(task.id) ?? [],
    participations: partsByTask.get(task.id) ?? []
  }));
}

function dateOnly(value: string | null): Date | null {
  if (!value) return null;
  return parseDate(value.slice(0, 10));
}

function ownersFor(bundle: ExportBundle, stageId: number | null): string {
  const names = bundle.participations
    .filter((p) => p.stage_id === stageId)
    .map((p) => p.display_name);
  return [...new Set(names)].join('; ');
}

export function buildExportWorkbook(me: number, isAdmin: boolean): Buffer {
  const bundles = loadExportBundles(me, isAdmin);
  const rows: Record<ExcelHeader, string | number>[] = [];
  bundles.forEach((bundle, taskIndex) => {
    const taskWbs = bundle.task.wbs ?? String(taskIndex + 1);
    const taskStart = dateOnly(bundle.task.start_date);
    const taskDue = dateOnly(bundle.task.due_date);
    const taskEndExclusive = taskDue ? addDays(taskDue, 1) : null;
    const stageHours = getStageTotalHoursMap(bundle.task, bundle.stages);
    const rootHours = bundle.stages
      .filter((s) => s.parent_stage_id == null)
      .reduce((sum, s) => sum + (stageHours.get(s.id) ?? 0), 0);
    const taskHours =
      bundle.task.estimated_hours != null
        ? bundle.task.estimated_hours
        : bundle.stages.length > 0
          ? rootHours
          : taskStart && taskDue
            ? Math.max(1, countWorkdays(startOfDay(taskStart), addDays(startOfDay(taskDue), 1))) * 8
            : 8;
    rows.push({
      WBS: taskWbs,
      任务: bundle.task.title,
      开始日期: taskStart ? formatDate(taskStart) : '',
      结束日期: taskEndExclusive ? formatDate(taskEndExclusive) : '',
      工期: taskHours,
      进度: bundle.task.progress,
      负责人: ownersFor(bundle, null),
      备注: bundle.task.description
    });

    const stageById = new Map(bundle.stages.map((s) => [s.id, s]));
    const childrenByParent = new Map<number | null, StageRow[]>();
    for (const stage of bundle.stages) {
      const parentId =
        stage.parent_stage_id != null && stageById.has(stage.parent_stage_id)
          ? stage.parent_stage_id
          : null;
      const list = childrenByParent.get(parentId) ?? [];
      list.push(stage);
      childrenByParent.set(parentId, list);
    }
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    }

    const emitStage = (
      stage: StageRow,
      wbs: string,
      parentStart: Date | null,
      parentDue: Date | null
    ) => {
      const dep = stage.depends_on_stage_id != null ? stageById.get(stage.depends_on_stage_id) : undefined;
      const depDue = dep?.due_date ? dateOnly(dep.due_date) : null;
      const stageStart =
        dateOnly(stage.start_date) ?? (depDue ? addDays(depDue, 1) : (parentStart ?? taskStart));
      const stageDue = dateOnly(stage.due_date) ?? parentDue ?? taskDue;
      const stageEndExclusive = stageDue ? addDays(stageDue, 1) : null;
      rows.push({
        WBS: stage.wbs ?? wbs,
        任务: stage.name,
        开始日期: stageStart ? formatDate(stageStart) : '',
        结束日期: stageEndExclusive ? formatDate(stageEndExclusive) : '',
        工期: stageHours.get(stage.id) ?? '',
        进度: stage.progress,
        负责人: ownersFor(bundle, stage.id),
        备注: stage.note
      });
      const children = childrenByParent.get(stage.id) ?? [];
      children.forEach((child, index) => {
        emitStage(child, `${wbs}.${index + 1}`, stageStart, stageDue);
      });
    };

    (childrenByParent.get(null) ?? []).forEach((stage, index) => {
      emitStage(stage, `${taskWbs}.${index + 1}`, taskStart, taskDue);
    });
  });

  const ws = XLSX.utils.json_to_sheet(rows, { header: [...EXCEL_HEADER] });
  ws['!cols'] = [
    { wch: 6 },
    { wch: 40 },
    { wch: 12 },
    { wch: 12 },
    { wch: 8 },
    { wch: 6 },
    { wch: 20 },
    { wch: 30 }
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '任务');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function buildTemplateWorkbook(): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([[...EXCEL_HEADER]]);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 40 },
    { wch: 12 },
    { wch: 12 },
    { wch: 8 },
    { wch: 6 },
    { wch: 20 },
    { wch: 30 }
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '任务');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export interface StageStartHint {
  taskTitle: string;
  stageName: string;
  startDate: string;
}

/** 从 Excel 提取任务/阶段开始时间（与导入逻辑一致），用于修复已导入数据的阶段开始时间 */
export function extractStageStartHints(buffer: Buffer): StageStartHint[] {
  const rows = parseWorkbook(buffer);
  const groups = new Map<string, ParsedRow[]>();
  rows.forEach((row, index) => {
    const key = row.parts ? String(row.parts[0]) : `__row_${index}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  });
  const hints: StageStartHint[] = [];
  for (const group of groups.values()) {
    const topRow = group.find((r) => r.parts && r.parts.length === 1);
    if (!topRow) continue;
    const starts = group.map((r) => r.start).filter((d): d is Date => !!d);
    const groupStart =
      starts.length > 0 ? new Date(Math.min(...starts.map((d) => d.valueOf()))) : null;
    const taskStart = topRow.start ?? groupStart;
    if (!taskStart) continue;
    const taskTitle = clampText(topRow.text, 120).text;
    for (const row of group) {
      if (!row.parts || row.parts.length === 1) continue;
      hints.push({
        taskTitle,
        stageName: clampText(row.text, 80).text,
        startDate: startDateTime(row.start ?? taskStart)
      });
    }
  }
  return hints;
}
