'use client';

import Link from '@/compat/next-link';
import { CausalMark } from '../shared/CausalMark';
import { useEffect, useRef, useState } from 'react';
import { EvidencePipeline3D } from './EvidencePipeline3D';
import { GridPulse } from './GridPulse';
import { HangingCausalBoard } from './HangingCausalBoard';
import styles from './JourneyScenes.module.css';

interface LivePulse {
  ready: boolean | null;
  postgres: string;
  redis: string;
}

function useLivePulse(): LivePulse {
  const [pulse, setPulse] = useState<LivePulse>({
    ready: null,
    postgres: '—',
    redis: '—',
  });

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch('/api/v1/system/status', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error('Status unavailable');
        const data = await res.json();
        setPulse({
          ready: Boolean(data.ready),
          postgres: String(data.dependencies?.postgres?.status ?? 'unknown'),
          redis: String(data.dependencies?.redis?.status ?? 'unknown'),
        });
      } catch {
        if (!controller.signal.aborted) setPulse({ready:false, postgres:'unknown', redis:'unknown'});
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 10000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);

  return pulse;
}

function useSceneReveal() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            observer.disconnect();
          }
        }
      },
      { threshold: 0.18, rootMargin: '0px 0px -40px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return { ref, visible };
}

const SCENE_TOPBAR = {
  coral: { bg: '#FF8A75', ink: '#33110C', border: 'rgba(51, 17, 12, 0.32)' },
  lavender: { bg: '#DCD2FF', ink: '#241748', border: 'rgba(36, 23, 72, 0.28)' },
  sky: { bg: '#B7E2FB', ink: '#0E2B45', border: 'rgba(14, 43, 69, 0.28)' },
  midnight: { bg: '#0C1220', ink: '#EEF2F7', border: '#25324B' },
} as const;

function useAdaptiveTopbar() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('[data-landing-root]');
    if (!root) return;
    const sections = Array.from(
      document.querySelectorAll<HTMLElement>('[data-topbar-bg]'),
    );
    if (sections.length === 0) return;

    let raf = 0;
    const sync = () => {
      raf = 0;
      const threshold = window.innerHeight * 0.35;
      let active: HTMLElement | null = null;
      for (const section of sections) {
        const rect = section.getBoundingClientRect();
        if (rect.top <= threshold && rect.bottom > 80) {
          active = section;
        }
      }
      if (active) {
        root.style.setProperty('--topbar-bg', active.dataset.topbarBg || '');
        root.style.setProperty('--topbar-ink', active.dataset.topbarInk || '');
        root.style.setProperty('--topbar-border', active.dataset.topbarBorder || '');
      } else {
        root.style.removeProperty('--topbar-bg');
        root.style.removeProperty('--topbar-ink');
        root.style.removeProperty('--topbar-border');
      }
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);
}

