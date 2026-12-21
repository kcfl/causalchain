import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STALE_ALERT_SUMMARY,
  formatOutcomeLabel,
  parseInvestigationReport,
  runInvestigation,
  type InvestigationReport,
} from './investigationReport';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeReportFixture(overrides?: Partial<InvestigationReport>): InvestigationReport {
  return {
    schema_version: '1',
    investigation_id: 'inv-0001-aaaa',
    generated_at: '2026-12-21T06:00:05Z',
    mode: 'model_backed',
    model: {
      provider: 'openai_compatible',
      model: 'gpt-4o-mini',
      tool_calls: [
        {
          tool_name: 'get_tracking_evidence',
          arguments: { tracking_id: 'CC-EVID-001' },
          evidence_ref: 'ev-1',
          status: 'available',
          duration_ms: 14.2,
        },
      ],
    },
    tracking_id: 'CC-EVID-001',
    alert: {
      alert_id: 'alert-001',
      alert_type: 'STALE_TRACKING',
      summary: DEFAULT_STALE_ALERT_SUMMARY,
      source: 'operator-console',
      triggered_at: '2026-12-21T06:00:00Z',
      last_seen_sequence: null,
      expected_max_age_seconds: null,
    },
    outcome: 'published_projection_trailing',
    last_observed_stage: 'outbox_published',
    evidence: [
      {
        ref_id: 'ev-1',
        source: 'tracking_evidence_api',
        tool_name: 'get_tracking_evidence',
        target: '/api/v1/tracking/CC-EVID-001/evidence',
        status: 'available',
        http_status: 200,
        observed_at: '2026-12-21T06:00:02Z',
        collected_at: '2026-12-21T06:00:02.100Z',
        error_code: null,
        error_detail: null,
        data: {
          tracking_id: 'CC-EVID-001',
          shipment_id: '11111111-1111-4111-8111-111111111111',
          observed_at: '2026-12-21T06:00:02Z',
          accepted: {
            event_id: '22222222-2222-4222-8222-222222222222',
            sequence: 3,
            event_type: 'IN_TRANSIT',
            facility_id: 'BLR',
            correlation_id: '33333333-3333-4333-8333-333333333333',
            occurred_at: '2026-12-21T05:40:00Z',
            ingested_at: '2026-12-21T05:40:01Z',
            outbox: {
              outbox_id: '44444444-4444-4444-8444-444444444444',
              status: 'PUBLISHED',
              created_at: '2026-12-21T05:40:01Z',
              published_at: '2026-12-21T05:40:02Z',
              attempt_count: 1,
              stream_message_id: '1734759602000-0',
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
            ingested_at: '2026-12-21T05:35:01Z',
            projected_at: '2026-12-21T05:35:02Z',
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
        },
      },
    ],
    findings: [
      {
        id: 'f-1',
        statement: 'Scan 3 was accepted and published; tracking projection remains at scan 2.',
        certainty: 'observed',
        evidence_refs: ['ev-1'],
        field_paths: ['comparison.accepted_sequence', 'comparison.projected_sequence'],
      },
    ],
    alternative_explanations: [
      {
        id: 'alt-1',
        explanation: 'Consumer processing may be delayed behind earlier stream entries.',
        why_not_proven: 'No direct worker liveness or per-message delivery trace is available.',
        evidence_refs: ['ev-1'],
        required_evidence: 'Direct tracking-worker liveness and consumer log inspection.',
      },
    ],
    uncertainty_notes: [
      'No direct tracking-worker liveness observation is included in the collected evidence.',
    ],
    next_check: {
      action: 'Inspect tracking-worker container status and recent read-only logs.',
      rationale: 'Verify whether the consumer is running and draining stream entries.',
      evidence_refs: ['ev-1'],
      read_only: true,
    },
    safety: {
      read_only_tools_only: true,
      database_credentials_exposed_to_model: false,
      automatic_remediation_performed: false,
      allowed_tools: ['get_tracking_evidence'],
    },
    ...overrides,
  };
}

describe('parseInvestigationReport', () => {
  it('accepts a valid report and preserves null Redis metrics inside evidence data', () => {
    const valid = makeReportFixture();
    const parsed = parseInvestigationReport(valid);
    expect(parsed).not.toBeNull();
    expect(parsed?.outcome).toBe('published_projection_trailing');
    expect(parsed?.safety.read_only_tools_only).toBe(true);

    const redisMissing = makeReportFixture();
    if (redisMissing.evidence[0]?.data) {
      redisMissing.evidence[0].data.redis_consumer_group = {
        scope: 'consumer_group_wide',
        status: 'unavailable',
        stream: 'causalchain:shipments:v1',
        consumer_group: 'tracking-projector-v1',
        pending_entries: null,
        lag: null,
        consumers: null,
        error: 'timeout',
      };
    }
    const parsedNulls = parseInvestigationReport(redisMissing);
    expect(parsedNulls?.evidence[0]?.data?.redis_consumer_group.pending_entries).toBeNull();
    expect(parsedNulls?.evidence[0]?.data?.redis_consumer_group.lag).toBeNull();
    expect(parsedNulls?.evidence[0]?.data?.redis_consumer_group.consumers).toBeNull();
  });

  it('rejects unknown evidence_refs, non-read-only next checks, bad safety booleans, and naive timestamps', () => {
    const unknownRef = makeReportFixture({
      findings: [
        {
          id: 'f-1',
          statement: 'Claim citing missing evidence.',
          certainty: 'observed',
          evidence_refs: ['ev-99'],
          field_paths: [],
        },
      ],
    });
    expect(parseInvestigationReport(unknownRef)).toBeNull();

    const mutatingCheck = makeReportFixture();
    (mutatingCheck.next_check as unknown as { read_only: boolean }).read_only = false;
    expect(parseInvestigationReport(mutatingCheck)).toBeNull();

    const badSafety = makeReportFixture();
    (badSafety.safety as unknown as { automatic_remediation_performed: boolean })
      .automatic_remediation_performed = true;
    expect(parseInvestigationReport(badSafety)).toBeNull();

    const naiveTs = makeReportFixture({ generated_at: '2026-12-21T06:00:05' });
    expect(parseInvestigationReport(naiveTs)).toBeNull();
  });
});

describe('formatOutcomeLabel', () => {
  it('formats all five supported outcomes', () => {
    expect(formatOutcomeLabel('awaiting_publication')).toBe('Awaiting publication');
    expect(formatOutcomeLabel('publication_failed')).toBe('Publication failed');
    expect(formatOutcomeLabel('published_projection_trailing')).toBe(
      'Published — projection trailing',
    );
    expect(formatOutcomeLabel('caught_up')).toBe('Caught up');
    expect(formatOutcomeLabel('insufficient_evidence')).toBe('Insufficient evidence');
  });
});

describe('runInvestigation', () => {
  it('sends only tracking_id and alert summary with STALE_TRACKING type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(makeReportFixture()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await runInvestigation('CC-EVID-001', DEFAULT_STALE_ALERT_SUMMARY);
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/investigations');
    expect(init.method).toBe('POST');
    expect(init.cache).toBe('no-store');
    const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(sent.tracking_id).toBe('CC-EVID-001');
    expect((sent.alert as Record<string, unknown>).summary).toBe(DEFAULT_STALE_ALERT_SUMMARY);
    expect((sent.alert as Record<string, unknown>).alert_type).toBe('STALE_TRACKING');
  });

  it('maps 422, 502 INVALID_MODEL_OUTPUT, 503 MODEL_UNAVAILABLE, and timeout cleanly', async () => {
    const invalidLocal = await runInvestigation('bad id!');
    expect(invalidLocal.ok).toBe(false);
    if (!invalidLocal.ok) expect(invalidLocal.kind).toBe('invalid_input');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: 'Invalid tracking ID.', error_code: 'INVALID_INPUT' }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: 'Model output failed evidence validation.',
            error_code: 'INVALID_MODEL_OUTPUT',
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: 'LLM endpoint is not configured.',
            error_code: 'MODEL_UNAVAILABLE',
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    vi.stubGlobal('fetch', fetchMock);

    const r422 = await runInvestigation('CC-BAD-001');
    expect(r422.ok).toBe(false);
    if (!r422.ok) expect(r422.kind).toBe('invalid_input');

    const r502 = await runInvestigation('CC-MOD-001');
    expect(r502.ok).toBe(false);
    if (!r502.ok) {
      expect(r502.kind).toBe('invalid_model_output');
      expect(r502.errorCode).toBe('INVALID_MODEL_OUTPUT');
    }

    const r503 = await runInvestigation('CC-OFF-001');
    expect(r503.ok).toBe(false);
    if (!r503.ok) {
      expect(r503.kind).toBe('model_unavailable');
      expect(r503.errorCode).toBe('MODEL_UNAVAILABLE');
    }

    const rTimeout = await runInvestigation('CC-SLOW-001', DEFAULT_STALE_ALERT_SUMMARY, {
      timeoutMs: 1,
    });
    expect(rTimeout.ok).toBe(false);
    if (!rTimeout.ok) {
      expect(rTimeout.kind === 'timeout' || rTimeout.kind === 'unreachable').toBe(true);
    }
  });
});
