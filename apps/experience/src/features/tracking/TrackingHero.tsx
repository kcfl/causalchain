import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatedInput } from '../../components/AnimatedInput';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import type { PaxEmotion } from '../landing/pax/paxTypes';
import { PaxWinter } from './winter/PaxWinter';
import { SnowScene, type SnowSceneHandle } from './winter/SnowScene';
import styles from './TrackingHero.module.css';

const SNOW_KEY = 'causalchain-snow';

interface TrackingHeroProps {
  value: string;
  error: string | null;
  mood: PaxEmotion;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

function readSnowPreference(): boolean {
  try {
    return window.localStorage.getItem(SNOW_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function TrackingHero({ value, error, mood, onChange, onSubmit }: TrackingHeroProps) {
  const reducedMotion = useReducedMotion();
  const stageRef = useRef<HTMLElement>(null);
  const ledgeRef = useRef<HTMLDivElement>(null);
  const mascotRef = useRef<HTMLDivElement>(null);
  const snowRef = useRef<SnowSceneHandle>(null);
  const flakesRef = useRef(12);
  const timerRef = useRef(0);

  const [falling, setFalling] = useState(readSnowPreference);
  const [snow, setSnow] = useState(0.3);
  const [reaction, setReaction] = useState<PaxEmotion | null>(null);
  const [shaking, setShaking] = useState(false);
  const [line, setLine] = useState('Grab some snow and throw it at me!');

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const react = useCallback((next: PaxEmotion, words: string, ms: number) => {
    window.clearTimeout(timerRef.current);
    setReaction(next);
    setLine(words);
    timerRef.current = window.setTimeout(() => {
      setReaction(null);
      setShaking(false);
      setLine('');
    }, ms);
  }, []);

  const handleFlake = useCallback(() => {
    flakesRef.current = Math.min(40, flakesRef.current + 1);
    // Re-render only when the cap visibly changes.
    if (flakesRef.current % 3 === 0) setSnow(flakesRef.current / 40);
  }, []);

  const handleHit = useCallback(() => {
    flakesRef.current = Math.min(40, flakesRef.current + 8);
    setSnow(flakesRef.current / 40);
    react('surprised', 'Hey! Good throw.', 1500);
  }, [react]);

  const handleShake = () => {
    snowRef.current?.shakeOff(snow);
    flakesRef.current = 0;
    setSnow(0);
    setShaking(true);
    react('happy', 'Much better. Glad I have my muffler.', 1900);
  };

  const toggleSnow = () => {
    setFalling((on) => {
      try {
        window.localStorage.setItem(SNOW_KEY, on ? 'off' : 'on');
      } catch {
        // The choice still applies until the page is closed.
      }
      return !on;
    });
  };

  return (
    <section ref={stageRef} className={styles.stage} aria-labelledby="tracking-title">
      <svg className={styles.hills} viewBox="0 0 1600 260" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <defs>
          <g id="track-pine">
            <path d="M0 -78 L17 -46 H9 L24 -20 H13 L30 6 H-30 L-13 -20 H-24 L-9 -46 H-17 Z" />
            <rect x="-4" y="4" width="8" height="14" />
          </g>
        </defs>
        <path d="M0 150 Q210 60 430 128 T860 112 T1270 104 T1600 138 V260 H0 Z" fill="#A6E6CA" />
        <g fill="#7CCBAB">
          {[40, 118, 196, 640, 716, 792, 1040, 1128, 1420, 1494, 1566].map((x, i) => (
            <use key={x} href="#track-pine" transform={`translate(${x} ${164 + (i % 3) * 7}) scale(${0.8 + (i % 4) * 0.12})`} />
          ))}
        </g>
        <path d="M0 196 Q260 138 560 188 T1100 176 T1600 190 V260 H0 Z" fill="#CDF6E2" />
        <g fill="#4FA98A">
          {[14, 86, 900, 972, 1500, 1580].map((x, i) => (
            <use key={x} href="#track-pine" transform={`translate(${x} ${222 + (i % 2) * 6}) scale(${1.05 + (i % 3) * 0.16})`} />
          ))}
        </g>
      </svg>

      <div className={styles.inner}>
        <div className={styles.copy}>
          <h1 id="tracking-title" className={styles.title}>
            Track a shipment
          </h1>
          <p className={styles.subtitle}>See where your parcel is now and every scan along the way.</p>

          <form role="search" className={styles.form} onSubmit={onSubmit} noValidate>
            <div ref={ledgeRef} className={styles.card} data-invalid={error ? 'true' : undefined}>
              <label htmlFor="tracking-id-input" className={styles.label}>
                Tracking ID
              </label>
              <div className={styles.row}>
                <AnimatedInput
                  id="tracking-id-input"
                  name="tracking_id"
                  type="text"
                  className={styles.input}
                  value={value}
                  onValueChange={(next) => onChange(next.toUpperCase())}
                  caretColor="var(--mint-ink)"
                  placeholder="e.g. CC-DEL-001"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  aria-invalid={error !== null}
                  aria-describedby={error ? 'tracking-id-error' : undefined}
                />
                <button type="submit" className={styles.submit}>
                  Track
                </button>
              </div>
            </div>
            {error && (
              <p id="tracking-id-error" className={styles.error} role="alert">
                {error}
              </p>
            )}
          </form>

          {!reducedMotion && (
            <button type="button" className={styles.toggle} onClick={toggleSnow} aria-pressed={falling}>
              <span className={styles.switch} data-on={falling} aria-hidden="true" />
              Snow
            </button>
          )}
        </div>

        <div className={styles.mascot}>
          <p className={styles.bubble} data-shown={line !== ''} aria-hidden="true">
            {line || '\u00a0'}
          </p>
          <div ref={mascotRef}>
            <PaxWinter emotion={reaction ?? mood} snow={snow} shaking={shaking} onShake={handleShake} />
          </div>
        </div>
      </div>

      <SnowScene
        ref={snowRef}
        stageRef={stageRef}
        ledgeRef={ledgeRef}
        mascotRef={mascotRef}
        falling={falling}
        reducedMotion={reducedMotion}
        onMascotFlake={handleFlake}
        onMascotHit={handleHit}
        className={styles.canvas}
      />
    </section>
  );
}
