export type PaxEmotion = 'idle' | 'curious' | 'surprised';

/**
 * Plain numeric channel owned by GSAP tweens/quickTo and read (never mutated)
 * by R3F's useFrame loop so GSAP and Three.js never fight over mesh transforms.
 */
export interface PaxMotionChannels {
  dropY: number;
  hopY: number;
  squashY: number;
  pointerX: number;
  pointerY: number;
  reactionTiltZ: number;
  reactionPitchX: number;
  flapLeft: number;
  flapRight: number;
  tagSwing: number;
}

export function createPaxMotionChannels(reducedMotion: boolean): PaxMotionChannels {
  return {
    dropY: reducedMotion ? 0 : 2.9,
    hopY: 0,
    squashY: 1,
    pointerX: 0,
    pointerY: 0,
    reactionTiltZ: 0,
    reactionPitchX: 0,
    flapLeft: 0.04,
    flapRight: 0.03,
    tagSwing: 0,
  };
}
