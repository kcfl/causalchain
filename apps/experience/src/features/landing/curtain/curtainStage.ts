import { CurtainRenderer, type CurtainLook, type CurtainPainter } from './curtainRenderer';
import { CurtainSim, layoutCurtain } from './curtainSim';
import { riggingFor } from './curtainRigging';
import { CurtainWarp } from './curtainWarp';

function rigged(width: number, height: number, seam: number) {
  const pitch = Math.min(104, Math.max(42, width / 19));
  const { travel, ...rig } = riggingFor(height, pitch);
  return layoutCurtain(width, height, seam, travel, rig.barY, rig.gap, rig.pulley, rig.gather);
}

/** Retina is worth having on velvet, but not at any price. */
const MAX_PIXEL_RATIO = 2;
const MAX_PIXELS = 4_600_000;
/** How much is measured before deciding whether the resolution has to change. */
const TUNING_FRAMES = 24;
const TUNING_MS = 700;
const SLOW_FRAME_MS = 23;
const LOWEST_PIXEL_RATIO = 0.8;

const LIGHTS_UP_MS = 1100;
/** Time for the word to go from flat page text to ink lying in the folds. */
const PRINT_SETTLE_MS = 340;

const ease = (t: number) => {
  const p = Math.min(1, Math.max(0, t));
  return p * p * (3 - 2 * p);
};

export interface CurtainSetting {
  /** x where the two halves meet, in px. */
  seam: number;
  word: CurtainLook['word'];
  lamp: CurtainLook['lamp'];
}

export interface CurtainOpening {
  /** Paints what should be on the cloth when it starts to move, in viewport px. */
  print: (ctx: CanvasRenderingContext2D) => void;
  onOpened: () => void;
}

/** Runs one curtain inside `host`: canvas, frame loop, pointer, resizing, teardown. */
export class CurtainStage {
  private canvas = document.createElement('canvas');
  private readonly observer: ResizeObserver;
  private painter: CurtainPainter | null = null;
  private sim: CurtainSim;
  private setting: CurtainSetting | null = null;
  private glow = 0;
  private raf = 0;
  private lastFrame = 0;
  private litSince = 0;
  private openedSince = 0;
  private onOpened: (() => void) | null = null;
  private pixelRatio = 1;
  private readonly intervals: number[] = [];
  /** State before the last drop in resolution, to check that it was worth it. */
  private trial: { median: number; pixelRatio: number } | null = null;
  private tuned = false;
  private stale = true;
  private pointer: { x: number; y: number; at: number } | null = null;

  /** With `calm`, the curtain is drawn once and never moves. */
  constructor(
    private readonly host: HTMLElement,
    private readonly calm: boolean,
  ) {
    const { width, height } = this.size();
    this.sim = new CurtainSim(rigged(width, height, width / 2));
    this.painter = this.choosePainter();
    this.pixelRatio = this.idealPixelRatio();
    this.fitCanvas();

    this.observer = new ResizeObserver(() => {
      const now = this.size();
      const { layout } = this.sim;
      if (now.width !== layout.width || now.height !== layout.height) this.rehang();
    });
    this.observer.observe(host);
    if (!calm) window.addEventListener('pointermove', this.handlePointer, { passive: true });
    this.schedule();
  }

  arrange(setting: CurtainSetting): void {
    const moved = this.setting?.seam !== setting.seam;
    this.setting = setting;
    if (moved && !this.sim.pulling) this.rehang();
    this.stale = true;
    this.schedule();
  }

  /** 0–1: how much light the word throws on the cloth around it. */
  setGlow(level: number): void {
    if (level === this.glow) return;
    this.glow = level;
    if (!this.calm) return;
    this.stale = true;
    this.schedule();
  }

  /**
   * Parts the curtain. Returns false if there is no cloth on screen to move, in which
   * case the caller has to reveal the page some other way.
   */
  open({ print, onOpened }: CurtainOpening): boolean {
    const { painter, sim } = this;
    if (!painter || !this.litSince || this.calm || sim.pulling) return false;

    const { width, height } = sim.layout;
    const picture = document.createElement('canvas');
    picture.width = this.canvas.width;
    picture.height = this.canvas.height;
    const ctx = picture.getContext('2d');
    if (ctx) {
      ctx.scale(picture.width / width, picture.height / height);
      print(ctx);
      painter.setPrint(picture, sim);
    }
    this.onOpened = onOpened;
    this.openedSince = performance.now();
    sim.pull();
    this.stale = true;
    this.schedule();
    return true;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.observer.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    window.removeEventListener('pointermove', this.handlePointer);
    this.painter?.dispose();
    this.painter = null;
    this.onOpened = null;
    this.canvas.remove();
  }

  private mountCanvas(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.canvas.remove();
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    this.canvas.addEventListener('webglcontextlost', this.handleLost);
    this.host.append(this.canvas);
  }

  private choosePainter(): CurtainPainter | null {
    this.mountCanvas();
    const gpu = CurtainRenderer.create(this.canvas);
    if (gpu) return gpu;
    // A canvas that has been asked for WebGL cannot switch to 2D, so start afresh.
    this.mountCanvas();
    try {
      const warp = new CurtainWarp(this.canvas);
      this.canvas.style.opacity = '0';
      this.canvas.style.transition = `opacity ${LIGHTS_UP_MS}ms ease`;
      return warp;
    } catch {
      return null;
    }
  }

