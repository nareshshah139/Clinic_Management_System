'use client';

import { useEffect, useRef, type RefObject } from 'react';

export function useWhenVisible(
  target: RefObject<Element | null>,
  root: RefObject<Element | null>,
  active: boolean,
  onVisible: () => void,
  loadedCount: number,
) {
  const latest = useRef(onVisible);
  latest.current = onVisible;
  useEffect(() => {
    const node = target.current;
    if (!active || !node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { root: root.current, rootMargin: '200px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [target, root, active, loadedCount]);
}
