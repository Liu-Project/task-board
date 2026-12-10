import type {
  ApiGroup,
  ApiUser,
  HistoryItem,
  Me,
  MyStatus,
  NotificationList,
  Paged,
  TaskDetail,
  TaskInput,
  TaskListItem,
  TaskStats
} from './types';

export class ApiError extends Error {
  status: number;
  errorCode?: string;
  constructor(message: string, status: number, errorCode?: string) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers as Record<string, string>) };
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { credentials: 'include', ...options, headers });
  let json: { code: number; message: string; data: unknown } | null = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok || !json || json.code !== 0) {
    const errorCode = (json?.data as { errorCode?: string } | null)?.errorCode;
    throw new ApiError(json?.message || `请求失败（${res.status}）`, res.status, errorCode);
  }
  return json.data as T;
}

export const api = {
  register: (username: string, password: string) =>
    request<Me>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }),
  login: (username: string, password: string) =>
    request<Me>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }),
  logout: () => request<null>('/api/auth/logout', { method: 'POST' }),
  me: () => request<Me>('/api/auth/me'),
  changePassword: (oldPassword: string, newPassword: string) =>
    request<null>('/api/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ oldPassword, newPassword })
    }),

  searchUsers: (keyword: string) =>
    request<ApiUser[]>(`/api/users?keyword=${encodeURIComponent(keyword)}`),

  getGroups: () => request<ApiGroup[]>('/api/groups'),
  createGroup: (name: string, memberIds: number[]) =>
    request<ApiGroup>('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ name, memberIds })
    }),
  updateGroup: (id: number, input: { name?: string; memberIds?: number[] }) =>
    request<ApiGroup>(`/api/groups/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input)
    }),
  deleteGroup: (id: number) => request<null>(`/api/groups/${id}`, { method: 'DELETE' }),

  listTasks: (params: {
    role?: 'all' | 'owner' | 'participant';
    status?: MyStatus | 'all';
    keyword?: string;
    page?: number;
    pageSize?: number;
    from?: string | null;
    to?: string | null;
    includeStages?: boolean;
    user?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.role && params.role !== 'all') q.set('role', params.role);
    if (params.status && params.status !== 'all') q.set('status', params.status);
    if (params.keyword) q.set('keyword', params.keyword);
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    if (params.includeStages) q.set('includeStages', '1');
    if (params.user) q.set('user', params.user);
    q.set('page', String(params.page ?? 1));
    q.set('pageSize', String(params.pageSize ?? 20));
    return request<Paged<TaskListItem>>(`/api/tasks?${q.toString()}`);
  },
  listRevoked: () => request<Paged<TaskListItem>>('/api/tasks/revoked'),
  getTaskStats: () => request<TaskStats>('/api/tasks/stats'),
  getTask: (id: number) => request<TaskDetail>(`/api/tasks/${id}`),
  createTask: (input: TaskInput) =>
    request<TaskDetail>('/api/tasks', { method: 'POST', body: JSON.stringify(input) }),
  updateTask: (id: number, input: TaskInput) =>
    request<TaskDetail>(`/api/tasks/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  deleteTask: (id: number) => request<null>(`/api/tasks/${id}`, { method: 'DELETE' }),
  revokeTask: (id: number) => request<TaskDetail>(`/api/tasks/${id}/revoke`, { method: 'POST' }),
  republishTask: (id: number) =>
    request<TaskDetail>(`/api/tasks/${id}/republish`, { method: 'POST' }),
  updateMyStatus: (taskId: number, stageId: number | null, status: MyStatus, note?: string) => {
    const path =
      stageId == null
        ? `/api/tasks/${taskId}/my-status`
        : `/api/tasks/${taskId}/stages/${stageId}/my-status`;
    return request<TaskDetail>(path, {
      method: 'PATCH',
      body: JSON.stringify({ status, note: note ?? null })
    });
  },
  getHistory: (taskId: number, page = 1, pageSize = 20) =>
    request<Paged<HistoryItem>>(`/api/tasks/${taskId}/history?page=${page}&pageSize=${pageSize}`),
  listNotifications: (page = 1, pageSize = 20) =>
    request<NotificationList>(`/api/notifications?page=${page}&pageSize=${pageSize}`),
  markNotificationsRead: (ids?: number[] | 'all') =>
    request<null>('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify(ids === 'all' ? { all: true } : { ids: ids ?? [] })
    })
};
