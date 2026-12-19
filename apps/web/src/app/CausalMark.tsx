interface CausalMarkProps {
  size?: number;
  className?: string;
}

export function CausalMark({ size = 24, className }: CausalMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M6.5 20.5L13 14L19.5 7.5"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M19.5 7.5H14M19.5 7.5V13"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="6.5" cy="20.5" r="3" fill="currentColor" />
      <circle cx="13" cy="14" r="2.2" fill="currentColor" />
    </svg>
  );
}
