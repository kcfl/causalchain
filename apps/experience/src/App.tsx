import { useLayoutEffect } from 'react';
import { usePathname } from './compat/next-navigation';
import { ConsolePage } from './features/console/ConsolePage';
import { LandingPage } from './features/landing/LandingPage';
import { NotFoundPage } from './features/shared/NotFoundPage';
import { TrackingPage } from './features/tracking/TrackingPage';

type Page = 'landing' | 'console' | 'track' | 'missing';

function pageFor(pathname: string): Page {
  if (pathname === '/console') return 'console';
  if (pathname === '/track' || pathname.startsWith('/track/')) return 'track';
  return pathname === '/' ? 'landing' : 'missing';
}

/** Route switch. Each page sets its own document title. */
export default function App() {
  const page = pageFor(usePathname());

  // Every route starts at the top, the way Next.js navigations do.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);

  if (page === 'console') return <ConsolePage />;
  if (page === 'track') return <TrackingPage />;
  if (page === 'missing') return <NotFoundPage />;
  return <LandingPage />;
}
