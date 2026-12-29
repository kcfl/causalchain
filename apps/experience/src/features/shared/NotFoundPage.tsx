import { useEffect } from 'react';
import Link from '@/compat/next-link';
import { PaxFallbackSvg } from '../landing/pax/PaxFallbackSvg';
import { SiteNav } from './SiteNav';

const linkClass =
  'inline-flex min-h-12 items-center rounded-full px-6 font-semibold no-underline transition-colors';

export function NotFoundPage() {
  useEffect(() => {
    document.title = 'Page not found — CausalChain';
  }, []);

  return (
    <div className="flex min-h-svh flex-col bg-[#B8F2D6] text-[#10241C]">
      <SiteNav
        items={[
          { label: 'Overview', href: '/' },
          { label: 'Track shipment', href: '/track' },
        ]}
        ctaLabel="Live Console"
      />
      <main className="m-auto flex w-full max-w-xl flex-col items-center px-6 pt-28 pb-16 text-center">
        <div className="w-56">
          <PaxFallbackSvg emotion="curious" interactive={false} />
        </div>
        <h1 className="mt-6 text-5xl font-extrabold tracking-tight" style={{ fontFamily: 'var(--font-display)' }}>
          Page not found
        </h1>
        <p className="mt-3 text-lg">This address does not lead anywhere. Your shipments are still here.</p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <Link href="/track" className={`${linkClass} bg-[#10241C] text-[#B8F2D6] hover:bg-[#1f4436]`}>
            Track a shipment
          </Link>
          <Link href="/" className={`${linkClass} border border-[#10241C]/50 hover:bg-[#C7F5DF]`}>
            Go to overview
          </Link>
        </div>
      </main>
    </div>
  );
}
