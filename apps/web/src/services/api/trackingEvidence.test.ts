import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeEvidenceFinding,
  fetchTrackingEvidence,
  parseTrackingEvidenceResponse,
  type TrackingEvidenceResponse,
} from './trackingEvidence';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeLaggingFixture(): TrackingEvidenceResponse {
  return {
    tracking_id: 'CC-EVID-001',
    shipment_id: '11111111-1111-4111-8111-111111111111',
    observed_at: '2026-12-21T05:45:00.123456Z',
    accepted: {
      event_id: '22222222-2222-4222-8222-222222222222',
      sequence: 3,
      event_type: 'IN_TRANSIT',
      facility_id: 'BLR',
      correlation_id: '33333333-3333-4333-8333-333333333333',
      occurred_at: '2026-12-21T05:40:00Z',
      ingested_at: '2026-12-21T05:40:01.000000Z',
      outbox: {
        outbox_id: '44444444-4444-4444-8444-444444444444',
        status: 'PUBLISHED',
        created_at: '2026-12-21T05:40:01.000000Z',
        published_at: '2026-12-21T05:40:01.250000Z',
        attempt_count: 1,
        stream_message_id: '1734759601250-0',
        last_error: null,
      },
    },
    projection: {
      event_id: '55555555-5555-4555-8555-555555555555',
      sequence: 2,
      event_type: 'PICKED_UP',
      facility_id: 'DEL',
      correlation_id: '33333333-3333-4333-8333-333333333333',
      occurred_at: '2026-12-21T05:35:00Z',
      ingested_at: '2026-12-21T05:35:01.000000Z',
      projected_at: '2026-12-21T05:35:01.400000Z',
    },
    comparison: {
      accepted_sequence: 3,
      projected_sequence: 2,
      projection_lag_events: 1,
      projection_caught_up: false,
    },
    redis_consumer_group: {
      scope: 'consumer_group_wide',
      status: 'available',
      stream: 'causalchain:shipments:v1',
      consumer_group: 'tracking-projector-v1',
      pending_entries: 0,
      lag: 1,
      consumers: 1,
      error: null,
    },
  };
}

describe('parseTrackingEvidenceResponse', () => {
  it('accepts valid lagging evidence and preserves explicit nulls without zero coercion', () => {
    const parsed = parseTrackingEvidenceResponse(makeLaggingFixture());
    expect(parsed).not.toBeNull();
    expect(parsed?.comparison.projection_lag_events).toBe(1);

    const awaitingFirst = makeLaggingFixture();
    awaitingFirst.projection = null;
    awaitingFirst.comparison = {
      accepted_sequence: 1,
      projected_sequence: null,
      projection_lag_events: 1,
      projection_caught_up: false,
    };
    awaitingFirst.redis_consumer_group = {
      scope: 'consumer_group_wide',
      status: 'unavailable',
      stream: 'causalchain:shipments:v1',
      consumer_group: 'tracking-projector-v1',
      pending_entries: null,
      lag: null,
      consumers: null,
      error: 'timeout',
    };

    const parsedNulls = parseTrackingEvidenceResponse(awaitingFirst);
    expect(parsedNulls?.projection).toBeNull();
    expect(parsedNulls?.comparison.projected_sequence).toBeNull();
    expect(parsedNulls?.redis_consumer_group.lag).toBeNull();
    expect(parsedNulls?.redis_consumer_group.pending_entries).toBeNull();
    expect(parsedNulls?.redis_consumer_group.error).toBe('timeout');
  });

  it('rejects naive timestamps, invalid Redis scope, and unknown outbox status', () => {
    const naive = makeLaggingFixture();
    naive.observed_at = '2026-12-21T05:45:00';
    expect(parseTrackingEvidenceResponse(naive)).toBeNull();

    const wrongScope = {
      ...makeLaggingFixture(),
      redis_consumer_group: {
        ...makeLaggingFixture().redis_consumer_group,
        scope: 'shipment',
      },
    };
    expect(parseTrackingEvidenceResponse(wrongScope)).toBeNull();

    const badOutbox = makeLaggingFixture();
    if (badOutbox.accepted?.outbox) {
      (badOutbox.accepted.outbox as unknown as { status: string }).status = 'QUEUED';
    }
    expect(parseTrackingEvidenceResponse(badOutbox)).toBeNull();
  });
});

