import { startTransition, Suspense, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { App, Avatar, Badge, Button, Dropdown, Layout, Menu, Popover, Space, Spin, Tooltip } from 'antd';
import {
  AppstoreOutlined,
  BarChartOutlined,
  BellOutlined,
  CalendarOutlined,
  DashboardOutlined,
  FundOutlined,
  LogoutOutlined,
  MoonOutlined,
  PlusOutlined,
  ProjectFilled,
  ReloadOutlined,
  SunOutlined,
  TeamOutlined,
  UserOutlined
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Notification } from '../types';
import { useUiStore } from '../store';
import { prefetchPage } from '../pageLoaders';
import { preloadTaskDetailDrawer, TaskDetailDrawer } from './LazyTaskDetailDrawer';

const { Sider, Header, Content } = Layout;

const TITLES: Record<string, string> = {
  '/': '工作台',
  '/board': '任务看板',
  '/calendar': '任务日历',
  '/gantt': '甘特图',
  '/monthly': '月度统计',
  '/tasks/new': '发布任务',
  '/revoked': '已撤销任务',
  '/groups': '群组管理',
  '/profile': '个人中心'
};

function useSse() {
  const queryClient = useQueryClient();
  const setLiveStatus = useUiStore((s) => s.setLiveStatus);
  const { notification } = App.useApp();

  useEffect(() => {
    let es: EventSource | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    setLiveStatus('connecting');
    try {
      es = new EventSource('/api/events');
    } catch {
      setLiveStatus('offline');
      return;
    }
    es.onopen = () => setLiveStatus('live');
    es.onerror = () => setLiveStatus('connecting');
    // 服务端 GET 响应有 1s 短缓存：延迟到缓存过期后再刷新，既保证最终一致，又避免事件风暴下的重复重算
    const handler = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['badge'] });
        queryClient.invalidateQueries({ queryKey: ['revoked'] });
        queryClient.invalidateQueries({ queryKey: ['task'] });
        queryClient.invalidateQueries({ queryKey: ['history'] });
      }, 1200);
    };
    const notificationHandler = (event: Event) => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      try {
        const data = JSON.parse((event as MessageEvent).data) as {
          title: string;
          body: string;
        };
        notification.info({
          message: data.title,
          description: data.body,
          placement: 'bottomRight',
          duration: 6
        });
      } catch {
        // 忽略非法消息体
      }
    };
    const events = [
      'task.created',
      'task.updated',
      'task.revoked',
      'task.republished',
      'task.deleted',
      'status.changed',
      'progress.changed'
    ];
    for (const name of events) es.addEventListener(name, handler);
    es.addEventListener('notification', notificationHandler);
    return () => {
      es?.close();
      if (refreshTimer) clearTimeout(refreshTimer);
      setLiveStatus('offline');
    };
  }, [queryClient, setLiveStatus, notification]);
}

