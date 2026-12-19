import type { PaxEmotion } from './paxTypes';

interface PaxFallbackSvgProps {
  emotion: PaxEmotion;
  onInteract: () => void;
}

export function PaxFallbackSvg({ emotion, onInteract }: PaxFallbackSvgProps) {
  const leftEyeHeight = emotion === 'surprised' ? 46 : emotion === 'curious' ? 40 : 34;
  const rightEyeHeight = emotion === 'surprised' ? 46 : emotion === 'curious' ? 30 : 34;
  const tilt = emotion === 'curious' ? 'rotate(-5 160 155)' : emotion === 'surprised' ? 'scale(1.03)' : undefined;

  return (
    <button
      type="button"
      onClick={onInteract}
      aria-label={`Interactive PAX mascot illustration (current state: ${emotion}). Activate to trigger a reaction.`}
      style={{
        display: 'block',
        width: '100%',
        maxWidth: '340px',
        padding: 0,
        margin: '0 auto',
        border: 0,
        background: 'transparent',
        cursor: 'pointer',
      }}
    >
      <svg
        viewBox="0 0 320 290"
        fill="none"
        role="img"
        aria-label={`PAX parcel mascot in ${emotion} state`}
        style={{ display: 'block', width: '100%', height: 'auto' }}
      >
        {/* Soft studio contact shadow */}
        <ellipse cx="160" cy="252" rx="108" ry="18" fill="#0A3A27" fillOpacity="0.24" />

        <g transform={tilt}>
          {/* Corner feet */}
          <rect x="74" y="232" width="38" height="16" rx="8" fill="#342014" />
          <rect x="208" y="232" width="38" height="16" rx="8" fill="#342014" />

          {/* Top flaps */}
          <path
            d={
              emotion === 'surprised'
                ? 'M52 72 L156 54 L156 76 L64 90 Z'
                : emotion === 'curious'
                  ? 'M56 76 L156 64 L156 80 L64 88 Z'
                  : 'M66 78 L156 72 L156 86 L66 86 Z'
            }
            fill="#E0681C"
          />
          <path
            d={
              emotion === 'surprised'
                ? 'M268 72 L164 54 L164 76 L256 90 Z'
                : 'M254 78 L164 72 L164 86 L254 86 Z'
            }
            fill="#E0681C"
          />

          {/* Main rounded parcel body */}
          <rect x="52" y="78" width="216" height="162" rx="34" fill="#D96016" />
          {/* Side depth shading */}
          <path d="M234 78 H234 C253 78 268 93 268 112 V206 C268 225 253 240 234 240 H226 C244 240 250 225 250 206 V112 C250 93 244 78 226 78 Z" fill="#B94B0F" />

          {/* Shipping tape */}
          <rect x="132" y="68" width="56" height="44" rx="6" fill="#E3CFA9" />
          <line x1="132" y1="84" x2="188" y2="84" stroke="#C5AD82" strokeWidth="2" />

          {/* Cream face plate */}
          <rect x="86" y="114" width="148" height="78" rx="22" fill="#F4EFE4" />

          {/* Cheek accents */}
          <rect x="98" y="160" width="20" height="7" rx="3.5" fill="#E06B3E" fillOpacity="0.52" />
          <rect x="202" y="160" width="20" height="7" rx="3.5" fill="#E06B3E" fillOpacity="0.52" />

          {/* Dark digital eyes */}
          <rect x="118" y={150 - leftEyeHeight / 2} width="24" height={leftEyeHeight} rx="12" fill="#0D1C16" />
          <circle cx="126" cy={150 - leftEyeHeight / 2 + 10} r="4" fill="#FFFFFF" />
          <rect x="178" y={150 - rightEyeHeight / 2} width="24" height={rightEyeHeight} rx="12" fill="#0D1C16" />
          <circle cx="186" cy={150 - rightEyeHeight / 2 + 10} r="4" fill="#FFFFFF" />

          {/* Eyebrows */}
          <rect
            x="114"
            y={emotion === 'surprised' ? 118 : 124}
            width="30"
            height="6"
            rx="3"
            fill="#10241C"
            transform={emotion === 'curious' ? 'rotate(-10 129 127)' : undefined}
          />
          <rect
            x="176"
            y={emotion === 'surprised' ? 118 : emotion === 'curious' ? 127 : 124}
            width="30"
            height="6"
            rx="3"
            fill="#10241C"
          />

          {/* Mouth */}
          {emotion === 'surprised' ? (
            <ellipse cx="160" cy="174" rx="9" ry="10" stroke="#10241C" strokeWidth="4" />
          ) : (
            <path d="M148 171 Q160 183 172 171" stroke="#10241C" strokeWidth="4" strokeLinecap="round" />
          )}

          {/* Shipping label + procedural barcode */}
          <g transform="translate(174 198) rotate(-3)">
            <rect width="74" height="36" rx="5" fill="#F6F3EC" stroke="#18241F" strokeWidth="1.5" />
            <rect x="6" y="5" width="62" height="7" rx="2" fill="#10241C" />
            <path d="M10 17V30M14 17V30M19 17V30M23 17V30M28 17V30M31 17V30M36 17V30M42 17V30M47 17V30M51 17V30M57 17V30M62 17V30M66 17V30" stroke="#121A17" strokeWidth="2" />
          </g>
        </g>
      </svg>
    </button>
  );
}
