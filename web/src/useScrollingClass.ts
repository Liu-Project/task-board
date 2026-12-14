import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

type ScrollingTarget = RefObject<HTMLElement | null> | HTMLElement | null;

let bodyScrollingOwners = 0;

function setBodyScrolling(on: boolean) {
  if (on) {
    bodyScrollingOwners += 1;
    if (bodyScrollingOwners === 1) document.body.classList.add('kb-scrolling');
    return;
  }
  bodyScrollingOwners = Math.max(0, bodyScrollingOwners - 1);
  if (bodyScrollingOwners === 0) document.body.classList.remove('kb-scrolling');
}

/**
 * 为滚动容器维护 `is-scrolling` 类（滚动开始即加、空闲 idleMs 后移除），
 * 并返回滚动状态 ref，供 hover/tooltip 逻辑在滚动期间短路。
 *
 * 支持两种传参：
 * - RefObject：元素在组件首次挂载时已存在（如资源视图的 .rv-scroll）；
 * - HTMLElement（通常来自 callback ref + state）：元素延迟挂载（如甘特页加载完才渲染滚动区）。
 */
export function useScrollingClass(
  target: ScrollingTarget,
  options: { idleMs?: number; onScrollStart?: () => void } = {}
) {
  const { idleMs = 160, onScrollStart } = options;
  const scrollingRef = useRef(false);
  const onScrollStartRef = useRef(onScrollStart);
  onScrollStartRef.current = onScrollStart;

  const isRef = target != null && 'current' in target;
  const refTarget = isRef ? (target as RefObject<HTMLElement | null>) : null;
  const elTarget = isRef ? null : (target as HTMLElement | null);

  useEffect(() => {
    const el = refTarget ? refTarget.current : elTarget;
    if (!el) return;
    let timer: number | undefined;
    const onScroll = () => {
      if (!scrollingRef.current) {
        scrollingRef.current = true;
        setBodyScrolling(true);
        onScrollStartRef.current?.();
      }
      if (!el.classList.contains('is-scrolling')) el.classList.add('is-scrolling');
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        scrollingRef.current = false;
        setBodyScrolling(false);
        el.classList.remove('is-scrolling');
      }, idleMs);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (timer !== undefined) window.clearTimeout(timer);
      if (scrollingRef.current) setBodyScrolling(false);
      scrollingRef.current = false;
      el.classList.remove('is-scrolling');
    };
  }, [refTarget, elTarget, idleMs]);

  return scrollingRef;
}
