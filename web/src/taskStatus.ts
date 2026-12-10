import dayjs from 'dayjs';
import type { MyStatus, TaskListItem } from './types';

type Participation = TaskListItem['myParticipations'][number];

/** 全局统一状态色（与《任务看板方案》8.4 视觉规范一致） */
export const STATUS_HEX = {
  pending: '#8c8c8c',
  in_progress: '#1677ff',
  done: '#52c41a',
  blocked: '#d46b00',
  overdue: '#ff4d4f',
  revoked: '#d9d9d9'
} as const;

export function overallMyStatus(task: TaskListItem): MyStatus | null {
  const parts = task.myParticipations;
  if (parts.length === 0) return null;
  if (parts.every((p) => p.status === 'done')) return 'done';
  if (parts.some((p) => p.status === 'blocked')) return 'blocked';
  if (parts.some((p) => p.status === 'in_progress')) return 'in_progress';
  if (parts.some((p) => p.status === 'done')) return 'in_progress';
  return 'pending';
}

export function currentParticipation(task: TaskListItem): Participation | undefined {
  const parts = task.myParticipations;
  if (parts.length === 0) return undefined;
  return (
    parts.find((p) => p.status === 'blocked') ??
    parts.find((p) => p.status === 'in_progress') ??
    parts.find((p) => p.status === 'pending') ??
    parts[0]
  );
}

/**
 * 统一“展示状态”：
 * 1) 我是参与者 → 按我的参与状态聚合（服务端已按依赖派生 blocked）；
 * 2) 我不是参与者（如仅发布者/管理员）→ 回退任务状态（todo→pending）；
 *    若任务级前序未完成且已超期，则派生为 blocked（与甘特任务视图一致）；
 * 3) 已撤销 → null（由调用方决定是否展示）。
 * 这样看板/日历/工作台/甘特对“仅发布未参与”的任务不会出现状态缺失。
 */
export function displayMyStatus(task: TaskListItem): MyStatus | null {
  const overall = overallMyStatus(task);
  if (overall) return overall;
  if (task.status === 'revoked') return null;
  if (task.status === 'done') return 'done';
  const dep = task.dependsOnTask;
  if (dep && dep.status !== 'done' && dep.dueDate && dayjs().isAfter(dayjs(dep.dueDate))) {
    return 'blocked';
  }
  if (task.status === 'in_progress') return 'in_progress';
  return 'pending';
}

export function isTaskDone(task: TaskListItem): boolean {
  return displayMyStatus(task) === 'done';
}

/** 统一展示颜色：已完成为绿；未完成且超期为红；阻塞为红；其余按展示状态 */
export function statusHex(task: TaskListItem): string {
  const status = displayMyStatus(task);
  if (!status) return STATUS_HEX.revoked;
  if (task.overdue && status !== 'done') return STATUS_HEX.overdue;
  return STATUS_HEX[status];
}
