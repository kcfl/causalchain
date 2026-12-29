'use client';

import { motion, useReducedMotion } from 'framer-motion';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/utils';
import styles from './AnimatedInput.module.css';

type AnimatedInputProps = Omit<ComponentPropsWithoutRef<'input'>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  /**
   * The caret has to be named separately: the typed text itself is drawn by
   * the overlay, so the real input keeps `color: transparent`.
   */
  caretColor?: string;
};

/**
 * Input whose characters reveal one by one as you type.
 *
 * Inspired by Skiper UI "skiper68 / Animated number input" (skiper-ui.com,
 * Pro tier, used with attribution — this is an original implementation of the
 * same idea, not their source). The native input stays fully functional for
 * typing, labelling and tests; an aria-hidden overlay mirrors its value and
 * animates each newly mounted character up from below the line box.
 */
export function AnimatedInput({
  value,
  onValueChange,
  className,
  caretColor = 'var(--mint-ink)',
  style,
  ...props
}: AnimatedInputProps) {
  const reduce = useReducedMotion();
  const chars = Array.from(value);

  return (
    <span className={styles.wrap}>
      <input
        {...props}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn(styles.input, className)}
        style={{ color: 'transparent', caretColor, ...style }}
      />
      {chars.length > 0 && (
        <span
          className={cn(styles.overlay, className)}
          aria-hidden="true"
          style={{ background: 'transparent', borderColor: 'transparent' }}
        >
          <span className={styles.line}>
            {chars.map((char, index) => (
              <motion.span
                key={index}
                className={styles.char}
                initial={reduce ? false : { y: '0.8em', opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
              >
                {char === ' ' ? '\u00a0' : char}
              </motion.span>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}
