import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  App,
  Avatar,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Switch,
  Typography
} from 'antd';
import { LockOutlined, LogoutOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useUiStore } from '../store';

export function ProfilePage() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const themeMode = useUiStore((s) => s.themeMode);
  const toggleTheme = useUiStore((s) => s.toggleTheme);

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me });

  const changePassword = async (values: { oldPassword: string; newPassword: string }) => {
    setSubmitting(true);
    try {
      await api.changePassword(values.oldPassword, values.newPassword);
      message.success('密码已修改，其他设备上的登录已失效');
      form.resetFields();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const logout = async () => {
    await api.logout();
    queryClient.clear();
    navigate('/login', { replace: true });
  };

  return (
    <div style={{ maxWidth: 720, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <Avatar size={64} style={{ background: me?.avatarColor ?? '#4F46E5', fontSize: 26 }}>
            {me?.displayName?.slice(0, 1) ?? '?'}
          </Avatar>
          <div>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {me?.displayName ?? ''}
            </Typography.Title>
            <Typography.Text type="secondary">@{me?.username ?? ''}</Typography.Text>
          </div>
        </div>
        <Descriptions column={2} size="small" style={{ marginTop: 20 }}>
          <Descriptions.Item label="用户 ID">{me?.id ?? '-'}</Descriptions.Item>
          <Descriptions.Item label="角色">
            {me?.role === 'admin' ? '管理员' : '普通用户'}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card title="外观">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontWeight: 600 }}>深色模式</div>
            <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
              跟随你的偏好切换界面主题
            </Typography.Text>
          </div>
          <Switch
            checked={themeMode === 'dark'}
            onChange={toggleTheme}
            checkedChildren="深色"
            unCheckedChildren="浅色"
          />
        </div>
      </Card>

      <Card title="修改密码">
        <Form form={form} layout="vertical" onFinish={changePassword} style={{ maxWidth: 420 }}>
          <Form.Item
            name="oldPassword"
            label="原密码"
            rules={[{ required: true, message: '请输入原密码' }]}
          >
            <Input.Password prefix={<LockOutlined style={{ opacity: 0.45 }} />} />
          </Form.Item>
          <Form.Item
            name="newPassword"
            label="新密码"
            rules={[
              { required: true, message: '请输入新密码' },
              { min: 8, message: '密码至少 8 位' }
            ]}
          >
            <Input.Password prefix={<LockOutlined style={{ opacity: 0.45 }} />} />
          </Form.Item>
          <Form.Item
            name="confirmPassword"
            label="确认新密码"
            dependencies={['newPassword']}
            rules={[
              { required: true, message: '请再次输入新密码' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                  return Promise.reject(new Error('两次输入的密码不一致'));
                }
              })
            ]}
          >
            <Input.Password prefix={<LockOutlined style={{ opacity: 0.45 }} />} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={submitting}>
            保存新密码
          </Button>
        </Form>
      </Card>

      <Card>
        <Button danger icon={<LogoutOutlined />} onClick={logout}>
          退出登录
        </Button>
      </Card>
    </div>
  );
}
