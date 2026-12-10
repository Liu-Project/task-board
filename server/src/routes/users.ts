import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import type { UserRow } from '../types.js';

export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/users', { onRequest: [app.authenticate] }, async (request) => {
    const query = request.query as Record<string, string | undefined>;
    const keyword = (query.keyword ?? '').trim();
    const me = request.currentUser.id;

    let rows: UserRow[];
    if (keyword) {
      const kw = `%${keyword.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      rows = db
        .prepare(
          `SELECT * FROM users
           WHERE (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
           ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, display_name
           LIMIT 20`
        )
        .all(kw, kw, me) as unknown as UserRow[];
    } else {
      rows = db
        .prepare(
          `SELECT * FROM users ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, display_name LIMIT 20`
        )
        .all(me) as unknown as UserRow[];
    }

    return {
      code: 0,
      message: 'ok',
      data: rows.map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        avatarColor: u.avatar_color
      }))
    };
  });
}
