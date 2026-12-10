import type { FastifyInstance } from 'fastify';
import {
  createTask,
  deleteTask,
  getAdminTaskStats,
  getHistory,
  getTaskDetail,
  listTasks,
  republishTask,
  revokeTask,
  updateMyStatus,
  updateTask,
  type CreateTaskInput,
  type ListTasksOptions
} from '../taskService.js';
import { AppError } from '../types.js';

export async function taskRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/tasks', { onRequest: [app.authenticate] }, async (request) => {
    const q = request.query as Record<string, string | undefined>;
    const opts: ListTasksOptions = {
      role: q.role === 'owner' || q.role === 'participant' ? q.role : 'all',
      status: (q.status as ListTasksOptions['status']) ?? 'all',
      keyword: (q.keyword ?? '').trim() || undefined,
      page: Number(q.page ?? 1) || 1,
      pageSize: Number(q.pageSize ?? 20) || 20,
      from: q.from ?? null,
      to: q.to ?? null,
      includeStages: q.includeStages === '1',
      user: (q.user ?? '').trim() || undefined,
      isAdmin: request.currentUser.role === 'admin'
    };
    const data = listTasks(request.currentUser.id, opts);
    return { code: 0, message: 'ok', data };
  });

  app.get('/api/tasks/stats', { onRequest: [app.authenticate] }, async (request) => {
    if (request.currentUser.role !== 'admin') {
      throw new AppError(403, '仅管理员可查看全局任务统计');
    }
    return { code: 0, message: 'ok', data: getAdminTaskStats() };
  });

  app.get('/api/tasks/revoked', { onRequest: [app.authenticate] }, async (request) => {
    const q = request.query as Record<string, string | undefined>;
    const data = listTasks(request.currentUser.id, {
      role: 'owner',
      page: Number(q.page ?? 1) || 1,
      pageSize: Number(q.pageSize ?? 50) || 50,
      revokedOnly: true
    });
    return { code: 0, message: 'ok', data };
  });

  app.post('/api/tasks', { onRequest: [app.authenticate] }, async (request, reply) => {
    const body = (request.body ?? {}) as CreateTaskInput;
    const data = createTask(request.currentUser.id, body);
    reply.status(201);
    return { code: 0, message: 'ok', data };
  });

  app.get('/api/tasks/:id', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const data = getTaskDetail(id, request.currentUser.id, request.currentUser.role === 'admin');
    if (!data) throw new AppError(404, '任务不存在');
    return { code: 0, message: 'ok', data };
  });

  app.get('/api/tasks/:id/history', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const q = request.query as Record<string, string | undefined>;
    const data = getHistory(
      id,
      request.currentUser.id,
      Number(q.page ?? 1) || 1,
      Number(q.pageSize ?? 20) || 20
    );
    return { code: 0, message: 'ok', data };
  });

  app.put('/api/tasks/:id', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as CreateTaskInput;
    const data = updateTask(id, request.currentUser.id, body);
    return { code: 0, message: 'ok', data };
  });

  app.delete('/api/tasks/:id', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    deleteTask(id, request.currentUser.id);
    return { code: 0, message: 'ok', data: null };
  });

  app.post('/api/tasks/:id/revoke', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const data = revokeTask(id, request.currentUser.id);
    return { code: 0, message: 'ok', data };
  });

  app.post('/api/tasks/:id/republish', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const data = republishTask(id, request.currentUser.id);
    return { code: 0, message: 'ok', data };
  });

  app.patch('/api/tasks/:id/my-status', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const data = updateMyStatus(
      id,
      request.currentUser.id,
      null,
      String(body.status ?? ''),
      body.note == null ? null : String(body.note)
    );
    return { code: 0, message: 'ok', data };
  });

  app.patch(
    '/api/tasks/:id/stages/:stageId/my-status',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const stageId = Number((request.params as { stageId: string }).stageId);
      if (!Number.isInteger(id) || !Number.isInteger(stageId)) {
        throw new AppError(400, '参数不合法');
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const data = updateMyStatus(
        id,
        request.currentUser.id,
        stageId,
        String(body.status ?? ''),
        body.note == null ? null : String(body.note)
      );
      return { code: 0, message: 'ok', data };
    }
  );
}
