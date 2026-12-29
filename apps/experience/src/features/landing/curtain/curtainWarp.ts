import { CurtainRenderer, type CurtainLook, type CurtainPainter } from './curtainRenderer';
import { SIM_COLS, SIM_ROWS, type CurtainSim } from './curtainSim';

/** Pixels in the still. Enough to look like cloth, quick enough to render on a CPU. */
const STILL_PIXELS = 620_000;
const ROW_STEP = 2;

/**
 * Curtain for machines without a GPU.
 *
 * Shading velvet every frame is out of reach there, so this renders one still of the
 * hanging cloth and bends that picture with the same simulation the GPU version uses.
 */
export class CurtainWarp implements CurtainPainter {
  readonly live = false;

  private readonly ctx: CanvasRenderingContext2D;
  private readonly still = document.createElement('canvas');
  private studio: CurtainRenderer | null = null;
  private studioCanvas: HTMLCanvasElement | null = null;
  private state: 'empty' | 'compiling' | 'rendering' | 'ready' = 'empty';

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is unavailable.');
    this.ctx = ctx;
  }

  prepare(sim: CurtainSim, look: CurtainLook): boolean {
    if (this.state === 'ready') return true;
    const { width, height } = sim.layout;

    if (this.state === 'empty') {
      const scale = Math.min(1, Math.sqrt(STILL_PIXELS / (width * height)));
      this.still.width = Math.round(width * scale);
      this.still.height = Math.round(height * scale);
      this.studioCanvas = document.createElement('canvas');
      this.studioCanvas.width = this.still.width;
      this.studioCanvas.height = this.still.height;
      this.studio = CurtainRenderer.create(this.studioCanvas, true);
      if (!this.studio) {
        this.paintPlainFolds(sim);
        this.state = 'ready';
        return true;
      }
      this.state = 'compiling';
    }

    const { studio, studioCanvas } = this;
    if (!studio || !studioCanvas) return false;
    if (this.state === 'compiling') {
      if (!studio.prepare()) return false;
      studio.draw(sim, { ...look, lights: 1, glow: 0.35, open: 0 });
      this.state = 'rendering';
    }
    if (!studio.finished()) return false;
    this.still.getContext('2d')?.drawImage(studioCanvas, 0, 0);
    studio.dispose();
    this.studio = null;
    this.studioCanvas = null;
    this.state = 'ready';
    return true;
  }

  setPrint(picture: HTMLCanvasElement): void {
    const { still } = this;
    const { width, height } = still;
    const word = document.createElement('canvas');
    word.width = width;
    word.height = height;
    const ink = word.getContext('2d');
    if (!ink) return;
    // Take the folds' light and shade, brightened, and keep it only inside the letters.
    ink.filter = 'saturate(0) brightness(4.2)';
    ink.drawImage(still, 0, 0);
    ink.filter = 'none';
    ink.globalCompositeOperation = 'multiply';
    ink.drawImage(picture, 0, 0, width, height);
    ink.globalCompositeOperation = 'destination-in';
    ink.drawImage(picture, 0, 0, width, height);

    const cloth = still.getContext('2d');
    if (!cloth) return;
    cloth.drawImage(picture, 0, 0, width, height);
    cloth.globalAlpha = 0.82;
    cloth.drawImage(word, 0, 0);
    cloth.globalAlpha = 1;
  }

  draw(sim: CurtainSim, look: CurtainLook): void {
    const { ctx, canvas, still } = this;
    const { width, height, lead, length, top, drop } = sim.layout;
    const scale = canvas.width / width;
    const sx = still.width / width;
    const sy = still.height / height;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!sim.pulling) {
      ctx.drawImage(still, 0, 0, canvas.width, canvas.height);
      return;
    }

    ctx.fillStyle = `rgba(4, 12, 9, ${0.5 * Math.max(0, 1 - look.open / 0.6)})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // The right half hangs behind the left one, so it goes down first.
    for (const half of [1, 0] as const) {
      const side = half === 0 ? -1 : 1;
      const du = length[half] / (SIM_COLS - 1);
      const dy = drop / (SIM_ROWS - 1);
      const at = (col: number, row: number) => {
        const o = (half * SIM_ROWS * SIM_COLS + row * SIM_COLS + col) * 4;
        return {
          x: lead[half] + side * (col * du + sim.state[o]),
          y: top + row * dy - sim.state[o + 1],
          gap: sim.state[o + 3],
        };
      };

      // Shadow on the page beside the leading edge, sheared to follow it.
      const reach = width * 0.07;
      const fade = ctx.createLinearGradient(0, 0, -side * reach, 0);
      fade.addColorStop(0, 'rgba(4, 12, 9, 0.5)');
      fade.addColorStop(1, 'rgba(4, 12, 9, 0)');
      ctx.fillStyle = fade;
      for (let row = 0; row < SIM_ROWS - 1; row++) {
        const a = at(0, row);
        const b = at(0, row + 1);
        const h = b.y - a.y;
        ctx.setTransform(scale, 0, (scale * (b.x - a.x)) / h, scale, scale * a.x, scale * a.y);
        ctx.fillRect(side > 0 ? -reach : 0, 0, reach, h + 0.5);
      }

      // Solid cloth behind the picture, so no page shows between its cells.
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.beginPath();
      for (let row = 0; row < SIM_ROWS; row++) {
        const p = at(0, row);
        ctx.lineTo(p.x + side, p.y);
      }
      for (let col = 1; col < SIM_COLS; col++) {
        const p = at(col, SIM_ROWS - 1);
        ctx.lineTo(p.x, p.y);
      }
      ctx.lineTo(at(SIM_COLS - 1, 0).x, top);
      ctx.fillStyle = '#080a12';
      ctx.fill();

      for (let col = SIM_COLS - 2; col >= 0; col--) {
        for (let row = 0; row < SIM_ROWS - 1; row += ROW_STEP) {
          const next = Math.min(SIM_ROWS - 1, row + ROW_STEP);
          const a = at(col, row);
          const b = at(col + 1, row);
          const c = at(col, next);
          const d = at(col + 1, next);
          const cellH = (next - row) * dy;
          const restX = lead[half] + side * col * du;
          const restY = top + row * dy;
          // Maps the resting cell onto its current parallelogram.
          const xx = (b.x - a.x) / (side * du);
          const xy = (b.y - a.y) / (side * du);
          const yx = (c.x - a.x) / cellH;
          const yy = (c.y - a.y) / cellH;
          ctx.setTransform(
            scale * xx, scale * xy, scale * yx, scale * yy,
            scale * (a.x - xx * restX - yx * restY),
            scale * (a.y - xy * restX - yy * restY),
          );
          // Neighbours lean by different amounts, which would leave a wedge between them.
          // Reach far enough over the previous column to cover it.
          const wedge = Math.abs(d.x - (b.x + c.x - a.x)) / Math.max(0.15, Math.abs(xx));
          const over = Math.min(du, wedge) + 0.75;
          const x0 = Math.max(0, side > 0 ? restX - 0.75 : restX - du - over);
          const x1 = Math.min(width, side > 0 ? restX + du + over : restX + 0.75);
          const y0 = Math.max(0, restY - 0.75);
          const y1 = Math.min(height, restY + cellH + 1.5);
          if (x1 <= x0 || y1 <= y0) continue;
          ctx.drawImage(
            still,
            x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy,
            x0, y0, x1 - x0, y1 - y0,
          );
          // Bunched cloth keeps its light to itself.
          const shade = Math.max(0, 1 - (a.gap + b.gap) / 2) * 0.42;
          if (shade > 0.02) {
            ctx.fillStyle = `rgba(3, 4, 7, ${shade.toFixed(3)})`;
            ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          }
        }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  dispose(): void {
    this.studio?.dispose();
    this.studio = null;
  }

  /** No WebGL at all: folds and pile from plain gradients, under the same pool of light. */
  private paintPlainFolds(sim: CurtainSim): void {
    const { still } = this;
    const { width, height } = still;
    const ctx = still.getContext('2d');
    if (!ctx) return;
    const pitch = sim.layout.pitch * (width / sim.layout.width);
    for (let i = 0, x = -pitch * 0.6; x < width; i++) {
      const w = pitch * (1 + 0.24 * Math.sin(i * 2.4));
      const crest = 44 + 13 * Math.sin(i * 1.7);
      const fold = ctx.createLinearGradient(x, 0, x + w, 0);
      fold.addColorStop(0, '#080a12');
      fold.addColorStop(0.14, `rgb(${crest * 0.6}, ${crest * 0.68}, ${crest})`);
      fold.addColorStop(0.24, `rgb(${crest * 1.35}, ${crest * 1.5}, ${crest * 2})`);
      fold.addColorStop(0.4, `rgb(${crest * 0.78}, ${crest * 0.86}, ${crest * 1.28})`);
      fold.addColorStop(0.62, `rgb(${crest * 0.55}, ${crest * 0.62}, ${crest * 0.95})`);
      fold.addColorStop(0.78, '#0a0c15');
      fold.addColorStop(1, '#06070c');
      ctx.fillStyle = fold;
      ctx.fillRect(x, 0, w + 1, height);
      x += w;
    }

    const tuft = document.createElement('canvas');
    tuft.width = 96;
    tuft.height = 128;
    const pile = tuft.getContext('2d');
    if (pile) {
      for (let i = 0; i < 5200; i++) {
        pile.fillStyle = i % 2 ? 'rgba(150, 170, 220, 0.07)' : 'rgba(0, 0, 4, 0.16)';
        pile.fillRect(Math.random() * 96, Math.random() * 128, 1, 2 + Math.random() * 4);
      }
      const pattern = ctx.createPattern(tuft, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, width, height);
      }
    }

    const pool = ctx.createRadialGradient(
      width * 0.47, height * 0.44, 0,
      width * 0.47, height * 0.44, Math.max(width, height) * 0.64,
    );
    pool.addColorStop(0, 'rgba(4, 5, 9, 0)');
    pool.addColorStop(0.45, 'rgba(4, 5, 9, 0.18)');
    pool.addColorStop(1, 'rgba(4, 5, 9, 0.84)');
    ctx.fillStyle = pool;
    ctx.fillRect(0, 0, width, height);
  }
}
