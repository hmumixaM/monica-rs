"use client";

import { useEffect, useRef } from "react";

import { Button } from "./button";
import styles from "./media.module.css";

/** Automatically continue when the paging boundary approaches the scroll viewport. */
export function LoadMore({ cursor, busy, error, onLoad, prefetchScreens }: {
  cursor: string; busy: boolean; error?: boolean; onLoad: () => void; label?: string; prefetchScreens?: number;
}) {
  const boundary = useRef<HTMLDivElement>(null);
  const action = useRef(onLoad);
  action.current = onLoad;
  useEffect(() => {
    const target = boundary.current;
    if (busy || error || !target) return;
    let observer: IntersectionObserver | undefined;
    function stop() {
      observer?.disconnect();
      observer = undefined;
      window.removeEventListener("resize", observe);
    }
    const observe = () => {
      observer?.disconnect();
      // Percentage root margins scale with width, even on the vertical axis.
      const distance = prefetchScreens ? window.innerHeight * prefetchScreens : 160;
      observer = new IntersectionObserver((entries, current) => {
        if (current !== observer || !entries.some(entry => entry.isIntersecting)) return;
        stop();
        action.current();
      }, { rootMargin: `0px 0px ${distance}px 0px` });
      observer.observe(target);
    };
    observe();
    if (prefetchScreens) window.addEventListener("resize", observe);
    return stop;
  }, [cursor, busy, error, prefetchScreens]);
  return <div className={styles.loadMore} ref={boundary}>
    <span role="status" aria-live="polite">{error ? "加载失败" : busy ? "正在加载…" : "继续下滑加载更多"}</span>
    {error && <Button variant="ghost" onClick={onLoad}>重试加载</Button>}
  </div>;
}
