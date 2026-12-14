import { useMemo, useRef, useState } from 'react';
import { App, Button, Input, Modal, Select, Space, Spin, Tag, Typography } from 'antd';
import { PlusOutlined, SettingOutlined, TeamOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { ApiGroup, ApiUser } from '../types';
import { GroupManagePanel } from './GroupManagePanel';

export function ParticipantPicker({
  value = [],
  onChange,
  initialUsers = [],
  placeholder = '选择参与者',
  maxCount = 50,
  showGroups = true,
  disabled = false
}: {
  value?: number[];
  onChange?: (value: number[]) => void;
  initialUsers?: ApiUser[];
  placeholder?: string;
  maxCount?: number;
  showGroups?: boolean;
  disabled?: boolean;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [manageOpen, setManageOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saving, setSaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data: searched = [], isFetching } = useQuery({
    queryKey: ['users', keyword],
    queryFn: () => api.searchUsers(keyword)
  });

  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: api.getGroups,
    enabled: showGroups,
    staleTime: 30000
  });

  const userMap = useMemo(() => {
    const map = new Map<number, ApiUser>();
    for (const u of initialUsers) map.set(u.id, u);
    for (const g of groups) for (const m of g.members) map.set(m.id, m);
    for (const u of searched) map.set(u.id, u);
    return map;
  }, [initialUsers, searched, groups]);

  const options = useMemo(() => {
    const list = [...userMap.values()];
    return list.map((u) => ({
      value: u.id,
      label: u.username
    }));
  }, [userMap]);

  const toggleGroup = (group: ApiGroup) => {
    if (disabled) return;
    const ids = group.members.map((m) => m.id);
    if (ids.length === 0) {
      message.info('该群组暂无成员');
      return;
    }
    const current = new Set(value ?? []);
    const allIn = ids.every((id) => current.has(id));
    if (allIn) for (const id of ids) current.delete(id);
    else for (const id of ids) current.add(id);
    const next = [...current];
    if (next.length > maxCount) {
      message.warning(`参与者最多 ${maxCount} 人`);
      return;
    }
    onChange?.(next);
  };

  const saveAsGroup = async () => {
    const name = saveName.trim();
    if (!name) {
      message.warning('请输入群组名称');
      return;
    }
    if (!value || value.length === 0) {
      message.warning('请先选择成员');
      return;
    }
    setSaving(true);
    try {
      await api.createGroup({ name, memberIds: value });
      await queryClient.invalidateQueries({ queryKey: ['groups'] });
      message.success(`群组「${name}」已创建`);
      setSaveOpen(false);
      setSaveName('');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="participant-picker">
      {showGroups && (
        <div className="picker-group-bar">
          <span className="picker-group-label">
            <TeamOutlined /> 群组
          </span>
          {groups.map((group) => {
            const ids = group.members.map((m) => m.id);
            const allIn = ids.length > 0 && ids.every((id) => (value ?? []).includes(id));
            return (
              <Tag
                key={group.id}
                className={`picker-group-tag${allIn ? ' is-on' : ''}`}
                title={group.members.map((m) => m.displayName).join('、')}
                onClick={() => toggleGroup(group)}
                style={disabled ? { cursor: 'not-allowed', opacity: 0.6 } : undefined}
              >
                {group.name}
                <span className="picker-group-count">{group.members.length}</span>
              </Tag>
            );
          })}
          {groups.length === 0 && <span className="picker-group-empty">暂无群组</span>}
          <span className="picker-group-actions">
            <Button
              type="link"
              size="small"
              icon={<PlusOutlined />}
              disabled={disabled || !value || value.length === 0}
              onClick={() => setSaveOpen(true)}
            >
              存为群组
            </Button>
            <Button
              type="link"
              size="small"
              icon={<SettingOutlined />}
              disabled={disabled}
              onClick={() => setManageOpen(true)}
            >
              管理
            </Button>
          </span>
        </div>
      )}
      <Select
        mode="multiple"
        allowClear
        showSearch
        value={value}
        onChange={(v) => onChange?.(v as number[])}
        placeholder={placeholder}
        filterOption={false}
        onSearch={(v) => {
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setKeyword(v.trim()), 260);
        }}
        options={options}
        maxCount={maxCount}
        notFoundContent={isFetching ? <Spin size="small" /> : '未找到用户'}
        disabled={disabled}
        style={{ width: '100%' }}
      />
      <Modal
        open={saveOpen}
        title="存为群组"
        okText="创建"
        cancelText="取消"
        confirmLoading={saving}
        onOk={saveAsGroup}
        onCancel={() => {
          setSaveOpen(false);
          setSaveName('');
        }}
      >
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Input
            value={saveName}
            maxLength={32}
            placeholder="群组名称，如：系统三队"
            onChange={(e) => setSaveName(e.target.value)}
            onPressEnter={saveAsGroup}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            将当前已选 {value?.length ?? 0} 名成员保存为群组，创建后你将成为该群组负责人，可在群组管理中调整。
          </Typography.Text>
        </Space>
      </Modal>
      {showGroups && (
        <Modal
          open={manageOpen}
          onCancel={() => setManageOpen(false)}
          footer={null}
          title="群组管理"
          width={640}
        >
          <GroupManagePanel />
        </Modal>
      )}
    </div>
  );
}
