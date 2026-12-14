import { useEffect, useState } from 'react';
import { App, DatePicker, Form, Input, InputNumber, Modal, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { api } from '../api';
import type { ApiUser, Stage, StageUpdateInput, TaskDetail } from '../types';
import { ParticipantPicker } from './ParticipantPicker';

interface StageEditValues {
  name: string;
  note: string;
  dueDate: dayjs.Dayjs | null;
  startDate: dayjs.Dayjs | null;
  estimatedHours: number | null;
  participants: number[];
}

export function StageEditModal({
  open,
  task,
  stage,
  onClose,
  onSuccess
}: {
  open: boolean;
  task: TaskDetail | null;
  stage: Stage | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<StageEditValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !stage) return;
    form.setFieldsValue({
      name: stage.name,
      note: stage.note ?? '',
      dueDate: stage.dueDate ? dayjs(stage.dueDate) : null,
      startDate: stage.startDate ? dayjs(stage.startDate) : null,
      estimatedHours: stage.estimatedHours,
      participants: stage.participants.map((p) => p.userId)
    });
  }, [open, stage, form]);

  if (!task || !stage) return null;

  const userMap = new Map<number, ApiUser>();
  for (const p of task.participations) {
    userMap.set(p.userId, {
      id: p.userId,
      username: p.username,
      displayName: p.displayName,
      avatarColor: p.avatarColor
    });
  }
  const knownUsers = [...userMap.values()];

  const submit = async (values: StageEditValues) => {
    const input: StageUpdateInput = {
      name: values.name.trim(),
      note: values.note ?? '',
      dueDate: values.dueDate ? values.dueDate.format('YYYY-MM-DD HH:mm:00') : null,
      startDate: values.startDate ? values.startDate.format('YYYY-MM-DD HH:mm:00') : null,
      estimatedHours: stage.isParent ? null : (values.estimatedHours ?? null)
    };
    if (stage.canEditParticipants) input.participants = values.participants ?? [];
    setSubmitting(true);
    try {
      await api.updateStage(task.id, stage.id, input);
      message.success('阶段已更新');
      onSuccess();
      onClose();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`编辑阶段 · ${stage.name}`}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="保存"
      cancelText="取消"
      confirmLoading={submitting}
      forceRender
    >
      <Form form={form} layout="vertical" onFinish={submit}>
        <Form.Item label="归属">
          {stage.isParent ? (
            <Tag color="geekblue">父阶段</Tag>
          ) : stage.parentStageName ? (
            <Tag>子阶段 · {stage.parentStageName}</Tag>
          ) : (
            <Tag>任务根级阶段</Tag>
          )}
        </Form.Item>
        <Form.Item
          name="name"
          label="阶段名称"
          rules={[{ required: true, message: '请输入阶段名称' }]}
        >
          <Input placeholder="阶段名称" maxLength={80} showCount />
        </Form.Item>
        <Form.Item name="note" label="阶段备注">
          <Input.TextArea rows={2} maxLength={2000} placeholder="交付物、验收标准等（可选）" />
        </Form.Item>
        <Form.Item name="startDate" label="开始时间">
          <DatePicker
            showTime={{ format: 'HH:mm' }}
            format="YYYY-MM-DD HH:mm"
            placeholder="不设置则按任务/前置阶段推算"
            style={{ width: '100%' }}
          />
        </Form.Item>
        <Form.Item name="dueDate" label="截止时间">
          <DatePicker
            showTime={{ format: 'HH:mm' }}
            format="YYYY-MM-DD HH:mm"
            placeholder="不设置则继承任务截止时间"
            style={{ width: '100%' }}
          />
        </Form.Item>
        <Form.Item
          name="estimatedHours"
          label="工时（小时）"
          extra={
            stage.isParent
              ? `父阶段工时为子阶段合计，只读（当前 ${stage.totalHours} 小时）`
              : '留空按开始/截止日期之间的工作日×8；填 0 表示该阶段不占上级权重'
          }
        >
          <InputNumber
            min={0}
            precision={1}
            disabled={stage.isParent}
            placeholder={stage.isParent ? '由子阶段汇总' : '留空自动计算'}
            style={{ width: '100%' }}
          />
        </Form.Item>
        <Form.Item
          name="participants"
          label={stage.isParent ? '父阶段管理人' : '阶段参与者'}
          extra={
            stage.canEditParticipants
              ? stage.isParent
                ? '挂人即管理人，管理整个子树'
                : undefined
              : '父阶段管理人名单只有任务发布者/管理员可以调整'
          }
        >
          <ParticipantPicker
            initialUsers={knownUsers}
            placeholder={stage.isParent ? '选择父阶段管理人' : '选择该阶段参与者'}
            disabled={!stage.canEditParticipants}
          />
        </Form.Item>
        {!stage.canEditParticipants && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            当前账号可以编辑阶段信息，但不能调整父阶段管理人名单。
          </Typography.Text>
        )}
      </Form>
    </Modal>
  );
}
