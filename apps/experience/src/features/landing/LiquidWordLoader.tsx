'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import gsap from 'gsap';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { PreloaderGsapFlairs } from './PreloaderGsapFlairs';
import { StageCurtain, type StageCurtainHandle } from './curtain/StageCurtain';
import type { CurtainSetting } from './curtain/curtainStage';
import styles from './LiquidWordLoader.module.css';

export interface LiquidWordLoaderProps {
  /** The word to assemble. Letters are scrambled randomly on every run. */
  word?: string;
  /** Number of collaborative cursors (1–4). */
  cursors?: 1 | 2 | 3 | 4;
  /** Base letter color before the liquid reaches it. */
  textColor?: string;
  /** Liquid fill color that rises through each letter. */
  liquidColor?: string;
  fontWeight?: number;
  /** Animation speed multiplier (0.5–3). */
  speed?: number;
  /** Milliseconds the completed word stays before the loader exits. */
  exitDelay?: number;
  /** `slide` parts the curtain and removes the loader; `loop` replays the animation. */
  exitMode?: 'slide' | 'loop';
  onExit?: () => void;
  /** Delay starting the scramble until an emblem intro has completed. */
  start?: boolean;
}

const CURSOR_PRESETS = [
  { name: 'Mia', color: '#FF5FA2' },
  { name: 'Leo', color: '#5CC8FF' },
  { name: 'Ava', color: '#FFE169' },
  { name: 'Kai', color: '#A78BFA' },
];

const ROUNDS = 3;
const SWAP_STEP = 620;
const LIFT_AT = 285;
const SECOND_MOVE_AT = 315;
const SWAP_AT = 525;
const ROUND_PAUSE = 220;
const ROUND_TITLE_MS = 800;
/** Used only when there is no curtain to part, e.g. with reduced motion. */
const FADE_SECONDS = 0.42;
const RESTORE_DELAY = 1400;

const COMMENTS = [
  'this one belongs further along…',
  'nearly there — I can feel it',
  'swap! the trail reads better now',
  'wait, that letter is out of line',
  'nice — moving on',
  'almost aligned',
];

type Phase = 'idle' | 'run' | 'complete' | 'exit' | 'done';
type Bubble = { id: number; text: string } | undefined;
interface Metrics {
  fontPx: number;
  widths: number[];
  W: number;
  H: number;
  vw: number;
  vh: number;
  /** Centre x, centre y and radius of the emblem, which lights the cloth behind it. */
  lamp: [number, number, number];
}
interface DragRef {
  id: number;
  startX: number;
  origin: number;
}
interface DragState {
  id: number;
  x: number;
}

type TimelineEvent =
  | { t: number; k: 'enter'; spots: Array<{ fx: number; up: number }> }
  | { t: number; k: 'move'; c: number; slot: number; jx: number; jy: number }
  | { t: number; k: 'lift'; slot: number | null }
  | { t: number; k: 'swap'; a: number; b: number }
  | { t: number; k: 'say'; c: number; id: number; text: string }
  | { t: number; k: 'hush'; c: number; id: number }
  | { t: number; k: 'round'; n: number }
  | { t: number; k: 'complete' };

/** Fallback scramble (SSR placeholder): odd indices first, then even. Never sorted for n ≥ 2. */
function deterministicScramble(n: number): number[] {
  const odd: number[] = [];
  const even: number[] = [];
  for (let i = 0; i < n; i++) (i % 2 === 1 ? odd : even).push(i);
  return [...odd, ...even];
}

/**
 * Fresh random scramble for every run: Fisher–Yates shuffle, kept only when
 * it is visibly wrong (many letters out of place, incl. repeated letters)
 * and needs a similar number of swaps, so the run length stays predictable.
 */
function randomScramble(chars: string[]): number[] {
  const n = chars.length;
  if (n < 3) return deterministicScramble(n);
  const correct = chars.join('');
  for (let attempt = 0; attempt < 80; attempt++) {
    const order = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (order.every((id, slot) => id === slot)) continue;
    const visible = order.map((id) => chars[id]).join('');
    if (visible === correct) continue;
    let visibleMisplaced = 0;
    for (let i = 0; i < n; i++) if (visible[i] !== correct[i]) visibleMisplaced++;
    if (visibleMisplaced < Math.max(4, n - 4)) continue;
    const swaps = planSwaps(order).length;
    if (swaps < 6 || swaps > 9) continue;
    return order;
  }
  return deterministicScramble(n);
}

