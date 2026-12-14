import { lazy, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { pageLoaders } from './pageLoaders';
import { AppLayout } from './components/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';

const BoardPage = lazy(() => pageLoaders['/board']().then((m) => ({ default: m.BoardPage })));
const CalendarPage = lazy(() =>
  pageLoaders['/calendar']().then((m) => ({ default: m.CalendarPage }))
);
const GanttPage = lazy(() => pageLoaders['/gantt']().then((m) => ({ default: m.GanttPage })));
const MonthlyPage = lazy(() =>
  pageLoaders['/monthly']().then((m) => ({ default: m.MonthlyPage }))
);
const TaskFormPage = lazy(() =>
  pageLoaders['/tasks/new']().then((m) => ({ default: m.TaskFormPage }))
);
const RevokedPage = lazy(() =>
  pageLoaders['/revoked']().then((m) => ({ default: m.RevokedPage }))
);
const ProfilePage = lazy(() =>
  pageLoaders['/profile']().then((m) => ({ default: m.ProfilePage }))
);
const GroupsPage = lazy(() =>
  pageLoaders['/groups']().then((m) => ({ default: m.GroupsPage }))
);

function RequireAuth({ children }: { children: ReactNode }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    retry: false,
    staleTime: 60000
  });
  if (isLoading) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        <Spin size="large" />
      </div>
    );
  }
  if (isError || !data) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/"
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="board" element={<BoardPage />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="gantt" element={<GanttPage />} />
        <Route path="gantt/:username" element={<GanttPage />} />
        <Route path="monthly" element={<MonthlyPage />} />
        <Route path="tasks/new" element={<TaskFormPage />} />
        <Route path="tasks/:id/edit" element={<TaskFormPage />} />
        <Route path="revoked" element={<RevokedPage />} />
        <Route path="groups" element={<GroupsPage />} />
        <Route path="profile" element={<ProfilePage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
