'use client';

import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import Link from '@/compat/next-link';
import { AnimatePresence, motion } from 'framer-motion';
import { CausalMark } from '../shared/CausalMark';
import { SiteNav, type SiteNavItem } from '../shared/SiteNav';
import { ErrorBoundary } from '../shared/ErrorBoundary';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { detectWebGLSupport } from '../../hooks/useWebGLSupport';
import { PaxFallbackSvg } from './pax/PaxFallbackSvg';
import { JourneyScenes } from './JourneyScenes';
import { GridPulse } from './GridPulse';
import { LiquidWordLoader } from './LiquidWordLoader';
import LazyFloatPool from './LazyFloatPool';
import { SpotlightCard } from './SpotlightCard';
import { PAX_REACTIONS, type PaxEmotion } from './pax/paxTypes';
import styles from './LandingPage.module.css';

gsap.registerPlugin(useGSAP, ScrollTrigger);

const SceneCanvas = lazy(() =>
  import('./SceneCanvas').then((mod) => ({ default: mod.SceneCanvas })),
);

const NAV_ITEMS: SiteNavItem[] = [
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Disruption', href: '#disruption' },
  { label: 'Evidence', href: '#evidence' },
  { label: 'Causal chain', href: '#causal-chain' },
  { label: 'Track shipment', href: '/track' },
];

const PAX_LINES: Record<PaxEmotion, string> = {
  idle: 'Tap me!',
  curious: 'Hm, what’s that?',
  surprised: 'Whoa!',
  happy: 'Let’s go!',
  wink: 'I’ve got this.',
  love: 'Best scan ever.',
  sleepy: 'Zzz…',
};

const SLEEPY_AFTER_MS = 20000;

