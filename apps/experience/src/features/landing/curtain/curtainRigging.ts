/**
 * The theatre's rigging for the upward pull: a flybar at the top of the curtain,
 * a rope over each half, and the stack of fabric each side gathers where its rope
 * is tied on. Numbers answer only `u` (a share of the viewport height), so one
 * value carries the rigging for both halves.
 */
export interface Rigging {
  barY: number;
  gap: number;
  pulley: number;
  gather: number;
}

export const DEFAULT_RIGGING: Rigging = { barY: -0.02, gap: 0, pulley: 0.45, gather: 0.3 };

/** The rope is cut to the drop, then taken up at the sides a few pleat widths. */
export function riggedTravel(height: number, pitch: number): number {
  const drop = 1.066 * height;
  return Math.max(0, (1 - DEFAULT_RIGGING.gather) * drop) + pitch * 2.6;
}


export function riggingFor(height: number, pitch: number): Rigging & { travel: number } {
  return { ...DEFAULT_RIGGING, travel: riggedTravel(height, pitch) };
}