  private size() {
    return {
      width: Math.max(1, this.host.clientWidth || window.innerWidth),
      height: Math.max(1, this.host.clientHeight || window.innerHeight),
    };
  }

  private idealPixelRatio(): number {
    if (this.painter && !this.painter.live) return 1;
    const { width, height } = this.size();
    return Math.min(
      window.devicePixelRatio || 1,
      MAX_PIXEL_RATIO,
      Math.sqrt(MAX_PIXELS / (width * height)),
    );
  }

  private fitCanvas(): void {
    const { width, height } = this.size();
    this.canvas.width = Math.max(1, Math.round(width * this.pixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * this.pixelRatio));
    this.stale = true;
  }

  private rehang(): void {
    const { width, height } = this.size();
    const seam = this.setting?.seam ?? width / 2;
    this.sim.relayout(rigged(width, height, seam));
    const wanted = this.idealPixelRatio();
    if (wanted < this.pixelRatio) this.pixelRatio = wanted;
    this.fitCanvas();
    // Resizing wipes the canvas, so repaint before the browser shows it.
    if (this.litSince) this.painter?.draw(this.sim, this.look(performance.now()));
    this.schedule();
  }

  private schedule(): void {
    if (!this.raf && this.painter) this.raf = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    const { painter, sim } = this;
    if (!painter) return;

    try {
      if (!painter.prepare(sim, this.look(now))) {
        this.schedule();
        return;
      }
    } catch (error) {
      console.warn('Stage curtain unavailable, falling back to a plain fade.', error);
      this.giveUp();
      return;
    }

    if (!this.litSince) {
      this.litSince = now;
      this.canvas.style.opacity = '1';
    }
    const interval = this.lastFrame ? now - this.lastFrame : 1000 / 60;
    this.lastFrame = now;

    if (this.calm) {
      if (this.stale) painter.draw(sim, this.look(now));
      this.stale = false;
      return;
    }

    if (painter.live || sim.pulling) sim.advance(interval / 1000);
    if (painter.live) this.tune(interval);
    if (painter.live || sim.pulling || this.stale) painter.draw(sim, this.look(now));
    this.stale = false;

    // On slow GPUs the last fold can keep the transparent loader rendering
    // long after the 2.2 second pull. Release the canvas and finish the intro.
    if (sim.cleared || (this.onOpened && now - this.openedSince >= 5500)) {
      const done = this.onOpened;
      this.onOpened = null;
      done?.();
      return;
    }
    this.schedule();
  };

  private look(now: number): CurtainLook {
    const { width, height } = this.sim.layout;
    const since = this.openedSince ? now - this.openedSince : 0;
    return {
      lights: this.calm ? 1 : ease((now - this.litSince) / LIGHTS_UP_MS),
      glow: this.glow * (1 - ease(since / 620)),
      open: this.sim.openness,
      printLit: ease(since / PRINT_SETTLE_MS),
      word: this.setting?.word ?? [width / 2, height / 2, width * 0.43, height * 0.12],
      lamp: this.setting?.lamp ?? [width / 2, height * 0.17, 56],
      lampGlow: 1 - ease(since / 300),
    };
  }

  /** Finds a resolution this GPU can keep up with. Uses the median, so one hitch is ignored. */
  private tune(interval: number): void {
    if (this.tuned) return;
    const { intervals } = this;
    intervals.push(interval);
    const elapsed = intervals.reduce((sum, ms) => sum + ms, 0);
    if (intervals.length < TUNING_FRAMES && (elapsed < TUNING_MS || intervals.length < 5)) return;
    const median = intervals.sort((a, b) => a - b)[intervals.length >> 1];
    intervals.length = 0;

    if (this.trial && median > this.trial.median * 0.85) {
      // Fewer pixels did not help, so the limit is elsewhere (a 30 Hz screen, a busy page).
      this.pixelRatio = this.trial.pixelRatio;
      this.tuned = true;
      this.fitCanvas();
      return;
    }
    this.trial = null;
    if (median <= SLOW_FRAME_MS || this.pixelRatio <= LOWEST_PIXEL_RATIO) return;
    this.trial = { median, pixelRatio: this.pixelRatio };
    const step = Math.min(0.85, Math.max(0.5, Math.sqrt(1000 / 60 / median)));
    this.pixelRatio = Math.max(LOWEST_PIXEL_RATIO, this.pixelRatio * step);
    this.fitCanvas();
  }

  private giveUp(): void {
    this.painter?.dispose();
    this.painter = null;
    this.canvas.remove();
    const done = this.onOpened;
    this.onOpened = null;
    done?.();
  }

  private readonly handleLost = (): void => this.giveUp();

  private readonly handlePointer = (event: PointerEvent): void => {
    const previous = this.pointer;
    const { clientX: x, clientY: y, timeStamp: at } = event;
    this.pointer = { x, y, at };
    // After a pause the hand has lifted off; the next contact starts a new stroke.
    if (!previous || at - previous.at > 120 || !this.litSince || !this.painter?.live) return;
    this.sim.brush(x, y, x - previous.x, y - previous.y);
  };
}
