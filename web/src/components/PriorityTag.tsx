import { Tag } from 'antd';
import type { Priority } from '../types';

const PRIORITY_META: Record<Priority, { label: string; badge: string }> = {
  low: { label: '低', badge: 'priority-low' },
  medium: { label: '中', badge: 'priority-medium' },
  high: { label: '高', badge: 'priority-high' },
  urgent: { label: '紧急', badge: 'priority-urgent' }
};

export const PRIORITY_OPTIONS = (Object.keys(PRIORITY_META) as Priority[]).map((key) => ({
  value: key,
  label: PRIORITY_META[key].label
}));

export const PRIORITY_COLORS: Record<Priority, string> = {
  low: '#bfbfbf',
  medium: '#1677ff',
  high: '#fa8c16',
  urgent: '#ff4d4f'
};

export function PriorityTag({ priority }: { priority: Priority }) {
  const meta = PRIORITY_META[priority];
  return (
    <Tag className={`status-badge ${meta.badge}`} style={{ marginInlineEnd: 0 }}>
      {meta.label}
    </Tag>
  );
}

/** 轻量徽标：长列表中替代 antd Tag，降低渲染开销（样式与 Tag 版本一致） */
export function PriorityBadge({ priority }: { priority: Priority }) {
  const meta = PRIORITY_META[priority];
  return <span className={`status-badge ${meta.badge}`}>{meta.label}</span>;
}
