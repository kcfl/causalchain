import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTrackingPolling } from './useTrackingPolling';

function makeReady(trackingId: string, lastEventAt = '2026-12-20T10:00:00Z') {
  return new Response(
    JSON.stringify({
      tracking_id: trackingId,
      origin_facility: 'DEL',
      destination_facility: 'MAA',
      current_status: 'IN_TRANSIT',
      current_facility: 'BLR',
      last_sequence: 1,
      last_event_at: lastEventAt,
      last_projected_at: lastEventAt,
      events: [
        {
          event_id: `evt-${trackingId}-1`,
          sequence: 1,
          event_type: 'IN_TRANSIT',
          facility_id: 'BLR',
          occurred_at: lastEventAt,
          projected_at: lastEventAt,
        },
      ],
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

describe('useTrackingPolling', () => {
  it('transitions from 202 PROCESSING to 200 ready on automatic 5s polling', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ tracking_id: 'CC-DEMO-001', status: 'PROCESSING' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(makeReady('CC-DEMO-001'));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useTrackingPolling('CC-DEMO-001'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.kind).toBe('processing');
    expect(result.current.processing?.status).toBe('PROCESSING');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.kind).toBe('ready');
    expect(result.current.data?.tracking_id).toBe('CC-DEMO-001');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not treat old event timestamps as connection loss, and preserves last observation on 503', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeReady('CC-OLD-001', '2020-01-01T00:00:00Z'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Unavailable', error_code: 'DATABASE_UNAVAILABLE' }), {
          status: 503,
        }),
      )
      .mockResolvedValueOnce(makeReady('CC-OLD-001', '2020-01-01T00:00:00Z'));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useTrackingPolling('CC-OLD-001'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.kind).toBe('ready');
    expect(result.current.connectionLost).toBe(false);

    // 503 keeps prior data and flags connectionLost with bounded backoff
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.kind).toBe('ready');
    expect(result.current.connectionLost).toBe(true);
    expect(result.current.data?.tracking_id).toBe('CC-OLD-001');

    // Recovers automatically on next retry
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.connectionLost).toBe(false);
    expect(result.current.nextRetryDelayMs).toBe(5000);
  });

  it('aborts and ignores stale responses when tracking ID changes mid-flight', async () => {
    const resolvers = new Map<string, (r: Response) => void>();
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const id = url.split('/').pop() ?? '';
      return new Promise<Response>((resolve, reject) => {
        resolvers.set(id, resolve);
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result, rerender } = renderHook(({ id }) => useTrackingPolling(id), {
      initialProps: { id: 'CC-FIRST-01' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.kind).toBe('loading');

    rerender({ id: 'CC-SECOND-02' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    // Late resolution for first ID must be ignored
    await act(async () => {
      resolvers.get('CC-FIRST-01')?.(makeReady('CC-FIRST-01'));
      await Promise.resolve();
    });
    expect(result.current.data).toBeNull();
    expect(result.current.trackingId).toBe('CC-SECOND-02');

    await act(async () => {
      resolvers.get('CC-SECOND-02')?.(makeReady('CC-SECOND-02'));
      await Promise.resolve();
    });
    expect(result.current.kind).toBe('ready');
    expect(result.current.data?.tracking_id).toBe('CC-SECOND-02');
  });

  it('pauses when hidden, resumes on visibilitychange, and stops auto-polling on 404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeReady('CC-VIS-001'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Not found', error_code: 'NOT_FOUND' }), {
          status: 404,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { result, unmount } = renderHook(() => useTrackingPolling('CC-VIS-001'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(result.current.isPaused).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.kind).toBe('not_found');

    // 404 does not keep polling automatically
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    unmount();
  });
});
