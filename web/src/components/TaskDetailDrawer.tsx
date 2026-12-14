import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  App,
  Button,
  Collapse,
  Descriptions,
  Empty,
  Modal,
  Skeleton,
  Space,
  Table,
  Tag,
  Timeline,
  Tooltip,
  Typography
} from 'antd';
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  FlagOutlined,
  LinkOutlined,
  PlusOutlined,
  RedoOutlined,
  StopOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  UsergroupAddOutlined
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api, ApiError } from '../api';
import type {
  ForceDependency,
  HistoryItem,
  MyStatus,
  Participant,
  Stage,
  TaskDetail,
  TaskStatus
} from '../types';
import { STATUS_HEX } from '../taskStatus';
import { stageNumberMap } from '../stageNumbering';
import { PriorityTag } from './PriorityTag';
import { MyStatusTag, TaskStatusTag, MY_STATUS_META } from './StatusTag';
import { UserAvatar } from './UserAvatar';
import { StatusUpdateModal, type StatusTarget } from './StatusUpdateModal';
import { StageCreateModal } from './StageCreateModal';
import { StageEditModal } from './StageEditModal';

function fmt(ts: string | null): string {
  if (!ts) return '-';
  return dayjs(ts).format('MM-DD HH:mm');
}

const STATUS_LABEL: Record<string, string> = {
  pending: '待处理',
  in_progress: '进行中',
  done: '已完成',
  blocked: '阻塞',
  todo: '未开始'
};

const MY_STATUS_ORDER: Record<string, number> = {
  blocked: 0,
  pending: 1,
  in_progress: 2,
  done: 3
};

function stageStatusColor(status: string): string {
  return status === 'done'
    ? STATUS_HEX.done
    : status === 'in_progress'
      ? STATUS_HEX.in_progress
      : STATUS_HEX.pending;
}

function taskStatusToMyStatus(status: TaskStatus): MyStatus {
  if (status === 'done') return 'done';
  if (status === 'in_progress') return 'in_progress';
  return 'pending';
}

