import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify';
import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { db } from './db.js';
import { AppError, type UserRow } from './types.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { groupRoutes } from './routes/groups.js';
import { taskRoutes } from './routes/tasks.js';
import { eventRoutes } from './routes/events.js';
import { notificationRoutes } from './routes/notifications.js';
import { startHeartbeat } from './sse.js';
import { startReminderLoop } from './notificationService.js';
import { clearResponseCache, purgeUserCache } from './responseCache.js';
import { migrateRulesV2 } from './rulesMigration.js';

interface JwtPayload {
  sub: number;
  username: string;
  ver: number;
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    currentUser: UserRow;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

export async function buildApp(): Promise<FastifyInstance> {
  migrateRulesV2();
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: true,
    bodyLimit: 1024 * 1024
  });

  await app.register(cookie);
  await app.register(jwt, {
    secret: config.jwtSecret,
    cookie: { cookieName: config.cookieName, signed: false }
  });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(multipart, {
    limits: { fileSize: 10 * 1024 * 1024, files: 1 }
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    allowList: ['127.0.0.1']
  });

  app.decorate('authenticate', async (request: FastifyRequest) => {
    try {
      await request.jwtVerify();
    } catch {
      throw new AppError(401, '请先登录');
    }
    const payload = request.user;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub) as UserRow | undefined;
    if (!user || user.token_version !== payload.ver) {
      throw new AppError(401, '登录已失效，请重新登录');
    }
    request.currentUser = user;
  });

  // 写入后立即失效相关 GET 响应缓存：本人立刻可见；其他用户最多等 TTL（1s）。
  app.addHook('onResponse', (request) => {
    if (request.method === 'GET' || request.method === 'HEAD') return;
    const url = request.raw.url ?? '';
    if (url.startsWith('/api/groups')) {
      clearResponseCache();
      return;
    }
    if (url.startsWith('/api/tasks') || url.startsWith('/api/notifications')) {
      // 撤销/重发布/删除/导入会改变任务的可见范围，需让所有用户的缓存立即失效
      if (
        (request.method === 'DELETE' && /\/api\/tasks\/\d+$/.test(url)) ||
        url.startsWith('/api/tasks/import') ||
        /\/api\/tasks\/\d+\/(revoke|republish)$/.test(url)
      ) {
        clearResponseCache();
        return;
      }
      const uid = (request as unknown as { currentUser?: UserRow }).currentUser?.id;
      if (uid != null) purgeUserCache(uid);
    }
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({
        code: err.statusCode,
        message: err.message,
        data: err.errorCode
          ? { errorCode: err.errorCode, ...(err.details ?? {}) }
          : (err.details ?? null)
      });
    }
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return reply.status(statusCode).send({
        code: statusCode,
        message: (err as Error).message || '请求不合法',
        data: null
      });
    }
    request.log.error(err);
    return reply.status(500).send({ code: 500, message: '服务器内部错误', data: null });
  });

  app.get('/api/health', async () => {
    let dbOk = false;
    try {
      db.prepare('SELECT 1').get();
      dbOk = true;
    } catch {
      dbOk = false;
    }
    return {
      code: 0,
      message: 'ok',
      data: { status: dbOk ? 'ok' : 'degraded', uptime: process.uptime(), db: dbOk ? 'ok' : 'error' }
    };
  });

  await authRoutes(app);
  await userRoutes(app);
  await groupRoutes(app);
  await taskRoutes(app);
  await eventRoutes(app);
  await notificationRoutes(app);

  if (fs.existsSync(config.webDist)) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/taskBoard/',
      maxAge: '365d',
      immutable: true,
      preCompressed: true,
      setHeaders(reply, filePath) {
        if (filePath.endsWith('index.html')) {
          reply.header('Cache-Control', 'no-cache');
        }
      }
    });
  }

  app.get('/', (request, reply) => reply.redirect('/taskBoard/'));
  app.get('/taskBoard', (request, reply) => reply.redirect('/taskBoard/'));
  app.get('/taskboard', (request, reply) => reply.redirect('/taskBoard/'));
  app.get('/taskboard/*', (request, reply) => {
    const url = request.raw.url ?? '/taskboard/';
    return reply.redirect(url.replace('/taskboard', '/taskBoard'));
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.raw.url?.startsWith('/api/')) {
      return reply.status(404).send({ code: 404, message: '接口不存在', data: null });
    }
    const indexPath = path.join(config.webDist, 'index.html');
    if (fs.existsSync(indexPath)) {
      return reply.type('text/html').header('Cache-Control', 'no-cache').send(fs.readFileSync(indexPath));
    }
    return reply.status(404).type('text/plain').send('前端尚未构建，请先执行 npm run build');
  });

  startHeartbeat();
  startReminderLoop();
  return app;
}

function lanAddresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

const app = await buildApp();
try {
  await app.listen({ port: config.port, host: config.host });
  const addresses = lanAddresses();
  app.log.info(`任务看板已启动：http://localhost:${config.port}/taskBoard/`);
  for (const ip of addresses) {
    app.log.info(`局域网访问：http://${ip}:${config.port}/taskBoard/`);
  }
  if (!config.isProd && config.jwtSecret.startsWith('dev-only')) {
    app.log.warn('当前使用默认 JWT 密钥，生产环境请通过环境变量 JWT_SECRET 配置');
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
