import { useMemo, useRef, useState } from 'react';
import {
  App,
  Button,
  Empty,
  Input,
  Popconfirm,
  Select,
  Space,
  Spin,
  Typography
} from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, TeamOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { ApiGroup, ApiUser } from '../types';

function MemberSelect({
  value,
  onChange,
  initialUsers = [],
  placeholder = '选择群组成员'
}: {
  value: number[];
  onChange: (value: number[]) => void;
  initialUsers?: ApiUser[];
  placeholder?: string;
}) {
  const [keyword, setKeyword] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { data: allUsers = [] } = useQuery({
    queryKey: ['users', ''],
    queryFn: () => api.searchUsers(''),
    staleTime: 60000
  });
  const { data: searched = [], isFetching } = useQuery({
    queryKey: ['users', keyword],
    queryFn: () => api.searchUsers(keyword),
    staleTime: 30000
  });

  const options = useMemo(() => {
    const map = new Map<number, ApiUser>();
    for (const u of allUsers) map.set(u.id, u);
    for (const u of searched) map.set(u.id, u);
    for (const u of initialUsers) map.set(u.id, u);
    return [...map.values()].map((u) => ({ value: u.id, label: u.displayName }));
  }, [allUsers, searched, initialUsers]);

  return (
    <Select
      mode="multiple"
      allowClear
      showSearch
      value={value}
      onChange={(v) => onChange(v as number[])}
      placeholder={placeholder}
      optionFilterProp="label"
      onSearch={(v) => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setKeyword(v.trim()), 260);
      }}
      options={options}
      notFoundContent={isFetching ? <Spin size="small" /> : '未找到用户'}
      style={{ width: '100%' }}
    />
  );
}

export function GroupManagePanel() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const { data: groups = [], isLoading } = useQuery({
    queryKey: ['groups'],
    queryFn: api.getGroups
  });
  const { data: allUsers = [] } = useQuery({
    queryKey: ['users', ''],
    queryFn: () => api.searchUsers(''),
    staleTime: 60000
  });

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLeaderId, setNewLeaderId] = useState<number | null>(null);
  const [newMembers, setNewMembers] = useState<number[]>([]);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editLeaderId, setEditLeaderId] = useState<number | null>(null);
  const [editMembers, setEditMembers] = useState<number[]>([]);
  const [editInitial, setEditInitial] = useState<ApiUser[]>([]);
  const [saving, setSaving] = useState(false);

  const leaderOptions = useMemo(() => {
    const map = new Map<number, string>();
    for (const u of allUsers) map.set(u.id, u.displayName);
    for (const u of editInitial) map.set(u.id, u.displayName);
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  }, [allUsers, editInitial]);

  const canManage = (group: ApiGroup) =>
    !!me && (me.role === 'admin' || me.id === group.leaderId);

  const resetCreate = () => {
    setCreating(false);
    setNewName('');
    setNewLeaderId(null);
    setNewMembers([]);
  };

  const create = async () => {
    const name = newName.trim();
    if (!name) {
      message.warning('请输入群组名称');
      return;
    }
    setSaving(true);
    try {
      await api.createGroup({ name, leaderId: newLeaderId, memberIds: newMembers });
      await queryClient.invalidateQueries({ queryKey: ['groups'] });
      message.success(`群组「${name}」已创建`);
      resetCreate();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (group: ApiGroup) => {
    setEditingId(group.id);
    setEditName(group.name);
    setEditLeaderId(group.leaderId);
    const ids = group.members.map((m) => m.id);
    if (group.leaderId != null && !ids.includes(group.leaderId)) ids.unshift(group.leaderId);
    setEditMembers(ids);
    setEditInitial(group.members);
  };

  const save = async () => {
    if (editingId == null) return;
    const name = editName.trim();
    if (!name) {
      message.warning('请输入群组名称');
      return;
    }
    setSaving(true);
    try {
      await api.updateGroup(editingId, {
        name,
        leaderId: editLeaderId,
        memberIds: editMembers
      });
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
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <div
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
      >
        <Typography.Text type="secondary">
          共 {groups.length} 个群组 · 管理员与群组负责人可维护成员
        </Typography.Text>
        <Button
          size="small"
          icon={<PlusOutlined />}
          onClick={() => (creating ? resetCreate() : setCreating(true))}
        >
          {creating ? '收起' : '新建群组'}
        </Button>
      </div>

      {creating && (
        <div className="group-manage-item">
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <Input
              value={newName}
              maxLength={32}
              placeholder="群组名称，如：开发一组"
              onChange={(e) => setNewName(e.target.value)}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              value={newLeaderId ?? undefined}
              placeholder="选择负责人（不选则默认由你担任）"
              options={leaderOptions}
              onChange={(v) => {
                const id = (v as number | undefined) ?? null;
                setNewLeaderId(id);
                if (id != null && !newMembers.includes(id)) {
                  setNewMembers([id, ...newMembers]);
                }
              }}
            />
            <MemberSelect value={newMembers} onChange={setNewMembers} />
            <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
              负责人会自动加入成员；未设置负责人时，默认由你担任负责人。
            </Typography.Text>
            <Space>
              <Button type="primary" size="small" loading={saving} onClick={create}>
                创建
              </Button>
              <Button size="small" onClick={resetCreate}>
                取消
              </Button>
            </Space>
          </Space>
        </div>
      )}

      {isLoading && (
        <div style={{ textAlign: 'center', padding: 16 }}>
          <Spin />
        </div>
      )}

      {!isLoading && groups.length === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无群组，点击右上角「新建群组」创建"
        />
      )}

      {groups.map((group) => {
        const manageable = canManage(group);
        const isEditing = editingId === group.id;
        return (
          <div className="group-manage-item" key={group.id}>
            <div className="group-manage-head">
              <TeamOutlined className="group-manage-icon" />
              <span className="group-manage-name">{group.name}</span>
              <span className="group-manage-count">
                负责人 {group.leader?.displayName ?? '未设置'} · {group.members.length} 人
              </span>
              {manageable && (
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
            {isEditing && manageable && (
              <div className="group-manage-edit">
                <Input
                  value={editName}
                  maxLength={32}
                  placeholder="群组名称"
                  onChange={(e) => setEditName(e.target.value)}
                />
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  value={editLeaderId ?? undefined}
                  placeholder="选择负责人（可留空）"
                  options={leaderOptions}
                  onChange={(v) => {
                    const id = (v as number | undefined) ?? null;
                    setEditLeaderId(id);
                    if (id != null && !editMembers.includes(id)) {
                      setEditMembers([id, ...editMembers]);
                    }
                  }}
                />
                <MemberSelect
                  value={editMembers}
                  onChange={setEditMembers}
                  initialUsers={editInitial}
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
  );
}
