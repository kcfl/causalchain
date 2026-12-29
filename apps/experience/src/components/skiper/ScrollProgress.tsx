'use client';

import NumberFlow from '@number-flow/react';
import { motion, useMotionValueEvent, useScroll, useTransform } from 'framer-motion';
import { useState } from 'react';

/**
 * Circular scroll progress. Adapted from Skiper UI "skiper89" (skiper-ui.com),
 * free tier, used with attribution. Changes: sits inline in the navbar with the
 * number inside the ring instead of floating as a draggable widget.
 */
export function ScrollProgress({ className }: { className?: string }) {
  const { scrollYProgress } = useScroll();
  const [percent, setPercent] = useState(0);
  const progress = useTransform(scrollYProgress, (v) => Math.min(Math.max(v, 0), 1));

  useMotionValueEvent(progress, 'change', (v) => setPercent(Math.round(v * 100)));

  return (
    <span className={className} aria-hidden="true">
      <svg viewBox="0 0 48 48" role="presentation">
        <circle cx="24" cy="24" r="20" stroke="currentColor" strokeWidth="3" opacity="0.2" fill="none" />
        <motion.circle
          cx="24"
          cy="24"
          r="20"
          stroke="currentColor"
          strokeWidth="3"
          fill="none"
          strokeLinecap="round"
          style={{ pathLength: progress, rotate: -90, transformOrigin: '50% 50%' }}
        />
      </svg>
      <NumberFlow value={percent} />
    </span>
  );
}
