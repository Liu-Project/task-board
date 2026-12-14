import fs from 'node:fs';
import { db } from '../db.js';
import { extractStageStartHints } from '../excelService.js';
import { refreshProgress } from '../taskService.js';

const file = process.argv[2];
if (!file) {
  console.error('用法: node dist/tools/backfillStageStart.js <Excel 路径>');
  process.exit(1);
}

const hints = extractStageStartHints(fs.readFileSync(file));
const findTasks = db.prepare(
  'SELECT id FROM tasks WHERE deleted_at IS NULL AND title = ? ORDER BY id'
);
const findStage = db.prepare(
  'SELECT id, start_date FROM task_stages WHERE task_id = ? AND name = ? ORDER BY sort_order, id'
);
const update = db.prepare('UPDATE task_stages SET start_date = ? WHERE id = ?');

let updated = 0;
const matchedTaskIds = new Set<number>();
const missingTasks = new Set<string>();
const missingStages: string[] = [];

db.exec('BEGIN');
try {
  for (const hint of hints) {
    const tasks = findTasks.all(hint.taskTitle) as { id: number }[];
    if (tasks.length === 0) {
      missingTasks.add(hint.taskTitle);
      continue;
    }
    let hit = false;
    for (const task of tasks) {
      const stages = findStage.all(task.id, hint.stageName) as {
        id: number;
        start_date: string | null;
      }[];
      for (const stage of stages) {
        hit = true;
        matchedTaskIds.add(task.id);
        if (stage.start_date !== hint.startDate) {
          update.run(hint.startDate, stage.id);
          updated += 1;
        }
      }
    }
    if (!hit) missingStages.push(`${hint.taskTitle} / ${hint.stageName}`);
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  throw err;
}

for (const taskId of matchedTaskIds) refreshProgress(taskId, undefined, false);

console.log(`Excel 阶段行：${hints.length}`);
console.log(`匹配任务：${matchedTaskIds.size} 个`);
console.log(`更新阶段开始时间：${updated} 条`);
if (missingTasks.size > 0) {
  console.log(`未找到任务（${missingTasks.size}）：${[...missingTasks].join('、')}`);
}
if (missingStages.length > 0) {
  const shown = missingStages.slice(0, 20).join('、');
  console.log(
    `未找到阶段（${missingStages.length}）：${shown}${missingStages.length > 20 ? ' …' : ''}`
  );
}
