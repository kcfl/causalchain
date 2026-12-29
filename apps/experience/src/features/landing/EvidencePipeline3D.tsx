'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import styles from './EvidencePipeline3D.module.css';

interface PipelineStage {
  id: 'scanner' | 'outbox' | 'redis' | 'projection';
  step: string;
  label: string;
  healthyNote: string;
  brokenNote: string;
  focusRows: string[];
}

const STAGES: readonly PipelineStage[] = [
  {
    id: 'scanner',
    step: '01',
    label: 'Scanner',
    healthyNote: 'Accepts scan #3 into shipment_events and writes shipment_outbox in one transaction.',
    brokenNote: 'Scan rejected or never ingested — no authoritative event_id exists yet.',
    focusRows: ['event_id', 'correlation_id'],
  },
  {
    id: 'outbox',
    step: '02',
    label: 'Outbox',
    healthyNote: 'Outbox publisher claims the row and marks status PUBLISHED with stream_message_id.',
    brokenNote: 'Outbox row stays PENDING (publisher stopped or lagging) before reaching Redis.',
    focusRows: ['outbox.status', 'correlation_id'],
  },
  {
    id: 'redis',
    step: '03',
    label: 'Redis stream',
    healthyNote: 'Entry sits in causalchain:shipments:v1 for consumer group tracking-projector-v1.',
    brokenNote: 'Stream entry published, but consumer group lag grows because worker stopped reading.',
    focusRows: ['stream', 'outbox.status'],
  },
  {
    id: 'projection',
    step: '04',
    label: 'Projection',
    healthyNote: 'Worker commits sequence #3 to tracking_projections so customer tracking matches.',
    brokenNote: 'Projection remains pinned at #2 while accepted is #3 — 1 event lag visible.',
    focusRows: ['projection.lag', 'event_id'],
  },
];

interface EvidencePipeline3DProps {
  revealed: boolean;
  revealRef: React.RefObject<HTMLDivElement | null>;
}

