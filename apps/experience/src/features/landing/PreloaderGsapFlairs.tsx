'use client';

import gsap from 'gsap';
import { useEffect, useRef } from 'react';
import styles from './PreloaderGsapFlairs.module.css';

export interface PreloaderGsapFlairsProps {
  phase: 'idle' | 'run' | 'complete' | 'exit' | 'done';
  round: number;
  reduced: boolean;
}

/**
 * GSAP-driven animated SVG flairs inspired by gsap.com's hero windmill,
 * orbit rings, and sparkle star — adapted to CausalChain's preloader stage.
 * Runs in parallel with the LiquidWordLoader (zero added load time) and reacts
 * to each correction round, completion, and exit.
 */
/**
 * Exact 4-blade gsap.com windmill / pinwheel paths defined in shared 200x200
 * coordinates so one continuous gradient spans all four blades seamlessly.
 */
const WINDMILL_BLADES = [
  'M 100 100 L 4 100 L 4 4 A 96 96 0 0 1 100 100 Z', // top-left
  'M 100 100 L 100 4 L 196 4 A 96 96 0 0 1 100 100 Z', // top-right
  'M 100 100 L 196 100 L 196 196 A 96 96 0 0 1 100 100 Z', // bottom-right
  'M 100 100 L 100 196 L 4 196 A 96 96 0 0 1 100 100 Z', // bottom-left
] as const;

