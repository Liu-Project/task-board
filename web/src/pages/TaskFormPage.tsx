import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  App,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  Radio,
  Select,
  Space,
  Typography
} from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import type { ApiUser, Priority, TaskInput } from '../types';
import { PRIORITY_OPTIONS } from '../components/PriorityTag';
import { ParticipantPicker } from '../components/ParticipantPicker';
import { StageEditor, type StageFormValue } from '../components/StageEditor';

interface FormValues {
  title: string;
  description: string;
  priority: Priority;
  startDate: dayjs.Dayjs | null;
  dueDate: dayjs.Dayjs | null;
  dependsOnTaskId: number | null;
  stages: StageFormValue[];
  participants: number[];
}

export function TaskFormPage() {
  const { id } = useParams();
  const editId = id ? Number(id) : null;
  const isEdit = !!editId;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);

  const { data: task } = useQuery({
    queryKey: ['task', editId],
    queryFn: () => api.getTask(editId!),
    enabled: isEdit
  });

  const { data: dependencyTaskPage } = useQuery({
    queryKey: ['tasks', 'dependency-options'],
    queryFn: () => api.listTasks({ page: 1, pageSize: 100 })
  });

  const dependencyOptions = useMemo(
    () =>
      (dependencyTaskPage?.items ?? [])
        .filter((t) => t.id !== editId && t.dependsOnTaskId !== editId)
        .map((t) => ({ value: t.id, label: t.title })),
    [dependencyTaskPage, editId]
  );

  useEffect(() => {
    if (!task) return;
    form.setFieldsValue({
      title: task.title,
      description: task.description,
      priority: task.priority,
      startDate: task.startDate ? dayjs(task.startDate) : null,
      dueDate: task.dueDate ? dayjs(task.dueDate) : null,
      dependsOnTaskId: task.dependsOnTaskId ?? null,
      stages: task.stages.map((s, idx) => {
        const depIdx =
          s.dependsOnStageId != null
            ? task.stages.findIndex((x) => x.id === s.dependsOnStageId)
            : -1;
        const parentIdx =
          s.parentStageId != null
            ? task.stages.findIndex((x) => x.id === s.parentStageId)
            : -1;
        return {
          key: `e_${s.id}`,
          id: s.id,
          name: s.name,
          note: s.note ?? '',
          dueDate: s.dueDate,
          startDate: s.startDate,
          estimatedHours: s.estimatedHours,
          dependsOnIndex: depIdx >= 0 && depIdx < idx ? depIdx : null,
          parentIndex: parentIdx >= 0 && parentIdx < idx ? parentIdx : null,
          participants: s.participants.map((p) => p.userId)
        };
      }),
      participants: task.participations.filter((p) => p.stageId == null).map((p) => p.userId)
    });
  }, [task, form]);

  const knownUsers = useMemo<ApiUser[]>(() => {
    const map = new Map<number, ApiUser>();
    for (const p of task?.participations ?? []) {
      map.set(p.userId, {
        id: p.userId,
        username: p.username,
        displayName: p.displayName,
        avatarColor: p.avatarColor
      });
    }
    return [...map.values()];
  }, [task]);

  const submit = async (values: FormValues) => {
    const stages = (values.stages ?? []).filter((s) => s.name.trim());
    if ((values.stages ?? []).length > stages.length) {
      message.warning('存在未填写名称的阶段，请补充或删除');
      return;
    }
    const input: TaskInput = {
      title: values.title,
      description: values.description ?? '',
      priority: values.priority ?? 'medium',
      startDate: values.startDate ? values.startDate.format('YYYY-MM-DD HH:mm:00') : null,
      dueDate: values.dueDate ? values.dueDate.format('YYYY-MM-DD HH:mm:00') : null,
      dependsOnTaskId: values.dependsOnTaskId ?? null,
      stages: stages.map((s) => ({
        id: s.id,
        name: s.name.trim(),
        note: s.note.trim(),
        dueDate: s.dueDate,
        startDate: s.startDate,
        estimatedHours: s.estimatedHours,
        dependsOnIndex: s.dependsOnIndex,
        parentIndex: s.parentIndex,
        participants: s.participants
      })),
      participants: values.participants ?? []
    };
    setSubmitting(true);
    try {
      const saved = isEdit
        ? await api.updateTask(editId!, input)
        : await api.createTask(input);
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['revoked'] });
      queryClient.invalidateQueries({ queryKey: ['task', saved.id] });
      message.success(isEdit ? '任务已更新' : '任务已发布');
      navigate('/');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 880, margin: '0 auto' }}>
      <Button
        type="text"
        icon={<ArrowLeftOutlined />}
        onClick={() => navigate(-1)}
        style={{ marginBottom: 8 }}
      >
        返回
      </Button>
      <Card
        styles={{ header: { padding: '12px 16px' }, body: { padding: 16 } }}
        title={
          <Space>
            <span>{isEdit ? '编辑任务' : '发布任务'}</span>
            <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
              可为每个阶段单独指定参与者和截止时间
            </Typography.Text>
          </Space>
        }
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={submit}
          initialValues={{
            title: '',
            description: '',
            priority: 'medium',
            startDate: null,
            dueDate: null,
            dependsOnTaskId: null,
            stages: [],
            participants: []
          }}
        >
          <Form.Item
            name="title"
            label="任务标题"
            rules={[{ required: true, message: '请输入任务标题' }]}
          >
            <Input placeholder="例如：适配工具 V2 需求评审" maxLength={120} showCount />
          </Form.Item>

          <Form.Item name="description" label="任务描述">
            <Input.TextArea rows={3} maxLength={5000} placeholder="补充任务背景、交付物等（可选）" />
          </Form.Item>

          <Space size={16} style={{ width: '100%' }} align="start" wrap>
            <Form.Item name="priority" label="优先级" style={{ minWidth: 260 }}>
              <Radio.Group optionType="button" buttonStyle="solid" options={PRIORITY_OPTIONS} />
            </Form.Item>
            <Typography.Text type="secondary" style={{ fontSize: 12.5, paddingTop: 30 }}>
              进度由成员状态与阶段工时自动计算
            </Typography.Text>
          </Space>

          <Space size={16} style={{ width: '100%' }} align="start" wrap>
            <Form.Item
              name="startDate"
              label="任务开始时间"
              style={{ minWidth: 260 }}
              dependencies={['dueDate']}
              rules={[
                ({ getFieldValue }) => ({
                  validator(_: unknown, value: dayjs.Dayjs | null) {
                    const due = getFieldValue('dueDate') as dayjs.Dayjs | null;
                    if (value && due && value.isAfter(due)) {
                      return Promise.reject(new Error('开始时间不能晚于截止时间'));
                    }
                    return Promise.resolve();
                  }
                })
              ]}
            >
              <DatePicker
                showTime={{ format: 'HH:mm' }}
                format="YYYY-MM-DD HH:mm"
                placeholder="不设置则不限"
                style={{ width: 260 }}
              />
            </Form.Item>
            <Form.Item
              name="dueDate"
              label="任务截止时间（deadline）"
              style={{ minWidth: 260 }}
            >
              <DatePicker
                showTime={{ format: 'HH:mm' }}
                format="YYYY-MM-DD HH:mm"
                placeholder="不设置则不限"
                style={{ width: 260 }}
              />
            </Form.Item>
          </Space>

          <Form.Item
            name="dependsOnTaskId"
            label="前序任务（串行依赖）"
            extra="设置后，当前任务需等待前序任务完成后才能开始；前序任务超期未完成时，当前任务显示「阻塞」。不设置则独立/并行。"
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="无（独立/并行）"
              options={dependencyOptions}
              style={{ width: 360, maxWidth: '100%' }}
            />
          </Form.Item>

          <Form.Item
            name="stages"
            label="任务阶段（可选）"
            extra="每个阶段可单独设置备注、父阶段、截止时间、工时与参与者；工时留空按工作日×8，父阶段工时为子阶段合计；设置「串行依赖」后，当前阶段需等待所选前置阶段完成后才能开始。不设置阶段时，任务参与者按全程参与。"
          >
            <StageEditor knownUsers={knownUsers} />
          </Form.Item>

          <Form.Item name="participants" label="全程参与者">
            <ParticipantPicker initialUsers={knownUsers} placeholder="选择参与整个任务的成员" />
          </Form.Item>

          <Space style={{ marginTop: 8 }}>
            <Button type="primary" htmlType="submit" loading={submitting}>
              {isEdit ? '保存修改' : '发布任务'}
            </Button>
            <Button onClick={() => navigate(-1)}>取消</Button>
          </Space>
        </Form>
      </Card>
    </div>
  );
}
