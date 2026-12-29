import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type RefObject,
} from 'react';

/**
 * Snowfall that behaves like a material: it drifts, settles on the search box
 * and the ground, supports two small snowmen, and can be picked up and thrown.
 */

export interface SnowSceneHandle {
  /** Sprays loose snow outwards from the mascot, e.g. when it shakes itself off. */
  shakeOff: (amount: number) => void;
}

interface SnowSceneProps {
  /** Positioned box the canvas fills; also receives grab gestures. */
  stageRef: RefObject<HTMLElement | null>;
  /** Element whose top edge collects snow. */
  ledgeRef: RefObject<HTMLElement | null>;
  mascotRef: RefObject<HTMLElement | null>;
  falling: boolean;
  reducedMotion: boolean;
  onMascotFlake: () => void;
  onMascotHit: () => void;
  className?: string;
}

interface Flake { x: number; y: number; r: number; vy: number; phase: number; sway: number; alpha: number }
interface Crumb { x: number; y: number; vx: number; vy: number; r: number; life: number }
interface Ball { x: number; y: number; vx: number; vy: number; r: number }
interface Snowman { fromRight: number; size: number; grown: number; hat: boolean }

const STEP = 3;
const GROUND = '#F4FBF7';
const SHADE = 'rgba(74, 134, 122, 0.30)';
const rand = (min: number, max: number) => min + Math.random() * (max - min);

