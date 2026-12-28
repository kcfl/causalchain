import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchPipelineHealth,
  parsePipelineHealthResponse,
} from './pipelineHealth';
import workerUnreachableFixture from '../../test-fixtures/level2/incident_worker_unreachable.json';

afterEach(() => {
  vi.restoreAllMocks();
});

const SAMPLE_PIPELINE_HEALTH = workerUnreachableFixture.evidence[1]!.data!;

describe('pipelineHealth', () => {
  it('parses valid GET /api/v1/pipeline/health payload including nullable probe and consumer detail fields', () => {
    const parsed = parsePipelineHealthResponse(SAMPLE_PIPELINE_HEALTH);
    expect(parsed).not.toBeNull();
    expect(parsed?.worker_probe.status).toBe('unavailable');
    expect(parsed?.worker_probe.error).toBe('unreachable');
    expect(parsed?.publisher_probe.status).toBe('healthy');
    expect(parsed?.outbox.oldest_pending_age_seconds).toBeNull();
    expect(parsed?.redis_consumer_group.consumer_details?.[0]?.idle_ms).toBe(299000);

    const nullableConsumer = structuredClone(SAMPLE_PIPELINE_HEALTH);
    if (nullableConsumer.redis_consumer_group.consumer_details?.[0]) {
      (nullableConsumer.redis_consumer_group.consumer_details[0] as { pending: number | null; idle_ms: number | null }).pending = null;
      (nullableConsumer.redis_consumer_group.consumer_details[0] as { pending: number | null; idle_ms: number | null }).idle_ms = null;
    }
    const parsedNullableConsumer = parsePipelineHealthResponse(nullableConsumer);
    expect(parsedNullableConsumer?.redis_consumer_group.consumer_details?.[0]).toMatchObject({
      pending: null,
      idle_ms: null,
    });
  });

  it('rejects invalid probe statuses, wrong Redis scope, and negative counts', () => {
    const badScope = structuredClone(SAMPLE_PIPELINE_HEALTH);
    (badScope.redis_consumer_group as { scope: string }).scope = 'shipment_scoped';
    expect(parsePipelineHealthResponse(badScope)).toBeNull();

    const badProbe = structuredClone(SAMPLE_PIPELINE_HEALTH);
    (badProbe.worker_probe as { status: string }).status = 'maybe';
    expect(parsePipelineHealthResponse(badProbe)).toBeNull();

    const negCount = structuredClone(SAMPLE_PIPELINE_HEALTH);
    if (negCount.outbox) {
      negCount.outbox.pending_count = -1;
    }
    expect(parsePipelineHealthResponse(negCount)).toBeNull();
  });

  it('maps 200, 404 not_available, and 503 unavailable cleanly', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SAMPLE_PIPELINE_HEALTH), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: 'Health unavailable', error_code: 'DATABASE_UNAVAILABLE' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const ok = await fetchPipelineHealth();
    expect(ok.ok).toBe(true);

    const notFound = await fetchPipelineHealth();
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) expect(notFound.kind).toBe('not_available');

    const unavailable = await fetchPipelineHealth();
    expect(unavailable.ok).toBe(false);
    if (!unavailable.ok) {
      expect(unavailable.kind).toBe('unavailable');
      expect(unavailable.errorCode).toBe('DATABASE_UNAVAILABLE');
    }
  });
});
