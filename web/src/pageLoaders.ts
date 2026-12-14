/** 路由级按需加载：登录页保持同步，其余页面首次访问时加载对应 chunk */
export const pageLoaders = {
  '/board': () => import('./pages/BoardPage'),
  '/calendar': () => import('./pages/CalendarPage'),
  '/gantt': () => import('./pages/GanttPage'),
  '/monthly': () => import('./pages/MonthlyPage'),
  '/tasks/new': () => import('./pages/TaskFormPage'),
  '/revoked': () => import('./pages/RevokedPage'),
  '/groups': () => import('./pages/GroupsPage'),
  '/profile': () => import('./pages/ProfilePage')
} as const;

export type PagePath = keyof typeof pageLoaders;

export function prefetchPage(path: string): void {
  if (path in pageLoaders) {
    void pageLoaders[path as PagePath]();
  }
}
