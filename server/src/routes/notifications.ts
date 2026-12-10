import type { FastifyInstance } from 'fastify';
import { listNotifications, markNotificationsRead } from '../notificationService.js';

export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/notifications', { onRequest: [app.authenticate] }, async (request) => {
    const q = request.query as Record<string, string | undefined>;
    const data = listNotifications(
      request.currentUser.id,
      Number(q.page ?? 1) || 1,
      Number(q.pageSize ?? 20) || 20
    );
    return { code: 0, message: 'ok', data };
  });

  app.post('/api/notifications/read', { onRequest: [app.authenticate] }, async (request) => {
    const body = (request.body ?? {}) as { ids?: unknown; all?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.map((v) => Number(v)) : null;
    markNotificationsRead(request.currentUser.id, body.all ? null : ids);
    return { code: 0, message: 'ok', data: null };
  });
}