export const SnowScene = forwardRef<SnowSceneHandle, SnowSceneProps>(function SnowScene(
  { stageRef, ledgeRef, mascotRef, falling, reducedMotion, onMascotFlake, onMascotHit, className },
  handle,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sprayRef = useRef<(amount: number) => void>(() => {});
  // Latest props for the long-lived animation loop.
  const live = useRef({ falling, onMascotFlake, onMascotHit });
  live.current = { falling, onMascotFlake, onMascotHit };

  useImperativeHandle(handle, () => ({ shakeOff: (amount) => sprayRef.current(amount) }), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !stage || !ctx) return;

    let width = 0;
    let height = 0;
    let ledge = { x: 0, y: 0, w: 0 };
    let mascot = { x: 0, y: 0, w: 0, h: 0 };
    let pile = new Float32Array(0);
    let pileMax = new Float32Array(0);
    let ground = new Float32Array(0);
    let groundBase = new Float32Array(0);
    const flakes: Flake[] = [];
    const crumbs: Crumb[] = [];
    const balls: Ball[] = [];
    let held: Ball | null = null;
    const pointer = { x: -999, y: -999, vx: 0, vy: 0, t: 0 };
    const snowmen: Snowman[] = [
      { fromRight: 84, size: 1, grown: 1, hat: true },
      { fromRight: 48, size: 0.72, grown: 1, hat: false },
    ];
    let time = 0;
    let raf = 0;
    let last = 0;
    let visible = true;

    const newFlake = (anywhere: boolean): Flake => {
      const near = Math.random();
      return {
        x: rand(-20, width + 20),
        y: anywhere ? rand(-20, height) : rand(-40, -6),
        r: 0.9 + near * near * 2.9,
        vy: 24 + near * 46,
        phase: rand(0, Math.PI * 2),
        sway: rand(6, 20),
        alpha: 0.62 + near * 0.38,
      };
    };

    const measure = () => {
      const box = stage.getBoundingClientRect();
      const nextW = Math.round(box.width);
      const nextH = Math.round(box.height);
      const l = ledgeRef.current?.getBoundingClientRect();
      const m = mascotRef.current?.getBoundingClientRect();
      if (nextW !== width || nextH !== height) {
        width = nextW;
        height = nextH;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = width * dpr;
        canvas.height = height * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const cols = Math.ceil(width / STEP) + 2;
        groundBase = new Float32Array(cols);
        ground = new Float32Array(cols);
        for (let i = 0; i < cols; i++) {
          const x = i * STEP;
          groundBase[i] = 30 + Math.sin(x * 0.0061 + 1.1) * 11 + Math.sin(x * 0.017) * 4;
        }
        const count = Math.round(Math.min(210, Math.max(55, (width * height) / 4200)));
        flakes.length = 0;
        for (let i = 0; i < count; i++) flakes.push(newFlake(true));
      }
      if (l) {
        const w = l.width;
        if (Math.abs(w - ledge.w) > 1) {
          const cols = Math.ceil(w / STEP) + 1;
          pile = new Float32Array(cols);
          pileMax = new Float32Array(cols);
          for (let i = 0; i < cols; i++) {
            const edge = Math.min(i, cols - 1 - i) * STEP;
            const round = Math.sqrt(Math.min(1, Math.max(0, edge - 5) / 34));
            const lumps = 0.8 + 0.2 * Math.sin(i * 0.11 + 0.6) + 0.13 * Math.sin(i * 0.31);
            pileMax[i] = 17 * round * lumps;
            pile[i] = pileMax[i] * 0.6;
          }
        }
        ledge = { x: l.left - box.left, y: l.top - box.top, w };
      }
      if (m && m.width > 0) mascot = { x: m.left - box.left, y: m.top - box.top, w: m.width, h: m.height };
      else mascot = { x: 0, y: 0, w: 0, h: 0 };
    };

    const pileAt = (x: number) => {
      const i = Math.round((x - ledge.x) / STEP);
      return i >= 0 && i < pile.length ? pile[i] : -1;
    };
    const groundAt = (x: number) => {
      const i = Math.min(ground.length - 1, Math.max(0, Math.round(x / STEP)));
      return groundBase[i] + ground[i];
    };
    const mascotTop = () => mascot.y + mascot.h * 0.24;
    const inMascot = (x: number, y: number, pad = 0) =>
      mascot.w > 0 &&
      x > mascot.x + mascot.w * 0.17 - pad &&
      x < mascot.x + mascot.w * 0.83 + pad &&
      y > mascotTop() - pad &&
      y < mascot.y + mascot.h * 0.96;

    const heap = (field: Float32Array, center: number, radius: number, amount: number, cap: (i: number) => number) => {
      const c = center / STEP;
      const r = radius / STEP;
      for (let i = Math.max(0, Math.floor(c - r)); i <= Math.min(field.length - 1, Math.ceil(c + r)); i++) {
        const d = (i - c) / r;
        const next = field[i] + amount * Math.max(0, 1 - d * d);
        field[i] = Math.max(field === ground ? -16 : 0, amount > 0 ? Math.max(field[i], Math.min(cap(i), next)) : next);
      }
    };

    const burst = (x: number, y: number, count: number, speed: number) => {
      for (let i = 0; i < count; i++) {
        const a = rand(-Math.PI, 0);
        crumbs.push({
          x, y,
          vx: Math.cos(a) * rand(0.2, 1) * speed,
          vy: Math.sin(a) * rand(0.3, 1) * speed,
          r: rand(1.2, 3.8),
          life: 1,
        });
      }
    };

    sprayRef.current = (amount) => {
      if (reducedMotion || mascot.w === 0) return;
      const count = Math.round(10 + amount * 34);
      for (let i = 0; i < count; i++) {
        crumbs.push({
          x: mascot.x + mascot.w * rand(0.22, 0.78),
          y: mascotTop() + rand(-8, 6),
          vx: rand(-190, 190),
          vy: rand(-230, -50),
          r: rand(1.4, 4.4),
          life: 1,
        });
      }
    };

    const snowmanAt = (x: number, y: number) =>
      snowmen.findIndex((man) => {
        if (man.grown < 0.6 || ledge.w < 260) return false;
        const cx = ledge.x + ledge.w - man.fromRight;
        const base = ledge.y - Math.max(0, pileAt(cx));
        return Math.abs(x - cx) < 14 * man.size && y < base + 4 && y > base - 38 * man.size;
      });

    /** What a grab at this point would pick up. */
    const grabTarget = (x: number, y: number): 'snowman' | 'pile' | 'ground' | null => {
      if (snowmanAt(x, y) >= 0) return 'snowman';
      const h = pileAt(x);
      if (h > 2 && y > ledge.y - h - 7 && y < ledge.y + 1) return 'pile';
      if (y > height - groundAt(x) - 2 && y < height) return 'ground';
      return null;
    };

    const local = (event: { clientX: number; clientY: number }) => {
      const box = stage.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const onControl = (target: EventTarget | null) =>
      target instanceof Element && target.closest('a, button, input, label, select') !== null;

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || onControl(event.target)) return;
      const { x, y } = local(event);
      const target = grabTarget(x, y);
      if (!target) return;
      event.preventDefault();
      let r = 9;
      if (target === 'snowman') {
        const man = snowmen[snowmanAt(x, y)];
        man.grown = 0;
        r = 13 * man.size;
      } else if (target === 'pile') {
        heap(pile, x - ledge.x, 24, -15, () => 0);
      } else {
        heap(ground, x, 26, -13, () => 0);
      }
      held = { x, y, vx: 0, vy: 0, r };
      burst(x, y, 7, 80);
      pointer.x = x;
      pointer.y = y;
      pointer.vx = 0;
      pointer.vy = 0;
      stage.style.cursor = 'grabbing';
      stage.style.userSelect = 'none';
      if (reducedMotion) draw();
    };

    const onMove = (event: PointerEvent) => {
      const { x, y } = local(event);
      const now = performance.now();
      const dt = Math.max(8, now - pointer.t) / 1000;
      if (pointer.t && dt < 0.2) {
        pointer.vx = pointer.vx * 0.6 + ((x - pointer.x) / dt) * 0.4;
        pointer.vy = pointer.vy * 0.6 + ((y - pointer.y) / dt) * 0.4;
      }
      pointer.x = x;
      pointer.y = y;
      pointer.t = now;
      if (!held) stage.style.cursor = !onControl(event.target) && grabTarget(x, y) ? 'grab' : '';
      else if (reducedMotion) {
        held.x = x;
        held.y = y;
        draw();
      }
    };

    const onUp = () => {
      if (!held) return;
      const idle = performance.now() - pointer.t > 90;
      const limit = (v: number) => (idle ? 0 : Math.max(-1300, Math.min(1300, v)));
      if (reducedMotion) {
        if (inMascot(held.x, held.y, held.r)) live.current.onMascotHit();
      } else {
        balls.push({ ...held, vx: limit(pointer.vx), vy: limit(pointer.vy) });
      }
      held = null;
      stage.style.cursor = '';
      stage.style.userSelect = '';
      if (reducedMotion) draw();
    };

    // Only block touch scrolling when a finger actually lands on snow.
    const onTouch = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || onControl(event.target)) return;
      const { x, y } = local(touch);
      if (held || grabTarget(x, y)) event.preventDefault();
    };

    const update = (dt: number) => {
      time += dt;
      const wind = Math.sin(time * 0.23) * 15 + Math.sin(time * 0.71) * 6;

      for (const f of flakes) {
        const beforeY = f.y;
        f.y += f.vy * dt;
        f.x += (wind * (f.r / 2.4) + Math.sin(time * 1.3 + f.phase) * f.sway) * dt;
        const dx = f.x - pointer.x;
        const dy = f.y - pointer.y;
        const near = 1 - (dx * dx + dy * dy) / 8100;
        if (near > 0) {
          f.x += pointer.vx * 0.16 * near * dt;
          f.y += pointer.vy * 0.1 * near * dt;
        }
        const h = pileAt(f.x);
        let landed = false;
        if (h >= 0 && beforeY <= ledge.y + 4 && f.y >= ledge.y - h) {
          heap(pile, f.x - ledge.x, 13, f.r * 0.42, (i) => pileMax[i]);
          landed = true;
        } else if (inMascot(f.x, f.y) && beforeY <= mascotTop() + 4) {
          live.current.onMascotFlake();
          landed = true;
        } else if (f.y > height - groundAt(f.x) + 3) {
          heap(ground, f.x, 16, f.r * 0.2, () => 6);
          landed = true;
        }
        if (landed || f.x < -40 || f.x > width + 40 || f.y > height) {
          if (live.current.falling) Object.assign(f, newFlake(false));
          else f.y = height + 100;
        }
      }
      pointer.vx *= 0.92;
      pointer.vy *= 0.92;

      // Loose snow slumps until its slope is stable.
      for (let i = 1; i < pile.length; i++) {
        const diff = pile[i] - pile[i - 1];
        if (Math.abs(diff) > 2.1) {
          const move = (Math.abs(diff) - 2.1) * 0.22 * Math.sign(diff);
          pile[i] -= move;
          pile[i - 1] += move;
        }
      }

      if (held) {
        held.x += (pointer.x - held.x) * Math.min(1, dt * 26);
        held.y += (pointer.y - held.y) * Math.min(1, dt * 26);
      }

      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        const beforeY = b.y;
        b.vy += 1250 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        const h = pileAt(b.x);
        let hit = false;
        if (inMascot(b.x, b.y, b.r * 0.5)) {
          live.current.onMascotHit();
          hit = true;
        } else if (h >= 0 && b.vy > 0 && beforeY <= ledge.y && b.y + b.r > ledge.y - h) {
          heap(pile, b.x - ledge.x, b.r * 2.6, b.r * 0.9, (c) => pileMax[c] * 1.7);
          hit = true;
        } else if (b.y + b.r > height - groundAt(b.x)) {
          heap(ground, b.x, b.r * 2.8, b.r * 0.8, () => 15);
          hit = true;
        }
        if (hit) burst(b.x, Math.min(b.y, height - 12), 20, 210);
        if (hit || b.x < -60 || b.x > width + 60) balls.splice(i, 1);
      }

      for (let i = crumbs.length - 1; i >= 0; i--) {
        const c = crumbs[i];
        c.vy += 620 * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.life -= dt * 1.15;
        if (c.life <= 0 || c.y > height - groundAt(c.x) + 4) crumbs.splice(i, 1);
      }

      // A lifted snowman is slowly rebuilt by the falling snow.
      if (live.current.falling) {
        for (const man of snowmen) if (man.grown < 1) man.grown = Math.min(1, man.grown + dt / 9);
      }
    };

    const circle = (x: number, y: number, r: number) => {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    };

    const drawBall = (b: Ball) => {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      circle(b.x, b.y, b.r);
      ctx.fill();
      ctx.strokeStyle = 'rgba(50, 110, 98, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = 'rgba(120, 180, 168, 0.28)';
      ctx.beginPath();
      circle(b.x + b.r * 0.22, b.y + b.r * 0.3, b.r * 0.6);
      ctx.fill();
    };

    const drawSnowman = (man: Snowman) => {
      const x = ledge.x + ledge.w - man.fromRight;
      const s = man.size * man.grown;
      if (s < 0.12) return;
      ctx.save();
      ctx.translate(x, ledge.y - Math.max(0, pileAt(x)) + 3);
      ctx.scale(s, s);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = 'rgba(38, 92, 80, 0.55)';
      ctx.lineWidth = 1.2;
      for (const [cy, r] of [[-10, 12], [-27, 8.5]]) {
        ctx.beginPath();
        circle(0, cy, r);
        ctx.fill();
        ctx.stroke();
      }
      ctx.fillStyle = '#D96016';
      ctx.fillRect(-8, -21.5, 16, 4);
      ctx.fillRect(3, -20, 4, 9);
      ctx.fillStyle = '#10241C';
      ctx.beginPath();
      circle(-3, -29, 1.2);
      circle(3, -29, 1.2);
      circle(0, -12, 1.2);
      circle(0, -7, 1.2);
      ctx.fill();
      ctx.fillStyle = '#E8792B';
      ctx.beginPath();
      ctx.moveTo(0, -27.4);
      ctx.lineTo(-7, -25.6);
      ctx.lineTo(0, -24.8);
      ctx.fill();
      if (man.hat) {
        ctx.fillStyle = '#10241C';
        ctx.fillRect(-9, -35.5, 18, 2.6);
        ctx.fillRect(-5.8, -44, 11.6, 9);
      }
      ctx.restore();
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);

      if (!reducedMotion) {
        ctx.fillStyle = '#ffffff';
        for (const f of flakes) {
          ctx.globalAlpha = f.alpha;
          ctx.beginPath();
          circle(f.x, f.y, f.r);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      if (ledge.w > 0) {
        if (ledge.w >= 260) snowmen.forEach(drawSnowman);
        ctx.beginPath();
        ctx.moveTo(ledge.x + 4, ledge.y + 5);
        for (let i = 0; i < pile.length; i++) {
          const x = Math.min(ledge.x + ledge.w, ledge.x + i * STEP);
          // Tuck the ends into the card's rounded corners.
          const edge = Math.min(i, pile.length - 1 - i) * STEP;
          const tuck = edge < 20 ? (1 - edge / 20) ** 2 * 8 : 0;
          ctx.lineTo(x, ledge.y - pile[i] + tuck);
        }
        for (let i = pile.length - 1; i >= 0; i--) {
          const x = Math.min(ledge.x + ledge.w, ledge.x + i * STEP);
          const edge = Math.min(i, pile.length - 1 - i) * STEP;
          const tuck = edge < 20 ? (1 - edge / 20) ** 2 * 8 : 0;
          const drip = pile[i] > 5 ? 2.4 + Math.sin(i * 0.23) * 1.8 + Math.sin(i * 0.61) * 1.1 : 0;
          ctx.lineTo(x, ledge.y + tuck + drip);
        }
        ctx.closePath();
        ctx.shadowColor = SHADE;
        ctx.shadowBlur = 5;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.shadowColor = 'transparent';
      }

      ctx.beginPath();
      ctx.moveTo(0, height + 2);
      for (let i = 0; i < ground.length; i++) ctx.lineTo(i * STEP, height - groundBase[i] - ground[i]);
      ctx.lineTo(width, height + 2);
      ctx.closePath();
      ctx.fillStyle = GROUND;
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      for (const c of crumbs) {
        ctx.globalAlpha = Math.max(0, Math.min(1, c.life * 1.5));
        ctx.beginPath();
        circle(c.x, c.y, c.r);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      balls.forEach(drawBall);
      if (held) drawBall(held);
    };

    const frame = (now: number) => {
      raf = 0;
      const dt = Math.min(0.04, (now - (last || now)) / 1000);
      last = now;
      update(dt);
      draw();
      if (visible) raf = requestAnimationFrame(frame);
    };

    const sync = () => {
      measure();
      if (reducedMotion || !raf) draw();
    };

    measure();
    draw();
    if (!reducedMotion) raf = requestAnimationFrame(frame);

    const resize = new ResizeObserver(sync);
    resize.observe(stage);
    if (ledgeRef.current) resize.observe(ledgeRef.current);
    if (mascotRef.current) resize.observe(mascotRef.current);
    // Fonts can shift the box without resizing it.
    void document.fonts?.ready.then(sync);

    const watch = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !raf && !reducedMotion) {
        last = 0;
        raf = requestAnimationFrame(frame);
      }
    });
    watch.observe(stage);

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('touchstart', onTouch, { passive: false });
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      watch.disconnect();
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('touchstart', onTouch);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      stage.style.cursor = '';
      stage.style.userSelect = '';
    };
  }, [stageRef, ledgeRef, mascotRef, reducedMotion]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
});
