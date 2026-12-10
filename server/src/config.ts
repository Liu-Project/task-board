import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const distDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(distDir, '..', '..');

export const config = {
  port: Number(process.env.PORT ?? 8067),
  host: process.env.HOST ?? '0.0.0.0',
  dbPath:
    process.env.DB_PATH ??
    path.join(os.homedir(), '.local', 'share', 'task-board', 'kanban.db'),
  webDist: path.join(rootDir, 'web', 'dist'),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-please-change-in-production',
  jwtExpires: process.env.JWT_EXPIRES ?? '7d',
  isProd: process.env.NODE_ENV === 'production',
  cookieName: 'kanban_token'
};