/** Selection-sort plan: each entry swaps two slots. */
function planSwaps(start: number[]): Array<[number, number]> {
  const order = [...start];
  const swaps: Array<[number, number]> = [];
  for (let p = 0; p < order.length; p++) {
    const q = order.indexOf(p);
    if (q !== p) {
      [order[p], order[q]] = [order[q], order[p]];
      swaps.push([p, q]);
    }
  }
  return swaps;
}

function slotLefts(order: number[], widths: number[]): number[] {
  const lefts: number[] = [];
  let x = 0;
  for (const id of order) {
    lefts.push(x);
    x += widths[id] ?? 0;
  }
  return lefts;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** Surface of the liquid across the word, as points in word space. */
function liquidSurface(
  { W, H }: Pick<Metrics, 'W' | 'H'>,
  eased: number,
  now: number,
  speed: number,
  still: boolean,
): Array<[number, number]> {
  const level = H * (0.98 - 0.86 * eased);
  const amp = still ? 0 : H * 0.035 * (0.7 + 0.3 * Math.sin(now * 0.0009));
  const step = Math.max(4, W / 160);
  const points: Array<[number, number]> = [];
  for (let x = 0; x <= W; x += step) {
    const y =
      level +
      amp * Math.sin(x * 0.018 + now * 0.0032 * speed) +
      amp * 0.5 * Math.sin(x * 0.041 - now * 0.0021);
    points.push([x, y]);
  }
  return points;
}

function buildTimeline(cursorCount: number, plan: Array<[number, number]>): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  let sayId = 0;
  let lastCursor = -1;
  let lastComment = -1;

  // Random entry spots: shuffled slots across the word, random heights.
  const slotFractions = Array.from({ length: cursorCount }, (_, i) => (i + 0.5) / cursorCount);
  for (let i = slotFractions.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slotFractions[i], slotFractions[j]] = [slotFractions[j], slotFractions[i]];
  }
  const spots = slotFractions.map((fx) => ({
    fx: Math.min(0.95, Math.max(0.05, fx + (Math.random() - 0.5) * 0.14)),
    up: 65 + Math.random() * 75,
  }));

  let t = 180;
  events.push({ t, k: 'enter', spots });
  t += 450;

  const perRound = Math.max(1, Math.ceil(plan.length / ROUNDS));
  for (let r = 0; r < ROUNDS; r++) {
    const chunk = plan.slice(r * perRound, (r + 1) * perRound);
    if (chunk.length === 0) continue;

    events.push({ t, k: 'round', n: r + 1 });
    const titleCursor = Math.floor(Math.random() * cursorCount);
    const titleId = ++sayId;
    events.push({ t, k: 'say', c: titleCursor, id: titleId, text: `Round ${r + 1}: let's fix the trail.` });
    events.push({ t: t + ROUND_TITLE_MS, k: 'hush', c: titleCursor, id: titleId });
    t += ROUND_TITLE_MS;

    chunk.forEach(([p, q], i) => {
      // Random cursor per swap (never the same one twice in a row).
      let c = Math.floor(Math.random() * cursorCount);
      if (c === lastCursor && cursorCount > 1) {
        c = (lastCursor + 1 + Math.floor(Math.random() * (cursorCount - 1))) % cursorCount;
      }
      lastCursor = c;
      const jx1 = (Math.random() - 0.5) * 0.5;
      const jy1 = (Math.random() - 0.5) * 0.12;
      const jx2 = (Math.random() - 0.5) * 0.5;
      const jy2 = (Math.random() - 0.5) * 0.12;
      events.push({ t, k: 'move', c, slot: p, jx: jx1, jy: jy1 });
      events.push({ t: t + LIFT_AT, k: 'lift', slot: p });
      events.push({ t: t + SECOND_MOVE_AT, k: 'move', c, slot: q, jx: jx2, jy: jy2 });
      events.push({ t: t + SWAP_AT, k: 'swap', a: p, b: q });
      events.push({ t: t + SWAP_AT + 50, k: 'lift', slot: null });
      if (i % 2 === 0) {
        const id = ++sayId;
        let commentIdx = Math.floor(Math.random() * COMMENTS.length);
        if (commentIdx === lastComment && COMMENTS.length > 1) {
          commentIdx = (commentIdx + 1 + Math.floor(Math.random() * (COMMENTS.length - 1))) % COMMENTS.length;
        }
        lastComment = commentIdx;
        events.push({ t: t + SWAP_AT + 70, k: 'say', c, id, text: COMMENTS[commentIdx] });
        events.push({ t: t + SWAP_AT + 1000, k: 'hush', c, id });
      }
      t += SWAP_STEP;
    });
    t += ROUND_PAUSE;
  }

  events.push({ t: t + 120, k: 'complete' });
  return events.sort((a, b) => a.t - b.t);
}

