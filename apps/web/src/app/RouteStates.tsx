import { Suspense, lazy } from 'react';
import { ErrorBoundary } from './ErrorBoundary';

const LazyLandingPage = lazy(() =>
  import('../features/landing/LandingPage').then((mod) => ({ default: mod.LandingPage })),
);
const LazyConsolePage = lazy(() =>
  import('../features/console/ConsolePage').then((mod) => ({ default: mod.ConsolePage })),
);
const LazyTrackingPage = lazy(() =>
  import('../features/tracking/TrackingPage').then((mod) => ({ default: mod.TrackingPage })),
);

function RouteFallback({ surface }: { surface: 'landing' | 'console' | 'tracking' }) {
  const isConsole = surface === 'console';
  const label = isConsole
    ? 'Loading console…'
    : surface === 'tracking'
      ? 'Loading tracking…'
      : 'Loading CausalChain…';
  return (
    <div
      style={{
        minHeight: '100svh',
        display: 'grid',
        placeItems: 'center',
        background: isConsole ? '#0C1220' : '#B8F2D6',
        color: isConsole ? '#EEF2F7' : '#10241C',
        fontFamily: 'var(--font-sans)',
        fontSize: '0.9375rem',
        fontWeight: 500,
      }}
      role="status"
      aria-live="polite"
    >
      {label}
    </div>
  );
}

function RouteError({ surface }: { surface: 'landing' | 'console' | 'tracking' }) {
  const isConsole = surface === 'console';
  return (
    <main
      style={{
        minHeight: '100svh',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
        background: isConsole ? '#0C1220' : '#B8F2D6',
        color: isConsole ? '#EEF2F7' : '#10241C',
        fontFamily: 'var(--font-sans)',
        textAlign: 'center',
      }}
    >
      <div>
        <h1 style={{ margin: '0 0 8px', fontSize: '1.5rem' }}>Unable to load this view</h1>
        <p style={{ margin: '0 0 16px', opacity: 0.85 }}>
          Reload the page or switch to the other route.
        </p>
        <a
          href={isConsole ? '/' : '/console'}
          style={{
            display: 'inline-block',
            padding: '10px 18px',
            borderRadius: '8px',
            background: isConsole ? '#EEF2F7' : '#10241C',
            color: isConsole ? '#0C1220' : '#B8F2D6',
            fontWeight: 600,
            textDecoration: 'none',
          }}
        >
          {isConsole ? 'Back to overview' : 'Open Live Console'}
        </a>
      </div>
    </main>
  );
}

export function LandingRoute() {
  return (
    <ErrorBoundary fallback={<RouteError surface="landing" />}>
      <Suspense fallback={<RouteFallback surface="landing" />}>
        <LazyLandingPage />
      </Suspense>
    </ErrorBoundary>
  );
}

export function ConsoleRoute() {
  return (
    <ErrorBoundary fallback={<RouteError surface="console" />}>
      <Suspense fallback={<RouteFallback surface="console" />}>
        <LazyConsolePage />
      </Suspense>
    </ErrorBoundary>
  );
}

export function TrackingRoute() {
  return (
    <ErrorBoundary fallback={<RouteError surface="tracking" />}>
      <Suspense fallback={<RouteFallback surface="tracking" />}>
        <LazyTrackingPage />
      </Suspense>
    </ErrorBoundary>
  );
}
