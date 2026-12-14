import { useEffect, useState } from 'react';
import { Alert, Input, Modal, Radio, Space, Typography } from 'antd';
import { App } from 'antd';
import dayjs from 'dayjs';
import { api, ApiError } from '../api';
import type { MyStatus } from '../types';
import { MY_STATUS_OPTIONS } from './StatusTag';

export interface StatusTarget {
  taskId: number;
  stageId: number | null;
  stageName: string | null;
  status: MyStatus;
  deadline: string | null;
  targetUserId?: number;
  targetName?: string;
  bulkScope?: 'task' | 'stage';
}

export function StatusUpdateModal({
  open,
  target,
  onClose,
  onSuccess
}: {
  open: boolean;
  target: StatusTarget | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { message } = App.useApp();
  const [status, setStatus] = useState<MyStatus>('pending');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const overdue =
    !!target?.deadline && dayjs().isAfter(dayjs(target.deadline)) && target.status !== undefined;

  useEffect(() => {
    if (open && target) {
      setStatus(target.status);
      setNote('');
      setError(null);
      setSubmitting(false);
    }
  }, [open, target]);

  const isBulk = !!target?.bulkScope;
  const isOtherMember = !isBulk && target?.targetUserId != null;
  const title = isBulk
    ? target!.bulkScope === 'task'
      ? '一键更新任务全员状态'
      : `一键更新阶段「${target!.stageName ?? ''}」全员状态`
    : isOtherMember
      ? `更新「${target!.targetName ?? ''}」的状态`
      : '更新我的状态';

  const submit = async () => {
    if (!target) return;
    if (overdue && !note.trim()) {
      setError('已超过截止时间，请填写超期原因');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (target.bulkScope) {
        await api.updateBulkStatus(
          target.taskId,
          target.bulkScope,
          target.stageId,
          status,
          note.trim() || undefined
        );
      } else if (target.targetUserId != null) {
        await api.updateMemberStatus(
          target.taskId,
          target.targetUserId,
          target.stageId,
          status,
          note.trim() || undefined
        );
      } else {
        await api.updateMyStatus(target.taskId, target.stageId, status, note.trim() || undefined);
      }
      message.success(isBulk ? '全员状态已更新' : '状态已更新');
      onSuccess();
      onClose();
    } catch (e) {
      const err = e as ApiError;
      if (err.errorCode === 'OVERDUE_REASON_REQUIRED') {
        setError('已超过截止时间，请填写超期原因');
      } else {
        message.error(err.message || '更新失败');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={title}
      okText="确认修改"
      cancelText="取消"
      onOk={submit}
      onCancel={onClose}
      confirmLoading={submitting}
      destroyOnHidden
    >
      {target && (
        <Space direction="vertical" size={14} style={{ width: '100%', marginTop: 8 }}>
          <div>
            <Typography.Text type="secondary">参与范围：</Typography.Text>
            <Typography.Text strong>
              {target.bulkScope === 'task'
                ? '任务全部成员（含各阶段）'
                : target.stageName
                  ? `阶段「${target.stageName}」`
                  : '全程参与'}
            </Typography.Text>
            {isBulk && (
              <Typography.Text type="secondary">
                {target.bulkScope === 'task' ? ' · 将覆盖任务内所有成员状态' : ' · 将覆盖该阶段所有成员状态'}
              </Typography.Text>
            )}
          </div>
          {isOtherMember && (
            <div>
              <Typography.Text type="secondary">成员：</Typography.Text>
              <Typography.Text strong>{target.targetName}</Typography.Text>
            </div>
          )}
          {target.deadline && (
            <div>
              <Typography.Text type="secondary">截止时间：</Typography.Text>
              <Typography.Text strong={!overdue} type={overdue ? 'danger' : undefined}>
                {target.deadline}
                {overdue ? '（已超期）' : ''}
              </Typography.Text>
            </div>
          )}
          <div>
            <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
              新状态
            </Typography.Text>
            <Radio.Group
              value={status}
              onChange={(e) => setStatus(e.target.value as MyStatus)}
              optionType="button"
              buttonStyle="solid"
              options={MY_STATUS_OPTIONS}
            />
          </div>
          {error && <Alert type="error" showIcon message={error} />}
          <div>
            <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
              {overdue ? '超期原因（必填）' : '备注（可选）'}
            </Typography.Text>
            <Input.TextArea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={overdue ? '请说明超期原因，如：数据源延期交付…' : '补充说明（可选）'}
              maxLength={500}
              showCount
            />
          </div>
        </Space>
      )}
    </Modal>
  );
}
