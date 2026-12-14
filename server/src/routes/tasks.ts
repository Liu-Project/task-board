import type { FastifyInstance } from 'fastify';
import {
  createStage,
  createTask,
  deleteStage,
  deleteTask,
  forceCompleteStage,
  forceCompleteTask,
  getAdminTaskStats,
  getBadgeCount,
  getHistory,
  getMonthlyStats,
  getTaskDetail,
  listTasks,
  markStageDone,
  markTaskDone,
  republishTask,
  revokeTask,
  updateBulkStatus,
  updateMyStatus,
  updateParticipantStatus,
  updateStage,
  updateStageProgress,
  updateTask,
  updateTaskProgress,
  type BulkStatusScope,
  type CreateStageInput,
  type CreateTaskInput,
  type ListTasksOptions,
  type UpdateStageInput
} from '../taskService.js';
import { AppError } from '../types.js';
import { cachedJson } from '../responseCache.js';

export async function taskRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/tasks', { onRequest: [app.authenticate] }, async (request, reply) => {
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
      group: q.group != null && q.group !== '' ? Number(q.group) : undefined,
      isAdmin: request.currentUser.role === 'admin',
      scope: q.scope === 'all' ? 'all' : undefined
    };
    const user = request.currentUser;
    return cachedJson(request, reply, `${user.id}:${user.role}`, () =>
      listTasks(user.id, opts)
    );
  });

  app.get('/api/tasks/stats', { onRequest: [app.authenticate] }, async (request, reply) => {
    const user = request.currentUser;
    if (user.role !== 'admin') {
      throw new AppError(403, '仅管理员可查看全局任务统计');
    }
    return cachedJson(request, reply, `${user.id}:${user.role}`, () => getAdminTaskStats());
  });

  app.get('/api/tasks/monthly-stats', { onRequest: [app.authenticate] }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const scope = q.scope === 'all' ? 'all' : 'me';
    const user = request.currentUser;
    return cachedJson(request, reply, `${user.id}:${user.role}`, () =>
      getMonthlyStats(user.id, scope)
    );
  });

  app.get('/api/tasks/revoked', { onRequest: [app.authenticate] }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const user = request.currentUser;
    return cachedJson(request, reply, `${user.id}:${user.role}`, () =>
      listTasks(user.id, {
        role: 'owner',
        page: Number(q.page ?? 1) || 1,
        pageSize: Number(q.pageSize ?? 50) || 50,
        revokedOnly: true
      })
    );
  });

  app.get('/api/tasks/badge', { onRequest: [app.authenticate] }, async (request, reply) => {
    const user = request.currentUser;
    return cachedJson(request, reply, `${user.id}:${user.role}`, () =>
      getBadgeCount(user.id, user.role === 'admin')
    );
  });

  app.get('/api/tasks/export', { onRequest: [app.authenticate] }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const template = q.template === '1';
    const { buildExportWorkbook, buildTemplateWorkbook } = await import('../excelService.js');
    const buffer = template
      ? buildTemplateWorkbook()
      : buildExportWorkbook(request.currentUser.id, request.currentUser.role === 'admin');
    const filename = template
      ? 'task-import-template.xlsx'
      : `task-board-${new Date().toISOString().slice(0, 10)}.xlsx`;
    return reply
      .header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      )
      .header(
        'Content-Disposition',
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(
          template ? '任务导入模板.xlsx' : '任务看板导出.xlsx'
        )}`
      )
      .send(buffer);
  });

  app.post(
    '/api/tasks/import',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
    },
    async (request) => {
      const file = await request.file();
      if (!file) throw new AppError(400, '请上传 Excel 文件（.xlsx/.xls）');
      if (!/\.(xlsx|xls)$/i.test(file.filename ?? '')) {
        file.file.resume();
        throw new AppError(400, '仅支持 .xlsx/.xls 文件');
      }
      let buffer: Buffer;
      try {
        buffer = await file.toBuffer();
      } catch {
        throw new AppError(400, '文件读取失败或超过 10MB');
      }
      const { importTasksFromExcel } = await import('../excelService.js');
      const data = importTasksFromExcel(request.currentUser.id, buffer);
      return { code: 0, message: 'ok', data };
    }
  );

  app.post('/api/tasks', { onRequest: [app.authenticate] }, async (request, reply) => {
    const body = (request.body ?? {}) as CreateTaskInput;
    const data = createTask(request.currentUser.id, body);
    reply.status(201);
    return { code: 0, message: 'ok', data };
  });

  app.get('/api/tasks/:id', { onRequest: [app.authenticate] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const user = request.currentUser;
    return cachedJson(request, reply, `${user.id}:${user.role}`, () => {
      const data = getTaskDetail(id, user.id, user.role === 'admin');
      if (!data) throw new AppError(404, '任务不存在');
      return data;
    });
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

  app.post('/api/tasks/:id/stages', { onRequest: [app.authenticate] }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as CreateStageInput;
    const data = createStage(id, request.currentUser.id, body);
    reply.status(201);
    return { code: 0, message: 'ok', data };
  });

  app.patch(
    '/api/tasks/:id/stages/:stageId',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const stageId = Number((request.params as { stageId: string }).stageId);
      if (!Number.isInteger(id) || !Number.isInteger(stageId)) {
        throw new AppError(400, '参数不合法');
      }
      const body = (request.body ?? {}) as UpdateStageInput;
      const data = updateStage(id, request.currentUser.id, stageId, body);
      return { code: 0, message: 'ok', data };
    }
  );

  app.delete(
    '/api/tasks/:id/stages/:stageId',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const stageId = Number((request.params as { stageId: string }).stageId);
      if (!Number.isInteger(id) || !Number.isInteger(stageId)) {
        throw new AppError(400, '参数不合法');
      }
      const data = deleteStage(id, request.currentUser.id, stageId);
      return { code: 0, message: 'ok', data };
    }
  );

  app.post(
    '/api/tasks/:id/stages/:stageId/mark-done',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const stageId = Number((request.params as { stageId: string }).stageId);
      if (!Number.isInteger(id) || !Number.isInteger(stageId)) {
        throw new AppError(400, '参数不合法');
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const data = markStageDone(id, request.currentUser.id, stageId, body.done !== false);
      return { code: 0, message: 'ok', data };
    }
  );

  app.post(
    '/api/tasks/:id/stages/:stageId/force-complete',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const stageId = Number((request.params as { stageId: string }).stageId);
      if (!Number.isInteger(id) || !Number.isInteger(stageId)) {
        throw new AppError(400, '参数不合法');
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const data = forceCompleteStage(id, request.currentUser.id, stageId, body.confirm === true);
      return { code: 0, message: 'ok', data };
    }
  );

  app.post('/api/tasks/:id/mark-done', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const data = markTaskDone(id, request.currentUser.id, body.done !== false);
    return { code: 0, message: 'ok', data };
  });

  app.post('/api/tasks/:id/force-complete', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const data = forceCompleteTask(id, request.currentUser.id, body.confirm === true);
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

  app.patch(
    '/api/tasks/:id/members/:userId/status',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const userId = Number((request.params as { userId: string }).userId);
      if (!Number.isInteger(id) || !Number.isInteger(userId)) {
        throw new AppError(400, '参数不合法');
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const stageId = body.stageId == null ? null : Number(body.stageId);
      if (stageId != null && !Number.isInteger(stageId)) throw new AppError(400, '阶段 ID 不合法');
      const data = updateParticipantStatus(
        id,
        request.currentUser.id,
        userId,
        stageId,
        String(body.status ?? ''),
        body.note == null ? null : String(body.note)
      );
      return { code: 0, message: 'ok', data };
    }
  );

  app.patch('/api/tasks/:id/bulk-status', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const scope = String(body.scope ?? '') as BulkStatusScope;
    if (scope !== 'task' && scope !== 'stage') throw new AppError(400, '批量范围不合法');
    const stageId = body.stageId == null ? null : Number(body.stageId);
    if (scope === 'stage' && (stageId == null || !Number.isInteger(stageId))) {
      throw new AppError(400, '阶段 ID 不合法');
    }
    const data = updateBulkStatus(
      id,
      request.currentUser.id,
      scope,
      stageId,
      String(body.status ?? ''),
      body.note == null ? null : String(body.note)
    );
    return { code: 0, message: 'ok', data };
  });

  app.patch('/api/tasks/:id/progress', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new AppError(400, '任务 ID 不合法');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const data = updateTaskProgress(id, request.currentUser.id, body.progress);
    return { code: 0, message: 'ok', data };
  });

  app.patch(
    '/api/tasks/:id/stages/:stageId/progress',
    { onRequest: [app.authenticate] },
    async (request) => {
      const id = Number((request.params as { id: string }).id);
      const stageId = Number((request.params as { stageId: string }).stageId);
      if (!Number.isInteger(id) || !Number.isInteger(stageId)) {
        throw new AppError(400, '参数不合法');
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const data = updateStageProgress(id, request.currentUser.id, stageId, body.progress);
      return { code: 0, message: 'ok', data };
    }
  );
}
