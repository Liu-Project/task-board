import type { ServerResponse } from 'node:http';

interface SseClient {
  userId: number;
  raw: ServerResponse;
}

const clients = new Set<SseClient>();

export function addClient(userId: number, raw: ServerResponse): void {
  clients.add({ userId, raw });
}

export function removeClient(raw: ServerResponse): void {
  for (const c of clients) {
    if (c.raw === raw) clients.delete(c);
  }
}

export function clientCount(): number {
  return clients.size;
}

export function sendToUsers(userIds: Iterable<number>, event: string, data: unknown): void {
  const targets = new Set(userIds);
  if (targets.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    if (targets.has(client.userId)) {
      try {
        client.raw.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  }
}

let heartbeatTimer: NodeJS.Timeout | null = null;

export function startHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      try {
        client.raw.write(': ping\n\n');
      } catch {
        clients.delete(client);
      }
    }
  }, 25000);
  heartbeatTimer.unref?.();
}
