import { Tag } from 'antd';
import type { MyStatus, TaskStatus } from '../types';

export const MY_STATUS_META: Record<MyStatus, { label: string }> = {
  pending: { label: '待处理' },
  in_progress: { label: '进行中' },
  done: { label: '已完成' },
  blocked: { label: '阻塞' }
};

const TASK_STATUS_META: Record<TaskStatus, { label: string }> = {
  todo: { label: '未开始' },
  in_progress: { label: '进行中' },
  done: { label: '已完成' },
  revoked: { label: '已撤销' }
};

export function MyStatusTag({ status }: { status: MyStatus }) {
  const meta = MY_STATUS_META[status];
  return <Tag className={`status-badge ${status}`}>{meta.label}</Tag>;
}

export function TaskStatusTag({ status }: { status: TaskStatus }) {
  const meta = TASK_STATUS_META[status];
  return <Tag className={`status-badge ${status}`}>{meta.label}</Tag>;
}

/** 轻量徽标：长列表中替代 antd Tag，降低渲染开销（样式与 Tag 版本一致） */
export function MyStatusBadge({ status }: { status: MyStatus }) {
  return <span className={`status-badge ${status}`}>{MY_STATUS_META[status].label}</span>;
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return <span className={`status-badge ${status}`}>{TASK_STATUS_META[status].label}</span>;
}

export const MY_STATUS_OPTIONS = (Object.keys(MY_STATUS_META) as MyStatus[]).map((key) => ({
  value: key,
  label: MY_STATUS_META[key].label
}));
