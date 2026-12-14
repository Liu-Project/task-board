import type {
  ApiGroup,
  ApiUser,
  HistoryItem,
  Me,
  MyStatus,
  MonthlyStats,
  NotificationList,
  Paged,
  StageCreateInput,
  StageUpdateInput,
  TaskDetail,
  TaskInput,
  TaskImportResult,
  TaskListItem,
  TaskStats
} from './types';

export class ApiError extends Error {
  status: number;
  errorCode?: string;
  details?: Record<string, unknown>;
  constructor(
    message: string,
    status: number,
    errorCode?: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
    this.details = details;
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
    const data = json?.data as Record<string, unknown> | null;
    const errorCode = typeof data?.errorCode === 'string' ? data.errorCode : undefined;
    throw new ApiError(
      json?.message || `请求失败（${res.status}）`,
      res.status,
      errorCode,
      data ?? undefined
    );
  }
  return json.data as T;
}

async function parseFailedResponse(res: Response, fallback: string): Promise<never> {
  let json: { code: number; message: string; data: unknown } | null = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const data = json?.data as Record<string, unknown> | null;
  const errorCode = typeof data?.errorCode === 'string' ? data.errorCode : undefined;
  throw new ApiError(
    json?.message || `${fallback}（${res.status}）`,
    res.status,
    errorCode,
    data ?? undefined
  );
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
  createGroup: (input: { name: string; leaderId?: number | null; memberIds: number[] }) =>
    request<ApiGroup>('/api/groups', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  updateGroup: (
    id: number,
    input: { name?: string; leaderId?: number | null; memberIds?: number[] }
  ) =>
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
    group?: number;
    scope?: 'all';
  }) => {
    const q = new URLSearchParams();
    if (params.role && params.role !== 'all') q.set('role', params.role);
    if (params.status && params.status !== 'all') q.set('status', params.status);
    if (params.keyword) q.set('keyword', params.keyword);
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    if (params.includeStages) q.set('includeStages', '1');
    if (params.user) q.set('user', params.user);
    if (params.group != null) q.set('group', String(params.group));
    if (params.scope) q.set('scope', params.scope);
    q.set('page', String(params.page ?? 1));
    q.set('pageSize', String(params.pageSize ?? 20));
    return request<Paged<TaskListItem>>(`/api/tasks?${q.toString()}`);
  },
  listRevoked: () => request<Paged<TaskListItem>>('/api/tasks/revoked'),
  getBadgeCount: () => request<{ pending: number }>('/api/tasks/badge'),
  getTaskStats: () => request<TaskStats>('/api/tasks/stats'),
  getMonthlyStats: (scope: 'me' | 'all') =>
    request<MonthlyStats>(`/api/tasks/monthly-stats?scope=${scope}`),
  importTasks: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/tasks/import', {
      method: 'POST',
      body: form,
      credentials: 'include'
    });
    if (!res.ok) await parseFailedResponse(res, '导入失败');
    const json = (await res.json()) as { code: number; message: string; data: unknown };
    if (json.code !== 0) throw new ApiError(json.message || '导入失败', res.status);
    return json.data as TaskImportResult;
  },
  exportTasks: async (template = false) => {
    const res = await fetch(`/api/tasks/export${template ? '?template=1' : ''}`, {
      credentials: 'include'
    });
    if (!res.ok) await parseFailedResponse(res, '导出失败');
    return res.blob();
  },
  getTask: (id: number) => request<TaskDetail>(`/api/tasks/${id}`),
  createTask: (input: TaskInput) =>
    request<TaskDetail>('/api/tasks', { method: 'POST', body: JSON.stringify(input) }),
  updateTask: (id: number, input: TaskInput) =>
    request<TaskDetail>(`/api/tasks/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  createStage: (taskId: number, input: StageCreateInput) =>
    request<TaskDetail>(`/api/tasks/${taskId}/stages`, {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  updateStage: (taskId: number, stageId: number, input: StageUpdateInput) =>
    request<TaskDetail>(`/api/tasks/${taskId}/stages/${stageId}`, {
      method: 'PATCH',
      body: JSON.stringify(input)
    }),
  deleteStage: (taskId: number, stageId: number) =>
    request<TaskDetail>(`/api/tasks/${taskId}/stages/${stageId}`, { method: 'DELETE' }),
  markStageDone: (taskId: number, stageId: number, done: boolean) =>
    request<TaskDetail>(`/api/tasks/${taskId}/stages/${stageId}/mark-done`, {
      method: 'POST',
      body: JSON.stringify({ done })
    }),
  markTaskDone: (taskId: number, done: boolean) =>
    request<TaskDetail>(`/api/tasks/${taskId}/mark-done`, {
      method: 'POST',
      body: JSON.stringify({ done })
    }),
  forceCompleteStage: (taskId: number, stageId: number, confirm = false) =>
    request<TaskDetail>(`/api/tasks/${taskId}/stages/${stageId}/force-complete`, {
      method: 'POST',
      body: JSON.stringify({ confirm })
    }),
  forceCompleteTask: (taskId: number, confirm = false) =>
    request<TaskDetail>(`/api/tasks/${taskId}/force-complete`, {
      method: 'POST',
      body: JSON.stringify({ confirm })
    }),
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
  updateMemberStatus: (
    taskId: number,
    userId: number,
    stageId: number | null,
    status: MyStatus,
    note?: string
  ) =>
    request<TaskDetail>(`/api/tasks/${taskId}/members/${userId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ stageId, status, note: note ?? null })
    }),
  updateBulkStatus: (
    taskId: number,
    scope: 'task' | 'stage',
    stageId: number | null,
    status: MyStatus,
    note?: string
  ) =>
    request<TaskDetail>(`/api/tasks/${taskId}/bulk-status`, {
      method: 'PATCH',
      body: JSON.stringify({ scope, stageId, status, note: note ?? null })
    }),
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