export function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const themeMode = useUiStore((s) => s.themeMode);
  const toggleTheme = useUiStore((s) => s.toggleTheme);

  useSse();

  useEffect(() => {
    const timer = window.setTimeout(preloadTaskDetailDrawer, 2500);
    return () => window.clearTimeout(timer);
  }, []);

  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60000 });
  const { data: badgeData } = useQuery({
    queryKey: ['badge'],
    queryFn: api.getBadgeCount,
    staleTime: 30000
  });

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifTaskId, setNotifTaskId] = useState<number | null>(null);
  const { data: notifData } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.listNotifications(1, 20),
    staleTime: 20000
  });
  const unreadCount = notifData?.unread ?? 0;

  const markRead = async (ids?: number[]) => {
    try {
      await api.markNotificationsRead(ids ?? 'all');
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch {
      // 已读失败不阻断操作
    }
  };

  const openNotification = (n: Notification) => {
    if (!n.readAt) void markRead([n.id]);
    setNotifOpen(false);
    if (n.taskId) setNotifTaskId(n.taskId);
  };

  const pendingCount = badgeData?.pending ?? 0;

  const menuItems = [
    {
      key: '/',
      icon: <DashboardOutlined />,
      label: (
        <span
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
          onMouseEnter={() => prefetchPage('/')}
          onFocus={() => prefetchPage('/')}
        >
          工作台
          {pendingCount > 0 && <Badge count={pendingCount} size="small" color="#4F46E5" />}
        </span>
      )
    },
    {
      key: '/board',
      icon: <AppstoreOutlined />,
      label: <span onMouseEnter={() => prefetchPage('/board')} onFocus={() => prefetchPage('/board')}>看板</span>
    },
    {
      key: '/calendar',
      icon: <CalendarOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/calendar')} onFocus={() => prefetchPage('/calendar')}>
          日历
        </span>
      )
    },
    {
      key: '/gantt',
      icon: <BarChartOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/gantt')} onFocus={() => prefetchPage('/gantt')}>
          甘特图
        </span>
      )
    },
    {
      key: '/monthly',
      icon: <FundOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/monthly')} onFocus={() => prefetchPage('/monthly')}>
          月度统计
        </span>
      )
    },
    {
      key: '/tasks/new',
      icon: <PlusOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/tasks/new')} onFocus={() => prefetchPage('/tasks/new')}>
          发布任务
        </span>
      )
    },
    {
      key: '/revoked',
      icon: <ReloadOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/revoked')} onFocus={() => prefetchPage('/revoked')}>
          已撤销
        </span>
      )
    },
    {
      key: '/groups',
      icon: <TeamOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/groups')} onFocus={() => prefetchPage('/groups')}>
          群组管理
        </span>
      )
    },
    {
      key: '/profile',
      icon: <UserOutlined />,
      label: (
        <span onMouseEnter={() => prefetchPage('/profile')} onFocus={() => prefetchPage('/profile')}>
          个人中心
        </span>
      )
    }
  ];

  const selectedKey = location.pathname.startsWith('/tasks/')
    ? '/tasks/new'
    : location.pathname.startsWith('/gantt')
      ? '/gantt'
      : location.pathname;

  const title =
    TITLES[location.pathname] ??
    (location.pathname.startsWith('/gantt/')
      ? '甘特图'
      : location.pathname.endsWith('/edit')
        ? '编辑任务'
        : '任务看板');

  const logout = async () => {
    try {
      await api.logout();
      queryClient.clear();
      navigate('/login', { replace: true });
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider width={168} className="app-sider" theme={themeMode === 'dark' ? 'dark' : 'light'}>
        <Link to="/" style={{ color: 'inherit' }}>
          <div className="app-logo">
            <span className="app-logo-mark">
              <ProjectFilled />
            </span>
            <span>任务看板</span>
          </div>
        </Link>
        <Menu
          mode="inline"
          selectedKeys={[selectedKey]}
          items={menuItems}
          onClick={({ key }) => startTransition(() => navigate(key))}
          style={{ borderInlineEnd: 'none', padding: '4px 8px' }}
        />
      </Sider>
      <Layout>
        <Header className="app-header">
          <div className="app-header-left">
            <span className="app-header-title">{title}</span>
          </div>
          <div className="app-header-right">
            <Popover
              open={notifOpen}
              onOpenChange={setNotifOpen}
              trigger="click"
              placement="bottomRight"
              rootClassName="notif-popover"
              content={
                <div className="notif-panel">
                  <div className="notif-panel-head">
                    <span>消息通知</span>
                    {unreadCount > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0 }}
                        onClick={() => void markRead()}
                      >
                        全部已读
                      </Button>
                    )}
                  </div>
                  <div className="notif-list">
                    {(!notifData || notifData.items.length === 0) && (
                      <div className="notif-empty">暂无消息</div>
                    )}
                    {notifData?.items.map((n) => (
                      <div
                        key={n.id}
                        className={`notif-item${n.readAt ? '' : ' unread'}`}
                        onClick={() => openNotification(n)}
                      >
                        <span className={`notif-dot ${n.type}`} />
                        <div className="notif-item-body">
                          <div className="notif-item-title">{n.title}</div>
                          <div className="notif-item-text">{n.body}</div>
                          <div className="notif-item-time">{n.createdAt.slice(5, 16)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              }
            >
              <Badge count={unreadCount} size="small" offset={[-2, 2]}>
                <Button shape="circle" icon={<BellOutlined />} title="消息通知" />
              </Badge>
            </Popover>
            <Tooltip title={themeMode === 'dark' ? '切换浅色模式' : '切换深色模式'}>
              <Button
                shape="circle"
                icon={themeMode === 'dark' ? <SunOutlined /> : <MoonOutlined />}
                onClick={toggleTheme}
              />
            </Tooltip>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/tasks/new')}>
              发布任务
            </Button>
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'profile',
                    icon: <UserOutlined />,
                    label: '个人中心',
                    onClick: () => navigate('/profile')
                  },
                  {
                    key: 'logout',
                    icon: <LogoutOutlined />,
                    label: '退出登录',
                    onClick: logout
                  }
                ]
              }}
            >
              <Space style={{ cursor: 'pointer', padding: '0 4px' }} size={8}>
                <Avatar
                  size={26}
                  style={{ background: me?.avatarColor ?? '#4F46E5', fontSize: 12 }}
                >
                  {me?.displayName?.slice(0, 1) ?? '?'}
                </Avatar>
                <span style={{ fontSize: 12 }}>{me?.displayName ?? ''}</span>
              </Space>
            </Dropdown>
          </div>
        </Header>
        <Content className="app-content">
          <Suspense
            fallback={
              <div className="page-loading">
                <Spin />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </Content>
      </Layout>
      {notifTaskId != null && (
        <TaskDetailDrawer
          taskId={notifTaskId}
          open
          onClose={() => setNotifTaskId(null)}
        />
      )}
    </Layout>
  );
}
