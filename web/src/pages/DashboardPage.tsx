import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { App, DatePicker, Empty, Modal, Segmented, Skeleton, Space, Typography } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  FireOutlined,
  StopOutlined,
  SyncOutlined
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { TaskListItem } from '../types';
import { TaskListItemRow } from '../components/TaskListItemRow';
import { TaskDetailDrawer } from '../components/LazyTaskDetailDrawer';
import { displayMyStatus, isTaskDone } from '../taskStatus';

const STAT_META = [
  {
    key: 'pending',
    label: '待处理',
    icon: <ClockCircleOutlined />,
    color: '#8c8c8c',
    bg: 'rgba(140,140,140,0.15)'
  },
  {
    key: 'in_progress',
    label: '进行中',
    icon: <SyncOutlined />,
    color: '#1677ff',
    bg: 'rgba(22,119,255,0.14)'
  },
  {
    key: 'done',
    label: '已完成',
    icon: <CheckCircleOutlined />,
    color: '#52c41a',
    bg: 'rgba(82,196,26,0.14)'
  },
  {
    key: 'blocked',
    label: '阻塞',
    icon: <StopOutlined />,
    color: '#d46b00',
    bg: 'rgba(212,107,0,0.14)'
  },
  {
    key: 'overdue',
    label: '已超期',
    icon: <FireOutlined />,
    color: '#ff4d4f',
    bg: 'rgba(255,77,79,0.14)'
  }
] as const;

type StatKey = (typeof STAT_META)[number]['key'];