describe('describeEvidenceFinding', () => {
  it('states accepted and published vs tracking scan without inventing a stopped worker diagnosis', () => {
    const finding = describeEvidenceFinding(makeLaggingFixture());
    expect(finding.tone).toBe('lagging');
    expect(finding.badge).toBe('Projection lagging');
    expect(finding.headline).toBe(
      'Scan 3 was accepted and published. Tracking currently shows scan 2.',
    );
    expect(finding.workerNote).toMatch(/No direct worker liveness observation/i);
    expect(finding.workerNote).toMatch(/1 undelivered stream entry and 0 pending entries/i);
  });

  it('reports 0 registered consumers only when Redis directly reports consumers === 0', () => {
    const fixture = makeLaggingFixture();
    fixture.redis_consumer_group.consumers = 0;
    const finding = describeEvidenceFinding(fixture);
    expect(finding.workerNote).toMatch(/0 registered consumers/i);
  });

  it('treats an old matched-sequence shipment as caught up with zero lag warning', () => {
    const oldMatched = makeLaggingFixture();
    if (oldMatched.accepted) {
      oldMatched.accepted.occurred_at = '2020-01-15T08:00:00Z';
      oldMatched.accepted.ingested_at = '2020-01-15T08:00:01Z';
    }
    oldMatched.projection = {
      event_id: '22222222-2222-4222-8222-222222222222',
      sequence: 3,
      event_type: 'IN_TRANSIT',
      facility_id: 'BLR',
      correlation_id: '33333333-3333-4333-8333-333333333333',
      occurred_at: '2020-01-15T08:00:00Z',
      ingested_at: '2020-01-15T08:00:01Z',
      projected_at: '2020-01-15T08:00:02Z',
    };
    oldMatched.comparison = {
      accepted_sequence: 3,
      projected_sequence: 3,
      projection_lag_events: 0,
      projection_caught_up: true,
    };

    const finding = describeEvidenceFinding(oldMatched);
    expect(finding.tone).toBe('healthy');
    expect(finding.badge).toBe('Caught up');
    expect(finding.headline).toBe('Projection matches accepted scan 3.');
    expect(finding.workerNote).toBe('No projection lag is present for this shipment.');
  });

  it('handles missing accepted, pending outbox, and failed outbox explicitly', () => {
    const pending = makeLaggingFixture();
    if (pending.accepted?.outbox) {
      pending.accepted.outbox.status = 'PENDING';
      pending.accepted.outbox.published_at = null;
    }
    expect(describeEvidenceFinding(pending).headline).toBe(
      'Scan 3 was accepted; outbox publication is pending. Tracking currently shows scan 2.',
    );

    const failed = makeLaggingFixture();
    if (failed.accepted?.outbox) {
      failed.accepted.outbox.status = 'FAILED';
      failed.accepted.outbox.last_error = 'redis_oom';
    }
    expect(describeEvidenceFinding(failed).headline).toMatch(/redis_oom/);

    const missingAccepted = makeLaggingFixture();
    missingAccepted.accepted = null;
    missingAccepted.comparison.accepted_sequence = null;
    missingAccepted.comparison.projection_lag_events = null;
    missingAccepted.comparison.projection_caught_up = null;
    expect(describeEvidenceFinding(missingAccepted).tone).toBe('incomplete');
  });
});

describe('fetchTrackingEvidence', () => {
  it('rejects evidence for another shipment', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(makeLaggingFixture())));
    expect(await fetchTrackingEvidence('CC-OTHER')).toMatchObject({
      ok: false, kind: 'invalid_response',
    });
  });

  it('validates input locally and maps 404, 503, and 200 responses accurately', async () => {
    const invalid = await fetchTrackingEvidence('bad id!');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.kind).toBe('invalid_input');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeLaggingFixture()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Shipment not found.', error_code: 'NOT_FOUND' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: 'Tracking evidence is temporarily unavailable.',
            error_code: 'DATABASE_UNAVAILABLE',
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const okRes = await fetchTrackingEvidence('CC-EVID-001');
    expect(okRes.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/tracking/CC-EVID-001/evidence',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );

    const notFound = await fetchTrackingEvidence('CC-MISS-001');
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) expect(notFound.kind).toBe('not_found');

    const unavailable = await fetchTrackingEvidence('CC-DOWN-001');
    expect(unavailable.ok).toBe(false);
    if (!unavailable.ok) {
      expect(unavailable.kind).toBe('unavailable');
      expect(unavailable.errorCode).toBe('DATABASE_UNAVAILABLE');
    }
  });
});
