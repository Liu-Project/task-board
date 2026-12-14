import { useState } from 'react';
import { Card, Col, Progress, Row, Segmented, Skeleton, Space, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { MonthlyStat } from '../types';

function rate(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

function MonthCard({ stat, highlight }: { stat: MonthlyStat; highlight?: boolean }) {
  const percent = rate(stat.dueDone, stat.dueTotal);
  return (
    <Card
      className={`monthly-card${highlight ? ' current' : ''}`}
      title={
        <Space size={8}>
          <span>{stat.label}</span>
          {highlight && <span className="monthly-current-tag">当月</span>}
        </Space>
      }
    >
      <div className="monthly-overview">
        <Progress
          type="dashboard"
          percent={percent}
          size={132}
          strokeColor={highlight ? '#4F46E5' : '#1677ff'}
          format={(p) => (
            <span className="monthly-dashboard-text">
              <strong>{p}%</strong>
              <span>按期完成率</span>
            </span>
          )}
        />
        <div className="monthly-overview-meta">
          <div className="monthly-completed">
            <strong>{stat.completed}</strong>
            <span>个任务完成</span>
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            该月应完成 {stat.dueTotal} 个 · 已按期完成 {stat.dueDone} 个
          </Typography.Text>
        </div>
      </div>
      <div className="monthly-grid">
        <div className="monthly-grid-item">
          <span>新增任务</span>
          <strong>{stat.created}</strong>
        </div>
        <div className="monthly-grid-item">
          <span>完成任务</span>
          <strong style={{ color: '#1677ff' }}>{stat.completed}</strong>
        </div>
        <div className="monthly-grid-item">
          <span>按时完成</span>
          <strong style={{ color: '#52c41a' }}>{stat.onTime}</strong>
        </div>
        <div className="monthly-grid-item">
          <span>超期完成</span>
          <strong style={{ color: '#ff4d4f' }}>{stat.overdueDone}</strong>
        </div>
      </div>
    </Card>
  );
}

export function MonthlyPage() {
  const [scope, setScope] = useState<'me' | 'all'>('me');
  const { data, isLoading } = useQuery({
    queryKey: ['monthly-stats', scope],
    queryFn: () => api.getMonthlyStats(scope)
  });

  const delta = data ? data.current.completed - data.previous.completed : 0;

  return (
    <div className="monthly-panel">
      <div className="calendar-toolbar">
        <div className="calendar-nav">
          <div className="calendar-eyebrow">月度统计</div>
          <div className="calendar-title">
            {data ? `${data.previous.label} / ${data.current.label} 任务完成情况` : '任务完成情况'}
          </div>
          <div className="calendar-subtitle">
            {scope === 'me'
              ? '统计我发布或参与的任务：按任务完成时间归属月份，按期完成率 = 当月截止任务中已完成的比例'
              : '统计全部任务：按任务完成时间归属月份，按期完成率 = 当月截止任务中已完成的比例'}
            {data && (
              <span className={delta >= 0 ? 'monthly-delta up' : 'monthly-delta down'}>
                {delta >= 0 ? `　较上月多完成 ${delta} 个` : `　较上月少完成 ${-delta} 个`}
              </span>
            )}
          </div>
        </div>
        <div className="calendar-toolbar-right">
          <Segmented
            value={scope}
            onChange={(v) => setScope(v as 'me' | 'all')}
            options={[
              { label: '个人任务', value: 'me' },
              { label: '全部任务', value: 'all' }
            ]}
          />
        </div>
      </div>

      {isLoading || !data ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <Row gutter={[18, 18]}>
          <Col xs={24} lg={12}>
            <MonthCard stat={data.previous} />
          </Col>
          <Col xs={24} lg={12}>
            <MonthCard stat={data.current} highlight />
          </Col>
        </Row>
      )}
    </div>
  );
}
