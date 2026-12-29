'use client';

import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';

/**
 * Letter-by-letter roll. Adapted from Skiper UI "skiper58" (skiper-ui.com),
 * free tier, used with attribution. Changes: the parent controls the hover,
 * and the split letters are hidden from assistive tech behind one real label.
 */
const STAGGER = 0.018;

export function TextRoll({
  children,
  active,
  className,
}: {
  children: string;
  active: boolean;
  className?: string;
}) {
  const letters = Array.from(children);
  const row = (from: string, to: string) =>
    letters.map((letter, i) => (
      <motion.span
        key={i}
        className="inline-block"
        variants={{ initial: { y: from }, hovered: { y: to } }}
        transition={{
          ease: 'easeInOut',
          duration: 0.26,
          delay: STAGGER * Math.abs(i - (letters.length - 1) / 2),
        }}
      >
        {letter === ' ' ? '\u00a0' : letter}
      </motion.span>
    ));

  return (
    <>
      <span className="sr-only">{children}</span>
      <motion.span
        aria-hidden="true"
        initial="initial"
        animate={active ? 'hovered' : 'initial'}
        className={cn('relative block overflow-hidden', className)}
      >
        <span className="block">{row('0%', '-100%')}</span>
        <span className="absolute inset-0 block">{row('100%', '0%')}</span>
      </motion.span>
    </>
  );
}
