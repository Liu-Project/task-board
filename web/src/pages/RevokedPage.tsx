import { App, Button, Empty, Skeleton, Space, Tag, Typography } from 'antd';
import { DeleteOutlined, RedoOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../api';
import { PriorityTag } from '../components/PriorityTag';

export function RevokedPage() {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['revoked'],
    queryFn: api.listRevoked
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['tasks'] });
    queryClient.invalidateQueries({ queryKey: ['revoked'] });
  };

  const republish = async (id: number) => {
    try {
      await api.republishTask(id);
      message.success('任务已重新发布，参与者将再次看到');
      refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const remove = (id: number) => {
    modal.confirm({
      title: '删除该已撤销任务？',
      content: '删除后不可恢复。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await api.deleteTask(id);
          message.success('任务已删除');
          refresh();
        } catch (e) {
          message.error((e as Error).message);
        }
      }
    });
  };

  const items = data?.items ?? [];

  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        撤销的任务仅你本人可见；重新发布后，参与者将再次看到该任务。
      </Typography.Paragraph>

      {isLoading ? (
        <Skeleton active paragraph={{ rows: 4 }} />
      ) : items.length === 0 ? (
        <div className="empty-wrap">
          <Empty description="没有已撤销的任务" />
        </div>
      ) : (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {items.map((t) => (
            <div className="task-row" key={t.id} style={{ cursor: 'default' }}>
              <div className="task-row-main">
                <div className="task-row-title">
                  {t.title}
                  <PriorityTag priority={t.priority} />
                  <Tag>已撤销</Tag>
                </div>
                <div className="task-row-meta">
                  <span>撤销于 {t.revokedAt ? dayjs(t.revokedAt).format('YYYY-MM-DD HH:mm') : '-'}</span>
                  <span>发布者：{t.owner.displayName}</span>
                  <span>参与者 {t.participantCount} 人</span>
                  <span>原状态：{t.status === 'revoked' ? '已撤销' : t.status}</span>
                </div>
              </div>
              <div className="task-row-side">
                <Button type="primary" icon={<RedoOutlined />} onClick={() => republish(t.id)}>
                  重新发布
                </Button>
                <Button danger icon={<DeleteOutlined />} onClick={() => remove(t.id)}>
                  删除
                </Button>
              </div>
            </div>
          ))}
        </Space>
      )}
    </div>
  );
}
