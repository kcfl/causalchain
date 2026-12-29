import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchTracking,
  parseTrackingResponse,
  validateTrackingId,
} from './tracking';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeTrackingPayload(overrides: Record<string, unknown> = {}) {
  return {
    tracking_id: 'CC-DEMO-001',
    origin_facility: 'DEL',
    destination_facility: 'MAA',
    current_status: 'IN_TRANSIT',
    current_facility: 'BLR',
    last_sequence: 3,
    last_event_at: '2026-12-20T10:00:00Z',
    last_projected_at: '2026-12-20T10:00:01Z',
    events: [
      {
        event_id: '00000000-0000-4000-8000-000000000003',
        sequence: 3,
        event_type: 'IN_TRANSIT',
        facility_id: 'BLR',
        occurred_at: '2026-12-20T10:00:00Z',
        projected_at: '2026-12-20T10:00:01Z',
      },
      {
        event_id: '00000000-0000-4000-8000-000000000001',
        sequence: 1,
        event_type: 'SHIPMENT_CREATED',
        facility_id: 'DEL',
        occurred_at: '2026-12-20T08:00:00Z',
        ingested_at: '2026-12-20T08:00:01Z',
        projected_at: '2026-12-20T08:00:02Z',
      },
      {
        event_id: '00000000-0000-4000-8000-000000000002',
        sequence: 2,
        event_type: 'PICKED_UP',
        facility_id: 'DEL',
        occurred_at: '2026-12-20T09:00:00Z',
        projected_at: '2026-12-20T09:00:01Z',
      },
    ],
    ...overrides,
  };
}

describe('tracking API client', () => {
  it('validates tracking IDs strictly against the shared regex', () => {
    expect(validateTrackingId(' CC-DEMO-001 ')).toEqual({ ok: true, value: 'CC-DEMO-001' });
    expect(validateTrackingId('AB1')).toEqual({ ok: true, value: 'AB1' });
    expect(validateTrackingId('')).toMatchObject({ ok: false });
    expect(validateTrackingId('cc-demo-001')).toMatchObject({ ok: false });
    expect(validateTrackingId('AB')).toMatchObject({ ok: false });
    expect(validateTrackingId('CC BAD!')).toMatchObject({ ok: false });
  });

  it('parses 200 payloads, sorts events ascending by sequence, and supports optional ingested_at', () => {
    const parsed = parseTrackingResponse(makeTrackingPayload());
    expect(parsed).not.toBeNull();
    expect(parsed?.events.map((e) => e.sequence)).toEqual([1, 2, 3]);
    expect(parsed?.events[0].ingested_at).toBe('2026-12-20T08:00:01Z');
    expect(parsed?.events[2].ingested_at).toBeUndefined();
  });

  it('rejects malformed payloads, duplicate sequences, unknown event types, and naive timestamps', () => {
    expect(parseTrackingResponse(makeTrackingPayload({ events: [] }))).toBeNull();
    expect(parseTrackingResponse(makeTrackingPayload({ current_status: 'UNKNOWN' }))).toBeNull();
    expect(parseTrackingResponse(makeTrackingPayload({ last_event_at: '2026-12-20T10:00:00' }))).toBeNull();
    expect(
      parseTrackingResponse(
        makeTrackingPayload({
          events: [
            {
              event_id: 'a',
              sequence: 1,
              event_type: 'SHIPMENT_CREATED',
              facility_id: 'DEL',
              occurred_at: '2026-12-20T08:00:00Z',
              projected_at: '2026-12-20T08:00:01Z',
            },
            {
              event_id: 'b',
              sequence: 1,
              event_type: 'PICKED_UP',
              facility_id: 'DEL',
              occurred_at: '2026-12-20T09:00:00Z',
              projected_at: '2026-12-20T09:00:01Z',
            },
          ],
        }),
      ),
    ).toBeNull();
  });

  it.each([200, 202])('rejects HTTP %i for another shipment', async (status) => {
    const body = status === 200 ? makeTrackingPayload() : { tracking_id: 'CC-A', status: 'PROCESSING' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body, { status })));
    expect(await fetchTracking('CC-OTHER')).toMatchObject({ ok: false, kind: 'invalid_response' });
  });

  it('handles 202 PROCESSING response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ tracking_id: 'CC-DEMO-001', status: 'PROCESSING' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const res = await fetchTracking('CC-DEMO-001');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.kind).toBe('processing');
      expect(res.data).toEqual({ tracking_id: 'CC-DEMO-001', status: 'PROCESSING' });
    }
  });

  it('maps 404, 422, 503, 502, and invalid JSON responses safely', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Not found.', error_code: 'NOT_FOUND' }), {
          status: 404,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Invalid tracking ID.', error_code: 'INVALID_INPUT' }), {
          status: 422,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: 'Database unavailable.', error_code: 'DATABASE_UNAVAILABLE' }),
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('{bad', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchTracking('CC-MISS-001')).toMatchObject({
      ok: false,
      kind: 'not_found',
      statusCode: 404,
      errorCode: 'NOT_FOUND',
    });
    expect(await fetchTracking('CC-BAD-422')).toMatchObject({
      ok: false,
      kind: 'invalid_input',
      statusCode: 422,
      errorCode: 'INVALID_INPUT',
    });
    expect(await fetchTracking('CC-DOWN-503')).toMatchObject({
      ok: false,
      kind: 'unavailable',
      statusCode: 503,
      errorCode: 'DATABASE_UNAVAILABLE',
    });
    expect(await fetchTracking('CC-DOWN-502')).toMatchObject({
      ok: false,
      kind: 'unreachable',
      statusCode: 502,
    });
    expect(await fetchTracking('CC-BAD-JSON')).toMatchObject({
      ok: false,
      kind: 'invalid_response',
      statusCode: 200,
    });
  });

  it('skips network fetch for client-invalid IDs and distinguishes timeout vs abort', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const invalid = await fetchTracking('bad!');
    expect(invalid).toMatchObject({ ok: false, kind: 'invalid_input', statusCode: 422 });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      });

      const timeoutPromise = fetchTracking('CC-SLOW-001', { timeoutMs: 200 });
      await vi.advanceTimersByTimeAsync(250);
      expect(await timeoutPromise).toMatchObject({ ok: false, kind: 'timeout' });

      const caller = new AbortController();
      const abortPromise = fetchTracking('CC-ABORT-01', { signal: caller.signal, timeoutMs: 2000 });
      caller.abort();
      expect(await abortPromise).toMatchObject({ ok: false, kind: 'aborted' });
    } finally {
      vi.useRealTimers();
    }
  });
});
