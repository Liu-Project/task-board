import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { App, Badge, DatePicker, Empty, Segmented, Skeleton, Space, Typography } from 'antd';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { MyStatus, TaskListItem } from '../types';
import { PriorityBadge, PRIORITY_COLORS } from '../components/PriorityTag';
import { AvatarGroup } from '../components/UserAvatar';
import { TaskDetailDrawer } from '../components/LazyTaskDetailDrawer';
import { StatusUpdateModal, type StatusTarget } from '../components/StatusUpdateModal';
import { currentParticipation, displayMyStatus, STATUS_HEX } from '../taskStatus';

const COLUMNS: { key: MyStatus; label: string; color: string; soft: string }[] = [
  { key: 'pending', label: '待处理', color: STATUS_HEX.pending, soft: 'rgba(140,140,140,0.08)' },
  { key: 'in_progress', label: '进行中', color: STATUS_HEX.in_progress, soft: 'rgba(22,119,255,0.07)' },
  { key: 'done', label: '已完成', color: STATUS_HEX.done, soft: 'rgba(82,196,26,0.07)' },
  { key: 'blocked', label: '阻塞', color: STATUS_HEX.blocked, soft: 'rgba(212,107,0,0.08)' }
];

function fmtShort(ts: string | null): string {
  return ts ? ts.slice(5, 16) : '';
}

const BoardCard = memo(function BoardCard({
  task,
  dragging,
  onOpen
}: {
  task: TaskListItem;
  dragging?: boolean;
  onOpen?: (id: number) => void;
}) {
  const primary = currentParticipation(task);
  return (
    <div
      className={`board-card ${dragging ? 'dragging' : ''}`}
      style={{ borderLeftColor: PRIORITY_COLORS[task.priority] }}
      onClick={() => onOpen?.(task.id)}
    >
      <div className="board-card-title">{task.title}</div>
      <div className="board-card-tags">
        <PriorityBadge priority={task.priority} />
        <span className={`status-badge ${task.progress >= 100 ? 'done' : 'in_progress'}`}>
          {task.progress}%
        </span>
        {task.overdue && <span className="plain-chip overdue-tag">已超期</span>}
        {primary?.stageName && <span className="plain-chip">{primary.stageName}</span>}
        {task.myParticipations.length > 1 && (
          <span className="plain-chip">+{task.myParticipations.length - 1} 阶段</span>
        )}
      </div>
      <div className="board-card-meta">
        <span>
          {task.startDate
            ? `${task.startDate.slice(5, 10)} ~ ${task.dueDate ? fmtShort(task.dueDate) : '不限'}`
            : task.dueDate
              ? `截止 ${fmtShort(task.dueDate)}`
              : '未设时间'}
        </span>
        {primary && <span>更新 {fmtShort(primary.statusChangedAt)}</span>}
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 10
        }}
      >
        <AvatarGroup users={task.participants} size={22} />
        {primary?.overdueReason && (
          <Typography.Text type="danger" style={{ fontSize: 11.5 }}>
            超期：{primary.overdueReason}
          </Typography.Text>
        )}
      </div>
    </div>
  );
});

function DraggableCard({ task, onOpen }: { task: TaskListItem; onOpen: (id: number) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: task.id,
    data: { task }
  });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} style={{ touchAction: 'none' }}>
      <BoardCard task={task} dragging={isDragging} onOpen={onOpen} />
    </div>
  );
}

function StaticCard({ task, onOpen }: { task: TaskListItem; onOpen: (id: number) => void }) {
  return <BoardCard task={task} onOpen={onOpen} />;
}

function BoardColumn({
  status,
  label,
  color,
  soft,
  tasks,
  onOpen
}: {
  status: MyStatus;
  label: string;
  color: string;
  soft: string;
  tasks: TaskListItem[];
  onOpen: (id: number) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <div
      ref={setNodeRef}
      className={`board-column ${isOver ? 'is-over' : ''}`}
      style={{ '--col-color': color, '--col-soft': soft } as CSSProperties}
    >
      <div className="board-column-head">
        <span className="board-column-title">
          <span className="board-column-dot" style={{ background: color }} />
          {label}
        </span>
        <Badge
          count={tasks.length}
          showZero
          style={{ background: color, color: '#fff', boxShadow: 'none' }}
        />
      </div>
      <div className="board-column-list">
        {tasks.length === 0 ? (
          <div className="board-empty">拖拽卡片到这里</div>
        ) : (
          tasks.map((t) =>
            t.myParticipations.length > 0 ? (
              <DraggableCard key={t.id} task={t} onOpen={onOpen} />
            ) : (
              <StaticCard key={t.id} task={t} onOpen={onOpen} />
            )
          )
        )}
      </div>
    </div>
  );
}

