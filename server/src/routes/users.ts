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
      const escaped = keyword.replace(/[%_\\]/g, (m) => `\\${m}`);
      const kw = `%${escaped}%`;
      const prefix = `${escaped}%`;
      rows = db
        .prepare(
          `SELECT * FROM users
           WHERE (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
           ORDER BY
             CASE WHEN id = ? THEN 0 ELSE 1 END,
             CASE WHEN display_name LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
             display_name
           LIMIT 500`
        )
        .all(kw, kw, me, prefix, prefix) as unknown as UserRow[];
    } else {
      rows = db
        .prepare(
          `SELECT * FROM users ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, display_name LIMIT 500`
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