export function LiquidWordLoader({
  word = 'causalchain',
  cursors = 3,
  textColor = '#1C2942',
  liquidColor = '#B8F2D6',
  fontWeight = 800,
  speed = 2,
  exitDelay = 650,
  exitMode = 'slide',
  onExit,
  start = true,
}: LiquidWordLoaderProps) {
  const reduced = useReducedMotion();
  const chars = useMemo(() => Array.from(word.replace(/\s+/g, '')), [word]);
  const n = chars.length;
  const count = Math.min(4, Math.max(1, cursors));
  const correct = useMemo(() => Array.from({ length: n }, (_, i) => i), [n]);

  const [order, setOrder] = useState<number[]>(() => deterministicScramble(n));
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  const [lift, setLift] = useState<number | null>(null);
  const [bubbles, setBubbles] = useState<Record<number, Bubble>>({});
  const [entered, setEntered] = useState(false);
  const [scattered, setScattered] = useState(false);
  const [round, setRound] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  /** The letters are on the cloth now and the page shows through the gap. */
  const [parting, setParting] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const curtainRef = useRef<StageCurtainHandle>(null);
  const surfaceRef = useRef<Array<[number, number]>>([]);
  const pctRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);
  const cursorEls = useRef<Array<HTMLDivElement | null>>([]);
  const orderRef = useRef<number[]>(deterministicScramble(n));
  /** Random scramble for the current run, generated before first paint. */
  const scrambleRef = useRef<number[] | null>(null);
  const metricsRef = useRef<Metrics | null>(null);
  const eventsRef = useRef<TimelineEvent[]>([]);
  const idxRef = useRef(0);
  const completeAtRef = useRef<number | null>(null);
  const interactedRef = useRef(false);
  const phaseRef = useRef<Phase>('idle');
  const dragRef = useRef<DragRef | null>(null);
  const restoreTimerRef = useRef<number | null>(null);
  const exitRef = useRef<(() => void) | null>(null);
  const speedRef = useRef(speed);
  const exitDelayRef = useRef(exitDelay);
  const exitModeRef = useRef(exitMode);
  const onExitRef = useRef(onExit);

  useEffect(() => {
    speedRef.current = Math.min(3, Math.max(0.5, speed));
    exitDelayRef.current = exitDelay;
    exitModeRef.current = exitMode;
    onExitRef.current = onExit;
  }, [speed, exitDelay, exitMode, onExit]);

  /* ---------- Measuring: fit the word to the viewport (ResizeObserver) ---------- */
  const measure = useCallback(() => {
    const el = measureRef.current;
    const stage = stageRef.current;
    if (!el || !stage) return;
    const spans = Array.from(el.querySelectorAll<HTMLSpanElement>('span'));
    const w100 = spans.map((s) => s.getBoundingClientRect().width);
    const total100 = w100.reduce((a, b) => a + b, 0);
    if (total100 <= 0) return;
    const vw = stage.clientWidth;
    const vh = stage.clientHeight;
    const fontPx = Math.max(40, Math.min((vw * 0.86) / total100 * 100, vh * 0.3, 320));
    const scale = fontPx / 100;
    const widths = w100.map((w) => w * scale);
    const W = widths.reduce((a, b) => a + b, 0);
    const emblem = stage
      .querySelector('[data-testid="preloader-gsap-flairs"]')
      ?.firstElementChild?.getBoundingClientRect();
    const origin = stage.getBoundingClientRect();
    const lamp: Metrics['lamp'] = emblem
      ? [
          emblem.left - origin.left + emblem.width / 2,
          emblem.top - origin.top + emblem.height / 2,
          emblem.width / 2,
        ]
      : [vw / 2, vh * 0.17, 56];
    const next: Metrics = { fontPx, widths, W, H: fontPx * 1.02, vw, vh, lamp };
    metricsRef.current = next;
    setMetrics(next);
  }, []);

  useLayoutEffect(() => {
    measure();
    const stage = stageRef.current;
    const row = measureRef.current;
    // Re-measure when the stage resizes OR when the measuring row changes width
    // (webfont swap) — otherwise letters are laid out with fallback-font widths.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    if (stage) ro?.observe(stage);
    if (row) ro?.observe(row);
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });
    const onLoad = () => measure();
    window.addEventListener('load', onLoad);
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener('load', onLoad);
    };
  }, [measure, word, fontWeight]);

  /* ---------- Start when the loader enters the viewport ---------- */
  useEffect(() => {
    if (!start) return;
    if (reduced) {
      setRunning(true);
      return;
    }
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setRunning(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setRunning(true);
          io.disconnect();
        }
      },
      { threshold: 0.1 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [reduced, start]);

  useEffect(
    () => () => {
      if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current);
    },
    [],
  );

  // Fresh scramble on every mount, set before first paint (SSR renders the
  // deterministic placeholder hidden at opacity 0, so no hydration mismatch).
  useLayoutEffect(() => {
    if (reduced) return;
    const next = randomScramble(chars);
    scrambleRef.current = next;
    orderRef.current = next;
    setOrder(next);
    // chars identity only changes when the word prop changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  /* ---------- Main choreography loop (rAF) ---------- */
  useEffect(() => {
    if (!running) return;

    let raf = 0;
    let fade: gsap.core.Tween | null = null;
    const start = performance.now();

    // Reset to a fresh scrambled trail for every run (first load or replay).
    const startOrder =
      runId === 0 && scrambleRef.current ? scrambleRef.current : randomScramble(chars);
    scrambleRef.current = startOrder;
    orderRef.current = startOrder;
    setOrder(startOrder);
    setLift(null);
    setBubbles({});
    setEntered(false);
    setScattered(false);
    setRound(0);
    setDrag(null);
    setParting(false);
    dragRef.current = null;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    interactedRef.current = false;
    completeAtRef.current = null;
    idxRef.current = 0;
    eventsRef.current = reduced ? [] : buildTimeline(count, planSwaps(startOrder));

    const setPhaseBoth = (p: Phase) => {
      phaseRef.current = p;
      setPhase(p);
    };

    const holdMs = reduced ? 600 : exitDelayRef.current;

    const placeCursor = (c: number, x: number, y: number) => {
      const el = cursorEls.current[c];
      if (el) el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };

    const slotTip = (slot: number, jx = 0, jy = 0) => {
      const m = metricsRef.current;
      if (!m) return null;
      const ord = orderRef.current;
      const lefts = slotLefts(ord, m.widths);
      const slotWidth = m.widths[ord[slot]] ?? 0;
      return {
        x: (m.vw - m.W) / 2 + lefts[slot] + slotWidth / 2 - 6 + jx * slotWidth,
        y: (m.vh - m.H) / 2 + m.H * 0.14 + jy * m.H,
      };
    };

    /** Redraws the word exactly as it stands on the page, for printing onto the cloth. */
    const printWord = (ctx: CanvasRenderingContext2D) => {
      const m = metricsRef.current;
      const sample = measureRef.current;
      if (!m || !sample) return;
      ctx.font = `${fontWeight} ${m.fontPx}px ${getComputedStyle(sample).fontFamily}`;
      const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } =
        ctx.measureText('x');
      const baseline = (m.fontPx + ascent - descent) / 2;
      const lefts = slotLefts(orderRef.current, m.widths);
      const letters = (color: string) => {
        ctx.fillStyle = color;
        orderRef.current.forEach((id, slot) => ctx.fillText(chars[id], lefts[slot], baseline));
      };
      ctx.translate((m.vw - m.W) / 2, (m.vh - m.H) / 2);
      letters(textColor);
      ctx.beginPath();
      ctx.moveTo(0, m.H);
      for (const [x, y] of surfaceRef.current) ctx.lineTo(x, y);
      ctx.lineTo(m.W, m.H);
      ctx.clip();
      letters(liquidColor);
    };

    const exit = () => {
      if (phaseRef.current !== 'run' && phaseRef.current !== 'complete') return;
      if (exitModeRef.current === 'loop') {
        setRunId((r) => r + 1);
        return;
      }
      setPhaseBoth('exit');
      setScattered(true);
      const m = metricsRef.current;
      const vw = m?.vw ?? window.innerWidth;
      const vh = m?.vh ?? window.innerHeight;
      cursorEls.current.forEach((el) => {
        if (!el) return;
        const toLeft = Math.random() < 0.5;
        const x = toLeft ? -(180 + Math.random() * 160) : vw + 180 + Math.random() * 160;
        const y = vh * (0.1 + Math.random() * 0.65);
        const rot = Math.round(Math.random() * 140 - 70);
        el.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${rot}deg)`;
      });

      const finish = () => {
        setPhaseBoth('done');
        onExitRef.current?.();
        // Let the landing page ease its wordmark up out of the opening.
        document.dispatchEvent(new CustomEvent('causalchain:curtain-opened'));
      };
      const parted =
        !reduced && curtainRef.current?.open({ print: printWord, onOpened: finish });
      if (parted) {
        setParting(true);
        return;
      }
      fade = gsap.to(rootRef.current, {
        opacity: 0,
        duration: reduced ? 0.2 : FADE_SECONDS,
        ease: 'power1.out',
        onComplete: finish,
      });
    };
    exitRef.current = exit;

    const applyEvent = (e: TimelineEvent) => {
      switch (e.k) {
        case 'enter': {
          setEntered(true);
          const m = metricsRef.current;
          if (m) {
            e.spots.forEach((spot, c) => {
              const x = (m.vw - m.W) / 2 + m.W * spot.fx;
              placeCursor(c, x, (m.vh - m.H) / 2 - spot.up - c * 8);
            });
          }
          break;
        }
        case 'move': {
          const tip = slotTip(e.slot, e.jx, e.jy);
          if (tip) placeCursor(e.c, tip.x, tip.y);
          break;
        }
        case 'lift':
          setLift(e.slot);
          break;
        case 'swap': {
          const next = [...orderRef.current];
          [next[e.a], next[e.b]] = [next[e.b], next[e.a]];
          orderRef.current = next;
          setOrder(next);
          break;
        }
        case 'say':
          setBubbles((prev) => ({ ...prev, [e.c]: { id: e.id, text: e.text } }));
          break;
        case 'hush':
          setBubbles((prev) => (prev[e.c]?.id === e.id ? { ...prev, [e.c]: undefined } : prev));
          break;
        case 'round':
          setRound(e.n);
          break;
        case 'complete':
          completeAtRef.current = performance.now();
          setPhaseBoth('complete');
          break;
      }
    };

    const paintLiquid = (eased: number, now: number) => {
      const m = metricsRef.current;
      const fill = fillRef.current;
      if (m && fill) {
        const { W, H } = m;
        const surface = liquidSurface(m, eased, now, speedRef.current, reduced);
        surfaceRef.current = surface;
        const pts = surface.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`);
        const floor = H.toFixed(1);
        fill.style.clipPath = `polygon(0px ${floor}px,${pts.join(',')},${W.toFixed(1)}px ${floor}px)`;
      }
      curtainRef.current?.setGlow(eased);
      if (pctRef.current) pctRef.current.textContent = `${Math.round(eased * 100)}%`;
      if (barRef.current) barRef.current.style.transform = `scaleX(${eased.toFixed(4)})`;
    };

    const tick = (now: number) => {
      const elapsed = (now - start) * speedRef.current;
      const evs = eventsRef.current;
      while (idxRef.current < evs.length && evs[idxRef.current].t <= elapsed) {
        applyEvent(evs[idxRef.current]);
        idxRef.current += 1;
      }

      const total = evs.length ? evs[evs.length - 1].t : 1;
      const progress = completeAtRef.current !== null ? 1 : Math.min(1, elapsed / total);
      paintLiquid(easeInOutCubic(progress), now);

      if (
        completeAtRef.current !== null &&
        !interactedRef.current &&
        phaseRef.current === 'complete' &&
        now - completeAtRef.current >= holdMs
      ) {
        exit();
      }

      if (phaseRef.current === 'exit' || phaseRef.current === 'done') return;
      raf = requestAnimationFrame(tick);
    };

    setPhaseBoth('run');
    if (reduced) {
      orderRef.current = correct;
      setOrder(correct);
      completeAtRef.current = performance.now();
      setPhaseBoth('complete');
    }
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      fade?.kill();
      exitRef.current = null;
    };
    // The choreography is rebuilt only when the word, cursor count, or run changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, runId, n, count, correct, reduced]);

  /* ---------- Drag to rearrange (available once the word is complete) ---------- */
  const orderIsCorrect = (ord: number[]) => ord.every((id, slot) => id === slot);

  /** Playtime is over: hold the finished word once more, then let the curtain open. */
  const resumeExit = () => {
    interactedRef.current = false;
    completeAtRef.current = performance.now();
  };

  const scheduleRestore = () => {
    if (restoreTimerRef.current !== null) window.clearTimeout(restoreTimerRef.current);
    if (orderIsCorrect(orderRef.current)) {
      resumeExit();
      return;
    }
    restoreTimerRef.current = window.setTimeout(() => {
      orderRef.current = correct;
      setOrder(correct);
      setBubbles({ 0: { id: -1, text: 'Restoring the trail…' } });
      window.setTimeout(() => setBubbles({}), 1400);
      restoreTimerRef.current = null;
      resumeExit();
    }, RESTORE_DELAY);
  };

  const handleDown = (id: number, e: ReactPointerEvent<HTMLSpanElement>) => {
    if (phase !== 'complete' || reduced) return;
    const m = metricsRef.current;
    if (!m) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    interactedRef.current = true;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    const slot = orderRef.current.indexOf(id);
    const origin = slotLefts(orderRef.current, m.widths)[slot];
    dragRef.current = { id, startX: e.clientX, origin };
    setDrag({ id, x: origin });
  };

  const handleMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const d = dragRef.current;
    const m = metricsRef.current;
    if (!d || !m) return;
    const x = d.origin + (e.clientX - d.startX);
    setDrag({ id: d.id, x });

    const ord = orderRef.current;
    const lefts = slotLefts(ord, m.widths);
    const center = x + m.widths[d.id] / 2;
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let s = 0; s < ord.length; s++) {
      const c = lefts[s] + m.widths[ord[s]] / 2;
      const dist = Math.abs(c - center);
      if (dist < bestDist) {
        bestDist = dist;
        best = s;
      }
    }
    const current = ord.indexOf(d.id);
    if (best !== current) {
      const next = ord.filter((id) => id !== d.id);
      next.splice(best, 0, d.id);
      orderRef.current = next;
      setOrder(next);
    }
  };

  const handleUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDrag(null);
    scheduleRestore();
  };

  /* ---------- Curtain: the halves meet between two letters, so each leaves whole ---------- */
  const setting = useMemo<CurtainSetting | null>(() => {
    if (!metrics) return null;
    const { widths, W, H, vw, vh, lamp } = metrics;
    const leftHalf = widths.slice(0, Math.ceil(widths.length / 2));
    return {
      seam: (vw - W) / 2 + leftHalf.reduce((a, b) => a + b, 0),
      word: [vw / 2, vh / 2, W / 2, H / 2],
      lamp,
    };
  }, [metrics]);

  /* ---------- Render ---------- */
  if (phase === 'done') return null;

  const m = metrics;
  const fontPx = m?.fontPx ?? 120;
  const widths = m?.widths ?? chars.map(() => fontPx * 0.6);
  const W = m?.W ?? widths.reduce((a, b) => a + b, 0);
  const H = m?.H ?? fontPx * 1.02;
  const vw = m?.vw ?? 0;
  const vh = m?.vh ?? 0;
  const lefts = slotLefts(order, widths);
  const leftById: number[] = [];
  order.forEach((id, slot) => {
    leftById[id] = lefts[slot];
  });

  const wordStyle: CSSProperties = {
    left: (vw - W) / 2,
    top: (vh - H) / 2,
    width: W,
    height: H,
    fontSize: fontPx,
    fontWeight,
    opacity: m ? 1 : 0,
  };

  const canDrag = phase === 'complete' && !reduced;
  const statusLabel =
    phase === 'complete'
      ? reduced
        ? 'Trail restored'
        : 'Trail restored · drag any letter to play'
      : `Round ${Math.max(1, round)} of ${ROUNDS} · ${count} cursor${count > 1 ? 's' : ''} correcting`;

  const renderLetters = (layer: 'base' | 'fill') =>
    chars.map((ch, id) => {
      const isDrag = drag?.id === id;
      const x = isDrag && drag ? drag.x : leftById[id] ?? 0;
      const isLifted = lift !== null && order[lift] === id;
      const className = [
        styles.letter,
        isDrag ? styles.dragging : '',
        isLifted ? styles.lifted : '',
        canDrag && layer === 'base' ? styles.grabbable : '',
      ]
        .filter(Boolean)
        .join(' ');
      return (
        <span
          key={`${layer}-${id}`}
          className={className}
          style={{
            transform: `translate3d(${x}px, 0, 0)`,
            color: layer === 'base' ? textColor : liquidColor,
          }}
          onPointerDown={layer === 'base' ? (e) => handleDown(id, e) : undefined}
          onPointerMove={layer === 'base' ? handleMove : undefined}
          onPointerUp={layer === 'base' ? handleUp : undefined}
          onPointerCancel={layer === 'base' ? handleUp : undefined}
          aria-hidden={layer === 'fill' ? true : undefined}
        >
          {ch}
        </span>
      );
    });

  return (
    <div
      ref={rootRef}
      className={`${styles.root} ${phase === 'exit' ? styles.exiting : ''} ${parting ? styles.parting : ''}`}
      data-phase={phase}
      data-testid="liquid-word-loader"
      role="status"
      aria-live="polite"
      aria-label="Loading CausalChain"
    >
      <StageCurtain ref={curtainRef} className={styles.curtain} setting={setting} calm={reduced} />
      <span className={styles.srOnly} aria-live="polite">
        {statusLabel}
      </span>

      <div ref={stageRef} className={styles.stage}>
        <PreloaderGsapFlairs phase={phase} round={round} reduced={reduced} />
        <div ref={measureRef} className={styles.measure} aria-hidden="true" style={{ fontWeight }}>
          {chars.map((ch, i) => (
            <span key={`m-${i}`}>{ch}</span>
          ))}
        </div>

        <div className={`${styles.word} ${m ? styles.ready : ''}`} style={wordStyle}>
          <span className={styles.srOnly}>{word}</span>
          <div className={styles.layer}>{renderLetters('base')}</div>
          <div ref={fillRef} className={`${styles.layer} ${styles.fillLayer}`}>
            {renderLetters('fill')}
          </div>
        </div>

        {Array.from({ length: count }).map((_, c) => {
          const preset = CURSOR_PRESETS[c];
          const bubble = bubbles[c];
          return (
            <div
              key={preset.name}
              ref={(el) => {
                cursorEls.current[c] = el;
              }}
              className={`${styles.cursor} ${entered ? styles.entered : ''} ${scattered ? styles.scattered : ''}`}
              style={{ '--cursor-color': preset.color, transform: 'translate3d(-400px, -400px, 0)' } as CSSProperties}
              aria-hidden="true"
            >
              <svg width="22" height="26" viewBox="0 0 22 26" className={styles.pointer}>
                <path
                  d="M1 1 L1 20 L6 15.5 L9.5 24 L12.6 22.6 L9.2 14.4 L16 14.4 Z"
                  fill="var(--cursor-color)"
                  stroke="#0C1220"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
              <span className={styles.cursorTag}>{preset.name}</span>
              {bubble && (
                <span key={bubble.id} className={styles.bubble}>
                  {bubble.text}
                </span>
              )}
            </div>
          );
        })}
      </div>

    </div>
  );
}
