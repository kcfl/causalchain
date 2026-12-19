import '@fontsource/bricolage-grotesque/latin-700.css';
import '@fontsource/bricolage-grotesque/latin-800.css';

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CausalMark } from '../../app/CausalMark';
import { ErrorBoundary } from '../../app/ErrorBoundary';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { detectWebGLSupport } from '../../hooks/useWebGLSupport';
import { PaxFallbackSvg } from './pax/PaxFallbackSvg';
import type { PaxEmotion } from './pax/paxTypes';
import styles from './LandingPage.module.css';

const SceneCanvas = lazy(() =>
  import('./SceneCanvas').then((mod) => ({ default: mod.SceneCanvas })),
);

const EMOTION_LABELS: { id: PaxEmotion; label: string }[] = [
  { id: 'idle', label: 'Idle' },
  { id: 'curious', label: 'Curious' },
  { id: 'surprised', label: 'Surprised' },
];

export function LandingPage() {
  const reducedMotion = useReducedMotion();
  const [webglAvailable, setWebglAvailable] = useState<boolean>(() => detectWebGLSupport());
  const [emotion, setEmotion] = useState<PaxEmotion>('idle');
  const [announcement, setAnnouncement] = useState<string>('');
  const returnTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.title = 'CausalChain — Every failure leaves a trail.';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#B8F2D6');

    return () => {
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
      }
    };
  }, []);

  const clearReturnTimer = useCallback(() => {
    if (returnTimerRef.current !== null) {
      window.clearTimeout(returnTimerRef.current);
      returnTimerRef.current = null;
    }
  }, []);

  const selectEmotion = useCallback(
    (next: PaxEmotion, autoReturnMs?: number) => {
      clearReturnTimer();
      setEmotion(next);
      setAnnouncement(`PAX is now ${next}.`);
      if (autoReturnMs && next !== 'idle') {
        returnTimerRef.current = window.setTimeout(() => {
          setEmotion('idle');
          setAnnouncement('PAX returned to idle.');
          returnTimerRef.current = null;
        }, autoReturnMs);
      }
    },
    [clearReturnTimer],
  );

  // Clicking PAX triggers curious (or surprised if clicked again while curious), then returns to idle.
  const handlePaxInteract = useCallback(() => {
    const next: PaxEmotion = emotion === 'curious' ? 'surprised' : 'curious';
    selectEmotion(next, next === 'curious' ? 2400 : 2100);
  }, [emotion, selectEmotion]);

  const handleWebGLFallback = useCallback(() => {
    setWebglAvailable(false);
  }, []);

  const fallbackNode = (
    <div className={styles.fallbackShell} data-testid="pax-fallback">
      <PaxFallbackSvg emotion={emotion} onInteract={handlePaxInteract} />
    </div>
  );

  return (
    <div className={styles.page}>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className={styles.topbar}>
        <Link to="/" className={styles.brand}>
          <CausalMark size={24} />
          <span translate="no">CAUSALCHAIN</span>
        </Link>

        <nav className={styles.nav} aria-label="Primary navigation">
          <a href="#how-it-works" className={styles.navLink}>
            How it works
          </a>
          <Link to="/console" className={styles.navCta}>
            Open Live Console
          </Link>
        </nav>
      </header>

      <main id="main-content">
        <section className={styles.hero} aria-labelledby="hero-title">
          <h1 id="hero-title" className={styles.displayWordmark} translate="no">
            CAUSALCHAIN
          </h1>

          <div className={styles.heroBody}>
            <div className={styles.copyColumn}>
              <p className={styles.tagline}>Every failure leaves a trail.</p>
              <p className={styles.supporting}>
                Trace shipment disruptions back to their source with evidence from across your
                systems.
              </p>

              <div className={styles.actions}>
                <Link to="/console" className={styles.primaryCta}>
                  Open Live Console
                </Link>
              </div>

              <div className={styles.paxControls} role="group" aria-label="PAX emotional state">
                <span className={styles.paxLabel}>PAX state</span>
                {EMOTION_LABELS.map((item) => {
                  const active = emotion === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`${styles.stateButton} ${active ? styles.stateButtonActive : ''}`}
                      aria-pressed={active}
                      onClick={() => selectEmotion(item.id)}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <span className="sr-only" aria-live="polite">
                {announcement}
              </span>
            </div>

            <div className={styles.stageColumn} data-testid="pax-stage">
              {webglAvailable ? (
                <ErrorBoundary fallback={fallbackNode} onError={handleWebGLFallback}>
                  <Suspense fallback={fallbackNode}>
                    <div className={styles.canvasShell}>
                      <SceneCanvas
                        emotion={emotion}
                        reducedMotion={reducedMotion}
                        onPaxClick={handlePaxInteract}
                        onContextLost={handleWebGLFallback}
                      />
                    </div>
                  </Suspense>
                </ErrorBoundary>
              ) : (
                fallbackNode
              )}
              <p className={styles.stageHint}>
                {webglAvailable
                  ? reducedMotion
                    ? 'Reduced motion active · Click PAX to toggle reaction'
                    : 'Move pointer or click PAX'
                  : '2D fallback active · Click PAX to react'}
              </p>
            </div>
          </div>
        </section>

        <section id="how-it-works" className={styles.howItWorks} aria-labelledby="how-heading">
          <div className={styles.howInner}>
            <div className={styles.howHeader}>
              <h2 id="how-heading" className={styles.howHeading}>
                Read-only investigation, built for real evidence.
              </h2>
              <p className={styles.howLead}>
                This opening scene introduces PAX, the procedural prototype mascot. Operational
                status lives exclusively in the Live Console and never uses simulated telemetry.
              </p>
            </div>

            <ol className={styles.steps}>
              <li className={styles.step}>
                <h3 className={styles.stepTitle}>Observe real signals</h3>
                <p className={styles.stepText}>
                  Monitor backend readiness, PostgreSQL, and Redis directly from the live API
                  contract with explicit disconnected states.
                </p>
              </li>
              <li className={styles.step}>
                <h3 className={styles.stepTitle}>Trace the failure path</h3>
                <p className={styles.stepText}>
                  Upcoming phases correlate telemetry, service logs, and deployment changes across
                  the shipment pipeline using read-only tools.
                </p>
              </li>
              <li className={styles.step}>
                <h3 className={styles.stepTitle}>Keep humans in control</h3>
                <p className={styles.stepText}>
                  Proposed fixes remain separate approval packages. CausalChain never modifies
                  investigated systems automatically.
                </p>
              </li>
            </ol>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <span>CausalChain · Opening Scene Prototype (Phase 3A.1)</span>
        <span>Typography: Bricolage Grotesque &amp; Inter (SIL OFL 1.1)</span>
      </footer>
    </div>
  );
}
