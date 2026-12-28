import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STALE_ALERT_SUMMARY,
  formatCitationValue,
  formatOutcomeLabel,
  parseInvestigationReport,
  resolveFieldCitation,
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
    expect(parsed).not.toBeNull();
    expect(parsed?.model.attempts).toHaveLength(2);
    expect(parsed?.model.attempts?.[0]?.error_code).toBe('http_429');
    expect(parsed?.model.total_deadline_seconds).toBe(60);

    const recs = parsed!.evidence;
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

  it('parses provisional schema_version 2 reports including token usage and enforces safety invariants', () => {
    const v2Report = {
      ...makeReportFixture(),
      schema_version: '2' as const,
      model: {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tool_calls: makeReportFixture().model.tool_calls,
        usage: {
          prompt_tokens: 0,
          completion_tokens: 420,
          total_tokens: null,
        },
      },
      classification: 'incident' as const,
      severity: 'high' as const,
      failure_domain: 'tracking-projection',
      confidence: {
        level: 'medium' as const,
        score: 0.72,
        explanation: 'Outbox published and projection trailing, but worker liveness is absent.',
      },
      timeline: [
        {
          id: 't-1',
          timestamp: '2026-12-21T05:40:02Z',
          component: 'outbox-publisher',
          kind: 'observed' as const,
          summary: 'Scan 3 marked PUBLISHED.',
          evidence_refs: ['ev-1'],
        },
        {
          id: 't-2',
          timestamp: '2026-12-21T06:00:02Z',
          component: 'tracking-worker',
          kind: 'hypothesis' as const,
          summary: 'Worker may be paused or lagging.',
          evidence_refs: ['ev-1'],
        },
      ],
      primary_diagnosis: 'Published scan 3 has not yet been projected into tracking.',
      causal_chain: [
        {
          id: 'c-1',
          component: 'outbox-publisher',
          description: 'Published scan 3 to Redis stream.',
          status: 'observed' as const,
          evidence_refs: ['ev-1'],
        },
        {
          id: 'c-2',
          component: 'tracking-worker',
          description: 'Liveness unknown; projection remains at scan 2.',
          status: 'unknown' as const,
          evidence_refs: ['ev-1'],
        },
      ],
      recommendation: {
        status: 'proposed' as const,
        withheld_reason: null,
        proposed_actions: [
          {
            id: 'act-1',
            title: 'Inspect tracking-worker logs',
            description: 'Check consumer group errors before any manual restart.',
            target_component: 'tracking-worker',
            read_only_instruction: 'docker compose logs --tail=100 tracking-worker',
          },
        ],
        justification: 'Worker health is unobserved; read-only inspection precedes remediation.',
        prerequisites: ['Read-only operator access'],
        expected_impact: 'No service impact during read-only inspection.',
        affected_components: ['tracking-worker'],
        risks_and_mitigations: [
          { risk: 'Premature restart masks root cause', mitigation: 'Capture logs first' },
        ],
        validation_checklist: ['Confirm consumer group offset advances'],
        success_criteria: ['projected_sequence equals accepted_sequence'],
        rollback_conditions: ['If manual action stalls projection further'],
        rollback_procedure: ['Stop manual change and restore prior configuration'],
        evidence_refs: ['ev-1'],
        requires_human_approval: true as const,
        executed: false as const,
      },
    };

    const parsed = parseInvestigationReport(v2Report);
    expect(parsed?.schema_version).toBe('2');
    if (parsed?.schema_version === '2') {
      expect(parsed.classification).toBe('incident');
      expect(parsed.model.usage?.prompt_tokens).toBe(0);
      expect(parsed.model.usage?.total_tokens).toBeNull();
      expect(parsed.recommendation.requires_human_approval).toBe(true);
      expect(parsed.recommendation.executed).toBe(false);
    }

    const executed = structuredClone(v2Report);
    (executed.recommendation as unknown as { executed: boolean }).executed = true;
    expect(parseInvestigationReport(executed)).toBeNull();

    const noApproval = structuredClone(v2Report);
    (noApproval.recommendation as unknown as { requires_human_approval: boolean })
      .requires_human_approval = false;
    expect(parseInvestigationReport(noApproval)).toBeNull();

    const withheldNoReason = structuredClone(v2Report);
    (withheldNoReason.recommendation as { status: string; withheld_reason: string | null }).status =
      'withheld';
    (withheldNoReason.recommendation as { status: string; withheld_reason: string | null }).withheld_reason =
      null;
    expect(parseInvestigationReport(withheldNoReason)).toBeNull();

    const proposedEmpty = structuredClone(v2Report);
    proposedEmpty.recommendation.proposed_actions = [];
    expect(parseInvestigationReport(proposedEmpty)).toBeNull();
  });
});
