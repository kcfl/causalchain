'use client';

import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import Link from '@/compat/next-link';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ScrollProgress } from '@/components/skiper/ScrollProgress';
import { TextRoll } from '@/components/skiper/TextRoll';
import { CausalMark } from './CausalMark';
import styles from './SiteNav.module.css';

export interface SiteNavItem {
  label: string;
  /** Route, or `#id` of a section on this page. */
  href: string;
  /** Marks the current route. In-page sections are detected from scroll. */
  current?: boolean;
}

interface SiteNavProps {
  items: SiteNavItem[];
  ctaLabel?: string;
  /** Replaces the console link, for pages that are already the console. */
  action?: ReactNode;
  /** Live dependency state shown as a dot on the CTA; omit to hide it. */
  live?: boolean | null;
  onCtaAttention?: (active: boolean) => void;
}

export function SiteNav({ items, ctaLabel, action, live, onCtaAttention }: SiteNavProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [section, setSection] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const hashes = items
    .filter((item) => item.href.startsWith('#'))
    .map((item) => item.href)
    .join('|');

  // Highlight whichever in-page section is currently being read.
  useEffect(() => {
    if (!hashes) return;
    const ids = hashes.split('|');
    let raf = 0;
    const sync = () => {
      raf = 0;
      let active: string | null = null;
      for (const id of ids) {
        const el = document.getElementById(id.slice(1));
        if (el && el.getBoundingClientRect().top <= window.innerHeight * 0.45) active = id;
      }
      setSection(active);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [hashes]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      menuButtonRef.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!headerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const go = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    setOpen(false);
    if (!href.startsWith('#')) return;
    const target = document.getElementById(href.slice(1));
    if (!target) return;
    event.preventDefault();
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  };

  const isCurrent = (item: SiteNavItem) => item.current || item.href === section;
  const activeHref = items.find(isCurrent)?.href ?? null;
  const pill = hovered ?? activeHref;
  const ariaCurrent = (item: SiteNavItem) =>
    item.current ? ('page' as const) : item.href === section ? ('location' as const) : undefined;

  return (
    <MotionConfig reducedMotion="user">
      <header ref={headerRef} className={styles.shell}>
        <div className={styles.bar}>
          <Link href="/" className={styles.brand}>
            <CausalMark size={22} />
            <span translate="no">CAUSALCHAIN</span>
          </Link>

          <nav
            className={styles.links}
            aria-label="Primary navigation"
            onMouseLeave={() => setHovered(null)}
          >
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={styles.link}
                aria-current={ariaCurrent(item)}
                onClick={(event) => go(event, item.href)}
                onMouseEnter={() => setHovered(item.href)}
                onFocus={() => setHovered(item.href)}
                onBlur={() => setHovered(null)}
              >
                {pill === item.href && (
                  <motion.span
                    layoutId="site-nav-pill"
                    className={styles.pill}
                    transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  />
                )}
                <TextRoll active={hovered === item.href} className={styles.linkText}>
                  {item.label}
                </TextRoll>
              </Link>
            ))}
          </nav>

          <div className={styles.actions}>
            <ScrollProgress className={styles.progress} />
            {action ?? <Link
              href="/console"
              className={styles.cta}
              onMouseEnter={() => onCtaAttention?.(true)}
              onMouseLeave={() => onCtaAttention?.(false)}
              onFocus={() => onCtaAttention?.(true)}
              onBlur={() => onCtaAttention?.(false)}
            >
              {live !== undefined && (
                <span
                  className={styles.dot}
                  data-state={live === null ? 'unknown' : live ? 'ready' : 'degraded'}
                  aria-hidden="true"
                />
              )}
              {ctaLabel}
            </Link>}
            <button
              ref={menuButtonRef}
              type="button"
              className={styles.menuButton}
              aria-expanded={open}
              aria-controls="site-nav-menu"
              aria-label={open ? 'Close menu' : 'Open menu'}
              onClick={() => setOpen((value) => !value)}
            >
              <span data-open={open} />
              <span data-open={open} />
            </button>
          </div>
        </div>

        <AnimatePresence>
          {open && (
            <motion.nav
              id="site-nav-menu"
              className={styles.menu}
              aria-label="Mobile navigation"
              initial={{ opacity: 0, y: -10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.98 }}
              transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
            >
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={styles.menuLink}
                  aria-current={ariaCurrent(item)}
                  onClick={(event) => go(event, item.href)}
                >
                  {item.label}
                  <span aria-hidden="true">→</span>
                </Link>
              ))}
            </motion.nav>
          )}
        </AnimatePresence>
      </header>
    </MotionConfig>
  );
}
