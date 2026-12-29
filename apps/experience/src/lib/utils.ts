export type ClassValue =
  | string
  | number
  | false
  | null
  | undefined
  | ClassValue[];

/** Tiny dependency-free className joiner (clsx-compatible subset). */
export function cn(...inputs: ClassValue[]): string {
  const out: string[] = [];
  const walk = (value: ClassValue) => {
    if (value === false || value === null || value === undefined) return;
    if (typeof value === 'string' || typeof value === 'number') {
      out.push(String(value));
      return;
    }
    if (Array.isArray(value)) value.forEach(walk);
  };
  inputs.forEach(walk);
  return out.join(' ');
}
