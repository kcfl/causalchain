import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STALE_ALERT_SUMMARY,
  formatCitationValue,
  formatOutcomeLabel,
  parseInvestigationReport,
  resolveFieldCitation,
  runInvestigation,
  runInvestigationV2,
  type InvestigationReport,
} from './investigationReport';
import workerUnreachableFixture from '../../test-fixtures/level2/incident_worker_unreachable.json';
import publicationBacklogFixture from '../../test-fixtures/level2/incident_publication_backlog.json';
import falseAlarmFixture from '../../test-fixtures/level2/false_alarm_caught_up.json';
import notFoundFixture from '../../test-fixtures/level2/insufficient_evidence_not_found.json';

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
        field_paths: [
          'ev-1:data.comparison.accepted_sequence',
          'ev-1:data.comparison.projected_sequence',
        ],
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
    expect(parsed?.schema_version).toBe('1');
    if (parsed?.schema_version === '1') {
      expect(parsed.outcome).toBe('published_projection_trailing');
      expect(parsed.safety.read_only_tools_only).toBe(true);
    }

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
  it('binds the report to both the requested tracking ID and API version', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(workerUnreachableFixture))
      .mockResolvedValueOnce(Response.json(makeReportFixture()))
      .mockResolvedValueOnce(Response.json(workerUnreachableFixture)));
    const rejected = { ok: false, kind: 'invalid_response' };
    expect(await runInvestigationV2('CC-OTHER')).toMatchObject(rejected);
    expect(await runInvestigationV2('CC-EVID-001')).toMatchObject(rejected);
    expect(await runInvestigation(workerUnreachableFixture.tracking_id)).toMatchObject(rejected);
  });

  it('rejects non-incident proposals and incidents with no causal chain', () => {
    for (const classification of ['false_alarm', 'inconclusive']) {
      const invalid = structuredClone(workerUnreachableFixture);
      invalid.detection.classification = classification;
      expect(parseInvestigationReport(invalid)).toBeNull();
    }
    const empty = structuredClone(workerUnreachableFixture);
    empty.diagnosis.causal_chain = [];
    expect(parseInvestigationReport(empty)).toBeNull();
  });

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

  it('distinguishes backend 504 INVESTIGATION_TIMEOUT from gateway 504 proxy timeouts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: 'Investigation exceeded the 60s total deadline before returning a validated report.',
            error_code: 'INVESTIGATION_TIMEOUT',
          }),
          { status: 504, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response('<html>Gateway Timeout</html>', {
          status: 504,
          headers: { 'Content-Type': 'text/html' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const backendDeadline = await runInvestigation('CC-DEAD-001');
    expect(backendDeadline.ok).toBe(false);
    if (!backendDeadline.ok) {
      expect(backendDeadline.kind).toBe('investigation_timeout');
      expect(backendDeadline.statusCode).toBe(504);
      expect(backendDeadline.errorCode).toBe('INVESTIGATION_TIMEOUT');
      expect(backendDeadline.message).toMatch(/deadline/i);
      expect(backendDeadline.message).not.toMatch(/proxy/i);
    }

    const proxyTimeout = await runInvestigation('CC-GATE-001');
    expect(proxyTimeout.ok).toBe(false);
    if (!proxyTimeout.ok) {
      expect(proxyTimeout.kind).toBe('unreachable');
      expect(proxyTimeout.statusCode).toBe(504);
      expect(proxyTimeout.errorCode).toBeUndefined();
      expect(proxyTimeout.message).toBe(
        'Local API proxy timed out reaching the investigator service.',
      );
    }
  });

  it('parses optional model attempt failover metadata and resolves qualified citations across two distinct records including false, 0, and null', () => {
    const reportWithAttempts = makeReportFixture({
      model: {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tool_calls: [
          {
            tool_name: 'get_tracking_evidence',
            arguments: { tracking_id: 'CC-EVID-001' },
            evidence_ref: 'ev-1',
            status: 'unavailable',
            duration_ms: 12.1,
          },
          {
            tool_name: 'get_tracking_evidence',
            arguments: { tracking_id: 'CC-EVID-001' },
            evidence_ref: 'ev-2',
            status: 'available',
            duration_ms: 14.2,
          },
        ],
        attempts: [
          {
            provider: 'gemini',
            model: 'gemini-3.8-flash',
            status: 'failed',
            error_code: 'http_429',
            duration_ms: 42.1,
          },
          {
            provider: 'nvidia_nemotron',
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
            status: 'accepted',
            error_code: null,
            duration_ms: 14270.4,
          },
        ],
        total_deadline_seconds: 60,
        elapsed_ms: 14312.5,
      },
    });
    const ev2Data = structuredClone(reportWithAttempts.evidence[0]!.data!);
    ev2Data.redis_consumer_group.pending_entries = null;
    ev2Data.accepted!.outbox!.attempt_count = 0;

    reportWithAttempts.evidence = [
      {
        ref_id: 'ev-1',
        source: 'tracking_evidence_api',
        tool_name: 'get_tracking_evidence',
        target: '/api/v1/tracking/CC-EVID-001/evidence',
        status: 'unavailable',
        http_status: 503,
        observed_at: '2026-12-21T06:00:01Z',
        collected_at: '2026-12-21T06:00:01.050Z',
        error_code: 'DATABASE_UNAVAILABLE',
        error_detail: 'Temporary outage.',
        data: null,
      },
      {
        ...reportWithAttempts.evidence[0]!,
        ref_id: 'ev-2',
        status: 'available',
        data: ev2Data,
      },
    ];
    reportWithAttempts.findings = [
      {
        id: 'f-1',
        statement: 'Initial read was unavailable; second read observed lag with null Redis counts.',
        certainty: 'observed',
        evidence_refs: ['ev-1', 'ev-2'],
        field_paths: [
          'ev-1:status',
          'ev-2:status',
          'ev-2:data.accepted.outbox.status',
          'ev-2:data.comparison.projection_caught_up',
          'ev-2:data.accepted.outbox.attempt_count',
          'ev-2:data.redis_consumer_group.pending_entries',
        ],
      },
    ];
    reportWithAttempts.alternative_explanations[0]!.evidence_refs = ['ev-2'];
    reportWithAttempts.next_check.evidence_refs = ['ev-2'];

    const parsed = parseInvestigationReport(reportWithAttempts);
    expect(parsed?.schema_version).toBe('1');
    if (parsed?.schema_version !== '1') return;
    expect(parsed.model.attempts).toHaveLength(2);
    expect(parsed.model.attempts?.[0]?.error_code).toBe('http_429');
    expect(parsed.model.total_deadline_seconds).toBe(60);

    const recs = parsed.evidence;
    expect(resolveFieldCitation('ev-1:status', ['ev-1', 'ev-2'], recs)).toMatchObject({
      found: true,
      refId: 'ev-1',
      path: 'status',
      value: 'unavailable',
    });
    expect(resolveFieldCitation('ev-2:status', ['ev-1', 'ev-2'], recs)).toMatchObject({
      found: true,
      refId: 'ev-2',
      path: 'status',
      value: 'available',
    });
    expect(
      resolveFieldCitation('ev-2:data.comparison.projection_caught_up', ['ev-1', 'ev-2'], recs),
    ).toMatchObject({ found: true, value: false });
    expect(formatCitationValue(false)).toBe('false');
    expect(
      resolveFieldCitation('ev-2:data.accepted.outbox.attempt_count', ['ev-1', 'ev-2'], recs),
    ).toMatchObject({ found: true, value: 0 });
    expect(formatCitationValue(0)).toBe('0');
    expect(
      resolveFieldCitation(
        'ev-2:data.redis_consumer_group.pending_entries',
        ['ev-1', 'ev-2'],
        recs,
      ),
    ).toMatchObject({ found: true, value: null });
    expect(formatCitationValue(null)).toBe('null');
    expect(
      resolveFieldCitation('ev-2:data.accepted.outbox.status', ['ev-1', 'ev-2'], recs),
    ).toMatchObject({ found: true, value: 'PUBLISHED' });
    expect(formatCitationValue('PUBLISHED')).toBe('"PUBLISHED"');

    // Validation failure paths
    expect(resolveFieldCitation('status', ['ev-1'], recs).error).toBe('invalid_citation');
    expect(resolveFieldCitation('ev-1:data:status', ['ev-1'], recs).error).toBe(
      'invalid_citation',
    );
    expect(resolveFieldCitation('ev-9:status', ['ev-1', 'ev-9'], recs).error).toBe(
      'unknown_record',
    );
    expect(resolveFieldCitation('ev-2:status', ['ev-1'], recs).error).toBe('uncited_record');
    expect(resolveFieldCitation('ev-2:data.missing.field', ['ev-2'], recs).error).toBe(
      'not_found',
    );
    expect(resolveFieldCitation('ev-2:__proto__.polluted', ['ev-2'], recs).error).toBe(
      'invalid_citation',
    );
    expect(resolveFieldCitation('ev-2:constructor.name', ['ev-2'], recs).error).toBe(
      'invalid_citation',
    );

    const unqualified = structuredClone(reportWithAttempts);
    unqualified.findings[0]!.field_paths = ['data.accepted.outbox.status'];
    expect(parseInvestigationReport(unqualified)).toBeNull();

    const uncited = structuredClone(reportWithAttempts);
    uncited.findings[0]!.evidence_refs = ['ev-1'];
    uncited.findings[0]!.field_paths = ['ev-2:status'];
    expect(parseInvestigationReport(uncited)).toBeNull();

    const wrongTrackingEvidence = structuredClone(reportWithAttempts);
    wrongTrackingEvidence.evidence[1]!.data!.tracking_id = 'CC-OTHER-999';
    expect(parseInvestigationReport(wrongTrackingEvidence)).toBeNull();
  });

  it('parses all four published Level 2 fixtures and enforces v2 safety, approval, and citation invariants', async () => {
    for (const fixture of [
      workerUnreachableFixture,
      publicationBacklogFixture,
      falseAlarmFixture,
      notFoundFixture,
    ]) {
      const parsed = parseInvestigationReport(fixture);
      expect(parsed?.schema_version).toBe('2');
      if (parsed?.schema_version === '2') {
        expect(parsed.safety.untrusted_evidence_isolated).toBe(true);
        expect(parsed.approval_package.human_approval_required).toBe(true);
        expect(parsed.approval_package.execution_allowed).toBe(false);
      }
    }

    // Verify array-index citation resolution and diagnosis_basis validation
    const workerParsed = parseInvestigationReport(workerUnreachableFixture);
    expect(workerParsed?.schema_version).toBe('2');
    if (workerParsed?.schema_version === '2') {
      expect(workerParsed.diagnosis.diagnosis_basis).toBe('observed_probe_failure');
      expect(workerParsed.usage.tokens_reported).toBe(true);
      expect(workerParsed.usage.prompt_tokens).toBe(1620);
      expect(
        resolveFieldCitation(
          'ev-2:data.redis_consumer_group.consumer_details.0.idle_ms',
          ['ev-2'],
          workerParsed.evidence,
        ),
      ).toMatchObject({ found: true, value: 299000 });
    }
    const legacyV2NoBasis = structuredClone(workerUnreachableFixture) as Record<string, unknown>;
    delete (legacyV2NoBasis.diagnosis as Record<string, unknown>).diagnosis_basis;
    const parsedLegacyV2 = parseInvestigationReport(legacyV2NoBasis);
    expect(parsedLegacyV2?.schema_version).toBe('2');
    if (parsedLegacyV2?.schema_version === '2') {
      expect(parsedLegacyV2.diagnosis.diagnosis_basis).toBeUndefined();
    }
    const badBasis = structuredClone(workerUnreachableFixture);
    (badBasis.diagnosis as { diagnosis_basis: string }).diagnosis_basis = 'guessed_cause';
    expect(parseInvestigationReport(badBasis)).toBeNull();

    // Verify null token counts are preserved (not coerced to 0) when tokens_reported is false
    const backlogParsed = parseInvestigationReport(publicationBacklogFixture);
    expect(backlogParsed?.schema_version).toBe('2');
    if (backlogParsed?.schema_version === '2') {
      expect(backlogParsed.usage.tokens_reported).toBe(false);
      expect(backlogParsed.usage.prompt_tokens).toBeNull();
      expect(backlogParsed.usage.completion_tokens).toBeNull();
      expect(backlogParsed.usage.total_tokens).toBeNull();
    }

    // Reject inconsistent aggregate token totals / tokens_reported flag
    const badTokenSum = structuredClone(workerUnreachableFixture);
    badTokenSum.usage.total_tokens = 99999;
    expect(parseInvestigationReport(badTokenSum)).toBeNull();

    const badTokensFlag = structuredClone(publicationBacklogFixture);
    badTokensFlag.usage.tokens_reported = true;
    expect(parseInvestigationReport(badTokensFlag)).toBeNull();

    // Accept partial aggregate when one attempt reports tokens and another omits them
    const partialTokens = structuredClone(workerUnreachableFixture);
    partialTokens.usage.attempts = [
      {
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        status: 'failed',
        error_code: 'http_429',
        duration_ms: 40,
        prompt_tokens: null,
        completion_tokens: null,
        total_tokens: null,
      },
      partialTokens.usage.attempts[0]!,
    ] as typeof partialTokens.usage.attempts;
    (partialTokens.usage as Record<string, unknown>).prompt_tokens = null;
    (partialTokens.usage as Record<string, unknown>).completion_tokens = null;
    (partialTokens.usage as Record<string, unknown>).total_tokens = null;
    partialTokens.usage.tokens_reported = false;
    const parsedPartial = parseInvestigationReport(partialTokens);
    expect(parsedPartial?.schema_version).toBe('2');
    if (parsedPartial?.schema_version === '2') {
      expect(parsedPartial.usage.tokens_reported).toBe(false);
      expect(parsedPartial.usage.total_tokens).toBeNull();
      expect(parsedPartial.usage.attempts[1]?.total_tokens).toBe(2260);
    }

    // Reject execution_allowed: true
    const badExec = structuredClone(workerUnreachableFixture);
    (badExec.approval_package as { execution_allowed: boolean }).execution_allowed = true;
    expect(parseInvestigationReport(badExec)).toBeNull();

    // Reject untrusted_evidence_isolated: false
    const badIsolation = structuredClone(workerUnreachableFixture);
    (badIsolation.safety as { untrusted_evidence_isolated: boolean }).untrusted_evidence_isolated =
      false;
    expect(parseInvestigationReport(badIsolation)).toBeNull();

    // Reject read_only: false validation check
    const badCheck = structuredClone(workerUnreachableFixture);
    (badCheck.recommendation!.validation_checks[0] as { read_only: boolean }).read_only = false;
    expect(parseInvestigationReport(badCheck)).toBeNull();

    // Reject mismatched approval_package.status vs recommendation_status
    const badApprovalStatus = structuredClone(falseAlarmFixture);
    badApprovalStatus.approval_package.status = 'pending_review';
    expect(parseInvestigationReport(badApprovalStatus)).toBeNull();

    // Verify runInvestigationV2 targets POST /api/v2/investigations
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(workerUnreachableFixture), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const v2Result = await runInvestigationV2('CC-L2-FIXTURE-01');
    expect(v2Result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v2/investigations');
    expect(init.method).toBe('POST');
  });
});
