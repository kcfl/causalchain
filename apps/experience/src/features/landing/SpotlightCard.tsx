'use client';

import type { PointerEvent, ReactNode } from 'react';
import styles from './LandingPage.module.css';

/** List card with a soft light and border glow that follow the pointer. */
export function SpotlightCard({ children }: { children: ReactNode }) {
  const onPointerMove = (event: PointerEvent<HTMLLIElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty('--mx', `${event.clientX - box.left}px`);
    event.currentTarget.style.setProperty('--my', `${event.clientY - box.top}px`);
  };
  return (
    <li className={styles.step} onPointerMove={onPointerMove}>
      {children}
    </li>
  );
}
