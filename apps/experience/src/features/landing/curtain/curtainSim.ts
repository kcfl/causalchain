/**
 * Reduced-order cloth for a two-part theatre curtain, rigged like a flybar drop:
 * the leading edges run away horizontally as the flybar carries the rest of the
 * fabric up. Each half is a chain hanging from a carrier on its rope, weighted at
 * the hem, and the renderer below dresses this with a flying bar, two ropes and a
 * gathered stack over each side.
 */

export const SIM_COLS = 26;
export const SIM_ROWS = 18;

const HALVES = 2;
const NODES = SIM_COLS * SIM_ROWS;

/** Fixed physics step; frames are split into as many of these as they need. */
const STEP = 1 / 240;
/** Longest stretch simulated per frame: keeps real time down to ~3 fps, ignores sleeping tabs. */
const MAX_FRAME = 0.4;

/** sqrt(drop / gravity) in seconds. Larger values read as a taller, heavier curtain. */
const SWING = 0.32;
/** Weight sewn into the hem, as a fraction of the weight of the whole drop. */
const HEM_WEIGHT = 0.07;
const AIR_DRAG = 1.9;
const FABRIC_DAMPING = 16;
const SIDEWAYS_COUPLING = 130;

/** How much of its width the fabric gives up once fully bunched. */
const SQUEEZE = 0.74;
/** Softness of the bunching front, in pleats. */
const BUNCH_REACH = 2.4;
/** Neighbouring columns never close up further than this fraction of their rest gap. */
const MIN_GAP = 0.14;

const PULL_SECONDS = 2.2;
/** The right-hand rope takes up a moment later, as real ones do. */
const LAG_FROM_PULL = 0.04;

export interface CurtainLayout {
  width: number;
  height: number;
  /** Rest x of the leading edge, inset from the seam: left half (in front), right (behind). */
  lead: [number, number];
  /** Fabric width of each half at rest. */
  length: [number, number];
  /** y of the track, just above the viewport. */
  top: number;
  /** Distance from track to hem. */
  drop: number;
  /** Rope travel while the curtain is up, in px. */
  travel: number;
  /** Flybar height at rest, above the viewport. */
  barY: number;
  /** Overlap of the two halves at rest. */
  gap: number;
  /** Where the haul rope re-enters the stack, as a share of the flybar height. */
  pulley: number;
  /** Height of the fully gathered stack, as a share of the drop. */
  gather: number;
  /** Rest distance between neighbouring pleats. */
  pitch: number;
}

/**
 * Rigging numbers that change with the viewport: the flybar sits just off the top,
 * the rope covers the drop and a few pleat widths, and the stack is as deep as the
 * two-centre pleats are wide.
 */
export function layoutCurtain(
  width: number,
  height: number,
  seam: number,
  travel: number,
  barY: number,
  gap: number,
  pulley: number,
  gather: number,
): CurtainLayout {
  const pitch = Math.min(104, Math.max(42, width / 19));
  const overlap = pitch * 0.6;
  const overscan = pitch * 1.7;
  const behind = seam - overlap;
  return {
    width,
    height,
    lead: [seam, behind],
    length: [seam + overscan, width - behind + overscan],
    top: -0.05 * height,
    drop: 1.066 * height,
    travel,
    barY,
    gap,
    pulley,
    gather,
    pitch,
  };
}

/** Slow to get moving, quick through the middle, soft landing off-stage. */
function pullEase(p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const gained = p ** 2.15;
  const left = (1 - p) ** 1.35;
  return gained / (gained + left);
}

export class CurtainSim {
  /** RGBA per node: outward shift, lift, depth, compression. Left half first. */
  readonly state = new Float32Array(NODES * HALVES * 4);
  /** Height of the weighted hem of each half, which the flybar has to clear. */
  readonly hem = new Float32Array(2);

