import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_BACKOFF_MS,
  POLL_INTERVAL_MS,
  computeBackoffDelay,
  useSystemStatusPolling,
} from './useSystemStatusPolling';

function okResponse(ready: boolean, redisError?: 'unavailable') {
  return new Response(
    JSON.stringify({
      application: 'causalchain-api',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
      ready,
      status: ready ? 'ready' : 'not_ready',
      uptime_seconds: 10,
      dependencies: {
        postgres: { status: 'healthy', latency_ms: 1.5 },
        redis: ready
          ? { status: 'healthy', latency_ms: 0.6 }
          : { status: 'unhealthy', error: redisError ?? 'unavailable' },
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('computeBackoffDelay', () => {
  it('applies bounded exponential backoff capped at 30s', () => {
    expect(computeBackoffDelay(0)).toBe(POLL_INTERVAL_MS);
    expect(computeBackoffDelay(1)).toBe(5000);
    expect(computeBackoffDelay(2)).toBe(10000);
    expect(computeBackoffDelay(3)).toBe(20000);
    expect(computeBackoffDelay(4)).toBe(MAX_BACKOFF_MS);
    expect(computeBackoffDelay(10)).toBe(MAX_BACKOFF_MS);
  });
});

describe('useSystemStatusPolling', () => {
  it('transitions connecting -> healthy -> degraded -> healthy -> stale', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse(true))
      .mockResolvedValueOnce(okResponse(false, 'unavailable'))
      .mockResolvedValueOnce(okResponse(true))
      .mockRejectedValueOnce(new TypeError('offline'));

    vi.stubGlobal('fetch', fetchMock);
    const { result, unmount } = renderHook(() => useSystemStatusPolling());

    expect(result.current.kind).toBe('connecting');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.kind).toBe('healthy');
    expect(result.current.lastSuccessAt).not.toBeNull();

    // Next 5s poll returns degraded Redis
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.kind).toBe('degraded');
    expect(result.current.data?.dependencies.redis.error).toBe('unavailable');

    // Recovery poll returns healthy
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.kind).toBe('healthy');

    // Subsequent failure marks prior data stale (never shows stale healthy as current)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.kind).toBe('stale');
    expect(result.current.lastError?.kind).toBe('unreachable');
    expect(result.current.nextRetryDelayMs).toBe(5000);

    unmount();
  });

  it('pauses polling while hidden, refreshes on return, and cleans timers on unmount', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(okResponse(true)));
    vi.stubGlobal('fetch', fetchMock);

    const { result, unmount } = renderHook(() => useSystemStatusPolling());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Hide tab — no polls should fire over 20s
    await act(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(result.current.isPaused).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Returning to visible triggers an immediate refresh
    await act(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.kind).toBe('healthy');

    // Unmount stops all future polling
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('prevents overlapping requests while pending and aborts on unmount', async () => {
    let abortCount = 0;
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          abortCount += 1;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = renderHook(() => useSystemStatusPolling({ pollIntervalMs: 1000 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
      // Multiple poll intervals pass while the initial request is still pending (< 4.5s timeout).
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    unmount();
    expect(abortCount).toBe(1);
  });

  it('applies bounded backoff on repeated unreachable errors', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', fetchMock);

    const { result, unmount } = renderHook(() => useSystemStatusPolling());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.kind).toBe('disconnected');
    expect(result.current.nextRetryDelayMs).toBe(5000);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.nextRetryDelayMs).toBe(10000);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(result.current.nextRetryDelayMs).toBe(20000);

    unmount();
  });
});
