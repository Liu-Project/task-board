import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { App, Button, Card, Form, Input, Segmented, Typography } from 'antd';
import { LockOutlined, ProjectFilled, SafetyOutlined, ThunderboltOutlined, UserOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [loading, setLoading] = useState(false);
  const [form] = Form.useForm();

  const { data: me } = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    retry: false,
    staleTime: 60000
  });

  if (me) return <Navigate to="/" replace />;

  const onFinish = async (values: Record<string, string>) => {
    setLoading(true);
    try {
      const user =
        mode === 'login'
          ? await api.login(values.username.trim(), values.password)
          : await api.register(values.username.trim(), values.password);
      queryClient.setQueryData(['me'], user);
      message.success(mode === 'login' ? `欢迎回来，${user.displayName}` : '注册成功，已自动登录');
      navigate('/', { replace: true });
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-brand">
        <span className="login-brand-badge">
          <ThunderboltOutlined /> TEAM TASK BOARD
        </span>
        <h1>
          任务看板
          <br />
          让每件事都有归属
        </h1>
        <p>
          发布任务、指派阶段参与者、实时同步状态。每个人都能清楚看到：我有哪些任务，
          我在每个任务里处于什么状态。
        </p>
        <div className="login-brand-features">
          <span className="login-brand-feature">🎯 任务与阶段参与</span>
          <span className="login-brand-feature">⏰ Deadline 与超期原因</span>
          <span className="login-brand-feature">🛡 100+ 人并发</span>
        </div>
      </div>

      <div className="login-panel">
        <Card className="login-card" variant="borderless">
          <div className="login-logo">
            <span className="login-logo-mark">
              <ProjectFilled />
            </span>
            <div>
              <Typography.Title level={4} style={{ margin: 0 }}>
                任务看板
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                登录后管理你的任务与状态
              </Typography.Text>
            </div>
          </div>

          <Segmented
            block
            value={mode}
            onChange={(v) => {
              setMode(v as 'login' | 'register');
              form.resetFields();
            }}
            options={[
              { label: '登录', value: 'login' },
              { label: '注册', value: 'register' }
            ]}
            style={{ margin: '18px 0 20px' }}
          />

          <Form form={form} layout="vertical" onFinish={onFinish} requiredMark="optional">
            <Form.Item
              name="username"
              label="登录名"
              rules={[
                { required: true, message: '请输入登录名' },
                {
                  pattern: /^[\u4e00-\u9fa5A-Za-z0-9_]{2,32}$/,
                  message: '2-32 位中文、字母、数字或下划线'
                }
              ]}
            >
              <Input
                prefix={<UserOutlined style={{ opacity: 0.45 }} />}
                placeholder="登录名（支持中文，如：张三）"
                size="large"
                autoComplete="username"
              />
            </Form.Item>

            <Form.Item
              name="password"
              label="密码"
              rules={[
                { required: true, message: '请输入密码' },
                ...(mode === 'register'
                  ? [{ min: 8, message: '密码至少 8 位' }]
                  : [])
              ]}
            >
              <Input.Password
                prefix={<LockOutlined style={{ opacity: 0.45 }} />}
                placeholder="密码"
                size="large"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
            </Form.Item>

            {mode === 'register' && (
              <Form.Item
                name="confirm"
                label="确认密码"
                dependencies={['password']}
                rules={[
                  { required: true, message: '请再次输入密码' },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      if (!value || getFieldValue('password') === value) {
                        return Promise.resolve();
                      }
                      return Promise.reject(new Error('两次输入的密码不一致'));
                    }
                  })
                ]}
              >
                <Input.Password
                  prefix={<SafetyOutlined style={{ opacity: 0.45 }} />}
                  placeholder="再次输入密码"
                  size="large"
                  autoComplete="new-password"
                />
              </Form.Item>
            )}

            <Button type="primary" htmlType="submit" size="large" block loading={loading}>
              {mode === 'login' ? '登 录' : '注册并登录'}
            </Button>
          </Form>

          <Typography.Paragraph
            type="secondary"
            style={{ fontSize: 12, textAlign: 'center', marginTop: 18, marginBottom: 0 }}
          >
            局域网内部工具 · 账号仅用于团队协作
          </Typography.Paragraph>
        </Card>
      </div>
    </div>
  );
}
