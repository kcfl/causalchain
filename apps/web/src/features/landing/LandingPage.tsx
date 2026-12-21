import '@fontsource/bricolage-grotesque/latin-700.css';
import '@fontsource/bricolage-grotesque/latin-800.css';

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CausalMark } from '../../app/CausalMark';
import { ErrorBoundary } from '../../app/ErrorBoundary';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { detectWebGLSupport } from '../../hooks/useWebGLSupport';
import { PaxFallbackSvg } from './pax/PaxFallbackSvg';
import type { PaxEmotion } from './pax/paxTypes';
import styles from './LandingPage.module.css';

gsap.registerPlugin(useGSAP, ScrollTrigger);

const SceneCanvas = lazy(() =>
  import('./SceneCanvas').then((mod) => ({ default: mod.SceneCanvas })),
);

export function LandingPage() {
  const reducedMotion = useReducedMotion();
  const [webglAvailable, setWebglAvailable] = useState<boolean>(() => detectWebGLSupport());
  const [webglReady, setWebglReady] = useState(false);
  const [emotion, setEmotion] = useState<PaxEmotion>('idle');
  const [reactionNonce, setReactionNonce] = useState(0);
  const [ctaHovered, setCtaHovered] = useState(false);
  const [stageHovered, setStageHovered] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const pageRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLElement>(null);
  const wordmarkRef = useRef<HTMLHeadingElement>(null);
  const heroCopyRef = useRef<HTMLDivElement>(null);
  const journeyCopyRef = useRef<HTMLDivElement>(null);
  const scrollProgressRef = useRef(0);
  const returnTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.title = 'CausalChain — Every failure leaves a trail.';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#B8F2D6');

    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark('pax-poster-visible');
    }

    return () => {
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
      }
    };
  }, []);

  // Scroll transition prototype: Mint (#B8F2D6) -> Sunshine Yellow (#FFE169) + PAX route reveal.
  useGSAP(
    () => {
      const pageEl = pageRef.current;
      const trackEl = trackRef.current;
      if (!pageEl || !trackEl) return;

      if (reducedMotion) {
        scrollProgressRef.current = 0;
        pageEl.style.setProperty('--story-bg', '#B8F2D6');
        return;
      }

      const mm = gsap.matchMedia();
      mm.add('(min-width: 821px)', () => {
        const setBg = gsap.quickSetter(pageEl, '--story-bg');
        const bgProxy = { t: 0 };
        const mint = '#B8F2D6';
        const sun = '#FFE169';
        const interpolator = gsap.utils.interpolate(mint, sun);

        const tl = gsap.timeline({
          scrollTrigger: {
            trigger: trackEl,
            start: 'top top',
            end: 'bottom bottom',
            scrub: 0.55,
            onUpdate: (self) => {
              scrollProgressRef.current = self.progress;
              pageEl.dataset.scrollProgress = self.progress.toFixed(3);
            },
          },
        });

        tl.to(
          bgProxy,
          {
            t: 1,
            ease: 'none',
            onUpdate: () => {
              setBg(interpolator(bgProxy.t));
            },
          },
          0,
        );

        if (wordmarkRef.current) {
          tl.to(
            wordmarkRef.current,
            { y: -22, opacity: 0, duration: 0.28, ease: 'power2.out' },
            0,
          );
        }

        if (heroCopyRef.current) {
          tl.to(
            heroCopyRef.current,
            { y: -42, opacity: 0, pointerEvents: 'none', ease: 'power2.in' },
            0.08,
          );
        }

        if (journeyCopyRef.current) {
          tl.to(
            journeyCopyRef.current,
            { y: 0, opacity: 1, pointerEvents: 'auto', ease: 'power2.out' },
            0.52,
          );
        }
      });

      return () => mm.revert();
    },
    { scope: pageRef, dependencies: [reducedMotion] },
  );

  const clearReturnTimer = useCallback(() => {
    if (returnTimerRef.current !== null) {
      window.clearTimeout(returnTimerRef.current);
      returnTimerRef.current = null;
    }
  }, []);

  const triggerReaction = useCallback(() => {
    clearReturnTimer();
    setEmotion((prev) => {
      const next: PaxEmotion = prev === 'curious' ? 'surprised' : 'curious';
      setAnnouncement(`PAX is now ${next}.`);
      returnTimerRef.current = window.setTimeout(() => {
        setEmotion('idle');
        setAnnouncement('PAX returned to idle.');
        returnTimerRef.current = null;
      }, next === 'curious' ? 2300 : 2000);
      return next;
    });
    setReactionNonce((n) => n + 1);
  }, [clearReturnTimer]);

  const handleFirstFrame = useCallback(() => {
    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark('pax-webgl-first-frame');
    }
    setWebglReady(true);
  }, []);

  const handleWebGLFallback = useCallback(() => {
    setWebglAvailable(false);
    setWebglReady(false);
  }, []);

  return (
    <div ref={pageRef} className={styles.page} data-scroll-progress="0.000">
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
          <Link to="/track" className={styles.navLink}>
            Track shipment
          </Link>
          <Link
            to="/console"
            className={styles.navCta}
            onMouseEnter={() => setCtaHovered(true)}
            onMouseLeave={() => setCtaHovered(false)}
            onFocus={() => setCtaHovered(true)}
            onBlur={() => setCtaHovered(false)}
          >
            Open Live Console
          </Link>
        </nav>
      </header>

      <main id="main-content">
        <section
          ref={trackRef}
          className={`${styles.storyTrack} ${reducedMotion ? styles.storyTrackReduced : ''}`}
          aria-labelledby="hero-title"
        >
          <div className={styles.stickyStage}>
            <div className={styles.stageInner}>
              <h1 ref={wordmarkRef} id="hero-title" className={styles.displayWordmark} translate="no">
                CAUSALCHAIN
              </h1>

              <div className={styles.heroGrid}>
                <div ref={heroCopyRef} className={styles.copyColumn}>
                  <p className={styles.tagline}>Every failure leaves a trail.</p>
                  <p className={styles.supporting}>
                    Designed to trace shipment disruptions across scanner, queue, worker, and
                    database. Use the Live Console today for real API, PostgreSQL, and Redis health.
                  </p>

                  <div className={styles.actions}>
                    <Link
                      to="/console"
                      className={styles.primaryCta}
                      onMouseEnter={() => setCtaHovered(true)}
                      onMouseLeave={() => setCtaHovered(false)}
                      onFocus={() => setCtaHovered(true)}
                      onBlur={() => setCtaHovered(false)}
                    >
                      Open Live Console
                    </Link>
                    <a href="#how-it-works" className={styles.secondaryCta}>
                      How it works
                    </a>
                  </div>
                </div>

                <div
                  className={styles.stageColumn}
                  data-testid="pax-stage"
                  data-pax-emotion={emotion}
                  data-webgl-ready={webglReady ? 'true' : 'false'}
                >
                  {/* Lightweight SVG poster renders on first paint so PAX is never blank */}
                  <div
                    className={`${styles.posterLayer} ${webglAvailable && webglReady ? styles.posterHidden : ''}`}
                    data-testid={webglAvailable ? 'pax-poster' : 'pax-fallback'}
                  >
                    <PaxFallbackSvg
                      emotion={emotion}
                      interactive={!webglAvailable}
                      onInteract={triggerReaction}
                    />
                  </div>

                  {webglAvailable && (
                    <ErrorBoundary fallback={null} onError={handleWebGLFallback}>
                      <Suspense fallback={null}>
                        <div
                          className={`${styles.canvasLayer} ${webglReady ? styles.canvasVisible : ''}`}
                        >
                          <SceneCanvas
                            emotion={emotion}
                            reactionNonce={reactionNonce}
                            ctaHovered={ctaHovered}
                            stageHovered={stageHovered}
                            reducedMotion={reducedMotion}
                            scrollProgressRef={scrollProgressRef}
                            onPaxClick={triggerReaction}
                            onContextLost={handleWebGLFallback}
                            onFirstFrame={handleFirstFrame}
                          />
                        </div>
                      </Suspense>
                      <button
                        type="button"
                        className={styles.paxKeyTarget}
                        onClick={triggerReaction}
                        onMouseEnter={() => setStageHovered(true)}
                        onMouseLeave={() => setStageHovered(false)}
                        onFocus={() => setStageHovered(true)}
                        onBlur={() => setStageHovered(false)}
                        aria-label={`Interact with PAX (currently ${emotion})`}
                      />
                    </ErrorBoundary>
                  )}
                </div>
              </div>

              {!reducedMotion && (
                <div ref={journeyCopyRef} className={styles.journeyCopy} data-testid="journey-intro">
                  <span className={styles.illustrativeTag}>
                    Illustrative journey — not live shipments
                  </span>
                  <h2 className={styles.journeyTitle}>From scan to tracking update.</h2>
                  <p className={styles.journeyText}>
                    This animation illustrates a planned shipment path across scanner, Redis queue,
                    background worker, PostgreSQL, and tracking API. No live shipment traffic is
                    shown here; current service readiness is available in the Live Console.
                  </p>
                  <Link to="/console" className={styles.journeyLink}>
                    Open Live Console
                  </Link>
                </div>
              )}

              <span className="sr-only" aria-live="polite">
                {announcement}
              </span>
            </div>
          </div>
        </section>

        {reducedMotion && (
          <section className={styles.journeyReducedBand} aria-labelledby="journey-reduced-heading">
            <div className={styles.journeyReducedInner}>
              <span className={styles.illustrativeTag}>
                Illustrative journey — not live shipments
              </span>
              <h2 id="journey-reduced-heading" className={styles.journeyTitle}>
                From scan to tracking update.
              </h2>
              <p className={styles.journeyText}>
                This section illustrates a planned shipment path across scanner, Redis queue,
                background worker, PostgreSQL, and tracking API. No live shipment traffic is shown
                here; current API, PostgreSQL, and Redis health lives in the Live Console. Motion
                transitions are reduced according to your system preference.
              </p>
              <Link to="/console" className={styles.journeyLink}>
                Open Live Console
              </Link>
            </div>
          </section>
        )}

        <section id="how-it-works" className={styles.howItWorks} aria-labelledby="how-heading">
          <div className={styles.howInner}>
            <div className={styles.howHeader}>
              <h2 id="how-heading" className={styles.howHeading}>
                Read-only investigation backed by real evidence.
              </h2>
              <p className={styles.howLead}>
                CausalChain never invents health signals or modifies running infrastructure. Every
                finding points back to observed logs, telemetry, and dependency state.
              </p>
            </div>

            <ol className={styles.steps}>
              <li className={styles.step}>
                <h3 className={styles.stepTitle}>Live health console (available now)</h3>
                <p className={styles.stepText}>
                  Monitors real API, PostgreSQL, and Redis readiness with explicit healthy,
                  degraded, stale, and disconnected states.
                </p>
              </li>
              <li className={styles.step}>
                <h3 className={styles.stepTitle}>Failure path tracing (planned)</h3>
                <p className={styles.stepText}>
                  Will correlate service logs, latency shifts, and deployment changes across the
                  shipment pipeline using read-only tools.
                </p>
              </li>
              <li className={styles.step}>
                <h3 className={styles.stepTitle}>Human-approved actions (planned)</h3>
                <p className={styles.stepText}>
                  Proposed fixes will remain reviewable out-of-band packages until an engineer
                  explicitly authorizes action.
                </p>
              </li>
            </ol>
          </div>
        </section>
      </main>

      <div className={styles.footerWrap}>
        <footer className={styles.footer}>
          <span>CausalChain — Evidence-backed incident investigation</span>
          <span>Typography: Bricolage Grotesque &amp; Inter (SIL OFL 1.1)</span>
        </footer>
      </div>
    </div>
  );
}
