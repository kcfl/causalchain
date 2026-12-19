import { Suspense, lazy } from 'react';
import { createBrowserRouter } from 'react-router';
import { ErrorBoundary } from './ErrorBoundary';
import { RouteError, RouteFallback } from './RouteStates';

const LandingPage = lazy(() =>
  import('../features/landing/LandingPage').then((mod) => ({ default: mod.LandingPage })),
);
const ConsolePage = lazy(() =>
  import('../features/console/ConsolePage').then((mod) => ({ default: mod.ConsolePage })),
);

export const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <ErrorBoundary fallback={<RouteError surface="landing" />}>
        <Suspense fallback={<RouteFallback surface="landing" />}>
          <LandingPage />
        </Suspense>
      </ErrorBoundary>
    ),
  },
  {
    path: '/console',
    element: (
      <ErrorBoundary fallback={<RouteError surface="console" />}>
        <Suspense fallback={<RouteFallback surface="console" />}>
          <ConsolePage />
        </Suspense>
      </ErrorBoundary>
    ),
  },
  {
    path: '*',
    element: (
      <ErrorBoundary fallback={<RouteError surface="landing" />}>
        <Suspense fallback={<RouteFallback surface="landing" />}>
          <LandingPage />
        </Suspense>
      </ErrorBoundary>
    ),
  },
]);
