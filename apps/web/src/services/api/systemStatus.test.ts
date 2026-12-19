import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSystemStatus,
  isSystemStatusResponse,
  type SystemStatusResponse,
} from './systemStatus';

const validPayload: SystemStatusResponse = {
  application: 'causalchain-api',
  version: '0.1.0',
  timestamp: '2026-12-20T00:00:00Z',
  ready: true,
  status: 'ready',
  uptime_seconds: 42.5,
  dependencies: {
    postgres: { status: 'healthy', latency_ms: 1.8 },
    redis: { status: 'healthy', latency_ms: 0.7 },
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isSystemStatusResponse', () => {
  it('accepts valid contract payloads matching services/api/app/health.py', () => {
    expect(isSystemStatusResponse(validPayload)).toBe(true);
    expect(
      isSystemStatusResponse({
        ...validPayload,
        ready: false,
        status: 'not_ready',
        dependencies: {
          postgres: { status: 'unhealthy', error: 'timeout' },
          redis: { status: 'unhealthy', error: 'unavailable', latency_ms: null },
        },
      }),
    ).toBe(true);
  });

  it('rejects malformed payloads and unknown error codes', () => {
    expect(isSystemStatusResponse(null)).toBe(false);
    expect(isSystemStatusResponse({ ...validPayload, status: 'degraded' })).toBe(false);
    expect(
      isSystemStatusResponse({
        ...validPayload,
        dependencies: {
          postgres: { status: 'unhealthy', error: 'raw_traceback' },
          redis: { status: 'healthy' },
        },
      }),
    ).toBe(false);
  });
});

describe('fetchSystemStatus', () => {
  it('returns parsed data when backend responds with valid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(validPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const result = await fetchSystemStatus();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.application).toBe('causalchain-api');
      expect(result.data.dependencies.postgres.latency_ms).toBe(1.8);
    }
  });

  it('returns honest unreachable error when network fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const result = await fetchSystemStatus();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('unreachable');
    }
  });

  it('returns invalid_response when JSON violates contract', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const result = await fetchSystemStatus();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('invalid_response');
    }
  });

  it('classifies HTTP 502 from Vite proxy as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Bad Gateway', { status: 502 })));

    const result = await fetchSystemStatus();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('unreachable');
      expect(result.statusCode).toBe(502);
    }
  });
});
