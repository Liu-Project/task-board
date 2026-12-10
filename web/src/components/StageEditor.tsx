import { Button, DatePicker, Input, Select, Space, Tag, Typography } from 'antd';
import { DeleteOutlined, LinkOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import type { ApiUser } from '../types';
import { ParticipantPicker } from './ParticipantPicker';

export interface StageFormValue {
  key: string;
  id?: number;
  name: string;
  dueDate: string | null;
  dependsOnIndex: number | null;
  participants: number[];
}

export function newStageValue(): StageFormValue {
  return {
    key: `s_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    dueDate: null,
    dependsOnIndex: null,
    participants: []
  };
}

export function StageEditor({
  value = [],
  onChange,
  knownUsers
}: {
  value?: StageFormValue[];
  onChange?: (value: StageFormValue[]) => void;
  knownUsers: ApiUser[];
}) {
  const update = (key: string, patch: Partial<StageFormValue>) => {
    onChange?.(value.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  };

  const removeStage = (index: number) => {
    const next = value
      .filter((_, i) => i !== index)
      .map((s) => ({
        ...s,
        dependsOnIndex:
          s.dependsOnIndex == null
            ? null
            : s.dependsOnIndex === index
              ? null
              : s.dependsOnIndex > index
                ? s.dependsOnIndex - 1
                : s.dependsOnIndex
      }));
    onChange?.(next);
  };

  return (
    <Space direction="vertical" size={10} style={{ width: '100%' }}>
      {value.map((stage, index) => (
        <div className="stage-editor-row" key={stage.key}>
          <div style={{ width: 34, paddingTop: 8, textAlign: 'center', opacity: 0.55 }}>
            {index + 1}
          </div>
          <Space direction="vertical" size={8} style={{ flex: 1, minWidth: 0 }}>
            <Space.Compact style={{ width: '100%' }} block>
              <Input
                value={stage.name}
                placeholder="阶段名称，如：需求分析"
                maxLength={40}
                onChange={(e) => update(stage.key, { name: e.target.value })}
                style={{ width: '45%' }}
              />
              <DatePicker
                showTime={{ format: 'HH:mm' }}
                format="YYYY-MM-DD HH:mm"
                placeholder="阶段截止时间（可选）"
                value={stage.dueDate ? dayjs(stage.dueDate) : null}
                onChange={(d) =>
                  update(stage.key, {
                    dueDate: d ? d.format('YYYY-MM-DD HH:mm:00') : null
                  })
                }
                style={{ width: '55%' }}
              />
            </Space.Compact>
            <ParticipantPicker
              value={stage.participants}
              onChange={(v) => update(stage.key, { participants: v })}
              initialUsers={knownUsers}
              placeholder="选择该阶段参与者"
            />
            <Space size={8} wrap align="center">
              <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                串行依赖
              </Typography.Text>
              <Select
                allowClear
                size="middle"
                placeholder={index === 0 ? '首个阶段无前置依赖' : '并行执行（无依赖）'}
                disabled={index === 0}
                style={{ width: 280 }}
                value={stage.dependsOnIndex ?? undefined}
                onChange={(v) => update(stage.key, { dependsOnIndex: v ?? null })}
                options={value.slice(0, index).map((s, i) => ({
                  value: i,
                  label: `${i + 1}. ${s.name.trim() || '未命名阶段'}`
                }))}
              />
              {stage.dependsOnIndex != null && (
                <Tag className="stage-serial-tag" icon={<LinkOutlined />} style={{ marginInlineEnd: 0 }}>
                  串行 · 依赖阶段
                  <span
                    className="stage-index stage-index-inline"
                    style={{ background: '#8c8c8c' }}
                  >
                    {stage.dependsOnIndex + 1}
                  </span>
                </Tag>
              )}
            </Space>
          </Space>
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            onClick={() => removeStage(index)}
            style={{ marginTop: 4 }}
          />
        </div>
      ))}
      {value.length === 0 && (
        <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
          未设置阶段时，任务为简单任务，参与者按「全程」参与。
        </Typography.Text>
      )}
      <Button
        type="dashed"
        icon={<PlusOutlined />}
        onClick={() => onChange?.([...value, newStageValue()])}
        block
      >
        添加阶段
      </Button>
    </Space>
  );
}
