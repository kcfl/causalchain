'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import styles from './HangingCausalBoard.module.css';

interface CausalCardData {
  step: string;
  title: string;
  subtitle: string;
  accent: string;
  badge: string;
  signal: string;
  examplePath: string;
}

const CAUSAL_CARDS: readonly CausalCardData[] = [
  {
    step: '01',
    title: 'Symptom',
    subtitle: 'Tracking view trails accepted scans',
    accent: '#0284c7',
    badge: 'Observed',
    signal: 'Customer tracking stops advancing behind newly accepted scanner events.',
    examplePath: 'comparison.accepted_sequence > projected_sequence',
  },
  {
    step: '02',
    title: 'Proximate failure',
    subtitle: 'Projection stops advancing',
    accent: '#d96016',
    badge: 'Observed',
    signal: 'The read projection stays pinned at the previous sequence number.',
    examplePath: 'projection.sequence == 2 · accepted == 3',
  },
  {
    step: '03',
    title: 'Trigger',
    subtitle: 'Consumer group stalled',
    accent: '#b45309',
    badge: 'Suspect',
    signal: 'Coincides with undelivered stream lag — treated as a suspect, not proof.',
    examplePath: 'redis_consumer_group.lag > 0 (group-wide)',
  },
  {
    step: '04',
    title: 'Latent defect',
    subtitle: 'Missing restart recovery',
    accent: '#0e2b45',
    badge: 'Root cause',
    signal: 'Underlying gap that lets a transient stall leave projections behind.',
    examplePath: 'requires worker replay + consumer verification',
  },
];

interface CardPhysics {
  x: number;
  vx: number;
  y: number;
  vy: number;
  rz: number;
  vrz: number;
  rx: number;
  vrx: number;
  ry: number;
  vry: number;
  z: number;
  vz: number;
  baseOffset: number;
  baseRot: number;
}

interface SlotAnchor {
  top: number;
  height: number;
  leftX: number;
  rightX: number;
}

const ROPE_FRACTION_L = 0.08;
const ROPE_FRACTION_R = 0.92;
const EYELET_OFFSET_Y = 12.5;

function makeInitialPhysics(): CardPhysics[] {
  return CAUSAL_CARDS.map((_, i) => ({
    x: i % 2 === 0 ? -5 : 5,
    vx: 0,
    y: 0,
    vy: 0,
    rz: i % 2 === 0 ? -0.6 : 0.6,
    vrz: 0,
    rx: 0,
    vrx: 0,
    ry: 0,
    vry: 0,
    z: 0,
    vz: 0,
    baseOffset: i % 2 === 0 ? -5 : 5,
    baseRot: i % 2 === 0 ? -0.6 : 0.6,
  }));
}

