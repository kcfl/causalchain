export type PaxEmotion =
  | 'idle'
  | 'curious'
  | 'surprised'
  | 'happy'
  | 'wink'
  | 'love'
  | 'sleepy';

/** Expressions PAX steps through, one per tap. */
export const PAX_REACTIONS = ['curious', 'surprised', 'happy', 'wink', 'love'] as const;

/**
 * Plain numeric channels mutated by GSAP timelines / ScrollTrigger / quickTo
 * and read (never mutated) inside R3F's useFrame loop so GSAP and Three.js
 * never fight over the same mesh transform properties.
 */
export interface PaxMotionChannels {
  dropY: number;
  hopY: number;
  squashY: number;
  pointerX: number;
  pointerY: number;
  reactionTiltZ: number;
  reactionPitchX: number;
  reactionYawY: number;
  flapLeft: number;
  flapRight: number;
  tagSwing: number;
  ctaAttention: number;
  stageHover: number;
  // Scroll transition (0 = Mint Hero, 1 = Sunshine Journey start)
  scrollProgress: number;
}

export function createPaxMotionChannels(reducedMotion: boolean): PaxMotionChannels {
  return {
    dropY: reducedMotion ? 0 : 2.65,
    hopY: 0,
    squashY: 1,
    pointerX: 0,
    pointerY: 0,
    reactionTiltZ: 0,
    reactionPitchX: 0,
    reactionYawY: 0,
    flapLeft: reducedMotion ? 0 : 0.04,
    flapRight: reducedMotion ? 0 : 0.03,
    tagSwing: 0,
    ctaAttention: 0,
    stageHover: 0,
    scrollProgress: 0,
  };
}