export function BoardPage() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<'participant' | 'owner' | 'all'>('participant');
  const [month, setMonth] = useState<dayjs.Dayjs | null>(null);
  const [taskId, setTaskId] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<TaskListItem | null>(null);
  const [statusTarget, setStatusTarget] = useState<StatusTarget | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const isAdmin = me?.role === 'admin';
  const adminScopeApplied = useRef(false);
  useEffect(() => {
    if (isAdmin && !adminScopeApplied.current) {
      adminScopeApplied.current = true;
      setScope('all');
    }
  }, [isAdmin]);

  const { data, isLoading } = useQuery({
    queryKey: ['tasks', 'board', month ? month.format('YYYY-MM') : 'all'],
    queryFn: () =>
      api.listTasks({
        page: 1,
        pageSize: 100,
        from: month ? month.startOf('month').format('YYYY-MM-DD HH:mm:ss') : undefined,
        to: month ? month.endOf('month').format('YYYY-MM-DD HH:mm:ss') : undefined
      })
  });

  const items = useMemo(() => {
    const list = data?.items ?? [];
    if (scope === 'participant') return list.filter((t) => t.myParticipations.length > 0);
    if (scope === 'owner') return list.filter((t) => t.isOwner);
    return list;
  }, [data, scope]);

  const grouped = useMemo(() => {
    const map: Record<MyStatus, TaskListItem[]> = {
      pending: [],
      in_progress: [],
      done: [],
      blocked: []
    };
    for (const t of items) {
      const status = displayMyStatus(t);
      map[status ?? 'pending'].push(t);
    }
    for (const key of Object.keys(map) as MyStatus[]) {
      map[key].sort((a, b) => {
        const da = a.dueDate ?? '9999-12-31 23:59:59';
        const db = b.dueDate ?? '9999-12-31 23:59:59';
        return da.localeCompare(db);
      });
    }
    return map;
  }, [items]);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['tasks'] });
    queryClient.invalidateQueries({ queryKey: ['task'] });
    queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const onDragStart = (event: DragStartEvent) => {
    setActiveTask((event.active.data.current as { task?: TaskListItem })?.task ?? null);
  };

  const onDragEnd = async (event: DragEndEvent) => {
    setActiveTask(null);
    const task = (event.active.data.current as { task?: TaskListItem })?.task;
    const target = event.over?.id as MyStatus | undefined;
    if (!task || !target) return;
    const primary = currentParticipation(task);
    if (!primary) {
      message.warning('你不是该任务的参与者，无法修改状态');
      return;
    }
    if (primary.status === target) return;

    const overdue = !!primary.deadline && dayjs().isAfter(dayjs(primary.deadline));
    if (overdue) {
      setStatusTarget({
        taskId: task.id,
        stageId: primary.stageId,
        stageName: primary.stageName,
        status: target,
        deadline: primary.deadline
      });
      return;
    }

    try {
      await api.updateMyStatus(task.id, primary.stageId, target);
      message.success('状态已更新');
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <div>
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
        <Space size={10} wrap>
          <Segmented
            value={scope}
            onChange={(v) => setScope(v as typeof scope)}
            options={[
              { label: '我参与的', value: 'participant' },
              { label: '我发布的', value: 'owner' },
              { label: '全部任务', value: 'all' }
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
        <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
          拖拽卡片到其他列即可更新「我的状态」；超期任务会要求填写超期原因
        </Typography.Text>
      </div>

      {isLoading ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : items.length === 0 ? (
        <div className="empty-wrap">
          <Empty
            description={
              scope === 'participant'
                ? '暂无你参与的任务'
                : scope === 'owner'
                  ? '你还没有发布任务'
                  : '暂无任务，去发布一个吧'
            }
          />
        </div>
      ) : (
        <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
          <div className="board-columns">
            {COLUMNS.map((col) => (
              <BoardColumn
                key={col.key}
                status={col.key}
                label={col.label}
                color={col.color}
                soft={col.soft}
                tasks={grouped[col.key]}
                onOpen={setTaskId}
              />
            ))}
          </div>
          <DragOverlay>
            {activeTask && <BoardCard task={activeTask} dragging />}
          </DragOverlay>
        </DndContext>
      )}

      {taskId != null && (
        <TaskDetailDrawer taskId={taskId} open onClose={() => setTaskId(null)} />
      )}
      <StatusUpdateModal
        open={!!statusTarget}
        target={statusTarget}
        onClose={() => setStatusTarget(null)}
        onSuccess={refresh}
      />
    </div>
  );
}