export function DashboardPage() {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const [role, setRole] = useState<'all' | 'owner' | 'participant'>('all');
  const [month, setMonth] = useState<dayjs.Dayjs | null>(null);
  const [taskId, setTaskId] = useState<number | null>(null);
  const [statKey, setStatKey] = useState<StatKey | null>(null);

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const isAdmin = me?.role === 'admin';

  const monthFrom = month
    ? month.startOf('month').format('YYYY-MM-DD HH:mm:ss')
    : undefined;
  const monthTo = month ? month.endOf('month').format('YYYY-MM-DD HH:mm:ss') : undefined;
  const monthKey = month ? month.format('YYYY-MM') : 'all';

  const { data, isLoading, error } = useQuery({
    queryKey: ['tasks', 'dashboard', role, monthKey],
    queryFn: () =>
      api.listTasks({
        role,
        page: 1,
        pageSize: 100,
        from: monthFrom,
        to: monthTo
      })
  });

  const { data: roleCounts } = useQuery({
    queryKey: ['tasks', 'dashboard', 'counts', monthKey],
    queryFn: async () => {
      const [all, owner, participant] = await Promise.all([
        api.listTasks({ role: 'all', page: 1, pageSize: 1, from: monthFrom, to: monthTo }),
        api.listTasks({ role: 'owner', page: 1, pageSize: 1, from: monthFrom, to: monthTo }),
        api.listTasks({
          role: 'participant',
          page: 1,
          pageSize: 1,
          from: monthFrom,
          to: monthTo
        })
      ]);
      return { all: all.total, owner: owner.total, participant: participant.total };
    }
  });

  const { data: adminStats } = useQuery({
    queryKey: ['tasks', 'stats'],
    queryFn: api.getTaskStats,
    enabled: isAdmin
  });

  useEffect(() => {
    if (error) message.error((error as Error).message);
  }, [error, message]);

  const items = data?.items ?? [];

  const stats = useMemo(() => {
    if (isAdmin && adminStats) {
      return {
        pending: adminStats.pending,
        in_progress: adminStats.in_progress,
        done: adminStats.done,
        blocked: adminStats.blocked,
        overdue: adminStats.overdue
      };
    }
    const count = (key: 'pending' | 'in_progress' | 'done') =>
      items.filter((t) => {
        const st = displayMyStatus(t);
        if (key === 'pending') return st === 'pending' || st === 'blocked';
        return st === key;
      }).length;
    return {
      pending: count('pending'),
      in_progress: count('in_progress'),
      done: count('done'),
      blocked: items.filter((t) => displayMyStatus(t) === 'blocked').length,
      overdue: items.filter((t) => t.overdue && !isTaskDone(t)).length
    };
  }, [items, isAdmin, adminStats]);

  const statItems = useMemo(() => {
    if (!statKey) return [];
    if (isAdmin) {
      if (statKey === 'overdue') return items.filter((t) => t.overdue);
      if (statKey === 'blocked') {
        return items.filter(
          (t) =>
            t.dependsOnTask &&
            t.dependsOnTask.status !== 'done' &&
            t.dependsOnTask.dueDate &&
            dayjs().isAfter(dayjs(t.dependsOnTask.dueDate))
        );
      }
      const statusMap = { pending: 'todo', in_progress: 'in_progress', done: 'done' } as const;
      return items.filter((t) => t.status === statusMap[statKey]);
    }
    if (statKey === 'overdue') return items.filter((t) => t.overdue && !isTaskDone(t));
    if (statKey === 'pending') {
      return items.filter((t) => {
        const st = displayMyStatus(t);
        return st === 'pending' || st === 'blocked';
      });
    }
    return items.filter((t) => displayMyStatus(t) === statKey);
  }, [items, statKey, isAdmin]);

  const statTotal = useMemo(() => {
    if (!statKey) return 0;
    if (isAdmin && adminStats) {
      if (statKey === 'overdue') return adminStats.overdue;
      if (statKey === 'pending') return adminStats.pending;
      if (statKey === 'in_progress') return adminStats.in_progress;
      if (statKey === 'blocked') return adminStats.blocked;
      return adminStats.done;
    }
    return statItems.length;
  }, [statKey, isAdmin, adminStats, statItems.length]);

  const statMeta = STAT_META.find((s) => s.key === statKey);

  const openTask = (id: number) => {
    setStatKey(null);
    setTaskId(id);
  };

  const confirmDelete = (task: TaskListItem) => {
    modal.confirm({
      title: `删除任务「${task.title}」？`,
      content: '删除后不可恢复，参与者也将不再看到该任务。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await api.deleteTask(task.id);
          message.success('任务已删除');
          queryClient.invalidateQueries({ queryKey: ['tasks'] });
          queryClient.invalidateQueries({ queryKey: ['task'] });
          queryClient.invalidateQueries({ queryKey: ['history'] });
        } catch (e) {
          message.error((e as Error).message);
          throw e;
        }
      }
    });
  };

  const confirmRevoke = (task: TaskListItem) => {
    modal.confirm({
      title: `撤销任务「${task.title}」？`,
      content: '撤销后，参与者将不再看到该任务；你仍可在「已撤销任务」中重新发布。',
      okText: '确认撤销',
      cancelText: '取消',
      onOk: async () => {
        try {
          await api.revokeTask(task.id);
          message.success('任务已撤销');
          queryClient.invalidateQueries({ queryKey: ['tasks'] });
          queryClient.invalidateQueries({ queryKey: ['task'] });
          queryClient.invalidateQueries({ queryKey: ['revoked'] });
          queryClient.invalidateQueries({ queryKey: ['history'] });
        } catch (e) {
          message.error((e as Error).message);
          throw e;
        }
      }
    });
  };

  const canManageTask = (t: TaskListItem) => (isAdmin || t.isOwner) && t.status !== 'revoked';

  const roleLabel = (text: string, count?: number) => (
    <span className="seg-count-label">
      {text}
      {count != null && <span className="seg-count-badge">{count}</span>}
    </span>
  );

  return (
    <div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 12,
          marginBottom: 14
        }}
      >
        {STAT_META.map((s) => (
          <div
            className={`stat-card${statKey === s.key ? ' active' : ''}`}
            key={s.key}
            style={{ '--stat-color': s.color, '--stat-bg': s.bg } as CSSProperties}
            onClick={() => setStatKey(s.key)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setStatKey(s.key);
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="stat-label">{s.label}</span>
              <span className="stat-icon">{s.icon}</span>
            </div>
            <div className="stat-value">{stats[s.key]}</div>
            <div className="stat-hint">点击查看任务</div>
          </div>
        ))}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 10,
          flexWrap: 'wrap',
          gap: 10
        }}
      >
        <Typography.Title level={5} style={{ margin: 0 }}>
          {isAdmin ? '全部任务' : '我的任务'}
        </Typography.Title>
        <Space size={10} wrap>
          <Segmented
            value={role}
            onChange={(v) => setRole(v as typeof role)}
            options={[
              { label: roleLabel('全部', roleCounts?.all), value: 'all' },
              { label: roleLabel('我发布的', roleCounts?.owner), value: 'owner' },
              { label: roleLabel('我参与的', roleCounts?.participant), value: 'participant' }
            ]}
          />
          <DatePicker
            picker="month"
            allowClear
            value={month}
            onChange={(d) => setMonth(d)}
            placeholder="全部月份"
            style={{ width: 130 }}
          />
        </Space>
      </div>

      {isLoading ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : items.length === 0 ? (
        <div className="empty-wrap">
          <Empty description="还没有任务，点击右上角「发布任务」创建第一个吧" />
        </div>
      ) : (
        <Space direction="vertical" size={12} style={{ width: '100%' }} className="task-list">
          {items.map((t: TaskListItem) => (
            <TaskListItemRow
              key={t.id}
              task={t}
              onClick={() => setTaskId(t.id)}
              onRevoke={canManageTask(t) ? () => confirmRevoke(t) : undefined}
              onDelete={canManageTask(t) ? () => confirmDelete(t) : undefined}
            />
          ))}
        </Space>
      )}

      <Modal
        open={!!statKey}
        title={
          <span>
            {statMeta?.label}任务
            <Typography.Text type="secondary" style={{ fontSize: 12.5, marginLeft: 8 }}>
              共 {statTotal} 个
              {isAdmin && statTotal > statItems.length ? '（列表展示前 100 条）' : ''}
            </Typography.Text>
          </span>
        }
        footer={null}
        width={820}
        onCancel={() => setStatKey(null)}
      >
        {statItems.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={`暂无${statMeta?.label ?? ''}任务`}
            style={{ padding: '28px 0' }}
          />
        ) : (
          <Space direction="vertical" size={10} style={{ width: '100%' }} className="task-list">
            {statItems.map((t) => (
              <TaskListItemRow
                key={t.id}
                task={t}
                onClick={() => openTask(t.id)}
                onRevoke={canManageTask(t) ? () => confirmRevoke(t) : undefined}
                onDelete={canManageTask(t) ? () => confirmDelete(t) : undefined}
              />
            ))}
          </Space>
        )}
      </Modal>

      {taskId != null && (
        <TaskDetailDrawer taskId={taskId} open onClose={() => setTaskId(null)} />
      )}
    </div>
  );
}