export function PreloaderGsapFlairs({ phase, round, reduced }: PreloaderGsapFlairsProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const windmillRef = useRef<SVGSVGElement>(null);
  const starRef = useRef<SVGSVGElement>(null);
  const orbitRef = useRef<SVGSVGElement>(null);
  const trailPathRef = useRef<SVGPathElement>(null);
  const trailDotRef = useRef<SVGCircleElement>(null);
  const spinDegRef = useRef(0);
  const lastRoundRef = useRef(0);

  // Opening choreography + subtle ambient float while running
  useEffect(() => {
    const root = rootRef.current;
    const windmill = windmillRef.current;
    if (!root || !windmill) return;

    const blades = gsap.utils.toArray<SVGPathElement>('[data-blade]', windmill);
    const orbit = orbitRef.current;
    const star = starRef.current;
    const trailPath = trailPathRef.current;
    const trailDot = trailDotRef.current;
    const trailNodes = gsap.utils.toArray<SVGCircleElement>('[data-trail-node]', root);

    if (reduced) {
      const targets = [windmill, orbit, star, trailPath, trailDot, ...trailNodes].filter(
        (el): el is NonNullable<typeof el> => Boolean(el),
      );
      if (targets.length > 0) {
        gsap.set(targets, {
          opacity: 1,
          scale: 1,
        });
      }
      return;
    }

    const ctx = gsap.context(() => {
      // 1. Exact 4-blade windmill blooms outward from center with elastic snap
      gsap.set(windmill, { rotation: -45, transformOrigin: '50% 50%' });
      gsap.set(blades, {
        opacity: 0,
        scale: 0.12,
        svgOrigin: '100 100',
      });

      const intro = gsap.timeline();
      intro.to(
        blades,
        {
          opacity: 1,
          scale: 1,
          duration: 0.62,
          stagger: 0.065,
          ease: 'back.out(1.7)',
        },
        0.04,
      );
      intro.to(
        windmill,
        {
          rotation: 0,
          duration: 0.78,
          ease: 'back.out(1.3)',
        },
        0.04,
      );
      // A pennant never hangs still: a slow turn and breath while the loader runs.
      gsap.to(windmill, {
        rotation: 7,
        duration: 2.6,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
        delay: 0.9,
      });
      gsap.to(windmill, {
        scale: 1.045,
        duration: 1.9,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
        delay: 0.9,
        transformOrigin: '50% 50%',
      });

      // 2. Lower-left sunshine sparkle pops & floats
      if (orbit) {
        gsap.set(orbit, { opacity: 0, scale: 0.2, rotation: -90, transformOrigin: '50% 50%' });
        intro.to(
          orbit,
          { opacity: 1, scale: 1, rotation: 0, duration: 0.65, ease: 'back.out(1.8)' },
          0.22,
        );
        gsap.to(orbit, {
          y: -6,
          rotation: 14,
          duration: 2.5,
          repeat: -1,
          yoyo: true,
          ease: 'sine.inOut',
          delay: 0.8,
        });
      }

      // 3. Upper-right mint sparkle pops & floats
      if (star) {
        gsap.set(star, { opacity: 0, scale: 0.2, rotation: 90, transformOrigin: '50% 50%' });
        intro.to(
          star,
          { opacity: 1, scale: 1, rotation: 0, duration: 0.65, ease: 'back.out(1.8)' },
          0.26,
        );
        gsap.to(star, {
          y: 7,
          duration: 2.2,
          repeat: -1,
          yoyo: true,
          ease: 'sine.inOut',
          delay: 0.9,
        });
      }

      // 4. Lower-right subtle charcoal-silver sparkle matches the reference composition
      if (trailPath) {
        const len = trailPath.getTotalLength();
        gsap.set(trailPath, { strokeDasharray: len, strokeDashoffset: len });
        intro.to(trailPath, { strokeDashoffset: 0, duration: 1.05, ease: 'power2.inOut' }, 0.25);
      }
      if (trailNodes.length) {
        gsap.set(trailNodes, { opacity: 0, scale: 0, transformOrigin: '50% 50%' });
        intro.to(
          trailNodes,
          { opacity: 1, scale: 1, duration: 0.42, stagger: 0.14, ease: 'back.out(2)' },
          0.35,
        );
      }
      if (trailDot) {
        gsap.fromTo(
          trailDot,
          { attr: { cx: 24 }, opacity: 0 },
          {
            attr: { cx: 296 },
            opacity: 1,
            duration: 1.65,
            repeat: -1,
            ease: 'power1.inOut',
            delay: 0.7,
          },
        );
      }
    }, root);

    return () => {
      ctx.revert();
    };
  }, [reduced]);

  // React to each correction round (1, 2, 3) with a crisp GSAP 90° windmill snap + star spin
  useEffect(() => {
    if (reduced || round <= 0 || round === lastRoundRef.current) return;
    lastRoundRef.current = round;
    const windmill = windmillRef.current;
    const star = starRef.current;

    if (windmill) {
      spinDegRef.current += 90;
      gsap.to(windmill, {
        rotation: spinDegRef.current,
        duration: 0.64,
        ease: 'back.out(1.35)',
        overwrite: 'auto',
      });
      gsap.fromTo(
        windmill,
        { scale: 0.94 },
        { scale: 1, duration: 0.42, ease: 'elastic.out(1, 0.5)', overwrite: false },
      );
    }
    if (star) {
      gsap.to(star, {
        rotation: '+=90',
        scale: 1.16,
        duration: 0.26,
        ease: 'power2.out',
        onComplete: () => {
          gsap.to(star, { scale: 1, duration: 0.34, ease: 'elastic.out(1, 0.45)' });
        },
      });
    }
  }, [round, reduced]);

  // Celebratory pulse on `complete` and wind-out on `exit`
  useEffect(() => {
    if (reduced) return;
    const root = rootRef.current;
    const windmill = windmillRef.current;
    const star = starRef.current;
    if (!root || !windmill) return;

    if (phase === 'complete') {
      spinDegRef.current += 180;
      gsap.to(windmill, {
        rotation: spinDegRef.current,
        scale: 1.08,
        duration: 0.55,
        ease: 'back.out(1.6)',
        overwrite: 'auto',
      });
      if (star) {
        gsap.to(star, { rotation: '+=180', scale: 1.2, duration: 0.45, ease: 'back.out(1.8)' });
      }
    } else if (phase === 'exit') {
      gsap.to(root, {
        opacity: 0,
        scale: 0.92,
        duration: 0.36,
        ease: 'power2.in',
      });
    }
  }, [phase, reduced]);

  return (
    <div ref={rootRef} className={styles.stage} data-testid="preloader-gsap-flairs" aria-hidden="true">
      {/* 1. Exact GSAP 4-blade windmill / pinwheel */}
      <div className={styles.windmillWrap}>
        <svg
          ref={windmillRef}
          className={styles.windmillSvg}
          viewBox="0 0 200 200"
          fill="none"
          role="presentation"
          focusable="false"
        >
          <defs>
            {/* Matches the warm orange -> peach -> lavender-pink gradient in the GSAP windmill */}
            <linearGradient
              id="cc-windmill-grad"
              x1="196"
              y1="6"
              x2="12"
              y2="194"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#FF8709" />
              <stop offset="48%" stopColor="#FFA97A" />
              <stop offset="100%" stopColor="#F7BDF8" />
            </linearGradient>
            {/* Woven canvas: threads cut to the same diagonal as the gradient */}
            <filter id="cc-windmill-grain" x="-6%" y="-6%" width="112%" height="112%">
              <feTurbulence
                type="turbulence"
                baseFrequency="0.9 0.34"
                numOctaves="2"
                stitchTiles="stitch"
                result="warp"
              />
              <feTurbulence
                type="turbulence"
                baseFrequency="0.34 0.9"
                numOctaves="2"
                stitchTiles="stitch"
                result="weft"
              />
              <feMerge in="warp" in2="weft" result="threads">
                <feMergeNode in="warp" />
                <feMergeNode in="weft" />
              </feMerge>
              <feColorMatrix type="saturate" values="0" in="threads" result="mono" />
              <feComponentTransfer in="mono" result="soft">
                <feFuncA type="linear" slope="0.12" intercept="0.02" />
              </feComponentTransfer>
              <feComposite in="soft" in2="SourceGraphic" operator="in" result="clipped" />
              <feBlend in="SourceGraphic" in2="clipped" mode="overlay" result="woven" />
              {/* A worn hem along each blade's edge */}
              <feMorphology in="SourceAlpha" operator="erode" radius="1.2" result="inner" />
              <feComposite in="SourceAlpha" in2="inner" operator="out" result="rim" />
              <feColorMatrix
                in="rim"
                type="matrix"
                values="0 0 0 0 1  0 0 0 0 0.85  0 0 0 0 0.55  0 0 0 0.5 0"
                result="hem"
              />
              <feMerge in="woven" in2="hem">
                <feMergeNode in="woven" />
                <feMergeNode in="hem" />
              </feMerge>
            </filter>
          </defs>

          <g filter="url(#cc-windmill-grain)">
            {WINDMILL_BLADES.map((d, i) => (
              <path key={i} data-blade d={d} fill="url(#cc-windmill-grad)" />
            ))}
          </g>
          {/* The hub the blades turn on; it stays put while they spin */}
          <circle cx="100" cy="100" r="7.5" fill="#10241C" />
          <circle cx="100" cy="100" r="3" fill="#FFE169" />
        </svg>
      </div>

      {/* 2. Lower-left companion flair: warm sunshine 4-point sparkle */}
      <div className={styles.orbitWrap}>
        <svg
          ref={orbitRef}
          className={styles.flairSvg}
          viewBox="0 0 100 100"
          fill="none"
          role="presentation"
          focusable="false"
        >
          <defs>
            <linearGradient id="cc-orbit-grad" x1="18" y1="14" x2="82" y2="86" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFF4A3" />
              <stop offset="55%" stopColor="#FFE169" />
              <stop offset="100%" stopColor="#FFB84D" />
            </linearGradient>
          </defs>
          <path
            d="M50 6 C54 34 66 46 94 50 C66 54 54 66 50 94 C46 66 34 54 6 50 C34 46 46 34 50 6 Z"
            fill="url(#cc-orbit-grad)"
          />
        </svg>
      </div>

      {/* 3. Upper-right companion flair: mint 4-point kinetic sparkle */}
      <div className={styles.starWrap}>
        <svg
          ref={starRef}
          className={styles.flairSvg}
          viewBox="0 0 100 100"
          fill="none"
          role="presentation"
          focusable="false"
        >
          <defs>
            <linearGradient id="cc-star-grad" x1="14" y1="14" x2="86" y2="86" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#D9FFEA" />
              <stop offset="55%" stopColor="#B8F2D6" />
              <stop offset="100%" stopColor="#7FE3B5" />
            </linearGradient>
          </defs>
          <path
            d="M50 6 C54 34 66 46 94 50 C66 54 54 66 50 94 C46 66 34 54 6 50 C34 46 46 34 50 6 Z"
            fill="url(#cc-star-grad)"
          />
        </svg>
      </div>

      {/* 4. Lower-right subtle silver-charcoal sparkle matching the reference composition */}
      <div className={styles.trailWrap}>
        <svg
          className={styles.flairSvg}
          viewBox="0 0 100 100"
          fill="none"
          role="presentation"
          focusable="false"
        >
          <defs>
            <linearGradient id="cc-trail-grad" x1="18" y1="18" x2="82" y2="82" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#8B92A5" />
              <stop offset="100%" stopColor="#5B6275" />
            </linearGradient>
          </defs>
          <path
            ref={trailPathRef}
            d="M50 6 C54 34 66 46 94 50 C66 54 54 66 50 94 C46 66 34 54 6 50 C34 46 46 34 50 6 Z"
            fill="url(#cc-trail-grad)"
          />
        </svg>
      </div>
    </div>
  );
}
