import type { FastifyInstance, FastifyReply } from 'fastify';
import { db, nowStr } from '../db.js';
import { hashPassword, verifyPassword, pickAvatarColor } from '../security.js';
import { AppError, type UserRow } from '../types.js';
import { config } from '../config.js';

const USERNAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9_]{2,32}$/;

function publicUser(user: UserRow) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    avatarColor: user.avatar_color,
    role: user.role
  };
}

async function issueToken(app: FastifyInstance, user: UserRow): Promise<string> {
  return app.jwt.sign(
    { sub: user.id, username: user.username, ver: user.token_version },
    { expiresIn: config.jwtExpires }
  );
}

function setAuthCookie(reply: FastifyReply, token: string) {
  reply.setCookie(config.cookieName, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 3600
  });
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/auth/register', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const username = String(body.username ?? '').trim();
    const displayName = String(body.displayName ?? '').trim() || username;
    const password = String(body.password ?? '');

    if (!USERNAME_RE.test(username)) {
      throw new AppError(400, '登录名需为 2-32 位中文、字母、数字或下划线');
    }
    if (displayName.length < 1 || displayName.length > 32) {
      throw new AppError(400, '显示名长度需为 1-32 个字符');
    }
    if (password.length < 8 || password.length > 128) {
      throw new AppError(400, '密码长度需为 8-128 个字符');
    }
    const exists = db.prepare('SELECT 1 FROM users WHERE username = ?').get(username);
    if (exists) throw new AppError(409, '用户名已被注册');

    const { hash, salt } = await hashPassword(password);
    const now = nowStr();
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, password_salt, avatar_color, role, token_version, created_at)
         VALUES (?, ?, ?, ?, ?, 'user', 0, ?)`
      )
      .run(username, displayName, hash, salt, pickAvatarColor(username), now);
    const user = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as unknown as UserRow;

    const token = await issueToken(app, user);
    setAuthCookie(reply, token);
    return { code: 0, message: 'ok', data: publicUser(user) };
  });

  app.post('/api/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const username = String(body.username ?? '').trim();
    const password = String(body.password ?? '');
    if (!username || !password) throw new AppError(400, '请输入用户名和密码');

    const user = db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username) as UserRow | undefined;
    if (!user) throw new AppError(401, '用户名或密码错误');
    const ok = await verifyPassword(password, user.password_hash, user.password_salt);
    if (!ok) throw new AppError(401, '用户名或密码错误');

    const token = await issueToken(app, user);
    setAuthCookie(reply, token);
    return { code: 0, message: 'ok', data: publicUser(user) };
  });

  app.post('/api/auth/logout', { onRequest: [app.authenticate] }, async (_request, reply) => {
    reply.clearCookie(config.cookieName, { path: '/' });
    return { code: 0, message: 'ok', data: null };
  });

  app.get('/api/auth/me', { onRequest: [app.authenticate] }, async (request) => {
    return { code: 0, message: 'ok', data: publicUser(request.currentUser) };
  });

  app.put('/api/auth/password', { onRequest: [app.authenticate] }, async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const oldPassword = String(body.oldPassword ?? '');
    const newPassword = String(body.newPassword ?? '');
    if (newPassword.length < 8 || newPassword.length > 128) {
      throw new AppError(400, '新密码长度需为 8-128 个字符');
    }
    const user = request.currentUser;
    const ok = await verifyPassword(oldPassword, user.password_hash, user.password_salt);
    if (!ok) throw new AppError(400, '原密码不正确');

    const { hash, salt } = await hashPassword(newPassword);
    db.prepare('UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?')
      .run(hash, salt, user.id);
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as UserRow;
    const token = await issueToken(app, fresh);
    setAuthCookie(reply, token);
    return { code: 0, message: 'ok', data: null };
  });
}
