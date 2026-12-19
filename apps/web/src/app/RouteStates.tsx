export function RouteFallback({ surface }: { surface: 'landing' | 'console' }) {
  const isConsole = surface === 'console';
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
      {isConsole ? 'Loading console…' : 'Loading CausalChain…'}
    </div>
  );
}

export function RouteError({ surface }: { surface: 'landing' | 'console' }) {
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
          {isConsole ? 'Open landing page' : 'Open Live Console'}
        </a>
      </div>
    </main>
  );
}
