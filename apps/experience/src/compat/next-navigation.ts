import { useMemo } from 'react';
import { useLocation, useNavigate, useSearchParams as useQuery } from 'react-router';

export function usePathname() {
  return useLocation().pathname;
}

export function useSearchParams() {
  return useQuery()[0];
}

export function useParams<T extends Record<string, string | undefined>>(): T {
  const pathname = usePathname();
  return useMemo(() => {
    const match = /^\/track\/([^/]+)$/.exec(pathname);
    return (match ? { trackingId: match[1] } : {}) as unknown as T;
  }, [pathname]);
}

export function useRouter() {
  const navigate = useNavigate();
  return useMemo(() => {
    function change(replace: boolean) {
      return (href: string, options?: { scroll?: boolean }) => {
        void navigate(href, { replace });
        if (options?.scroll !== false) window.scrollTo(0, 0);
      };
    }
    return { push: change(false), replace: change(true) };
  }, [navigate]);
}
