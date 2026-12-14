import { Typography } from 'antd';
import { DeleteOutlined, StopOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import type { TaskListItem } from '../types';
import { PriorityBadge, PRIORITY_COLORS } from './PriorityTag';
import { MyStatusBadge, TaskStatusBadge, MY_STATUS_META } from './StatusTag';
import { AvatarGroup } from './UserAvatar';
import { currentParticipation } from '../taskStatus';

function fmt(ts: string | null): string {
  if (!ts) return '-';
  return dayjs(ts).format('MM-DD HH:mm');
}

export function TaskListItemRow({
  task: t,
  onClick,
  onRevoke,
  onDelete
}: {
  task: TaskListItem;
  onClick?: () => void;
  onRevoke?: () => void;
  onDelete?: () => void;
}) {
  const primary = currentParticipation(t);
  return (
    <div
      className="task-row"
      style={{ borderLeft: `4px solid ${PRIORITY_COLORS[t.priority]}` }}
      onClick={onClick}
    >
      <div className="task-row-main">
        <div className="task-row-title">
          {t.title}
          <PriorityBadge priority={t.priority} />
          {t.isOwner && <span className="plain-chip">我发布</span>}
          {t.overdue && <span className="plain-chip overdue-tag">已超期</span>}
          {onRevoke && (
            <button
              type="button"
              className="task-revoke-chip"
              title="撤销任务"
              onClick={(e) => {
                e.stopPropagation();
                onRevoke();
              }}
            >
              <StopOutlined />
              撤销
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="task-delete-chip"
              title="删除任务"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              <DeleteOutlined />
              删除
            </button>
          )}
        </div>
        <div className="task-row-meta">
          {primary ? (
            <span
              style={{
                display: 'inline-flex',
                gap: 6,
                alignItems: 'center',
                flexWrap: 'wrap'
              }}
            >
              我的状态：
              {t.myParticipations.map((p) => (
                <span key={p.id} className={`status-badge ${p.status}`}>
                  {p.stageName ?? '全程'} · {MY_STATUS_META[p.status].label}
                </span>
              ))}
            </span>
          ) : (
            <span>任务状态</span>
          )}
          {primary && <span>更新于 {fmt(primary.statusChangedAt)}</span>}
          {t.startDate && <span>开始：{t.startDate}</span>}
          <span>
            截止：
            {t.dueDate ? (
              <span style={{ color: t.overdue ? '#ff4d4f' : undefined }}>{t.dueDate}</span>
            ) : (
              '未设置'
            )}
          </span>
          <span>发布者：{t.owner.displayName}</span>
          <span>
            进度：
            <span
              style={{
                fontWeight: 600,
                color: t.progress >= 100 ? '#52c41a' : undefined
              }}
            >
              {t.progress}%
            </span>
          </span>
          {t.stageCount > 0 && (
            <span>
              阶段完成：
              <span
                style={{
                  fontWeight: 600,
                  color: t.stageDoneCount === t.stageCount ? '#52c41a' : undefined
                }}
              >
                {t.stageDoneCount}/{t.stageCount}
              </span>
            </span>
          )}
        </div>
        {primary?.overdueReason && (
          <div style={{ marginTop: 8 }}>
            <Typography.Text type="danger" style={{ fontSize: 12.5 }}>
              超期原因：{primary.overdueReason}
            </Typography.Text>
          </div>
        )}
      </div>
      <div className="task-row-side">
        <AvatarGroup users={t.participants} />
        {primary ? <MyStatusBadge status={primary.status} /> : <TaskStatusBadge status={t.status} />}
      </div>
    </div>
  );
}