export function HangingCausalBoard() {
  const reducedMotion = useReducedMotion();
  const [flipped, setFlipped] = useState<boolean[]>(() => CAUSAL_CARDS.map(() => false));
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  const boardRef = useRef<HTMLDivElement>(null);
  const assemblyRef = useRef<HTMLDivElement>(null);
  const slotRefs = useRef<Array<HTMLLIElement | null>>([]);
  const pivotRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const shadowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const frontFaceRefs = useRef<Array<HTMLDivElement | null>>([]);
  const backFaceRefs = useRef<Array<HTMLDivElement | null>>([]);

  const svgRef = useRef<SVGSVGElement>(null);
  const vLeftShadowRef = useRef<SVGLineElement>(null);
  const vRightShadowRef = useRef<SVGLineElement>(null);
  const vLeftBodyRef = useRef<SVGLineElement>(null);
  const vRightBodyRef = useRef<SVGLineElement>(null);
  const vLeftSheenRef = useRef<SVGLineElement>(null);
  const vRightSheenRef = useRef<SVGLineElement>(null);
  const pathLeftShadowRef = useRef<SVGPathElement>(null);
  const pathRightShadowRef = useRef<SVGPathElement>(null);
  const pathLeftBodyRef = useRef<SVGPathElement>(null);
  const pathRightBodyRef = useRef<SVGPathElement>(null);
  const pathLeftSheenRef = useRef<SVGPathElement>(null);
  const pathRightSheenRef = useRef<SVGPathElement>(null);
  const knotLeftShadowRef = useRef<SVGCircleElement>(null);
  const knotRightShadowRef = useRef<SVGCircleElement>(null);
  const knotLeftRef = useRef<SVGCircleElement>(null);
  const knotRightRef = useRef<SVGCircleElement>(null);

  const physicsRef = useRef<CardPhysics[]>(makeInitialPhysics());
  const boardTiltRef = useRef({ rx: 0, ry: 0, vrx: 0, vry: 0, targetRx: 0, targetRy: 0 });
  const hoveredRef = useRef<number | null>(null);
  const dragRef = useRef<{
    idx: number;
    pointerId: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const layoutRef = useRef<{ width: number; height: number; slots: SlotAnchor[] }>({
    width: 472,
    height: 460,
    slots: [],
  });
  const reducedRef = useRef(reducedMotion);
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    hoveredRef.current = hoveredIdx;
    wakeRef.current?.();
  }, [hoveredIdx]);

  useEffect(() => {
    reducedRef.current = reducedMotion;
    wakeRef.current?.();
  }, [reducedMotion]);

  useEffect(() => {
    const board = boardRef.current;
    const svg = svgRef.current;
    if (!board || !svg) return;

    const measure = () => {
      const bw = board.clientWidth;
      const bh = board.clientHeight;
      if (bw <= 0 || bh <= 0) return;
      svg.setAttribute('viewBox', `0 0 ${bw} ${bh}`);
      const bRect = board.getBoundingClientRect();
      const scaleX = bRect.width > 0 ? bw / bRect.width : 1;
      const scaleY = bRect.height > 0 ? bh / bRect.height : 1;
      const slots: SlotAnchor[] = slotRefs.current.map((slot) => {
        if (!slot) {
          return { top: 0, height: 82, leftX: bw * ROPE_FRACTION_L, rightX: bw * ROPE_FRACTION_R };
        }
        const sRect = slot.getBoundingClientRect();
        const left = (sRect.left - bRect.left) * scaleX;
        const width = sRect.width * scaleX;
        return {
          top: (sRect.top - bRect.top) * scaleY,
          height: sRect.height * scaleY,
          leftX: left + width * ROPE_FRACTION_L,
          rightX: left + width * ROPE_FRACTION_R,
        };
      });
      layoutRef.current = { width: bw, height: bh, slots };
      renderCords();
    };

    const setLine = (
      el: SVGLineElement | null,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      ox = 0,
      oy = 0,
    ) => {
      if (!el) return;
      el.setAttribute('x1', (x1 + ox).toFixed(1));
      el.setAttribute('y1', (y1 + oy).toFixed(1));
      el.setAttribute('x2', (x2 + ox).toFixed(1));
      el.setAttribute('y2', (y2 + oy).toFixed(1));
    };

    const renderCords = () => {
      const { width: bw, slots } = layoutRef.current;
      if (slots.length === 0) return;
      const cards = physicsRef.current;
      const anchorX = bw / 2;
      const anchorY = 15;

      const leftPts: Array<[number, number]> = [];
      const rightPts: Array<[number, number]> = [];

      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i];
        const c = cards[i];
        const rad = (c.rz * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const cx = (s.leftX + s.rightX) / 2 + c.x;
        const cy = s.top + s.height / 2 + c.y;
        const halfSpan = (s.rightX - s.leftX) / 2;
        const ey = -s.height / 2 + EYELET_OFFSET_Y;

        // Rotate eyelet coords around card center to track swing accurately.
        const lx = cx - halfSpan * cos - ey * sin;
        const ly = cy - halfSpan * sin + ey * cos;
        const rx = cx + halfSpan * cos - ey * sin;
        const ry = cy + halfSpan * sin + ey * cos;
        leftPts.push([lx, ly]);
        rightPts.push([rx, ry]);
      }

      const lastSlot = slots[slots.length - 1];
      const lastCard = cards[cards.length - 1];
      const tailLen = 22;
      const lEndX = leftPts[leftPts.length - 1][0] + lastCard.x * 0.25 + Math.sin((lastCard.rz * Math.PI) / 180) * 14;
      const lEndY = lastSlot.top + lastSlot.height + lastCard.y + tailLen;
      const rEndX = rightPts[rightPts.length - 1][0] + lastCard.x * 0.25 + Math.sin((lastCard.rz * Math.PI) / 180) * 14;
      const rEndY = lastSlot.top + lastSlot.height + lastCard.y + tailLen;
      leftPts.push([lEndX, lEndY]);
      rightPts.push([rEndX, rEndY]);

      // V-arms from anchor pin to Card 01 grommets
      setLine(vLeftShadowRef.current, anchorX, anchorY, leftPts[0][0], leftPts[0][1], 5, 6);
      setLine(vRightShadowRef.current, anchorX, anchorY, rightPts[0][0], rightPts[0][1], 5, 6);
      setLine(vLeftBodyRef.current, anchorX, anchorY, leftPts[0][0], leftPts[0][1]);
      setLine(vRightBodyRef.current, anchorX, anchorY, rightPts[0][0], rightPts[0][1]);
      setLine(vLeftSheenRef.current, anchorX, anchorY, leftPts[0][0], leftPts[0][1], -0.6, -0.4);
      setLine(vRightSheenRef.current, anchorX, anchorY, rightPts[0][0], rightPts[0][1], -0.6, -0.4);

      const toPath = (pts: Array<[number, number]>, ox = 0, oy = 0) =>
        pts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${(pt[0] + ox).toFixed(1)} ${(pt[1] + oy).toFixed(1)}`).join(' ');

      pathLeftShadowRef.current?.setAttribute('d', toPath(leftPts, 5, 6));
      pathRightShadowRef.current?.setAttribute('d', toPath(rightPts, 5, 6));
      pathLeftBodyRef.current?.setAttribute('d', toPath(leftPts));
      pathRightBodyRef.current?.setAttribute('d', toPath(rightPts));
      pathLeftSheenRef.current?.setAttribute('d', toPath(leftPts, -0.6, -0.4));
      pathRightSheenRef.current?.setAttribute('d', toPath(rightPts, -0.6, -0.4));

      const setCircle = (el: SVGCircleElement | null, x: number, y: number) => {
        if (!el) return;
        el.setAttribute('cx', x.toFixed(1));
        el.setAttribute('cy', y.toFixed(1));
      };
      setCircle(knotLeftShadowRef.current, lEndX + 4, lEndY + 5);
      setCircle(knotRightShadowRef.current, rEndX + 4, rEndY + 5);
      setCircle(knotLeftRef.current, lEndX, lEndY);
      setCircle(knotRightRef.current, rEndX, rEndY);
    };

    const applyTransforms = () => {
      const bt = boardTiltRef.current;
      if (assemblyRef.current) {
        assemblyRef.current.style.transform = `rotateX(${bt.rx.toFixed(2)}deg) rotateY(${bt.ry.toFixed(2)}deg)`;
      }

      const cards = physicsRef.current;
      for (let i = 0; i < cards.length; i += 1) {
        const c = cards[i];
        const pivot = pivotRefs.current[i];
        if (pivot) {
          pivot.style.transform = `translate3d(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px, ${c.z.toFixed(2)}px) rotateZ(${c.rz.toFixed(2)}deg) rotateX(${c.rx.toFixed(2)}deg) rotateY(${c.ry.toFixed(2)}deg)`;
        }
        const shadow = shadowRefs.current[i];
        if (shadow) {
          const sx = 6 + c.x * 0.9 + c.ry * 0.45 + c.z * 0.25;
          const sy = 12 + c.y * 0.7 - c.rx * 0.35 + c.z * 0.35;
          const op = Math.max(0.11, Math.min(0.28, 0.17 + c.z * 0.002));
          shadow.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, -34px) rotateZ(${c.rz.toFixed(2)}deg)`;
          shadow.style.opacity = op.toFixed(3);
        }
      }
      renderCords();
    };

    let visible = true;
    let raf = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    const step = (now: number) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const calm = reducedRef.current;
      elapsed += dt;

      // Global board perspective tilt toward cursor
      const bt = boardTiltRef.current;
      const bStiff = 70;
      const bDamp = 10;
      bt.vrx += ((calm ? 0 : bt.targetRx) - bt.rx) * bStiff * dt - bt.vrx * bDamp * dt;
      bt.vry += ((calm ? 0 : bt.targetRy) - bt.ry) * bStiff * dt - bt.vry * bDamp * dt;
      bt.rx += bt.vrx * dt;
      bt.ry += bt.vry * dt;

      const cards = physicsRef.current;
      const activeDrag = dragRef.current;
      const hovered = hoveredRef.current;

      for (let i = 0; i < cards.length; i += 1) {
        const c = cards[i];
        const isDragging = activeDrag?.idx === i;
        const isHovered = hovered === i;

        if (calm) {
          c.x = c.baseOffset;
          c.y = 0;
          c.rz = c.baseRot;
          c.rx = 0;
          c.ry = 0;
          c.z = isHovered ? 12 : 0;
          c.vx = c.vy = c.vrz = c.vrx = c.vry = c.vz = 0;
          continue;
        }

        // Gentle counter-phased breeze sway
        const phase = i * 1.15;
        const breezeX = Math.sin(elapsed * 0.95 + phase) * (2.6 + i * 0.7);
        const breezeRz = Math.sin(elapsed * 0.95 + phase - 0.5) * (0.45 + i * 0.14);
        const breezeRy = Math.cos(elapsed * 0.65 + phase) * 1.8;

        // Coupled-pendulum pull from neighbors
        const prev = i > 0 ? cards[i - 1] : null;
        const next = i < cards.length - 1 ? cards[i + 1] : null;
        const neighborX = ((prev ? prev.x - prev.baseOffset : 0) * 0.36) + ((next ? next.x - next.baseOffset : 0) * 0.28);
        const neighborY = ((prev ? prev.y : 0) * 0.28) + ((next ? next.y : 0) * 0.22);

        let targetX = c.baseOffset + breezeX + neighborX;
        let targetY = neighborY;
        let targetRz = c.baseRot + breezeRz + neighborX * 0.09;
        let targetRx = isHovered ? -bt.targetRx * 0.45 : 0;
        let targetRy = breezeRy + (isHovered ? bt.targetRy * 0.85 : bt.targetRy * 0.2);
        let targetZ = isDragging ? 38 : isHovered ? 20 : 0;

        if (isDragging && activeDrag) {
          targetX = c.baseOffset + activeDrag.dx;
          targetY = activeDrag.dy;
          targetRz = c.baseRot + Math.max(-14, Math.min(14, activeDrag.dx * 0.11));
          targetRy = Math.max(-22, Math.min(22, activeDrag.dx * 0.14));
          targetRx = Math.max(-16, Math.min(16, -activeDrag.dy * 0.12));
        }

        const stiff = isDragging ? 220 : 58;
        const damp = isDragging ? 18 : 6.2;

        c.vx += (targetX - c.x) * stiff * dt - c.vx * damp * dt;
        c.vy += (targetY - c.y) * stiff * dt - c.vy * damp * dt;
        c.vrz += (targetRz - c.rz) * (stiff * 0.85) * dt - c.vrz * (damp * 0.92) * dt;
        c.vrx += (targetRx - c.rx) * 65 * dt - c.vrx * 8 * dt;
        c.vry += (targetRy - c.ry) * 65 * dt - c.vry * 8 * dt;
        c.vz += (targetZ - c.z) * 110 * dt - c.vz * 13 * dt;

        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.rz += c.vrz * dt;
        c.rx += c.vrx * dt;
        c.ry += c.vry * dt;
        c.z += c.vz * dt;
      }

      applyTransforms();
      if (!calm && visible && !document.hidden) {
        raf = requestAnimationFrame(step);
      }
    };

    const wake = () => {
      if (!visible || document.hidden) return;
      if (!raf) {
        lastTime = performance.now();
        raf = requestAnimationFrame(step);
      }
    };
    wakeRef.current = wake;

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry?.isIntersecting ?? true;
        if (visible) wake();
      },
      { threshold: 0.05 },
    );
    io.observe(board);

    const ro = new ResizeObserver(measure);
    ro.observe(board);

    const onVisibility = () => {
      if (!document.hidden && visible) wake();
    };
    document.addEventListener('visibilitychange', onVisibility);

    measure();
    applyTransforms();
    wake();

    return () => {
      wakeRef.current = null;
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const handleBoardPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const board = boardRef.current;
    if (!board) return;
    const rect = board.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
    boardTiltRef.current.targetRy = Math.max(-1, Math.min(1, nx)) * 8.5;
    boardTiltRef.current.targetRx = Math.max(-1, Math.min(1, ny)) * -6.5;
    wakeRef.current?.();
  };

  const handleBoardPointerLeave = () => {
    boardTiltRef.current.targetRx = 0;
    boardTiltRef.current.targetRy = 0;
    setHoveredIdx(null);
    wakeRef.current?.();
  };

  const handleCardPointerDown = (idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      idx,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      dx: 0,
      dy: 0,
      moved: false,
    };
    setDraggingIdx(idx);
    wakeRef.current?.();
  };

  const handleCardPointerMove = (idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    // Update specular glare position across both faces of this card.
    const rect = e.currentTarget.getBoundingClientRect();
    const gx = `${(((e.clientX - rect.left) / Math.max(1, rect.width)) * 100).toFixed(1)}%`;
    const gy = `${(((e.clientY - rect.top) / Math.max(1, rect.height)) * 100).toFixed(1)}%`;
    frontFaceRefs.current[idx]?.style.setProperty('--gx', gx);
    frontFaceRefs.current[idx]?.style.setProperty('--gy', gy);
    backFaceRefs.current[idx]?.style.setProperty('--gx', gx);
    backFaceRefs.current[idx]?.style.setProperty('--gy', gy);

    const drag = dragRef.current;
    if (!drag || drag.idx !== idx || drag.pointerId !== e.pointerId) return;
    const rawDx = e.clientX - drag.startX;
    const rawDy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(rawDx, rawDy) >= 6) {
      drag.moved = true;
    }
    drag.dx = Math.max(-72, Math.min(72, rawDx));
    drag.dy = Math.max(-22, Math.min(28, rawDy));
    wakeRef.current?.();
  };

  const impulseCard = (idx: number, vx: number, vy: number, vrz: number, vry: number) => {
    if (reducedRef.current) return;
    const c = physicsRef.current[idx];
    if (!c) return;
    c.vx += vx;
    c.vy += vy;
    c.vrz += vrz;
    c.vry += vry;
    wakeRef.current?.();
  };

  const toggleFlip = (idx: number) => {
    setFlipped((prev) => prev.map((val, i) => (i === idx ? !val : val)));
    impulseCard(idx, (idx % 2 === 0 ? 1 : -1) * 55, 22, (idx % 2 === 0 ? 1 : -1) * 18, 90);
  };

  const handleCardPointerUp = (idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.idx !== idx || drag.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture already cleared.
    }
    dragRef.current = null;
    setDraggingIdx(null);

    if (!drag.moved) {
      toggleFlip(idx);
    } else {
      // Release fling kick propagating through neighbor springs.
      impulseCard(idx, -drag.dx * 1.4, -drag.dy * 1.2, -drag.dx * 0.55, 0);
    }
  };

  const handleCardKeyDown = (idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      impulseCard(idx, -260, 0, -42, -55);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      impulseCard(idx, 260, 0, 42, 55);
    } else if (e.key === 'Escape' && flipped[idx]) {
      e.preventDefault();
      toggleFlip(idx);
    }
  };

  const anyFlipped = flipped.some(Boolean);

  return (
    <div
      ref={boardRef}
      className={styles.board}
      data-testid="hanging-causal-board"
      onPointerMove={handleBoardPointerMove}
      onPointerLeave={handleBoardPointerLeave}
    >
      <div className={styles.anchorShadow} aria-hidden="true" />
      <div className={styles.anchorPin} aria-hidden="true" />

      <svg
        ref={svgRef}
        className={styles.cordsSvg}
        viewBox="0 0 472 460"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <radialGradient id="causal-knot-grad" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="#d8e8f5" />
            <stop offset="45%" stopColor="#2c5376" />
            <stop offset="100%" stopColor="#0e2b45" />
          </radialGradient>
        </defs>
        <line ref={vLeftShadowRef} className={styles.cordShadow} />
        <line ref={vRightShadowRef} className={styles.cordShadow} />
        <path ref={pathLeftShadowRef} className={styles.cordShadow} />
        <path ref={pathRightShadowRef} className={styles.cordShadow} />
        <circle ref={knotLeftShadowRef} r="4.5" className={styles.knotShadow} />
        <circle ref={knotRightShadowRef} r="4.5" className={styles.knotShadow} />

        <line ref={vLeftBodyRef} className={styles.cordBody} />
        <line ref={vRightBodyRef} className={styles.cordBody} />
        <path ref={pathLeftBodyRef} className={styles.cordBody} />
        <path ref={pathRightBodyRef} className={styles.cordBody} />

        <line ref={vLeftSheenRef} className={styles.cordSheen} />
        <line ref={vRightSheenRef} className={styles.cordSheen} />
        <path ref={pathLeftSheenRef} className={styles.cordSheen} />
        <path ref={pathRightSheenRef} className={styles.cordSheen} />

        <circle ref={knotLeftRef} r="4.5" className={styles.knotBead} />
        <circle ref={knotRightRef} r="4.5" className={styles.knotBead} />
      </svg>

      <div ref={assemblyRef} className={styles.assembly}>
        <ol className={styles.list}>
          {CAUSAL_CARDS.map((card, idx) => {
            const isFlipped = flipped[idx];
            return (
              <li
                key={card.step}
                ref={(el) => {
                  slotRefs.current[idx] = el;
                }}
                className={styles.slot}
              >
                <div
                  ref={(el) => {
                    shadowRefs.current[idx] = el;
                  }}
                  className={styles.cardShadow}
                  aria-hidden="true"
                />

                <button
                  ref={(el) => {
                    pivotRefs.current[idx] = el;
                  }}
                  type="button"
                  className={styles.cardPivot}
                  data-causal-card={card.step}
                  data-flipped={isFlipped ? 'true' : 'false'}
                  data-dragging={draggingIdx === idx ? 'true' : undefined}
                  aria-pressed={isFlipped}
                  aria-label={`${card.step} ${card.title}: ${card.subtitle}. ${
                    isFlipped ? 'Showing signal detail. Activate to flip back.' : 'Activate to flip for signal detail.'
                  }`}
                  onPointerEnter={() => setHoveredIdx(idx)}
                  onPointerLeave={() => {
                    if (hoveredRef.current === idx) setHoveredIdx(null);
                  }}
                  onPointerDown={(e) => handleCardPointerDown(idx, e)}
                  onPointerMove={(e) => handleCardPointerMove(idx, e)}
                  onPointerUp={(e) => handleCardPointerUp(idx, e)}
                  onPointerCancel={(e) => handleCardPointerUp(idx, e)}
                  onKeyDown={(e) => handleCardKeyDown(idx, e)}
                  onClick={(e) => {
                    // Keyboard Enter/Space fires click with detail === 0.
                    if (e.detail === 0) toggleFlip(idx);
                  }}
                >
                  <div className={styles.cardFlipper} data-flipped={isFlipped ? 'true' : 'false'}>
                    {/* Extruded acrylic slab layers visible as cards tilt or flip */}
                    <span className={`${styles.slabSlice} ${styles.slice1}`} aria-hidden="true" />
                    <span className={`${styles.slabSlice} ${styles.slice2}`} aria-hidden="true" />
                    <span className={`${styles.slabSlice} ${styles.slice3}`} aria-hidden="true" />

                    {/* Front face */}
                    <div
                      ref={(el) => {
                        frontFaceRefs.current[idx] = el;
                      }}
                      className={styles.faceFront}
                      aria-hidden={isFlipped}
                    >
                      <span className={`${styles.eyelet} ${styles.eyeletLeft}`} aria-hidden="true" />
                      <span className={`${styles.eyelet} ${styles.eyeletRight}`} aria-hidden="true" />
                      <div className={styles.frontMain}>
                        <div className={styles.stepCol}>
                          <span className={styles.causalStep}>{card.step}</span>
                          <span
                            className={styles.stageDot}
                            style={{ background: card.accent }}
                            aria-hidden="true"
                          />
                        </div>
                        <div className={styles.frontText}>
                          <span className={styles.cardTitle}>{card.title}</span>
                          <span className={styles.cardSubtitle}>{card.subtitle}</span>
                        </div>
                      </div>
                      <span className={styles.flipHint} aria-hidden="true">
                        ↻
                      </span>
                    </div>

                    {/* Back face */}
                    <div
                      ref={(el) => {
                        backFaceRefs.current[idx] = el;
                      }}
                      className={styles.faceBack}
                      aria-hidden={!isFlipped}
                    >
                      <span className={`${styles.eyelet} ${styles.eyeletLeft}`} aria-hidden="true" />
                      <span className={`${styles.eyelet} ${styles.eyeletRight}`} aria-hidden="true" />
                      <div className={styles.backHeader}>
                        <span className={styles.backLabel}>
                          {card.step} · {card.title}
                        </span>
                        <span className={styles.backBadge} style={{ background: card.accent }}>
                          {card.badge}
                        </span>
                      </div>
                      <p className={styles.backSignal}>{card.signal}</p>
                      <code className={styles.backCode} translate="no">
                        {card.examplePath}
                      </code>
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <div className={styles.hintWrap}>
        <span className={styles.hintBar}>
          {anyFlipped
            ? 'Signal detail · Click card to flip back'
            : 'Drag to swing · Click a card to flip'}
        </span>
      </div>
    </div>
  );
}