  private readonly x = new Float32Array(NODES * HALVES);
  private readonly z = new Float32Array(NODES * HALVES);
  private readonly vx = new Float32Array(NODES * HALVES);
  private readonly vz = new Float32Array(NODES * HALVES);
  private readonly draft = new Float32Array(NODES * HALVES);
  private readonly carriers = new Float32Array(SIM_COLS);
  /** No two pleats bunch alike. */
  private readonly slack = Float32Array.from(
    { length: SIM_COLS * HALVES },
    (_, i) => 0.99 + 0.12 * Math.sin(i * 2.399) * Math.cos(i * 0.71),
  );
  private clock = 0;
  private pulledFor = -1;

  constructor(public layout: CurtainLayout) {
    this.publish();
  }

  get pulling(): boolean {
    return this.pulledFor >= 0;
  }

  /** 0 closed, 1 once the rope has finished moving. */
  get openness(): number {
    return pullEase(this.pulledFor / PULL_SECONDS);
  }

  /** True once every part of both halves has left the viewport. */
  get cleared(): boolean {
    if (!this.pulling) return false;
    for (let half = 0; half < HALVES; half++) {
      const exit = this.exitDistance(half);
      for (let row = 0; row < SIM_ROWS; row++) {
        if (this.x[half * NODES + row * SIM_COLS] < exit) return false;
      }
    }
    return true;
  }

  pull(): void {
    if (!this.pulling) this.pulledFor = 0;
  }

  /** Re-hangs the curtain for a new viewport, keeping whatever motion is under way. */
  relayout(layout: CurtainLayout): void {
    const across = layout.width / this.layout.width;
    for (let n = 0; n < this.x.length; n++) {
      this.x[n] *= across;
      this.vx[n] *= across;
    }
    this.layout = layout;
    this.publish();
  }

  /**
   * A hand brushing past: pushes the cloth back and drags it along. Works from the
   * distance moved, so it feels the same however often the browser reports the pointer.
   */
  brush(px: number, py: number, movedX: number, movedY: number): void {
    const { lead, top, drop, length, pitch } = this.layout;
    const reach = pitch * 1.9;
    const moved = Math.min(70, Math.hypot(movedX, movedY));
    const along = Math.max(-70, Math.min(70, movedX));
    const give = pitch * 0.75;
    for (let half = 0; half < HALVES; half++) {
      const side = half === 0 ? -1 : 1;
      const du = length[half] / (SIM_COLS - 1);
      for (let row = 1; row < SIM_ROWS; row++) {
        const dy = top + (row / (SIM_ROWS - 1)) * drop - py;
        for (let col = 0; col < SIM_COLS; col++) {
          const n = half * NODES + row * SIM_COLS + col;
          const dx = lead[half] + side * (col * du + this.x[n]) - px;
          const near = Math.exp(-(dx * dx + dy * dy) / (2 * reach * reach));
          if (near < 0.01) continue;
          // Cloth already pushed out of place has less give left, so shaking the
          // pointer cannot pump the hem up until it swings into view.
          const slackZ = Math.max(0, 1 - Math.abs(this.z[n]) / give);
          const slackX = Math.max(0, 1 - Math.abs(this.x[n]) / give);
          this.vz[n] -= moved * near * slackZ * slackZ;
          this.vx[n] += side * along * 0.7 * near * slackX * slackX;
        }
      }
    }
  }

  advance(seconds: number): void {
    const frame = Math.min(MAX_FRAME, Math.max(0, seconds));
    const steps = Math.max(1, Math.round(frame / STEP));
    this.stirAir();
    for (let i = 0; i < steps; i++) {
      this.clock += STEP;
      if (this.pulling) this.pulledFor += STEP;
      this.integrate(STEP);
    }
    this.publish();
  }

  /** Rope travel after which a leading edge is out of sight, folds included. */
  private exitDistance(half: number): number {
    const { width, lead, pitch } = this.layout;
    return (half === 0 ? lead[0] : width - lead[1]) + pitch * 0.8;
  }

