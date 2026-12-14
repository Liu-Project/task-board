import type { FastifyInstance } from 'fastify';
import { db, nowStr } from '../db.js';
import { AppError, type ApiUser } from '../types.js';
import { cachedJson } from '../responseCache.js';

interface GroupRow {
  id: number;
  name: string;
  leader_id: number | null;
  sort_order: number;
  created_by: number;
  created_at: string;
  leader_user_id: number | null;
  leader_username: string | null;
  leader_display_name: string | null;
  leader_avatar_color: string | null;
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
  leaderId: number | null;
  leader: ApiUser | null;
  sortOrder: number;
  createdBy: number;
  members: ApiUser[];
}

function loadGroups(): GroupDto[] {
  const groups = db
    .prepare(
      `SELECT g.*,
              u.id AS leader_user_id,
              u.username AS leader_username,
              u.display_name AS leader_display_name,
              u.avatar_color AS leader_avatar_color
       FROM groups g
       LEFT JOIN users u ON u.id = g.leader_id
       ORDER BY g.sort_order, g.id`
    )
    .all() as unknown as GroupRow[];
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
  const sortMembers = (list: GroupMemberRow[], leaderId: number | null): GroupMemberRow[] => {
    const arr = [...list].sort((a, b) =>
      a.display_name.localeCompare(b.display_name, 'zh-Hans-CN')
    );
    if (leaderId != null) {
      const idx = arr.findIndex((m) => m.id === leaderId);
      if (idx > 0) arr.unshift(arr.splice(idx, 1)[0]);
    }
    return arr;
  };
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    leaderId: g.leader_id,
    leader:
      g.leader_user_id != null
        ? {
            id: g.leader_user_id,
            username: g.leader_username ?? '',
            displayName: g.leader_display_name ?? '',
            avatarColor: g.leader_avatar_color ?? '#4F46E5'
          }
        : null,
    sortOrder: g.sort_order,
    createdBy: g.created_by,
    members: sortMembers(byGroup.get(g.id) ?? [], g.leader_id).map((m) => ({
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

function parseLeaderId(input: unknown): number | null {
  if (input === null || input === undefined || input === '') return null;
  const id = Number(input);
  if (!Number.isInteger(id) || id <= 0) throw new AppError(400, '负责人不合法');
  const found = db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
  if (!found) throw new AppError(400, '负责人不存在');
  return id;
}

/** 负责人自动纳入成员名单，并排在最前 */
function withLeader(memberIds: number[], leaderId: number | null): number[] {
  if (leaderId == null) return memberIds;
  return [leaderId, ...memberIds.filter((id) => id !== leaderId)];
}

function canManage(group: GroupRow, userId: number, role: string): boolean {
  return role === 'admin' || group.leader_id === userId;
}

export async function groupRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/groups', { onRequest: [app.authenticate] }, async (request, reply) =>
    cachedJson(request, reply, 'groups', () => loadGroups())
  );

  app.post('/api/groups', { onRequest: [app.authenticate] }, async (request) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 32) throw new AppError(400, '群组名称需为 1-32 个字符');
    const exists = db.prepare('SELECT 1 FROM groups WHERE name = ?').get(name);
    if (exists) throw new AppError(409, '群组名称已存在');
    const leaderId = parseLeaderId(body.leaderId) ?? request.currentUser.id;
    const memberIds = withLeader(parseMemberIds(body.memberIds ?? []), leaderId);
    const now = nowStr();
    const maxSort = (
      db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM groups').get() as { n: number }
    ).n;
    const info = db
      .prepare(
        'INSERT INTO groups (name, leader_id, sort_order, created_by, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(name, leaderId, maxSort + 1, request.currentUser.id, now);
    const groupId = Number(info.lastInsertRowid);
    const insertMember = db.prepare(
      'INSERT INTO group_members (group_id, user_id) VALUES (?, ?)'
    );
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
      throw new AppError(403, '只有管理员或群组负责人可以修改群组');
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name || name.length > 32) throw new AppError(400, '群组名称需为 1-32 个字符');
      const dup = db.prepare('SELECT 1 FROM groups WHERE name = ? AND id != ?').get(name, id);
      if (dup) throw new AppError(409, '群组名称已存在');
      db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name, id);
    }
    const leaderId = body.leaderId !== undefined ? parseLeaderId(body.leaderId) : group.leader_id;
    if (body.leaderId !== undefined) {
      db.prepare('UPDATE groups SET leader_id = ? WHERE id = ?').run(leaderId, id);
    }
    if (body.memberIds !== undefined || body.leaderId !== undefined) {
      const current = (
        db.prepare('SELECT user_id FROM group_members WHERE group_id = ?').all(id) as {
          user_id: number;
        }[]
      ).map((r) => r.user_id);
      const raw = body.memberIds !== undefined ? parseMemberIds(body.memberIds) : current;
      const memberIds = withLeader(raw, leaderId);
      db.prepare('DELETE FROM group_members WHERE group_id = ?').run(id);
      const insertMember = db.prepare(
        'INSERT INTO group_members (group_id, user_id) VALUES (?, ?)'
      );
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
      throw new AppError(403, '只有管理员或群组负责人可以删除群组');
    }
    db.prepare('DELETE FROM groups WHERE id = ?').run(id);
    return { code: 0, message: 'ok', data: null };
  });
}