export function EvidencePipeline3D({ revealed, revealRef }: EvidencePipeline3DProps) {
  const reducedMotion = useReducedMotion();
  const [activeIdx, setActiveIdx] = useState<number>(3);
  const [simulateBreak, setSimulateBreak] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const slabRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const cardFaceRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Smooth spring physics for the right-hand 3D telemetry slab
  const physicsRef = useRef({
    rx: 2,
    ry: -4,
    vrx: 0,
    vry: 0,
    targetRx: 2,
    targetRy: -4,
    z: 0,
    vz: 0,
    targetZ: 0,
    dragging: false,
    startX: 0,
    startY: 0,
  });
  const wakeRef = useRef<(() => void) | null>(null);
  const reducedRef = useRef(reducedMotion);

  useEffect(() => {
    reducedRef.current = reducedMotion;
    wakeRef.current?.();
  }, [reducedMotion]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    let visible = true;
    let raf = 0;
    let lastTime = performance.now();

    const applySlab = () => {
      const p = physicsRef.current;
      if (slabRef.current) {
        slabRef.current.style.transform = `translateZ(${p.z.toFixed(2)}px) rotateX(${p.rx.toFixed(2)}deg) rotateY(${p.ry.toFixed(2)}deg)`;
      }
      if (shadowRef.current) {
        const sx = 8 - p.ry * 0.9;
        const sy = 16 + p.rx * 0.9 + p.z * 0.3;
        shadowRef.current.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, -36px)`;
      }
    };

    const tick = (now: number) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const p = physicsRef.current;
      if (reducedRef.current) {
        p.rx = 0;
        p.ry = 0;
        p.z = 0;
        p.vrx = p.vry = p.vz = 0;
        applySlab();
        return;
      }

      const stiff = p.dragging ? 220 : 120;
      const damp = p.dragging ? 20 : 13;

      p.vrx += (p.targetRx - p.rx) * stiff * dt - p.vrx * damp * dt;
      p.vry += (p.targetRy - p.ry) * stiff * dt - p.vry * damp * dt;
      p.vz += (p.targetZ - p.z) * 140 * dt - p.vz * 15 * dt;

      p.rx += p.vrx * dt;
      p.ry += p.vry * dt;
      p.z += p.vz * dt;

      applySlab();

      const settled =
        !p.dragging &&
        Math.abs(p.targetRx - p.rx) < 0.04 &&
        Math.abs(p.targetRy - p.ry) < 0.04 &&
        Math.abs(p.targetZ - p.z) < 0.05 &&
        Math.abs(p.vrx) < 0.05 &&
        Math.abs(p.vry) < 0.05 &&
        Math.abs(p.vz) < 0.05;

      if (!settled) {
        raf = requestAnimationFrame(tick);
      }
    };

    const wake = () => {
      if (!visible || document.hidden) return;
      if (!raf) {
        lastTime = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };
    wakeRef.current = wake;

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry?.isIntersecting ?? true;
        if (visible) wake();
      },
      { threshold: 0.08 },
    );
    io.observe(stageEl);

    const onVisibility = () => {
      if (!document.hidden && visible) wake();
    };
    document.addEventListener('visibilitychange', onVisibility);

    applySlab();
    wake();

    return () => {
      wakeRef.current = null;
      cancelAnimationFrame(raf);
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const kickSlab = (vrx = -38, vry = 52) => {
    if (reducedRef.current) return;
    const p = physicsRef.current;
    p.vrx += vrx;
    p.vry += vry;
    p.vz += 45;
    wakeRef.current?.();
  };

  const selectStage = (idx: number) => {
    setActiveIdx(idx);
    kickSlab(idx % 2 === 0 ? -36 : 32, (idx - 1.5) * 34);
  };

  const handleNodePointerMove = (_idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (reducedRef.current) return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    el.style.setProperty('--ny', `${(nx * 14).toFixed(1)}deg`);
    el.style.setProperty('--nx', `${(-ny * 12).toFixed(1)}deg`);
    el.style.setProperty('--gx', `${(((nx + 1) / 2) * 100).toFixed(0)}%`);
    el.style.setProperty('--gy', `${(((ny + 1) / 2) * 100).toFixed(0)}%`);
  };

  const handleNodePointerLeave = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.currentTarget.style.setProperty('--nx', '0deg');
    e.currentTarget.style.setProperty('--ny', '0deg');
  };

  const handleNodeKeyDown = (idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = (idx + 1) % STAGES.length;
      selectStage(next);
      nodeRefs.current[next]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = (idx - 1 + STAGES.length) % STAGES.length;
      selectStage(prev);
      nodeRefs.current[prev]?.focus();
    }
  };

  const handleSlabPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = physicsRef.current;
    p.dragging = true;
    p.startX = e.clientX;
    p.startY = e.clientY;
    p.targetZ = 18;
    wakeRef.current?.();
  };

  const handleSlabPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    cardFaceRef.current?.style.setProperty('--gx', `${(((nx + 1) / 2) * 100).toFixed(1)}%`);
    cardFaceRef.current?.style.setProperty('--gy', `${(((ny + 1) / 2) * 100).toFixed(1)}%`);

    if (reducedRef.current) return;
    const p = physicsRef.current;
    if (p.dragging) {
      const dx = Math.max(-90, Math.min(90, e.clientX - p.startX));
      const dy = Math.max(-70, Math.min(70, e.clientY - p.startY));
      p.targetRy = (dx / 90) * 18;
      p.targetRx = -(dy / 70) * 14;
    } else {
      p.targetRy = Math.max(-1, Math.min(1, nx)) * 9;
      p.targetRx = Math.max(-1, Math.min(1, ny)) * -7;
      p.targetZ = 8;
    }
    wakeRef.current?.();
  };

  const handleSlabPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = physicsRef.current;
    if (!p.dragging) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture was already released.
    }
    p.dragging = false;
    p.targetRx = 2;
    p.targetRy = -4;
    p.targetZ = 0;
    wakeRef.current?.();
  };

  const handleSlabPointerLeave = () => {
    const p = physicsRef.current;
    if (p.dragging) return;
    p.targetRx = 2;
    p.targetRy = -4;
    p.targetZ = 0;
    wakeRef.current?.();
  };

  const stage = STAGES[activeIdx];
  const breakAtIdx = simulateBreak ? activeIdx : null;

  const isStageBroken = (idx: number) => breakAtIdx !== null && idx === breakAtIdx;
  const isStageReached = (idx: number) =>
    breakAtIdx === null ? idx <= activeIdx : idx < breakAtIdx;

  // Derive illustrative telemetry values consistently for the selected stage & break mode
  const rowValues = (() => {
    if (breakAtIdx === 0) {
      return {
        eventId: 'none (rejected)',
        correlationId: 'request-scoped',
        outboxStatus: 'NOT WRITTEN',
        stream: '—',
        projectionLag: 'no record',
        pill: 'unaccepted',
      };
    }
    if (breakAtIdx === 1) {
      return {
        eventId: 'linked (#03)',
        correlationId: 'shared',
        outboxStatus: 'PENDING (attempts: 0)',
        stream: 'not published yet',
        projectionLag: '1 event (awaiting pub)',
        pill: 'outbox_pending',
      };
    }
    if (breakAtIdx === 2 || breakAtIdx === 3) {
      return {
        eventId: 'linked (#03)',
        correlationId: 'shared',
        outboxStatus: 'PUBLISHED',
        stream: 'causalchain:shipments:v1 (lag: 1)',
        projectionLag: '1 event (projected #02)',
        pill: 'lagging',
      };
    }
    return {
      eventId: 'linked (#03)',
      correlationId: 'shared',
      outboxStatus: activeIdx >= 1 ? 'PUBLISHED' : 'PENDING → PUBLISHED',
      stream: 'causalchain:shipments:v1',
      projectionLag: activeIdx === 3 ? '0 events' : '0 events (converged)',
      pill: 'linked',
    };
  })();

  const rows: Array<{ key: string; value: string }> = [
    { key: 'event_id', value: rowValues.eventId },
    { key: 'correlation_id', value: rowValues.correlationId },
    { key: 'outbox.status', value: rowValues.outboxStatus },
    { key: 'stream', value: rowValues.stream },
    { key: 'projection.lag', value: rowValues.projectionLag },
  ];

  return (
    <div ref={revealRef} className={`${styles.sceneGrid} ${revealed ? styles.revealed : ''}`}>
      <div className={styles.copyCol}>
        <span className={styles.sceneIndex}>03 / EVIDENCE</span>
        <h2 id="scene-evidence-title" className={styles.sceneTitle}>
          Every claim points back to observed telemetry.
        </h2>
        <p className={styles.sceneText}>
          Accepted events, transactional outbox state, Redis stream delivery, and projected history
          are joined by shared event and correlation IDs — so an operator can verify the exact
          moment a trail breaks.
        </p>

        <div className={styles.processWrap}>
          <div
            className={styles.processTrack}
            role="group"
            aria-label="Interactive pipeline stages"
            data-testid="evidence-process-3d"
          >
            {STAGES.map((item, idx) => {
              const active = idx === activeIdx;
              const broken = isStageBroken(idx);
              const reached = isStageReached(idx);
              const bridgeLit =
                breakAtIdx === null ? idx < activeIdx : idx < breakAtIdx - 1;
              const bridgeBroken = breakAtIdx !== null && idx === breakAtIdx - 1;

              return (
                <div key={item.id} className={styles.nodeGroup}>
                  <button
                    ref={(el) => {
                      nodeRefs.current[idx] = el;
                    }}
                    type="button"
                    className={styles.nodeBtn}
                    data-stage={item.id}
                    data-active={active ? 'true' : 'false'}
                    data-reached={reached ? 'true' : 'false'}
                    data-broken={broken ? 'true' : undefined}
                    aria-pressed={active}
                    onClick={() => selectStage(idx)}
                    onPointerMove={(e) => handleNodePointerMove(idx, e)}
                    onPointerLeave={handleNodePointerLeave}
                    onKeyDown={(e) => handleNodeKeyDown(idx, e)}
                  >
                    <span className={styles.nodeShadow} aria-hidden="true" />
                    <span className={styles.nodeBase} aria-hidden="true" />
                    <span className={styles.nodeFace}>
                      <span className={styles.nodeDot} aria-hidden="true" />
                      <span>{item.label}</span>
                    </span>
                  </button>

                  {idx < STAGES.length - 1 && (
                    <span
                      className={styles.bridge}
                      data-lit={bridgeLit || bridgeBroken ? 'true' : 'false'}
                      data-broken={bridgeBroken ? 'true' : undefined}
                      aria-hidden="true"
                    >
                      <span className={styles.bridgeFill} />
                      <span className={styles.bridgePulse} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className={styles.controlsBar}>
          <span className={styles.illustrativeNote}>
            Real pipeline stages · illustrative diagram
          </span>
          <button
            type="button"
            className={styles.faultToggle}
            data-testid="evidence-break-toggle"
            data-broken={simulateBreak ? 'true' : 'false'}
            aria-pressed={simulateBreak}
            onClick={() => {
              setSimulateBreak((prev) => !prev);
              kickSlab(28, -42);
            }}
          >
            {simulateBreak ? `Break at ${stage.label} (reset)` : `Test break at ${stage.label}`}
          </button>
        </div>
      </div>

      <div ref={stageRef} className={styles.artCol}>
        <div className={styles.cardStage}>
          <div ref={shadowRef} className={styles.cardShadow} aria-hidden="true" />
          <div
            ref={slabRef}
            className={styles.cardSlab}
            data-testid="evidence-card-3d"
            data-active-stage={stage.id}
            data-broken={simulateBreak ? 'true' : 'false'}
            onPointerDown={handleSlabPointerDown}
            onPointerMove={handleSlabPointerMove}
            onPointerUp={handleSlabPointerUp}
            onPointerCancel={handleSlabPointerUp}
            onPointerLeave={handleSlabPointerLeave}
          >
            <span className={`${styles.slabSlice} ${styles.sliceMid}`} aria-hidden="true" />
            <span className={`${styles.slabSlice} ${styles.sliceBack}`} aria-hidden="true" />

            <div ref={cardFaceRef} className={styles.cardFace}>
              <div className={styles.cardTop}>
                <span className={styles.stageTag}>
                  <span
                    className={styles.stageTagDot}
                    data-broken={simulateBreak ? 'true' : undefined}
                    aria-hidden="true"
                  />
                  <span>
                    {stage.step} · {stage.label.toUpperCase()}
                  </span>
                </span>
                <span
                  className={styles.statusPill}
                  data-broken={simulateBreak ? 'true' : undefined}
                >
                  {rowValues.pill}
                </span>
              </div>

              <div className={styles.cardRows}>
                {rows.map((r) => {
                  const focused = stage.focusRows.includes(r.key);
                  const alerted = simulateBreak && focused;
                  return (
                    <div
                      key={r.key}
                      className={styles.cardRow}
                      data-focus={focused && !alerted ? 'true' : undefined}
                      data-alert={alerted ? 'true' : undefined}
                    >
                      <span>{r.key}</span>
                      <span>{r.value}</span>
                    </div>
                  );
                })}
              </div>

              <p className={styles.cardFoot}>
                {simulateBreak ? stage.brokenNote : stage.healthyNote}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