export function TaskDetailDrawer({
  taskId,
  open,
  onClose,
  focusStageId
}: {
  taskId: number | null;
  open: boolean;
  onClose: () => void;
  focusStageId?: number | null;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message, modal } = App.useApp();
  const [statusTarget, setStatusTarget] = useState<StatusTarget | null>(null);
  const [focusedStageId, setFocusedStageId] = useState<number | null>(null);
  const [expandedStages, setExpandedStages] = useState<Set<number>>(new Set());
  const [stageCreateOpen, setStageCreateOpen] = useState(false);
  const [stageCreateParent, setStageCreateParent] = useState<Stage | null>(null);
  const [stageEditTarget, setStageEditTarget] = useState<Stage | null>(null);

  useEffect(() => {
    setExpandedStages(new Set());
    setFocusedStageId(null);
  }, [taskId]);

  const toggleStageMembers = (stageId: number) => {
    setExpandedStages((prev) => {
      const next = new Set(prev);
      if (next.has(stageId)) next.delete(stageId);
      else next.add(stageId);
      return next;
    });
  };

  const { data: task, isLoading } = useQuery({
    queryKey: ['task', taskId],
    queryFn: () => api.getTask(taskId!),
    enabled: open && !!taskId
  });

  useEffect(() => {
    if (!open || !focusStageId || !task) return;
    const scrollTimer = window.setTimeout(() => {
      const el = document.getElementById(`task-stage-${focusStageId}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setFocusedStageId(focusStageId);
    }, 80);
    const clearTimer = window.setTimeout(() => setFocusedStageId(null), 2800);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [open, focusStageId, task?.id]);

  const { data: history } = useQuery({
    queryKey: ['history', taskId],
    queryFn: () => api.getHistory(taskId!, 1, 50),
    enabled: open && !!taskId
  });

  const canAddStage = !!task && task.canManage;

  const parentStageIds = new Set(
    (task?.stages ?? [])
      .map((s) => s.parentStageId)
      .filter((v): v is number => v != null)
  );
  const stageNumbers = stageNumberMap(task?.stages ?? []);
  const stageDepth = (stageId: number): number => {
    let depth = 0;
    let cur = task?.stages.find((s) => s.id === stageId);
    const seen = new Set<number>();
    while (cur?.parentStageId != null && !seen.has(cur.id)) {
      seen.add(cur.id);
      depth += 1;
      cur = task?.stages.find((s) => s.id === cur!.parentStageId);
    }
    return depth;
  };

  const currentStage = task
    ? (task.stages.find((s) => !parentStageIds.has(s.id) && s.status === 'in_progress') ??
      task.stages.find((s) => !parentStageIds.has(s.id) && s.status === 'pending'))
    : undefined;
  const currentStageIndex = currentStage
    ? (task?.stages ?? [])
        .filter((s) => !parentStageIds.has(s.id))
        .findIndex((s) => s.id === currentStage.id) + 1
    : 0;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['tasks'] });
    queryClient.invalidateQueries({ queryKey: ['revoked'] });
    queryClient.invalidateQueries({ queryKey: ['task', taskId] });
    queryClient.invalidateQueries({ queryKey: ['history', taskId] });
  };

  const doRevoke = async () => {
    if (!task) return;
    try {
      await api.revokeTask(task.id);
      message.success('任务已撤销，参与者将不再看到该任务');
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const doRepublish = async () => {
    if (!task) return;
    try {
      await api.republishTask(task.id);
      message.success('任务已重新发布');
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const doDelete = async () => {
    if (!task) return;
    try {
      await api.deleteTask(task.id);
      message.success('任务已删除');
      onClose();
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const confirmRevoke = () => {
    modal.confirm({
      title: '撤销该任务？',
      content: '撤销后，参与者将不再看到该任务；你仍可在「已撤销任务」中重新发布。',
      okText: '确认撤销',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: doRevoke
    });
  };

  const confirmDelete = () => {
    modal.confirm({
      title: '删除该任务？',
      content: '删除后不可恢复，参与者也将不再看到该任务。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: doDelete
    });
  };

  const showDependencies = (dependencies: ForceDependency[], onConfirm: () => void) => {
    modal.confirm({
      title: '存在未完成的依赖',
      width: 520,
      content: (
        <div style={{ maxHeight: 320, overflow: 'auto' }}>
          <p style={{ marginBottom: 8 }}>强制完成将忽略以下未完成依赖，是否继续？</p>
          {dependencies.map((dep, index) => (
            <div key={`${dep.type}-${dep.id}-${index}`} style={{ padding: '4px 0' }}>
              {dep.type === 'task' ? (
                <Tag color="orange">前序任务</Tag>
              ) : (
                <Tag color="geekblue">前置阶段</Tag>
              )}
              <span>{dep.type === 'task' ? dep.title : dep.name}</span>
              {dep.fromStage && (
                <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 6 }}>
                  （{dep.fromStage} 依赖）
                </Typography.Text>
              )}
            </div>
          ))}
        </div>
      ),
      okText: '仍要强制完成',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: onConfirm
    });
  };

  const doMarkTask = async (done: boolean) => {
    if (!task) return;
    try {
      await api.markTaskDone(task.id, done);
      message.success(done ? '任务已标记完成' : '任务已取消完成');
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const doForceTask = async (confirm = false) => {
    if (!task) return;
    try {
      await api.forceCompleteTask(task.id, confirm);
      message.success('任务已强制完成');
      refresh();
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.errorCode === 'FORCE_COMPLETE_DEPENDENCIES' &&
        Array.isArray(e.details?.dependencies)
      ) {
        showDependencies(e.details.dependencies as ForceDependency[], () => doForceTask(true));
        return;
      }
      message.error((e as Error).message);
    }
  };

  const doMarkStage = async (stage: Stage, done: boolean) => {
    if (!task) return;
    try {
      await api.markStageDone(task.id, stage.id, done);
      message.success(done ? `阶段「${stage.name}」已标记完成` : `阶段「${stage.name}」已取消完成`);
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const doForceStage = async (stage: Stage, confirm = false) => {
    if (!task) return;
    try {
      await api.forceCompleteStage(task.id, stage.id, confirm);
      message.success(`阶段「${stage.name}」已强制完成`);
      refresh();
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.errorCode === 'FORCE_COMPLETE_DEPENDENCIES' &&
        Array.isArray(e.details?.dependencies)
      ) {
        showDependencies(e.details.dependencies as ForceDependency[], () =>
          doForceStage(stage, true)
        );
        return;
      }
      message.error((e as Error).message);
    }
  };

  const confirmDeleteStage = (stage: Stage) => {
    modal.confirm({
      title: `删除阶段「${stage.name}」？`,
      content: '删除后该阶段的参与记录将一并删除，进度会自动重算。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        if (!task) return;
        try {
          await api.deleteStage(task.id, stage.id);
          message.success('阶段已删除');
          refresh();
        } catch (e) {
          message.error((e as Error).message);
        }
      }
    });
  };

  const confirmForceTask = () => {
    if (!task) return;
    modal.confirm({
      title: '强制完成整个任务？',
      content: '任务下所有阶段与参与人将被置为已完成，并写入强制完成审计记录。',
      okText: '强制完成',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => doForceTask(false)
    });
  };

  const confirmForceStage = (stage: Stage) => {
    modal.confirm({
      title: `强制完成阶段「${stage.name}」？`,
      content: '该阶段及全部子阶段的参与人将被置为已完成，并写入强制完成审计记录。',
      okText: '强制完成',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => doForceStage(stage, false)
    });
  };

  const columns = [
    {
      title: '成员',
      dataIndex: 'displayName',
      render: (_: unknown, p: Participant) => (
        <Space size={8}>
          <UserAvatar name={p.displayName} color={p.avatarColor} size={26} />
          <span>{p.displayName}</span>
          {p.isMe && <Tag color="purple">我</Tag>}
        </Space>
      )
    },
    {
      title: '参与范围',
      render: (_: unknown, p: Participant) =>
        p.stageName ? <Tag color="cyan">{p.stageName}</Tag> : <Tag>全程</Tag>
    },
    {
      title: '状态',
      render: (_: unknown, p: Participant) => (
        <Space size={4}>
          <Tooltip
            title={
              p.blockedByDependency ? '前序任务/阶段超期未完成，自动标记为阻塞' : undefined
            }
          >
            <span>
              <MyStatusTag status={p.status} />
            </span>
          </Tooltip>
          {p.overdue && (
            <Tag className="overdue-tag" style={{ marginInlineEnd: 0 }}>
              已超期
            </Tag>
          )}
        </Space>
      )
    },
    {
      title: '最近更新',
      render: (_: unknown, p: Participant) => (
        <Tooltip title={p.statusChangedAt}>
          <span style={{ fontSize: 12.5 }}>{fmt(p.statusChangedAt)}</span>
        </Tooltip>
      )
    },
    {
      title: '超期原因',
      render: (_: unknown, p: Participant) =>
        p.overdueReason ? (
          <Typography.Text type="danger" style={{ fontSize: 12.5 }}>
            {p.overdueReason}
          </Typography.Text>
        ) : (
          <span style={{ opacity: 0.4 }}>—</span>
        )
    },
    {
      title: '操作',
      render: (_: unknown, p: Participant) => {
        const deadline = p.stageId
          ? (task?.stages.find((s) => s.id === p.stageId)?.dueDate ?? task?.dueDate ?? null)
          : (task?.dueDate ?? null);
        if (p.isMe) {
          return (
            <Button
              size="small"
              type="primary"
              ghost
              onClick={() =>
                setStatusTarget({
                  taskId: task!.id,
                  stageId: p.stageId,
                  stageName: p.stageName,
                  status: p.status,
                  deadline
                })
              }
            >
              改状态
            </Button>
          );
        }
        if (task?.canManage && task.status !== 'revoked') {
          return (
            <Button
              size="small"
              icon={<UsergroupAddOutlined />}
              onClick={() =>
                setStatusTarget({
                  taskId: task.id,
                  stageId: p.stageId,
                  stageName: p.stageName,
                  status: p.status,
                  deadline,
                  targetUserId: p.userId,
                  targetName: p.displayName
                })
              }
            >
              改状态
            </Button>
          );
        }
        return <span style={{ opacity: 0.4 }}>—</span>;
      }
    }
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width="100%"
      closeIcon={false}
      title={
        <span className="task-detail-title">
          <Button
            type="text"
            size="small"
            icon={<ArrowLeftOutlined />}
            onClick={onClose}
            className="task-detail-back"
          >
            返回
          </Button>
          <span className="task-detail-title-text">{task ? task.title : '任务详情'}</span>
        </span>
      }
      footer={null}
      destroyOnHidden
      transitionName=""
      maskTransitionName=""
      wrapClassName="task-detail-modal"
      style={{ top: 0, maxWidth: '100vw', paddingBottom: 0, margin: 0 }}
      styles={{ body: { padding: '20px 28px 32px' } }}
    >
      {isLoading || !task ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <>
          <div className="detail-hero">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <PriorityTag priority={task.priority} />
              <TaskStatusTag status={task.status} />
              <Tag color="blue">进度 {task.progress}%</Tag>
              {task.overdue && <Tag className="overdue-tag">已超期</Tag>}
              {task.dependsOnTask && (
                <Tag
                  color={task.dependsOnTask.status === 'done' ? 'green' : 'orange'}
                  icon={<LinkOutlined />}
                >
                  串行 · 依赖任务「{task.dependsOnTask.title}」
                </Tag>
              )}
              {task.dependsOnTask &&
                task.dependsOnTask.status !== 'done' &&
                task.dependsOnTask.dueDate &&
                dayjs().isAfter(dayjs(task.dependsOnTask.dueDate)) && (
                  <Tag className="blocked-tag">阻塞（前序任务超期）</Tag>
                )}
              {task.revokedAt && <Tag>撤销于 {fmt(task.revokedAt)}</Tag>}
            </div>
            <h2>{task.title}</h2>
            <Space size={14} wrap style={{ fontSize: 12.5, opacity: 0.72 }}>
              <span>发布者：{task.owner.displayName}</span>
              <span>创建于 {fmt(task.createdAt)}</span>
              <span>任务开始：{task.startDate ?? '未设置'}</span>
              <span>
                任务截止：
                {task.dueDate ? (
                  <Typography.Text
                    type={task.overdue ? 'danger' : undefined}
                    style={{ fontSize: 12.5 }}
                  >
                    {task.dueDate}
                  </Typography.Text>
                ) : (
                  '未设置'
                )}
              </span>
              <span>参与者 {task.participantCount} 人</span>
              {task.stages.length > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  当前阶段：
                  {currentStage ? (
                    <Typography.Text strong style={{ fontSize: 12.5, color: '#c62828' }}>
                      第 {currentStageIndex}/{task.stageCount} 阶段 · {currentStage.name}
                    </Typography.Text>
                  ) : (
                    <Typography.Text type="success" strong style={{ fontSize: 12.5 }}>
                      全部阶段已完成
                    </Typography.Text>
                  )}
                </span>
              )}
            </Space>
            {task.myParticipations.length > 0 && (
              <div
                style={{
                  marginTop: 10,
                  display: 'flex',
                  gap: 6,
                  flexWrap: 'wrap',
                  alignItems: 'center'
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                  我负责的阶段：
                </Typography.Text>
                {task.myParticipations.map((p) => (
                  <Tag
                    key={p.id}
                    className={`status-badge ${p.status}`}
                    title={
                      p.blockedByDependency
                        ? '前序任务/阶段超期未完成，自动标记为阻塞'
                        : undefined
                    }
                  >
                    {p.stageName ?? '全程'} · {MY_STATUS_META[p.status].label}
                  </Tag>
                ))}
              </div>
            )}
            <div style={{ marginTop: 14 }}>
              <Space wrap>
                {canAddStage && task.status !== 'revoked' && (
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => {
                      setStageCreateParent(null);
                      setStageCreateOpen(true);
                    }}
                  >
                    添加阶段
                  </Button>
                )}
                {task.canBulkStatus && task.status !== 'revoked' && (
                  <Button
                    size="small"
                    icon={<UsergroupAddOutlined />}
                    disabled={task.participantCount === 0}
                    title="一键设置任务内所有成员的状态"
                    onClick={() =>
                      setStatusTarget({
                        taskId: task.id,
                        stageId: null,
                        stageName: null,
                        status: taskStatusToMyStatus(task.status),
                        deadline: null,
                        bulkScope: 'task'
                      })
                    }
                  >
                    全员状态
                  </Button>
                )}
                {task.canMarkComplete && task.status !== 'revoked' && (
                  <Button
                    size="small"
                    icon={<CheckCircleOutlined />}
                    onClick={() => doMarkTask(task.status !== 'done')}
                  >
                    {task.status === 'done' ? '取消完成' : '标记完成'}
                  </Button>
                )}
                {task.canForceComplete && task.status !== 'done' && task.status !== 'revoked' && (
                  <Button
                    size="small"
                    danger
                    icon={<ThunderboltOutlined />}
                    onClick={confirmForceTask}
                  >
                    强制完成
                  </Button>
                )}
                {task.isOwner && task.status !== 'revoked' && (
                  <>
                    <Button
                      size="small"
                      icon={<EditOutlined />}
                      onClick={() => navigate(`/tasks/${task.id}/edit`)}
                    >
                      编辑
                    </Button>
                    <Button size="small" danger icon={<StopOutlined />} onClick={confirmRevoke}>
                      撤销
                    </Button>
                  </>
                )}
                {task.isOwner && task.status === 'revoked' && (
                  <>
                    <Button
                      size="small"
                      type="primary"
                      icon={<RedoOutlined />}
                      onClick={doRepublish}
                    >
                      重新发布
                    </Button>
                    <Button size="small" danger icon={<DeleteOutlined />} onClick={confirmDelete}>
                      删除
                    </Button>
                  </>
                )}
              </Space>
            </div>
          </div>

          {task.description && (
            <Descriptions column={1} size="small" style={{ marginBottom: 4 }}>
              <Descriptions.Item label="描述">
                <div style={{ whiteSpace: 'pre-wrap' }}>{task.description}</div>
              </Descriptions.Item>
            </Descriptions>
          )}

          {task.stages.length > 0 && (
            <div className="detail-section">
              <div className="detail-section-title">
                阶段进度
                <Tag
                  color={task.stageDoneCount === task.stageCount ? '#52c41a' : undefined}
                  style={{ marginInlineStart: 4 }}
                >
                  已完成 {task.stageDoneCount}/{task.stageCount} 阶段
                </Tag>
              </div>
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                {task.stages.map((stage, idx) => {
                  const doneCount = stage.participants.filter((p) => p.status === 'done').length;
                  const total = stage.participants.length;
                  const myPart = stage.participants.find((p) => p.isMe);
                  const ownerPart = stage.participants.find((p) => p.userId === task.owner.id);
                  const depStage =
                    stage.dependsOnStageId != null
                      ? task.stages.find((s) => s.id === stage.dependsOnStageId)
                      : undefined;
                  const depIndex = depStage
                    ? (stageNumbers.get(depStage.id) ?? String(depStage.id))
                    : '';
                  const siblingCount = task.stages.filter(
                    (s) =>
                      s.id !== stage.id &&
                      (s.parentStageId ?? null) === (stage.parentStageId ?? null)
                  ).length;
                  const parentNumber =
                    stage.parentStageId != null
                      ? stageNumbers.get(stage.parentStageId)
                      : undefined;
                  const parallelAll = stage.dependsOnStageId == null && siblingCount > 0;
                  const parallelText =
                    stage.parentStageId == null
                      ? '与所有根阶段并行'
                      : parentNumber
                        ? `与阶段${parentNumber}.x所有阶段并行`
                        : '与同层级所有阶段并行';
                  const waiting = !!depStage && depStage.status !== 'done';
                  const depOverdue = !!depStage && depStage.status !== 'done' && depStage.overdue;
                  const members = [...stage.participants].sort(
                    (a, b) => (MY_STATUS_ORDER[a.status] ?? 9) - (MY_STATUS_ORDER[b.status] ?? 9)
                  );
                  const expanded = expandedStages.has(stage.id);
                  const canSeeAllMembers = task.canManage || stage.canManage;
                  const visibleMembers = canSeeAllMembers
                    ? members
                    : members.filter((p) => p.isMe || p.userId === task.owner.id);
                  const hiddenCount = total - visibleMembers.length;
                  const shownMembers = canSeeAllMembers || expanded ? members : visibleMembers;
                  return (
                    <div
                      className={`stage-card ${stage.status}${myPart ? ' mine' : ''}${
                        currentStage?.id === stage.id ? ' live' : ''
                      }${focusedStageId === stage.id ? ' focused' : ''}`}
                      key={stage.id}
                      id={`task-stage-${stage.id}`}
                      style={{ marginLeft: stageDepth(stage.id) * 20 }}
                    >
                      <div className="stage-card-head">
                        <span
                          className="stage-index"
                          style={{ background: stageStatusColor(stage.status) }}
                        >
                          {stageNumbers.get(stage.id) ?? idx + 1}
                        </span>
                        <span className="stage-name">{stage.name}</span>
                        {parentStageIds.has(stage.id) ? (
                          <Tag color="geekblue">父阶段</Tag>
                        ) : stage.parentStageId != null ? (
                          <Tag>子阶段 · {stage.parentStageName ?? '父阶段'}</Tag>
                        ) : null}
                        {stage.status === 'done' && (
                          <Tag className="status-badge done">已完成</Tag>
                        )}
                        {stage.status === 'in_progress' && (
                          <Tag className="status-badge in_progress">进行中</Tag>
                        )}
                        {stage.status === 'pending' && (
                          <Tag className="status-badge pending">待开始</Tag>
                        )}
                        {stage.status !== 'pending' || stage.progress > 0 ? (
                          <Tag>进度 {stage.progress}%</Tag>
                        ) : null}
                        <Tag title="阶段工时（父阶段为子阶段合计）">工时 {stage.totalHours}h</Tag>
                        {myPart && (
                          <Tag className="tag-gold">{stage.isParent ? '我管理' : '我负责'}</Tag>
                        )}
                        {stage.dependsOnStageId != null && (
                          <Tag
                            className="stage-serial-tag"
                            icon={<LinkOutlined />}
                            title={depStage?.name}
                          >
                            串行 · 依赖阶段
                            <span
                              className="stage-index stage-index-inline"
                              style={{
                                background: stageStatusColor(depStage?.status ?? 'pending')
                              }}
                            >
                              {depIndex}
                            </span>
                          </Tag>
                        )}
                        {parallelAll && (
                          <Tag className="stage-parallel-tag">并行 · {parallelText}</Tag>
                        )}
                        {waiting &&
                          (depOverdue ? (
                            <Tag className="blocked-tag">
                              阻塞 · 前置阶段「{depStage!.name}」已超期
                            </Tag>
                          ) : (
                            <Tag className="stage-wait-tag">
                              等待前置阶段「{depStage!.name}」
                            </Tag>
                          ))}
                        {myPart && (
                          <Tag className={`status-badge ${myPart.status}`}>
                            我的状态：{MY_STATUS_META[myPart.status].label}
                          </Tag>
                        )}
                        {stage.overdue && <Tag className="overdue-tag">已超期</Tag>}
                        {stage.isMilestone ? (
                          <span className={`stage-progress${stage.status === 'done' ? ' all-done' : ''}`}>
                            里程碑 · 手动标记
                          </span>
                        ) : stage.isParent ? (
                          <span className="stage-progress">管理人 {total} 人</span>
                        ) : (
                          <span className={`stage-progress${total > 0 && doneCount === total ? ' all-done' : ''}`}>
                            成员完成 {doneCount}/{total}
                          </span>
                        )}
                      </div>
                      {stage.note && <div className="stage-note">{stage.note}</div>}
                      <div className="stage-card-meta">
                        {stage.startDate && <span>开始 {stage.startDate}</span>}
                        {stage.dueDate && <span>截止 {stage.dueDate}</span>}
                        {total === 0 && <span>暂无参与者</span>}
                        {!task.canManage && !stage.canManage && !ownerPart && total > 0 && (
                          <span>发布者未参与该阶段</span>
                        )}
                        {stage.canBulkStatus && task.status !== 'revoked' && total > 0 && (
                          <Button
                            size="small"
                            icon={<UsergroupAddOutlined />}
                            style={{ marginLeft: myPart ? 8 : 'auto' }}
                            title="一键设置该阶段所有成员的状态"
                            onClick={() =>
                              setStatusTarget({
                                taskId: task.id,
                                stageId: stage.id,
                                stageName: stage.name,
                                status: stage.status,
                                deadline: stage.dueDate ?? task.dueDate ?? null,
                                bulkScope: 'stage'
                              })
                            }
                          >
                            全员状态
                          </Button>
                        )}
                        {stage.canAddChild && task.status !== 'revoked' && (
                          <Button
                            size="small"
                            icon={<PlusOutlined />}
                            style={{ marginLeft: 8 }}
                            title="在该阶段下创建子阶段"
                            onClick={() => {
                              setStageCreateParent(stage);
                              setStageCreateOpen(true);
                            }}
                          >
                            添加子阶段
                          </Button>
                        )}
                        {stage.canEditInfo && task.status !== 'revoked' && (
                          <Button
                            size="small"
                            icon={<EditOutlined />}
                            style={{ marginLeft: 8 }}
                            onClick={() => setStageEditTarget(stage)}
                          >
                            编辑
                          </Button>
                        )}
                        {stage.canMarkMilestone && task.status !== 'revoked' && (
                          <Button
                            size="small"
                            icon={<FlagOutlined />}
                            style={{ marginLeft: 8 }}
                            onClick={() => doMarkStage(stage, stage.status !== 'done')}
                          >
                            {stage.status === 'done' ? '取消完成' : '标记完成'}
                          </Button>
                        )}
                        {stage.canForceComplete &&
                          stage.status !== 'done' &&
                          task.status !== 'revoked' && (
                            <Button
                              size="small"
                              danger
                              icon={<ThunderboltOutlined />}
                              style={{ marginLeft: 8 }}
                              onClick={() => confirmForceStage(stage)}
                            >
                              强制完成
                            </Button>
                          )}
                        {stage.canDelete && task.status !== 'revoked' && (
                          <Button
                            size="small"
                            danger
                            type="text"
                            icon={<DeleteOutlined />}
                            style={{ marginLeft: 8 }}
                            title="删除该阶段"
                            onClick={() => confirmDeleteStage(stage)}
                          />
                        )}
                        {myPart && !stage.isParent && (
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            style={{ marginLeft: 'auto' }}
                            onClick={() =>
                              setStatusTarget({
                                taskId: task.id,
                                stageId: stage.id,
                                stageName: stage.name,
                                status: myPart.status,
                                deadline: stage.dueDate ?? task.dueDate ?? null
                              })
                            }
                          >
                            更新我的状态
                          </Button>
                        )}
                      </div>
                      {total > 0 && (
                        <div className="stage-members">
                          {shownMembers.map((p) => (
                            <span
                              className={`stage-member ${p.status}${p.isMe ? ' me' : ''}`}
                              key={p.id}
                            >
                              <UserAvatar name={p.displayName} color={p.avatarColor} size={20} />
                              <span className="stage-member-name">
                                {p.displayName}
                                {p.isMe ? '（我）' : ''}
                              </span>
                              {p.userId === task.owner.id && (
                                <Tag className="tag-gold" style={{ marginInlineEnd: 0 }}>
                                  发布者
                                </Tag>
                              )}
                              <Tag
                                className={`status-badge ${p.status}`}
                                style={{
                                  marginInlineEnd: 0,
                                  cursor: p.isMe || task.canManage ? 'pointer' : undefined
                                }}
                                title={
                                  p.isMe
                                    ? '点击修改我的状态'
                                    : task.canManage
                                      ? '点击修改该成员状态'
                                      : undefined
                                }
                                onClick={() => {
                                  if (!p.isMe && !task.canManage) return;
                                  setStatusTarget({
                                    taskId: task.id,
                                    stageId: stage.id,
                                    stageName: stage.name,
                                    status: p.status,
                                    deadline: stage.dueDate ?? task.dueDate ?? null,
                                    ...(p.isMe
                                      ? {}
                                      : { targetUserId: p.userId, targetName: p.displayName })
                                  });
                                }}
                              >
                                {MY_STATUS_META[p.status].label}
                              </Tag>
                              {p.overdue && p.status !== 'done' && (
                                <Tag className="overdue-tag" style={{ marginInlineEnd: 0 }}>
                                  超期
                                </Tag>
                              )}
                            </span>
                          ))}
                          {!canSeeAllMembers && (hiddenCount > 0 || expanded) && (
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: '0 4px' }}
                              onClick={() => toggleStageMembers(stage.id)}
                            >
                              {expanded ? '收起成员' : `查看全部成员（${total}）`}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </Space>
            </div>
          )}

          <div className="detail-section">
            <Collapse
              key={task.id}
              ghost
              defaultActiveKey={task.canManage ? ['members'] : []}
              items={[
                {
                  key: 'members',
                  label: (
                    <span className="detail-section-title" style={{ marginBottom: 0 }}>
                      参与人及状态（{task.participantCount}）
                      {!task.canManage && (
                        <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                          点击展开查看全部成员
                        </Typography.Text>
                      )}
                    </span>
                  ),
                  children:
                    task.participations.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无参与者" />
                    ) : (
                      <Table
                        size="small"
                        rowKey="id"
                        dataSource={task.participations}
                        columns={columns as never}
                        pagination={false}
                        scroll={{ x: 620 }}
                      />
                    )
                }
              ]}
            />
          </div>

          <div className="detail-section">
            <div className="detail-section-title">
              <SyncOutlined /> 状态变更时间线
            </div>
            {!history || history.items.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无状态变更记录" />
            ) : (
              <Timeline
                items={history.items.map((h: HistoryItem) => ({
                  color: h.isOverdue ? 'red' : 'blue',
                  children: (
                    <div>
                      <div style={{ fontSize: 13 }}>
                        <b>{h.displayName}</b>
                        <span style={{ opacity: 0.65, margin: '0 6px' }}>
                          {STATUS_LABEL[h.fromStatus ?? ''] ?? h.fromStatus ?? '—'} →{' '}
                          {STATUS_LABEL[h.toStatus] ?? h.toStatus}
                        </span>
                        {h.stageName && <Tag color="cyan">{h.stageName}</Tag>}
                        {h.isOverdue && <Tag className="overdue-tag">超期变更</Tag>}
                      </div>
                      <div style={{ fontSize: 12, opacity: 0.55, marginTop: 2 }}>
                        {h.createdAt}
                      </div>
                      {h.note && (
                        <div className={`timeline-note ${h.isOverdue ? 'overdue' : ''}`}>
                          {h.isOverdue ? '超期原因：' : '备注：'}
                          {h.note}
                        </div>
                      )}
                    </div>
                  )
                }))}
              />
            )}
          </div>
        </>
      )}

      <StageCreateModal
        open={stageCreateOpen}
        task={task ?? null}
        parentStage={stageCreateParent}
        onClose={() => setStageCreateOpen(false)}
        onSuccess={refresh}
      />

      <StatusUpdateModal
        open={!!statusTarget}
        target={statusTarget}
        onClose={() => setStatusTarget(null)}
        onSuccess={refresh}
      />

      <StageEditModal
        open={!!stageEditTarget}
        task={task ?? null}
        stage={stageEditTarget}
        onClose={() => setStageEditTarget(null)}
        onSuccess={refresh}
      />
    </Modal>
  );
}
