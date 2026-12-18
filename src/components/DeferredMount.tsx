"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

type DeferredMountProps = {
  children: ReactNode;
  minHeight?: number;
  className?: string;
};

/**
 * Mount below-the-fold UI only when it approaches the viewport.
 * The placeholder reserves space, avoiding a large layout shift when the chunk arrives.
 */
export default function DeferredMount({ children, minHeight = 160, className = "" }: DeferredMountProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    if (typeof IntersectionObserver === "undefined") {
      setReady(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setReady(true);
        observer.disconnect();
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={hostRef} className={className} aria-busy={!ready}>
      {ready ? (
        children
      ) : (
        <div
          aria-hidden="true"
          className="rounded-2xl border border-app bg-secondary/40"
          style={{ minHeight }}
        />
      )}
    </div>
  );
}
