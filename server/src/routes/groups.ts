import type { FastifyInstance } from 'fastify';
import { db, nowStr } from '../db.js';
import { AppError } from '../types.js';

interface GroupRow {
  id: number;
  name: string;
  created_by: number;
  created_at: string;
}

interface GroupMemberRow {
  group_id: number;
  id: number;
  username: string;
  display_name: string;
  avatar_color: string;
}

interface GroupDto {
  id: number;
  name: string;
  createdBy: number;
  members: { id: number; username: string; displayName: string; avatarColor: string }[];
}

function loadGroups(): GroupDto[] {
  const groups = db.prepare('SELECT * FROM groups ORDER BY name').all() as unknown as GroupRow[];
  const members = db
    .prepare(
      `SELECT gm.group_id, u.id, u.username, u.display_name, u.avatar_color
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       ORDER BY u.display_name`
    )
    .all() as unknown as GroupMemberRow[];
  const byGroup = new Map<number, GroupMemberRow[]>();
  for (const m of members) {
    const list = byGroup.get(m.group_id) ?? [];
    list.push(m);
    byGroup.set(m.group_id, list);
  }
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    createdBy: g.created_by,
    members: (byGroup.get(g.id) ?? []).map((m) => ({
      id: m.id,
      username: m.username,
      displayName: m.display_name,
      avatarColor: m.avatar_color
    }))
  }));
}

function parseMemberIds(input: unknown): number[] {
  if (!Array.isArray(input)) throw new AppError(400, '成员列表格式不正确');
  const ids = [...new Set(input.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))];
  if (ids.length > 200) throw new AppError(400, '群组成员不能超过 200 人');
  if (ids.length > 0) {
    const ph = ids.map(() => '?').join(',');
    const found = db.prepare(`SELECT id FROM users WHERE id IN (${ph})`).all(...ids) as { id: number }[];
    if (found.length !== ids.length) throw new AppError(400, '存在无效的成员');
  }
  return ids;
}

function canManage(group: GroupRow, userId: number, role: string): boolean {
  return group.created_by === userId || role === 'admin';
}

export async function groupRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/groups', { onRequest: [app.authenticate] }, async () => ({
    code: 0,
    message: 'ok',
    data: loadGroups()
  }));

  app.post('/api/groups', { onRequest: [app.authenticate] }, async (request) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 32) throw new AppError(400, '群组名称需为 1-32 个字符');
    const exists = db.prepare('SELECT 1 FROM groups WHERE name = ?').get(name);
    if (exists) throw new AppError(409, '群组名称已存在');
    const memberIds = parseMemberIds(body.memberIds ?? []);
    const now = nowStr();
    const info = db
      .prepare('INSERT INTO groups (name, created_by, created_at) VALUES (?, ?, ?)')
      .run(name, request.currentUser.id, now);
    const groupId = Number(info.lastInsertRowid);
    const insertMember = db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)');
    for (const uid of memberIds) insertMember.run(groupId, uid);
    return { code: 0, message: 'ok', data: loadGroups().find((g) => g.id === groupId) ?? null };
  });

  app.put('/api/groups/:id', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as unknown as
      | GroupRow
      | undefined;
    if (!group) throw new AppError(404, '群组不存在');
    if (!canManage(group, request.currentUser.id, request.currentUser.role)) {
      throw new AppError(403, '只有创建者可以修改群组');
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name || name.length > 32) throw new AppError(400, '群组名称需为 1-32 个字符');
      const dup = db.prepare('SELECT 1 FROM groups WHERE name = ? AND id != ?').get(name, id);
      if (dup) throw new AppError(409, '群组名称已存在');
      db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name, id);
    }
    if (body.memberIds !== undefined) {
      const memberIds = parseMemberIds(body.memberIds);
      db.prepare('DELETE FROM group_members WHERE group_id = ?').run(id);
      const insertMember = db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)');
      for (const uid of memberIds) insertMember.run(id, uid);
    }
    return { code: 0, message: 'ok', data: loadGroups().find((g) => g.id === id) ?? null };
  });

  app.delete('/api/groups/:id', { onRequest: [app.authenticate] }, async (request) => {
    const id = Number((request.params as { id: string }).id);
    const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as unknown as
      | GroupRow
      | undefined;
    if (!group) throw new AppError(404, '群组不存在');
    if (!canManage(group, request.currentUser.id, request.currentUser.role)) {
      throw new AppError(403, '只有创建者可以删除群组');
    }
    db.prepare('DELETE FROM groups WHERE id = ?').run(id);
    return { code: 0, message: 'ok', data: null };
  });
}
