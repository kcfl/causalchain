import type { AnchorHTMLAttributes } from 'react';
import { Link as RouterLink } from 'react-router';

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

export default function Link({ href, ...props }: LinkProps) {
  return href.startsWith('/') ? <RouterLink {...props} to={href} /> : <a {...props} href={href} />;
}
