import { lazy, Suspense } from 'react';

type TaskDetailDrawerProps = {
  taskId: number | null;
  open: boolean;
  onClose: () => void;
  focusStageId?: number | null;
};

const loadDrawer = () => import('./TaskDetailDrawer');
const LazyDrawer = lazy(() => loadDrawer().then((m) => ({ default: m.TaskDetailDrawer })));

let preloaded = false;

/** 空闲时预取详情抽屉，首次打开不再等待 chunk */
export function preloadTaskDetailDrawer(): void {
  if (preloaded) return;
  preloaded = true;
  void loadDrawer();
}

export function TaskDetailDrawer(props: TaskDetailDrawerProps) {
  return (
    <Suspense fallback={null}>
      <LazyDrawer {...props} />
    </Suspense>
  );
}
