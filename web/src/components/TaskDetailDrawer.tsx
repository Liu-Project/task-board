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
  DeleteOutlined,
  EditOutlined,
  LinkOutlined,
  RedoOutlined,
  StopOutlined,
  SyncOutlined
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { HistoryItem, Participant, TaskDetail } from '../types';
import { STATUS_HEX } from '../taskStatus';
import { PriorityTag } from './PriorityTag';
import { MyStatusTag, TaskStatusTag, MY_STATUS_META } from './StatusTag';
import { UserAvatar } from './UserAvatar';
import { StatusUpdateModal, type StatusTarget } from './StatusUpdateModal';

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

export function TaskDetailDrawer({
  taskId,
  open,
  onClose
}: {
  taskId: number | null;
  open: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message, modal } = App.useApp();
  const [statusTarget, setStatusTarget] = useState<StatusTarget | null>(null);
  const [expandedStages, setExpandedStages] = useState<Set<number>>(new Set());

  useEffect(() => {
    setExpandedStages(new Set());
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

  const { data: history } = useQuery({
    queryKey: ['history', taskId],
    queryFn: () => api.getHistory(taskId!, 1, 50),
    enabled: open && !!taskId
  });

  const currentStage = task
    ? (task.stages.find((s) => s.status === 'in_progress') ??
      task.stages.find((s) => s.status === 'pending'))
    : undefined;
  const currentStageIndex = currentStage
    ? task!.stages.findIndex((s) => s.id === currentStage.id) + 1
    : 0;

  const stageMeta = new Map<
    number,
    { peers: { index: number; status: string }[] }
  >();
  if (task) {
    const intervals = new Map<number, { start: number; end: number }>();
    for (const s of task.stages) {
      const dep =
        s.dependsOnStageId != null
          ? task.stages.find((x) => x.id === s.dependsOnStageId)
          : undefined;
      const rawStart = dep?.dueDate ?? task.dependsOnTask?.dueDate ?? task.startDate ?? task.createdAt;
      const rawEnd = s.dueDate ?? task.dueDate ?? task.createdAt;
      let start = dayjs(rawStart).startOf('day').valueOf();
      let end = dayjs(rawEnd).startOf('day').valueOf();
      if (end < start) [start, end] = [end, start];
      intervals.set(s.id, { start, end });
    }
    const dependsOn = (stageId: number, ancestorId: number): boolean => {
      let cur = task.stages.find((x) => x.id === stageId);
      const seen = new Set<number>();
      while (cur?.dependsOnStageId != null && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.dependsOnStageId === ancestorId) return true;
        cur = task.stages.find((x) => x.id === cur!.dependsOnStageId);
      }
      return false;
    };
    task.stages.forEach((s, idx) => {
      const si = intervals.get(s.id)!;
      const peers: { index: number; status: string }[] = [];
      task.stages.forEach((other, otherIdx) => {
        if (other.id === s.id) return;
        const oi = intervals.get(other.id)!;
        const overlap = si.start <= oi.end && oi.start <= si.end;
        if (!overlap) return;
        if (dependsOn(s.id, other.id) || dependsOn(other.id, s.id)) return;
        peers.push({ index: otherIdx + 1, status: other.status });
      });
      stageMeta.set(s.id, { peers });
    });
  }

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
      render: (_: unknown, p: Participant) =>
        p.isMe ? (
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
                deadline: p.stageId
                  ? (task?.stages.find((s) => s.id === p.stageId)?.dueDate ?? task?.dueDate ?? null)
                  : (task?.dueDate ?? null)
              })
            }
          >
            改状态
          </Button>
        ) : (
          <span style={{ opacity: 0.4 }}>—</span>
        )
    }
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width="100%"
      title={task ? task.title : '任务详情'}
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
                      第 {currentStageIndex}/{task.stages.length} 阶段 · {currentStage.name}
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
                    ? task.stages.findIndex((s) => s.id === depStage.id) + 1
                    : 0;
                  const meta = stageMeta.get(stage.id);
                  const waiting = !!depStage && depStage.status !== 'done';
                  const depOverdue = !!depStage && depStage.status !== 'done' && depStage.overdue;
                  const members = [...stage.participants].sort(
                    (a, b) => (MY_STATUS_ORDER[a.status] ?? 9) - (MY_STATUS_ORDER[b.status] ?? 9)
                  );
                  const expanded = expandedStages.has(stage.id);
                  const visibleMembers = task.isOwner
                    ? members
                    : members.filter((p) => p.isMe || p.userId === task.owner.id);
                  const hiddenCount = total - visibleMembers.length;
                  const shownMembers = task.isOwner || expanded ? members : visibleMembers;
                  return (
                    <div
                      className={`stage-card ${stage.status}${myPart ? ' mine' : ''}${
                        currentStage?.id === stage.id ? ' live' : ''
                      }`}
                      key={stage.id}
                    >
                      <div className="stage-card-head">
                        <span
                          className="stage-index"
                          style={{ background: stageStatusColor(stage.status) }}
                        >
                          {idx + 1}
                        </span>
                        <span className="stage-name">{stage.name}</span>
                        {stage.status === 'done' && (
                          <Tag className="status-badge done">已完成</Tag>
                        )}
                        {stage.status === 'in_progress' && (
                          <Tag className="status-badge in_progress">进行中</Tag>
                        )}
                        {stage.status === 'pending' && (
                          <Tag className="status-badge pending">待开始</Tag>
                        )}
                        {myPart && <Tag className="tag-gold">我负责</Tag>}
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
                        {meta && meta.peers.length > 0 && (
                          <Tag className="stage-parallel-tag">
                            并行 · 与阶段
                            {meta.peers.map((p, i) => (
                              <span className="stage-parallel-peer" key={p.index}>
                                {i > 0 && <span className="stage-parallel-sep">、</span>}
                                <span
                                  className="stage-index stage-index-inline"
                                  style={{ background: stageStatusColor(p.status) }}
                                >
                                  {p.index}
                                </span>
                              </span>
                            ))}
                          </Tag>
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
                        <span className={`stage-progress${total > 0 && doneCount === total ? ' all-done' : ''}`}>
                          成员完成 {doneCount}/{total}
                        </span>
                      </div>
                      <div className="stage-card-meta">
                        {stage.dueDate && <span>截止 {stage.dueDate}</span>}
                        {total === 0 && <span>暂无参与者</span>}
                        {!task.isOwner && !ownerPart && total > 0 && (
                          <span>发布者未参与该阶段</span>
                        )}
                        {myPart && (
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
                                style={{ marginInlineEnd: 0 }}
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
                          {!task.isOwner && (hiddenCount > 0 || expanded) && (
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
              defaultActiveKey={task.isOwner ? ['members'] : []}
              items={[
                {
                  key: 'members',
                  label: (
                    <span className="detail-section-title" style={{ marginBottom: 0 }}>
                      参与人及状态（{task.participantCount}）
                      {!task.isOwner && (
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

      <StatusUpdateModal
        open={!!statusTarget}
        target={statusTarget}
        onClose={() => setStatusTarget(null)}
        onSuccess={refresh}
      />
    </Modal>
  );
}
