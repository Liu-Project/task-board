import { Card } from 'antd';
import { GroupManagePanel } from '../components/GroupManagePanel';

export function GroupsPage() {
  return (
    <div style={{ maxWidth: 820, margin: '0 auto' }}>
      <Card>
        <GroupManagePanel />
      </Card>
    </div>
  );
}