  /** How much rope has been taken up since the pull began, per half. */
  private hauled(half: number): number {
    const wait = half === 0 ? 0 : 0.045;
    return pullEase(Math.max(0, this.pulledFor - wait) / PULL_SECONDS) * this.layout.travel;
  }

  private travel(half: number): number {
    return this.hauled(half);
  }

  /**
   * How high the flybar has carried a half, at every row down the drop. The leading
   * rows go first; each row behind takes a little longer to answer its rope, so the
   * hem lags and swings under the bar.
   */
  private riseFor(half: number, row: number): number {
    const { drop, gather, pitch } = this.layout;
    const stackTop = drop * gather;
    const u = (row / (SIM_ROWS - 1)) * drop;
    const carried = this.hauled(half);
    // Leading rows run with the rope; rows behind it pick up after a delay.
    // The edges answer the rope first; the middle of each half follows, so the hem
    // hangs in a shallow catenary under the bar.
    const lag = Math.max(0, u - stackTop) * LAG_FROM_PULL;
    return Math.min(carried + pitch * 1.2, Math.max(0, carried - lag));
  }

  /** Slow draughts at rest; a stronger flutter wherever the cloth is moving fast. */
  private stirAir(): void {
    const t = this.clock;
    const calm = this.layout.drop * 0.1;
    for (let half = 0; half < HALVES; half++) {
      for (let row = 1; row < SIM_ROWS; row++) {
        const down = row / (SIM_ROWS - 1);
        for (let col = 0; col < SIM_COLS; col++) {
          const n = half * NODES + row * SIM_COLS + col;
          const u = col + half * 31;
          const breeze =
            Math.sin(u * 0.33 - t * 0.83 + down * 2.1) +
            0.6 * Math.sin(u * 0.71 + t * 1.27 - down * 3.4) +
            0.35 * Math.sin(u * 1.37 - t * 1.9 + down * 5.2);
          const flutter = this.vx[n] * Math.sin(u * 0.9 + down * 7 - t * 9) * 1.5;
          this.draft[n] = (calm * breeze + flutter) * down;
        }
      }
    }
  }

  /**
   * Quasi-static bunching: the push fades with every carrier it has to move, so the
   * squeeze is strongest at the leading edge and dies away at the front.
   */
  private placeCarriers(half: number): void {
    const { length, pitch } = this.layout;
    const travel = this.travel(half);
    const reach = pitch * BUNCH_REACH;
    const goal = travel / SQUEEZE;

    // Newton's method for how far the bunching front has travelled.
    let front = goal + reach;
    for (let i = 0; i < 8; i++) {
      const fade = Math.exp(-front / reach);
      front -= (front - reach * (1 - fade) - goal) / Math.max(1e-4, 1 - fade);
    }
    if (travel <= 0) front = 0;

    const du = length[half] / (SIM_COLS - 1);
    const beyond = Math.max(0, front - length[half]);
    let shift = SQUEEZE * (beyond - reach * (1 - Math.exp(-beyond / reach)));
    let outer = SQUEEZE * (1 - Math.exp(-beyond / reach));
    for (let col = SIM_COLS - 1; col >= 0; col--) {
      const ahead = Math.max(0, front - col * du);
      const squeeze =
        SQUEEZE * this.slack[half * SIM_COLS + col] * (1 - Math.exp(-ahead / reach));
      if (col < SIM_COLS - 1) shift += (squeeze + outer) * 0.5 * du;
      outer = squeeze;
      this.carriers[col] = shift;
    }
  }

