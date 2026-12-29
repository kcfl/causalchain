'use client';

import { useEffect } from 'react';

/**
 * Next.js's route announcer div uses role="alert". Route changes are polite status
 * updates, so use role="status" (polite) to preserve screen-reader announcements
 * without mixing navigation announcements into assertive page alerts.
 */
export function RouteAnnouncerSemantics() {
  useEffect(() => {
    const applySemantics = (): boolean => {
      const hosts = document.getElementsByTagName('next-route-announcer');
      let patchedAny = false;
      for (const host of Array.from(hosts)) {
        const inner = host.shadowRoot?.querySelector('div');
        if (!inner) continue;
        inner.setAttribute('role', 'status');
        inner.setAttribute('aria-live', 'polite');
        patchedAny = true;
      }
      return patchedAny;
    };

    if (applySemantics()) {
      // One additional microtask catches any sibling mount effect ordering.
      queueMicrotask(applySemantics);
      return;
    }

    const observer = new MutationObserver(() => {
      if (applySemantics()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true });
    const stopId = window.setTimeout(() => observer.disconnect(), 10000);
    return () => {
      observer.disconnect();
      window.clearTimeout(stopId);
    };
  }, []);

  return null;
}