export function LandingPage() {
  const reducedMotion = useReducedMotion();
  const [webglAvailable, setWebglAvailable] = useState<boolean>(false);
  const [webglReady, setWebglReady] = useState(false);
  const [emotion, setEmotion] = useState<PaxEmotion>('idle');
  const [reactionNonce, setReactionNonce] = useState(0);
  const [ctaHovered, setCtaHovered] = useState(false);
  const [stageHovered, setStageHovered] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [asleep, setAsleep] = useState(false);
  const [liveReady, setLiveReady] = useState<boolean | null>(null);

  const pageRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLElement>(null);
  const wordmarkBandRef = useRef<HTMLDivElement>(null);
  const wordmarkRef = useRef<HTMLHeadingElement>(null);
  const heroCopyRef = useRef<HTMLDivElement>(null);
  const journeyCopyRef = useRef<HTMLDivElement>(null);
  const scrollProgressRef = useRef(0);
  const returnTimerRef = useRef<number | null>(null);
  const reactionIndexRef = useRef(0);

  // Taps win; otherwise PAX brightens at the console buttons and dozes when left alone.
  const mood: PaxEmotion =
    emotion !== 'idle' ? emotion : ctaHovered ? 'happy' : asleep ? 'sleepy' : 'idle';

  useEffect(() => {
    let timer = 0;
    const wake = () => {
      setAsleep(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAsleep(true), SLEEPY_AFTER_MS);
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'scroll'] as const;
    wake();
    for (const name of events) window.addEventListener(name, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, wake);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const checkStatus = async () => {
      try {
        const res = await fetch('/api/v1/system/status', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.ok) {
          const payload = await res.json();
          setLiveReady(payload.ready === true);
        } else setLiveReady(false);
      } catch {
        if (!controller.signal.aborted) setLiveReady(false);
      }
    };
    void checkStatus();
    const timer = window.setInterval(() => {
      if (!document.hidden) void checkStatus();
    }, 10000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let raf = 0;
    const syncProgress = () => {
      raf = 0;
      const track = trackRef.current;
      const page = pageRef.current;
      if (!track || !page) return;
      const start = track.offsetTop;
      const distance = Math.max(1, track.offsetHeight - window.innerHeight);
      const progress = Math.min(1, Math.max(0, (window.scrollY - start) / distance));
      scrollProgressRef.current = progress;
      page.setAttribute('data-scroll-progress', progress.toFixed(3));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(syncProgress);
    };
    syncProgress();
    window.addEventListener('scroll', syncProgress, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('scroll', syncProgress);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  useEffect(() => {
    setWebglAvailable(detectWebGLSupport());
    document.title = 'CausalChain — Every failure leaves a trail.';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#B8F2D6');

    const rootEl = document.documentElement;
    const prevScrollBehavior = rootEl.style.scrollBehavior;
    rootEl.style.scrollBehavior = 'auto';

    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark('pax-poster-visible');
    }

    return () => {
      rootEl.style.scrollBehavior = prevScrollBehavior;
      if (returnTimerRef.current !== null) {
        window.clearTimeout(returnTimerRef.current);
      }
    };
  }, []);

  // The wordmark rises a touch as the curtain lifts, so the page answers the opening.
  useEffect(() => {
    const band = wordmarkBandRef.current;
    if (!band || reducedMotion) return;
    const open = () => {
      gsap.fromTo(
        band,
        { y: 14, opacity: 0.0 },
        { y: 0, opacity: 1, duration: 1.1, ease: 'power3.out', overwrite: 'auto' },
      );
    };
    document.addEventListener('causalchain:curtain-opened', open);
    return () => document.removeEventListener('causalchain:curtain-opened', open);
  }, [reducedMotion]);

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
            scrub: 0.2,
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

        if (wordmarkBandRef.current) {
          tl.to(
            wordmarkBandRef.current,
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

  const handleHowItWorksClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      const target = document.getElementById('how-it-works');
      target?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
    },
    [reducedMotion],
  );

  const clearReturnTimer = useCallback(() => {
    if (returnTimerRef.current !== null) {
      window.clearTimeout(returnTimerRef.current);
      returnTimerRef.current = null;
    }
  }, []);

  const triggerReaction = useCallback(() => {
    clearReturnTimer();
    const next = PAX_REACTIONS[reactionIndexRef.current % PAX_REACTIONS.length];
    reactionIndexRef.current += 1;
    setAsleep(false);
    setEmotion(next);
    setAnnouncement(`PAX is now ${next}.`);
    returnTimerRef.current = window.setTimeout(() => {
      setEmotion('idle');
      setAnnouncement('PAX returned to idle.');
      returnTimerRef.current = null;
    }, 2300);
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
    <div ref={pageRef} className={styles.page} data-landing-root="true" data-scroll-progress="0.000">
      <LiquidWordLoader
        word="causalchain"
        cursors={3}
        textColor="#08090D"
        liquidColor="#B8F2D6"
      />
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <SiteNav
        items={NAV_ITEMS}
        ctaLabel="Open Live Console"
        live={liveReady}
        onCtaAttention={setCtaHovered}
      />

      <main id="main-content">
        <section
          ref={trackRef}
          className={`${styles.storyTrack} ${reducedMotion ? styles.storyTrackReduced : ''}`}
          aria-labelledby="hero-title"
        >
          <div className={styles.stickyStage}>
            <div className={styles.stageInner}>
              <GridPulse
                className={styles.heroPulseGrid}
                cell={26}
                reach={2.4}
                ambient={2}
                maxLit={150}
                hueTop={162}
                hueSpan={84}
                waves={1}
              />
              <div className={styles.coordinateLines} aria-hidden="true">
                <span className={styles.coordLineH} />
                <span className={styles.coordLineV} />
              </div>

              <div ref={wordmarkBandRef} className={styles.wordmarkBand}>
                <h1 ref={wordmarkRef} id="hero-title" className={styles.displayWordmark} translate="no">
                  CAUSALCHAIN
                </h1>
              </div>

              <div className={styles.heroGrid}>
                <div ref={heroCopyRef} className={styles.copyColumn} data-grid-avoid>
                  <div className={styles.copyHeader}>
                    <p className={styles.tagline}>Every failure leaves a trail.</p>
                    <p className={styles.supporting}>
                      Trace shipment disruptions across scanner, queue, worker, and database —
                      with live API, PostgreSQL, and Redis health.
                    </p>
                  </div>

                  <div className={styles.actions}>
                    <Link
                      href="/console"
                      className={styles.primaryCta}
                      onMouseEnter={() => setCtaHovered(true)}
                      onMouseLeave={() => setCtaHovered(false)}
                      onFocus={() => setCtaHovered(true)}
                      onBlur={() => setCtaHovered(false)}
                    >
                      Open Live Console
                    </Link>
                    <a
                      href="#how-it-works"
                      className={styles.secondaryCta}
                      onClick={handleHowItWorksClick}
                    >
                      How it works
                    </a>
                  </div>

                  <div
                    className={styles.heroPulse}
                    data-live-status={liveReady === null ? 'unknown' : liveReady ? 'ready' : 'degraded'}
                  >
                    <span
                      className={`${styles.pulseDot} ${
                        liveReady === true
                          ? styles.pulseDotOk
                          : liveReady === false
                            ? styles.pulseDotWarn
                            : ''
                      }`}
                      aria-hidden="true"
                    />
                    <span className={styles.heroPulseText}>
                      {liveReady === null
                        ? 'Checking live infrastructure'
                        : liveReady
                          ? 'PostgreSQL & Redis live now'
                          : 'Live checks unavailable or degraded'}
                    </span>
                    <Link href="/console" className={styles.heroPulseLink}>
                      Inspect status →
                    </Link>
                  </div>
                </div>

                <div
                  className={styles.stageColumn}
                  data-testid="pax-stage"
                  data-pax-emotion={mood}
                  data-webgl-ready={webglReady ? 'true' : 'false'}
                >
                  <div className={styles.paxSpotlight} aria-hidden="true" />
                  <div className={styles.paxGroundShadow} aria-hidden="true" />
                  <div className={styles.paxSpeech} aria-hidden="true">
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.span
                        key={mood}
                        initial={{ opacity: 0, y: 8, scale: 0.9 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -6, scale: 0.94 }}
                        transition={{ duration: reducedMotion ? 0 : 0.18 }}
                      >
                        {PAX_LINES[mood]}
                      </motion.span>
                    </AnimatePresence>
                  </div>
                  {/* Lightweight SVG poster renders on first paint so PAX is never blank */}
                  <div
                    className={`${styles.posterLayer} ${webglAvailable && webglReady ? styles.posterHidden : ''}`}
                    data-testid={webglAvailable ? 'pax-poster' : 'pax-fallback'}
                  >
                    <PaxFallbackSvg
                      emotion={mood}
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
                            emotion={mood}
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
                        aria-label={`Interact with PAX (currently ${mood})`}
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
                    This animation illustrates the shipment path across scanner, Redis queue,
                    background worker, PostgreSQL, and tracking API. No live shipment traffic is
                    shown here; current service readiness is available in the Live Console.
                  </p>
                  <Link href="/console" className={styles.journeyLink}>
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
                This section illustrates the shipment path across scanner, Redis queue,
                background worker, PostgreSQL, and tracking API. No live shipment traffic is shown
                here; current API, PostgreSQL, and Redis health lives in the Live Console. Motion
                transitions are reduced according to your system preference.
              </p>
              <Link href="/console" className={styles.journeyLink}>
                Open Live Console
              </Link>
            </div>
          </section>
        )}

        <section
          id="how-it-works"
          className={styles.howItWorks}
          aria-labelledby="how-heading"
          data-topbar-bg="#F4FBF7"
          data-topbar-ink="#10241C"
          data-topbar-border="rgba(16, 36, 28, 0.22)"
        >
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
              <SpotlightCard>
                <div className={styles.stepTop}>
                  <span className={styles.stepNumber} aria-hidden="true">01</span>
                  <span className={styles.stepStatus} data-status="live">Available now</span>
                </div>
                <h3 className={styles.stepTitle}>Live health console</h3>
                <p className={styles.stepText}>
                  Monitors real API, PostgreSQL, and Redis readiness with explicit healthy, degraded,
                  stale, and disconnected states.
                </p>
                <Link href="/console" className={styles.stepLink}>
                  See live health →
                </Link>
              </SpotlightCard>
              <SpotlightCard>
                <div className={styles.stepTop}>
                  <span className={styles.stepNumber} aria-hidden="true">02</span>
                  <span className={styles.stepStatus} data-status="live">Available now</span>
                </div>
                <h3 className={styles.stepTitle}>Failure path tracing</h3>
                <p className={styles.stepText}>
                  Compare an accepted scan with the published event, worker probe and customer tracking history.
                </p>
              </SpotlightCard>
              <SpotlightCard>
                <div className={styles.stepTop}>
                  <span className={styles.stepNumber} aria-hidden="true">03</span>
                  <span className={styles.stepStatus} data-status="live">Available now</span>
                </div>
                <h3 className={styles.stepTitle}>Human review</h3>
                <p className={styles.stepText}>
                  Review a proposal and export the evidence. Decisions stay in your browser. Only an operator can carry out a change.
                </p>
              </SpotlightCard>
            </ol>
          </div>
        </section>
        <JourneyScenes />
      </main>

      <footer
        className={styles.footerSection}
        data-topbar-bg="#0d5a66"
        data-topbar-ink="#EAF7F8"
        data-topbar-border="rgba(255, 255, 255, 0.22)"
      >
        <LazyFloatPool
          className={styles.footerPool}
          height="clamp(360px, 58svh, 620px)"
          resolution={256}
          interactive
          touch="scroll"
        />
        <div className={styles.footerScrim} aria-hidden="true" />
        <div className={styles.footerContent}>
          <div className={styles.footerBrand}>
            <Link href="/" className={styles.footerBrandLink}>
              <CausalMark size={22} />
              <span translate="no">CAUSALCHAIN</span>
            </Link>
            <p className={styles.footerTagline}>
              Evidence-backed incident investigation — the trail is always in the water.
            </p>
          </div>
          <nav className={styles.footerNav} aria-label="Footer navigation">
            <Link href="/track" className={styles.footerLink}>
              Track shipment
            </Link>
            <Link href="/console" className={styles.footerLink}>
              Live Console
            </Link>
            <a href="#how-it-works" className={styles.footerLink} onClick={handleHowItWorksClick}>
              How it works
            </a>
          </nav>
          <div className={styles.footerMeta}>
            <span>Typography: Bricolage Grotesque, Inter &amp; JetBrains Mono (SIL OFL 1.1)</span>
            <span>Pool: Lazy Float Pool (21st.dev) · Nav &amp; input motion: Skiper UI</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