export function JourneyScenes() {
  useAdaptiveTopbar();
  const pulse = useLivePulse();
  const failure = useSceneReveal();
  const evidence = useSceneReveal();
  const causal = useSceneReveal();
  const handoff = useSceneReveal();

  return (
    <>
      {/* Scene 03 — Coral: the moment movement stops */}
      <section
        id="disruption"
        className={`${styles.scene} ${styles.sceneCoral}`}
        aria-labelledby="scene-failure-title"
        data-topbar-bg={SCENE_TOPBAR.coral.bg}
        data-topbar-ink={SCENE_TOPBAR.coral.ink}
        data-topbar-border={SCENE_TOPBAR.coral.border}
      >
        <GridPulse
          className={styles.scenePulse}
          cell={28}
          reach={2.6}
          ambient={2}
          maxLit={170}
          waves={2}
        />
        <div ref={failure.ref} className={`${styles.sceneInner} ${failure.visible ? styles.revealed : ''}`}>
          <div className={styles.sceneCopy} data-grid-avoid>
            <span className={styles.sceneIndex}>02 / DISRUPTION</span>
            <h2 id="scene-failure-title" className={styles.sceneTitle}>
              When a shipment stops moving, every second counts.
            </h2>
            <p className={styles.sceneText}>
              A scan is accepted, but the tracking view still shows the previous facility. The
              failure is rarely a single broken service — it is the gap between systems.
            </p>
            <div className={styles.sequenceCompare} aria-label="Illustrative sequence comparison">
              <div className={styles.compareCell}>
                <span className={styles.compareLabel}>Accepted scan</span>
                <strong className={styles.compareNumber}>#03</strong>
                <span className={styles.compareMeta}>IN TRANSIT · BLR</span>
              </div>
              <span className={styles.compareArrow} aria-hidden="true">→</span>
              <div className={`${styles.compareCell} ${styles.compareStalled}`}>
                <span className={styles.compareLabel}>Projected view</span>
                <strong className={styles.compareNumber}>#02</strong>
                <span className={styles.compareMeta}>PICKED UP · DEL</span>
              </div>
              <span className={styles.lagPill}>1 event lag</span>
            </div>
            <span className={styles.illustrativeNote}>
              Illustrative disruption — not a live incident
            </span>
          </div>
          <div className={styles.sceneArt} aria-hidden="true">
            <svg viewBox="0 0 460 300" fill="none" className={styles.routeSvg}>
              <path
                d="M32 220 C120 220 150 90 235 90 S330 170 428 170"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeDasharray="7 9"
                opacity="0.42"
              />
              <circle cx="60" cy="213" r="11" fill="currentColor" opacity="0.85" />
              <circle cx="235" cy="90" r="11" fill="currentColor" opacity="0.85" />
              <circle cx="385" cy="165" r="18" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
              <circle cx="385" cy="165" r="7" fill="currentColor" />
              <rect x="330" y="196" width="112" height="42" rx="10" fill="currentColor" opacity="0.1" />
              <text x="386" y="222" textAnchor="middle" fontSize="12" fontFamily="var(--font-mono)" fill="currentColor">
                PAUSED
              </text>
            </svg>
          </div>
        </div>
      </section>

      {/* Scene 04 — Lavender: evidence-backed claims */}
      <section
        id="evidence"
        className={`${styles.scene} ${styles.sceneLavender}`}
        aria-labelledby="scene-evidence-title"
        data-topbar-bg={SCENE_TOPBAR.lavender.bg}
        data-topbar-ink={SCENE_TOPBAR.lavender.ink}
        data-topbar-border={SCENE_TOPBAR.lavender.border}
      >
        <EvidencePipeline3D revealed={evidence.visible} revealRef={evidence.ref} />
      </section>

      {/* Scene 05 — Sky blue: causal chain */}
      <section
        id="causal-chain"
        className={`${styles.scene} ${styles.sceneSky}`}
        aria-labelledby="scene-causal-title"
        data-topbar-bg={SCENE_TOPBAR.sky.bg}
        data-topbar-ink={SCENE_TOPBAR.sky.ink}
        data-topbar-border={SCENE_TOPBAR.sky.border}
      >
        <GridPulse
          className={styles.scenePulse}
          cell={28}
          reach={2.6}
          ambient={2}
          maxLit={170}
          hueTop={196}
          hueSpan={118}
          waves={2}
        />
        <div ref={causal.ref} className={`${styles.sceneInner} ${causal.visible ? styles.revealed : ''}`}>
          <div className={styles.sceneCopy} data-grid-avoid>
            <span className={styles.sceneIndex}>04 / CAUSAL CHAIN</span>
            <h2 id="scene-causal-title" className={styles.sceneTitle}>
              Recent changes are suspects, never automatic conclusions.
            </h2>
            <p className={styles.sceneText}>
              CausalChain separates symptom, proximate failure, trigger, and latent defect — then
              tests competing hypotheses against the same evidence before proposing anything.
            </p>
            <span className={styles.illustrativeNote}>
              Illustration · possible failure chain
            </span>
          </div>
          <div className={styles.sceneArt}>
            <HangingCausalBoard />
          </div>
        </div>
      </section>

      {/* Scene 06 — Midnight: handoff to the real console */}
      <section
        className={`${styles.scene} ${styles.sceneMidnight}`}
        aria-labelledby="scene-console-title"
        data-topbar-bg={SCENE_TOPBAR.midnight.bg}
        data-topbar-ink={SCENE_TOPBAR.midnight.ink}
        data-topbar-border={SCENE_TOPBAR.midnight.border}
      >
        <div ref={handoff.ref} className={`${styles.sceneInner} ${handoff.visible ? styles.revealed : ''}`}>
          <div className={styles.sceneCopy}>
            <span className={styles.sceneIndex}>05 / LIVE SYSTEM</span>
            <h2 id="scene-console-title" className={styles.sceneTitle}>
              Leave the illustration. Inspect the real system.
            </h2>
            <p className={styles.sceneText}>
              {'The Live Console shows PostgreSQL and Redis readiness and the pipeline evidence for each shipment.'}
            </p>
            <div className={styles.pulseRow}>
              <span className={`${styles.pulseDot} ${pulse.ready === true ? styles.pulseOk : pulse.ready === false ? styles.pulseWarn : ''}`} aria-hidden="true" />
              <span>
                {pulse.ready === null
                  ? 'Checking live infrastructure…'
                  : pulse.ready
                    ? 'PostgreSQL & Redis responding now'
                    : 'Live checks unavailable or degraded'}
              </span>
              {pulse.ready !== null && (
                <span className={styles.pulseMeta}>
                  PG {pulse.postgres} · Redis {pulse.redis}
                </span>
              )}
            </div>
            <div className={styles.midnightActions}>
              <Link href="/console" className={styles.midnightPrimary}>
                <CausalMark size={18} />
                Open Live Console
              </Link>
              <Link href="/track" className={styles.midnightSecondary}>
                Track a shipment
              </Link>
            </div>
          </div>
          <div className={styles.sceneArt} aria-hidden="true">
            <div className={styles.consolePreview}>
              <div className={styles.consolePreviewBar}>
                <span className={styles.previewDot} />
                <span className={styles.previewDot} />
                <span className={styles.previewDot} />
                <span className={styles.previewTitle}>causalchain · operator console</span>
              </div>
              <div className={styles.consolePreviewBody}>
                <div className={styles.previewLine}><span>PostgreSQL</span><span>{pulse.postgres}</span></div>
                <div className={styles.previewLine}><span>Redis stream</span><span>{pulse.redis}</span></div>
                <div className={styles.previewLine}><span>Service checks</span><span>{pulse.ready === null ? "Checking…" : pulse.ready ? "Ready" : "Check console"}</span></div>
                <div className={styles.previewDivider} />
                <div className={styles.previewLine}><span>Investigation tools</span><span>Read-only</span></div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