  private integrate(dt: number): void {
    const { x, z, vx, vz, draft } = this;
    const { drop, length } = this.layout;
    const ds = drop / (SIM_ROWS - 1);
    const gravity = drop / (SWING * SWING);
    const hem = HEM_WEIGHT * drop;

    for (let half = 0; half < HALVES; half++) {
      const base = half * NODES;
      this.hem[half] = 0;
      this.placeCarriers(half);
      for (let col = 0; col < SIM_COLS; col++) {
        const n = base + col;
        vx[n] = (this.carriers[col] - x[n]) / dt;
        x[n] = this.carriers[col];
      }

      for (let row = 1; row < SIM_ROWS; row++) {
        const last = row === SIM_ROWS - 1;
        // Tension at a point is the weight of everything hanging below it.
        const up = last
          ? gravity / ds
          : (gravity * (drop - (row - 0.5) * ds + hem)) / (ds * ds);
        const down = last ? 0 : (gravity * (drop - (row + 0.5) * ds + hem)) / (ds * ds);

        for (let col = 0; col < SIM_COLS; col++) {
          const n = base + row * SIM_COLS + col;
          const above = n - SIM_COLS;
          const below = last ? n : n + SIM_COLS;
          const track = base + col;
          const left = col > 0 ? 1 : 0;
          const right = col < SIM_COLS - 1 ? 1 : 0;
          const lag = x[n] - x[track];

          vx[n] +=
            dt *
            (down * (x[below] - x[n]) -
              up * (x[n] - x[above]) -
              AIR_DRAG * vx[n] +
              FABRIC_DAMPING * (vx[above] - 2 * vx[n] + vx[below]) +
              SIDEWAYS_COUPLING *
                (x[n - left] - x[track - left] - 2 * lag + (x[n + right] - x[track + right])) +
              draft[n] * 0.3);
          vz[n] +=
            dt *
            (down * (z[below] - z[n]) -
              up * (z[n] - z[above]) -
              AIR_DRAG * vz[n] +
              FABRIC_DAMPING * (vz[above] - 2 * vz[n] + vz[below]) +
              SIDEWAYS_COUPLING * (z[n - left] - 2 * z[n] + z[n + right]) +
              draft[n]);
        }
      }

      const du = length[half] / (SIM_COLS - 1);
      const tightest = du * MIN_GAP;
      for (let row = 1; row < SIM_ROWS; row++) {
        const rise = this.riseFor(half, row);
        for (let col = 0; col < SIM_COLS; col++) {
          const n = base + row * SIM_COLS + col;
          // The rope is taut: whatever the row lags by, the bar answers for.
          x[n] += vx[n] * dt;
          z[n] += vz[n] * dt;
          this.hem[half] = Math.max(this.hem[half], rise);
        }
        // Folds stack against each other; they never pass through.
        for (let col = 1; col < SIM_COLS; col++) {
          const n = base + row * SIM_COLS + col;
          const overlap = tightest - (x[n] - x[n - 1] + du);
          if (overlap <= 0) continue;
          x[n] += overlap;
          const shared = (vx[n] + vx[n - 1]) * 0.5;
          vx[n] = shared;
          vx[n - 1] = shared;
        }
      }
    }
  }

  private publish(): void {
    const { x, z, state } = this;
    const { drop, length } = this.layout;
    const ds = drop / (SIM_ROWS - 1);
    for (let half = 0; half < HALVES; half++) {
      const du = length[half] / (SIM_COLS - 1);
      for (let col = 0; col < SIM_COLS; col++) {
        let lift = 0;
        for (let row = 0; row < SIM_ROWS; row++) {
          const n = half * NODES + row * SIM_COLS + col;
          const rise = this.pulling ? this.riseFor(half, row) : 0;
          if (row > 0) {
            // Cloth does not stretch, so leaning over shortens it and raises the hem.
            const leanX = (x[n] - x[n - SIM_COLS]) / ds;
            const leanZ = (z[n] - z[n - SIM_COLS]) / ds;
            lift += ds * (1 - Math.sqrt(Math.max(0.12, 1 - leanX * leanX - leanZ * leanZ)));
          }
          const from = Math.max(0, col - 1);
          const to = Math.min(SIM_COLS - 1, col + 1);
          const gap = (x[n - col + to] - x[n - col + from]) / ((to - from) * du) + 1;
          const o = n * 4;
          state[o] = x[n];
          state[o + 1] = lift + rise;
          state[o + 2] = z[n];
          state[o + 3] = gap;
        }
      }
    }
  }
}
