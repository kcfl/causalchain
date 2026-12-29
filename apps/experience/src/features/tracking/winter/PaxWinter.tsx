import { useEffect, useRef } from 'react';
import type { PaxEmotion } from '../../landing/pax/paxTypes';
import styles from './PaxWinter.module.css';

interface PaxWinterProps {
  emotion: PaxEmotion;
  /** 0–1: how much snow has settled on the lid. */
  snow: number;
  shaking: boolean;
  onShake: () => void;
}

const INK = '#10241C';
const SCARF = '#1D6B52';
const CREAM = '#FFF1D6';

/** PAX in his muffler: he watches the cursor, shivers under snow and shakes it off when tapped. */
export function PaxWinter({ emotion, snow, shaking, onShake }: PaxWinterProps) {
  const rootRef = useRef<HTMLButtonElement>(null);
  const pupilsRef = useRef<SVGGElement>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const look = (event: PointerEvent) => {
      const box = rootRef.current?.getBoundingClientRect();
      if (!box) return;
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height / 2);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, distance / 180);
      pupilsRef.current?.setAttribute(
        'transform',
        `translate(${((dx / distance) * 6 * reach).toFixed(1)} ${((dy / distance) * 4 * reach).toFixed(1)})`,
      );
    };
    window.addEventListener('pointermove', look, { passive: true });
    return () => window.removeEventListener('pointermove', look);
  }, []);

  const joyful = emotion === 'happy' || emotion === 'love';
  const surprised = emotion === 'surprised';
  const eye = (cx: number, side: 'left' | 'right') => {
    if (joyful || (emotion === 'wink' && side === 'right')) {
      return (
        <path
          key={side}
          d={`M${cx - 13} 156 Q${cx} 136 ${cx + 13} 156`}
          stroke="#0D1C16"
          strokeWidth="6"
          strokeLinecap="round"
        />
      );
    }
    const h = surprised ? 44 : emotion === 'curious' && side === 'left' ? 40 : 34;
    return (
      <g key={side}>
        <rect x={cx - 12} y={150 - h / 2} width="24" height={h} rx="12" fill="#0D1C16" />
        <circle cx={cx - 4} cy={150 - h / 2 + 10} r="4" fill="#fff" />
      </g>
    );
  };

  const cold = snow > 0.55 && !shaking;

  return (
    <button
      ref={rootRef}
      type="button"
      className={styles.pax}
      onClick={onShake}
      aria-label="Shake the snow off PAX, the parcel mascot"
    >
      <svg viewBox="0 24 320 250" fill="none" aria-hidden="true" className={styles.svg}>
        <defs>
          <clipPath id="pax-scarf-band">
            <path d="M44 192 Q160 222 276 192 L279 214 Q160 246 41 214 Z" />
          </clipPath>
          <clipPath id="pax-scarf-tail">
            <path d="M74 212 H106 L101 262 H66 Z" />
          </clipPath>
        </defs>

        <g className={shaking ? styles.shaking : cold ? styles.cold : undefined}>
          <rect x="74" y="250" width="38" height="16" rx="8" fill="#342014" />
          <rect x="208" y="250" width="38" height="16" rx="8" fill="#342014" />
          <path d="M66 78 L156 72 L156 86 L66 86 Z" fill="#E0681C" />
          <path d="M254 78 L164 72 L164 86 L254 86 Z" fill="#E0681C" />
          <rect x="52" y="78" width="216" height="180" rx="34" fill="#D96016" />
          <path
            d="M234 78 C253 78 268 93 268 112 V224 C268 243 253 258 234 258 H226 C244 258 250 243 250 224 V112 C250 93 244 78 226 78 Z"
            fill="#B94B0F"
          />
          <rect x="132" y="68" width="56" height="40" rx="6" fill="#E3CFA9" />
          <line x1="132" y1="98" x2="188" y2="98" stroke="#C5AD82" strokeWidth="2" />

          <rect x="82" y="110" width="156" height="86" rx="32" fill="#9C3E0B" />
          <rect x="86" y="114" width="148" height="78" rx="28" fill="#F4EFE4" />
          <rect x="97" y="161" width="22" height="8" rx="4" fill="#E06B3E" fillOpacity={cold ? 0.85 : 0.52} />
          <rect x="201" y="161" width="22" height="8" rx="4" fill="#E06B3E" fillOpacity={cold ? 0.85 : 0.52} />
          <g ref={pupilsRef}>
            <g className={joyful || surprised ? undefined : styles.blink}>
              {eye(130, 'left')}
              {eye(190, 'right')}
            </g>
          </g>
          <rect x="114" y={surprised ? 117 : 124} width="30" height="6" rx="3" fill={INK} />
          <rect x="176" y={surprised ? 117 : emotion === 'curious' ? 128 : 124} width="30" height="6" rx="3" fill={INK} />
          {joyful ? (
            <path d="M146 169 H174 A14 14 0 0 1 146 169 Z" fill={INK} />
          ) : surprised ? (
            <ellipse cx="160" cy="176" rx="8" ry="9" stroke={INK} strokeWidth="4" />
          ) : cold ? (
            <path d="M146 175 q4.5 -5 9 0 t9 0 t9 0" stroke={INK} strokeWidth="4" strokeLinecap="round" />
          ) : (
            <path d="M148 171 Q160 183 172 171" stroke={INK} strokeWidth="4" strokeLinecap="round" />
          )}

          <g transform="translate(193 227) rotate(-3) scale(.74)">
            <rect width="74" height="36" rx="5" fill="#F6F3EC" stroke="#18241F" strokeWidth="1.5" />
            <rect x="6" y="5" width="62" height="7" rx="2" fill={INK} />
            <path
              d="M10 17V30M14 17V30M19 17V30M23 17V30M28 17V30M31 17V30M36 17V30M42 17V30M47 17V30M51 17V30M57 17V30M62 17V30M66 17V30"
              stroke="#121A17"
              strokeWidth="2"
            />
          </g>

          {/* Muffler: tail first, then the wrap, then the knot that ties them together. */}
          <g className={styles.tail}>
            <g clipPath="url(#pax-scarf-tail)">
              <rect x="60" y="210" width="52" height="54" fill={SCARF} />
              <rect x="60" y="234" width="52" height="7" fill={CREAM} />
              <rect x="60" y="246" width="52" height="7" fill={CREAM} />
              <path d="M76 210 L70 264M84 210 L79 264M92 210 L88 264M100 210 L96 264" stroke={INK} strokeOpacity=".16" strokeWidth="2" />
            </g>
            <path d="M70 262v9M77 262v10M84 262v9M91 262v10M98 262v9" stroke={SCARF} strokeWidth="4" strokeLinecap="round" />
          </g>
          <g clipPath="url(#pax-scarf-band)">
            <rect x="36" y="186" width="250" height="64" fill={SCARF} />
            {[128, 146, 206, 224].map((x) => (
              <path key={x} d={`M${x} 190 L${x - 4} 246`} stroke={CREAM} strokeWidth="8" />
            ))}
            <path d="M41 205 Q160 235 279 205" stroke={INK} strokeOpacity=".2" strokeWidth="2.5" strokeDasharray="5 5" />
          </g>
          <rect x="72" y="195" width="37" height="30" rx="12" fill="#175844" />
          <path d="M82 201v18M91 201v19M100 202v18" stroke={CREAM} strokeOpacity=".5" strokeWidth="2.5" strokeLinecap="round" />

          <g className={styles.cap} style={{ transform: `scaleY(${(0.18 + snow * 0.92).toFixed(3)})` }}>
            <path
              d="M56 94 C56 76 82 72 106 66 C128 55 150 52 168 55 C192 51 216 63 238 69 C258 74 265 84 264 95 C255 88 248 101 237 96 C227 89 217 104 204 97 C191 90 179 100 164 95 C150 90 138 103 124 96 C112 90 101 102 88 96 C77 90 66 102 56 94 Z"
              fill="#fff"
            />
            <path
              d="M56 94 C66 102 77 90 88 96 C101 102 112 90 124 96 C138 103 150 90 164 95 C179 100 191 90 204 97 C217 104 227 89 237 96 C248 101 255 88 264 95"
              stroke="#BFE3D8"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </g>
        </g>
      </svg>
    </button>
  );
}
