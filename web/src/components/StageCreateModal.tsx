import { useEffect, useState } from 'react';
import { App, DatePicker, Form, Input, InputNumber, Modal, Select, Tag } from 'antd';
import dayjs from 'dayjs';
import { api } from '../api';
import type { ApiUser, Stage, StageCreateInput, TaskDetail } from '../types';
import { stageNumberMap } from '../stageNumbering';
import { ParticipantPicker } from './ParticipantPicker';

interface StageCreateValues {
  name: string;
  note: string;
  dueDate: dayjs.Dayjs | null;
  startDate: dayjs.Dayjs | null;
  estimatedHours: number | null;
  dependsOnStageId: number | null;
  participants: number[];
}

const INITIAL_VALUES: StageCreateValues = {
  name: '',
  note: '',
  dueDate: null,
  startDate: null,
  estimatedHours: null,
  dependsOnStageId: null,
  participants: []
};

export function StageCreateModal({
  open,
  task,
  parentStage,
  onClose,
  onSuccess
}: {
  open: boolean;
  task: TaskDetail | null;
  parentStage: Stage | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<StageCreateValues>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) form.resetFields();
  }, [open, parentStage?.id, form]);

  if (!task) return null;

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
  const stageNumbers = stageNumberMap(task.stages);
  const stageOptions = task.stages
    .filter((s) =>
      parentStage ? s.parentStageId === parentStage.id : s.parentStageId == null
    )
    .map((s) => ({
      value: s.id,
      label: `${stageNumbers.get(s.id) ?? ''} ${s.name}`
    }));

  const submit = async (values: StageCreateValues) => {
    const input: StageCreateInput = {
      name: values.name.trim(),
      note: values.note ?? '',
      dueDate: values.dueDate ? values.dueDate.format('YYYY-MM-DD HH:mm:00') : null,
      startDate: values.startDate ? values.startDate.format('YYYY-MM-DD HH:mm:00') : null,
      estimatedHours: values.estimatedHours ?? null,
      dependsOnStageId: values.dependsOnStageId ?? null,
      parentStageId: parentStage?.id ?? null,
      participants: values.participants ?? []
    };
    setSubmitting(true);
    try {
      await api.createStage(task.id, input);
      message.success(parentStage ? '子阶段已创建' : '阶段已创建');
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
      title={parentStage ? `在「${parentStage.name}」下创建子阶段` : '创建任务阶段'}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="创建"
      cancelText="取消"
      confirmLoading={submitting}
      forceRender
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={submit}
        initialValues={INITIAL_VALUES}
      >
        <Form.Item label="归属">
          {parentStage ? (
            <Tag color="geekblue">父阶段 · {parentStage.name}</Tag>
          ) : (
            <Tag>任务根级阶段</Tag>
          )}
        </Form.Item>
        <Form.Item
          name="name"
          label="阶段名称"
          rules={[{ required: true, message: '请输入阶段名称' }]}
        >
          <Input placeholder="如：接口联调" maxLength={80} showCount />
        </Form.Item>
        <Form.Item name="note" label="阶段备注">
          <Input.TextArea rows={2} maxLength={2000} placeholder="交付物、验收标准等（可选）" />
        </Form.Item>
        <Form.Item name="startDate" label="开始时间">
          <DatePicker
            showTime={{ format: 'HH:mm' }}
            format="YYYY-MM-DD HH:mm"
            placeholder="不设置则从任务开始或前置阶段结束后计算"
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
          label="工时（小时，可选）"
          extra="留空按开始/截止日期之间的工作日×8；填 0 表示该阶段不占上级权重"
        >
          <InputNumber min={0} precision={1} placeholder="留空自动计算" style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item
          name="dependsOnStageId"
          label="串行依赖（可选）"
          extra="仅可选择同级别的阶段；选择后本阶段需等待其完成才能开始"
        >
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="无（并行执行）"
            options={stageOptions}
          />
        </Form.Item>
        <Form.Item name="participants" label="阶段参与者">
          <ParticipantPicker initialUsers={knownUsers} placeholder="选择该阶段参与者" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
