import { db, transaction } from './db.js';
import { refreshProgress } from './taskService.js';

/**
 * 状态/进度规则 v2 的一次性数据重算：
 * - 里程碑（无参与人的叶子阶段）进度归一到 0/100
 * - 无阶段且无参与人的任务进度归一到 0/100
 * - 所有任务按参与人状态、子阶段状态与工时权重重算
 * - 静默执行：不写自动完成历史、不发通知
 */
export function migrateRulesV2(): void {
  const done = db.prepare("SELECT value FROM app_meta WHERE key = 'rules_v2'").get() as
    | { value: string }
    | undefined;
  if (done) return;

  transaction(() => {
    db.exec(`
      UPDATE task_stages
      SET progress = CASE WHEN status = 'done' OR progress >= 100 THEN 100 ELSE 0 END
      WHERE id NOT IN (
        SELECT DISTINCT parent_stage_id FROM task_stages WHERE parent_stage_id IS NOT NULL
      )
      AND id NOT IN (
        SELECT DISTINCT stage_id FROM participations WHERE stage_id IS NOT NULL
      )
    `);
    db.exec(`
      UPDATE tasks
      SET progress = CASE WHEN status = 'done' OR progress >= 100 THEN 100 ELSE 0 END
      WHERE id NOT IN (SELECT DISTINCT task_id FROM task_stages)
      AND id NOT IN (SELECT DISTINCT task_id FROM participations WHERE stage_id IS NULL)
    `);

    const tasks = db
      .prepare("SELECT id FROM tasks WHERE deleted_at IS NULL AND status <> 'revoked' ORDER BY id")
      .all() as { id: number }[];
    for (const task of tasks) {
      refreshProgress(task.id, undefined, false, { silent: true });
    }

    db.prepare("INSERT INTO app_meta (key, value) VALUES ('rules_v2', ?)").run(
      new Date().toISOString()
    );
  });
}
