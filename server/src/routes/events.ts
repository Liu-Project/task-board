import type { FastifyInstance } from 'fastify';
import { addClient, removeClient, clientCount } from '../sse.js';

export async function eventRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/events', { onRequest: [app.authenticate] }, async (request, reply) => {
    const user = request.currentUser;

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    reply.hijack();

    reply.raw.write(`retry: 3000\n\n`);
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ userId: user.id, clients: clientCount() })}\n\n`);

    addClient(user.id, reply.raw);
    request.raw.on('close', () => {
      removeClient(reply.raw);
    });
  });
}
