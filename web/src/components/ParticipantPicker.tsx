import { useMemo, useRef, useState } from 'react';
import {
  App,
  Button,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
  Typography
} from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  SettingOutlined,
  TeamOutlined
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { ApiGroup, ApiUser } from '../types';

function GroupManageModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const { data: groups = [] } = useQuery({
    queryKey: ['groups'],
    queryFn: api.getGroups,
    enabled: open
  });
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editMembers, setEditMembers] = useState<number[]>([]);
  const [editInitial, setEditInitial] = useState<ApiUser[]>([]);
  const [saving, setSaving] = useState(false);

  const startEdit = (group: ApiGroup) => {
    setEditingId(group.id);
    setEditName(group.name);
    setEditMembers(group.members.map((m) => m.id));
    setEditInitial(group.members);
  };

  const save = async () => {
    if (editingId == null) return;
    if (!editName.trim()) {
      message.warning('请输入群组名称');
      return;
    }
    setSaving(true);
    try {
      await api.updateGroup(editingId, { name: editName.trim(), memberIds: editMembers });
      await queryClient.invalidateQueries({ queryKey: ['groups'] });
      message.success('群组已更新');
      setEditingId(null);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (group: ApiGroup) => {
    try {
      await api.deleteGroup(group.id);
      await queryClient.invalidateQueries({ queryKey: ['groups'] });
      message.success(`群组「${group.name}」已删除`);
      if (editingId === group.id) setEditingId(null);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <Modal open={open} onCancel={onClose} footer={null} title="群组管理" width={560}>
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {groups.length === 0 && (
          <Typography.Text type="secondary">
            暂无群组，可在参与者选择区把当前成员「存为群组」。
          </Typography.Text>
        )}
        {groups.map((group) => {
          const canManage = !!me && (me.role === 'admin' || me.id === group.createdBy);
          const isEditing = editingId === group.id;
          return (
            <div className="group-manage-item" key={group.id}>
              <div className="group-manage-head">
                <TeamOutlined className="group-manage-icon" />
                <span className="group-manage-name">{group.name}</span>
                <span className="group-manage-count">{group.members.length} 人</span>
                {canManage && (
                  <span className="group-manage-actions">
                    <Button
                      size="small"
                      type="text"
                      icon={<EditOutlined />}
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(group))}
                    >
                      {isEditing ? '收起' : '编辑'}
                    </Button>
                    <Popconfirm
                      title={`删除群组「${group.name}」？`}
                      okText="删除"
                      cancelText="取消"
                      onConfirm={() => remove(group)}
                    >
                      <Button size="small" type="text" danger icon={<DeleteOutlined />}>
                        删除
                      </Button>
                    </Popconfirm>
                  </span>
                )}
              </div>
              <div className="group-manage-members">
                {group.members.length > 0
                  ? group.members.map((m) => m.displayName).join('、')
                  : '暂无成员'}
              </div>
              {isEditing && (
                <div className="group-manage-edit">
                  <Input
                    value={editName}
                    maxLength={32}
                    placeholder="群组名称"
                    onChange={(e) => setEditName(e.target.value)}
                  />
                  <ParticipantPicker
                    value={editMembers}
                    onChange={setEditMembers}
                    initialUsers={editInitial}
                    placeholder="选择群组成员"
                    showGroups={false}
                  />
                  <Space>
                    <Button type="primary" size="small" loading={saving} onClick={save}>
                      保存
                    </Button>
                    <Button size="small" onClick={() => setEditingId(null)}>
                      取消
                    </Button>
                  </Space>
                </div>
              )}
            </div>
          );
        })}
      </Space>
    </Modal>
  );
}

export function ParticipantPicker({
  value = [],
  onChange,
  initialUsers = [],
  placeholder = '选择参与者',
  maxCount = 50,
  showGroups = true
}: {
  value?: number[];
  onChange?: (value: number[]) => void;
  initialUsers?: ApiUser[];
  placeholder?: string;
  maxCount?: number;
  showGroups?: boolean;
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
      await api.createGroup(name, value);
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
              disabled={!value || value.length === 0}
              onClick={() => setSaveOpen(true)}
            >
              存为群组
            </Button>
            <Button
              type="link"
              size="small"
              icon={<SettingOutlined />}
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
            将当前已选 {value?.length ?? 0} 名成员保存为群组，下次可一键选择。
          </Typography.Text>
        </Space>
      </Modal>
      {showGroups && <GroupManageModal open={manageOpen} onClose={() => setManageOpen(false)} />}
    </div>
  );
}
