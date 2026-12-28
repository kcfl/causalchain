import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STALE_ALERT_SUMMARY,
  parseInvestigationReport,
  type InvestigationReport,
} from '../../services/api/investigationReport';
import {
  NO_REMEDIATION_PROPOSAL_NOTE,
  buildApprovalPackageJson,
  buildReviewPackage,
  formatReviewPackageMarkdown,
} from './reviewPackage';
import workerUnreachableFixture from '../../test-fixtures/level2/incident_worker_unreachable.json';
import publicationBacklogFixture from '../../test-fixtures/level2/incident_publication_backlog.json';
import falseAlarmFixture from '../../test-fixtures/level2/false_alarm_caught_up.json';

function makeReport(overrides?: Partial<InvestigationReport>): InvestigationReport {
  return {
    schema_version: '1',
    investigation_id: 'inv-abcd1234-9999',
    generated_at: '2026-12-22T18:00:05Z',
    mode: 'model_backed',
    model: {
      provider: 'nvidia_nemotron',
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      tool_calls: [
        {
          tool_name: 'get_tracking_evidence',
          arguments: { tracking_id: 'CC-SHIP-A' },
          evidence_ref: 'ev-1',
          status: 'unavailable',
          duration_ms: 9,
        },
        {
          tool_name: 'get_tracking_evidence',
          arguments: { tracking_id: 'CC-SHIP-A' },
          evidence_ref: 'ev-2',
          status: 'available',
          duration_ms: 14,
        },
      ],
    },
    tracking_id: 'CC-SHIP-A',
    alert: {
      alert_id: 'alert-a-001',
      alert_type: 'STALE_TRACKING',
      summary: DEFAULT_STALE_ALERT_SUMMARY,
      source: 'operator-console',
      triggered_at: '2026-12-22T18:00:00Z',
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
        target: '/api/v1/tracking/CC-SHIP-A/evidence',
        status: 'unavailable',
        http_status: 503,
        observed_at: '2026-12-22T18:00:01Z',
        collected_at: '2026-12-22T18:00:01.050Z',
        error_code: 'DATABASE_UNAVAILABLE',
        error_detail: 'Temporary read failure.',
        data: null,
      },
      {
        ref_id: 'ev-2',
        source: 'tracking_evidence_api',
        tool_name: 'get_tracking_evidence',
        target: '/api/v1/tracking/CC-SHIP-A/evidence',
        status: 'available',
        http_status: 200,
        observed_at: '2026-12-22T18:00:02Z',
        collected_at: '2026-12-22T18:00:02.100Z',
        error_code: null,
        error_detail: null,
        data: {
          tracking_id: 'CC-SHIP-A',
          shipment_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          observed_at: '2026-12-22T18:00:02Z',
          accepted: {
            event_id: '22222222-2222-4222-8222-222222222222',
            sequence: 3,
            event_type: 'IN_TRANSIT',
            facility_id: 'BLR',
            correlation_id: '33333333-3333-4333-8333-333333333333',
            occurred_at: '2026-12-22T17:40:00Z',
            ingested_at: '2026-12-22T17:40:01Z',
            outbox: {
              outbox_id: '44444444-4444-4444-8444-444444444444',
              status: 'PUBLISHED',
              created_at: '2026-12-22T17:40:01Z',
              published_at: '2026-12-22T17:40:02Z',
              attempt_count: 0,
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
            occurred_at: '2026-12-22T17:35:00Z',
            ingested_at: '2026-12-22T17:35:01Z',
            projected_at: '2026-12-22T17:35:02Z',
          },
          comparison: {
            accepted_sequence: 3,
            projected_sequence: 2,
            projection_lag_events: 1,
            projection_caught_up: false,
          },
          redis_consumer_group: {
            scope: 'consumer_group_wide',
            status: 'unavailable',
            stream: 'causalchain:shipments:v1',
            consumer_group: 'tracking-projector-v1',
            pending_entries: null,
            lag: null,
            consumers: null,
            error: 'timeout',
          },
        },
      },
    ],
    findings: [
      {
        id: 'f-1',
        statement: 'Accepted sequence 3 is ahead of projected sequence 2.\n# not-a-heading `tick`',
        certainty: 'observed',
        evidence_refs: ['ev-2'],
        field_paths: [
          'ev-2:data.comparison.projection_caught_up',
          'ev-2:data.accepted.outbox.attempt_count',
          'ev-2:data.redis_consumer_group.pending_entries',
        ],
      },
    ],
    alternative_explanations: [
      {
        id: 'alt-1',
        explanation: 'Consumer processing may be delayed.',
        why_not_proven: 'Redis metrics were unavailable and worker liveness is absent.',
        evidence_refs: ['ev-2'],
        required_evidence: 'Read-only worker status and logs.',
      },
    ],
    uncertainty_notes: ['Redis consumer-group metrics unavailable (timeout).'],
    next_check: {
      action: 'Inspect tracking-worker status and recent logs (read-only).',
      rationale: 'Confirm whether the worker is running and draining stream entries.',
      evidence_refs: ['ev-2'],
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

describe('reviewPackage', () => {
  it('builds a Markdown review package with shipment ID, timestamps, cited evidence, and verification-vs-remediation distinction', () => {
    const pkg = buildReviewPackage(makeReport());
    expect(pkg.filename).toBe('causalchain-review-CC-SHIP-A-inv-abcd1234.md');
    expect(pkg.shipmentId).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(pkg.citedEvidence.map((rec) => rec.ref_id)).toEqual(['ev-2']);
    expect(pkg.uncitedEvidenceCount).toBe(1);

    const md = formatReviewPackageMarkdown(pkg, { isPreviousObservation: true });
    expect(md).toContain('# CausalChain Review Package — CC-SHIP-A');
    expect(md).toContain('Previous completed observation');
    expect(md).toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(md).toContain('2026-12-22T18:00:00Z');
    expect(md).toContain('2026-12-22T18:00:02Z');
    expect(md).toContain('2026-12-22T18:00:02.100Z');
    expect(md).toContain('`ev-2:data.comparison.projection_caught_up` = `false`');
    expect(md).toContain('`ev-2:data.accepted.outbox.attempt_count` = `0`');
    expect(md).toContain('`ev-2:data.redis_consumer_group.pending_entries` = `null`');
    expect(md).toContain('1 additional collected evidence record is not cited above.');
    expect(md).toContain('## Unresolved Explanations & Uncertainty');
    expect(md).toContain('## Next Read-Only Check (Verification Step)');
    expect(md).toContain('not a remediation proposal');
    expect(md).toContain('## Remediation Proposal');
    expect(md).toContain(NO_REMEDIATION_PROPOSAL_NOTE);
    // Newline inside statement cannot inject a top-level Markdown heading.
    expect(md).not.toMatch(/^# not-a-heading/m);
  });

  it('refuses to build a review package from mismatched tracking IDs or conflicting shipment UUIDs', () => {
    const wrongTracking = makeReport();
    wrongTracking.evidence[1]!.data!.tracking_id = 'CC-SHIP-B';
    expect(() => buildReviewPackage(wrongTracking)).toThrow(/CC-SHIP-B/);

    const conflictingShipment = makeReport();
    const copy = structuredClone(conflictingShipment.evidence[1]!);
    copy.ref_id = 'ev-3';
    copy.data!.shipment_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    conflictingShipment.evidence.push(copy);
    expect(() => buildReviewPackage(conflictingShipment)).toThrow(/conflicting shipment ID/i);
  });

  it('includes full alert, fallback attempts, deadline budget, and preserves recorded zero values', () => {
    const toolCalls = [
      {
        tool_name: 'get_tracking_evidence' as const,
        arguments: { tracking_id: 'CC-SHIP-A' },
        evidence_ref: 'ev-1',
        status: 'unavailable' as const,
        duration_ms: 0,
      },
      {
        tool_name: 'get_tracking_evidence' as const,
        arguments: { tracking_id: 'CC-SHIP-A' },
        evidence_ref: 'ev-2',
        status: 'available' as const,
        duration_ms: 14.5,
      },
    ];
    const fallbackReport = makeReport({
      alert: {
        alert_id: 'alert-fallback-001',
        alert_type: 'STALE_TRACKING',
        summary: 'Tracking stalled after pickup.',
        source: 'tracking-monitor',
        triggered_at: '2026-12-22T18:00:00Z',
        last_seen_sequence: 2,
        expected_max_age_seconds: 900,
      },
      model: {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tool_calls: toolCalls,
        attempts: [
          {
            provider: 'gemini',
            model: 'gemini-3.8-flash',
            status: 'failed',
            error_code: 'http_429',
            duration_ms: 0,
          },
          {
            provider: 'nvidia_nemotron',
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
            status: 'accepted',
            error_code: null,
            duration_ms: 19504.39,
          },
        ],
        total_deadline_seconds: 60,
        elapsed_ms: 0,
      },
    });

    const pkg = buildReviewPackage(fallbackReport);
    expect(pkg.alert).toEqual(fallbackReport.alert);
    expect(pkg.provenance.toolCalls).toEqual(toolCalls);
    expect(pkg.provenance.attempts).toHaveLength(2);
    expect(pkg.provenance.totalDeadlineSeconds).toBe(60);
    expect(pkg.provenance.elapsedMs).toBe(0);

    const md = formatReviewPackageMarkdown(pkg);
    expect(md).toContain('## Alert & Model Provenance');
    expect(md).toContain('- **Alert ID:** `alert-fallback-001`');
    expect(md).toContain('- **Alert type:** `STALE_TRACKING`');
    expect(md).toContain('- **Alert source:** `tracking-monitor`');
    expect(md).toContain('- **Alert summary:** Tracking stalled after pickup.');
    expect(md).toContain('- **Alert last seen sequence:** `2`');
    expect(md).toContain('- **Alert expected max age (s):** `900`');
    expect(md).toContain(
      '- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`',
    );
    expect(md).toContain('- **Total deadline:** `60s`');
    expect(md).toContain('- **Elapsed time:** `0 ms`');
    expect(md).toContain(
      '`gemini/gemini-3.8-flash`: `failed` (error_code=`http_429`) — `0 ms`',
    );
    expect(md).toContain(
      '`nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`) — `19,504.39 ms`',
    );
    expect(md).toContain('- **Tool calls:**');
    expect(md).toContain(
      '`get_tracking_evidence` args=`{"tracking_id":"CC-SHIP-A"}` → `ev-1` (`unavailable`) — `0 ms`',
    );
    expect(md).toContain(
      '`get_tracking_evidence` args=`{"tracking_id":"CC-SHIP-A"}` → `ev-2` (`available`) — `14.5 ms`',
    );
  });

  it('exports older reports without optional model provenance fields cleanly', () => {
    const legacyReport = makeReport();
    delete legacyReport.model.attempts;
    delete legacyReport.model.total_deadline_seconds;
    delete legacyReport.model.elapsed_ms;

    const pkg = buildReviewPackage(legacyReport);
    expect(pkg.provenance.attempts).toBeUndefined();
    expect(pkg.provenance.totalDeadlineSeconds).toBeUndefined();
    expect(pkg.provenance.elapsedMs).toBeUndefined();

    const md = formatReviewPackageMarkdown(pkg);
    expect(md).toContain('- **Alert ID:** `alert-a-001`');
    expect(md).toContain('- **Alert last seen sequence:** `null`');
    expect(md).toContain('- **Alert expected max age (s):** `null`');
    expect(md).toContain(
      '- **Accepted provider/model:** `nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`',
    );
    expect(md).not.toContain('**Total deadline:**');
    expect(md).not.toContain('**Elapsed time:**');
    expect(md).not.toContain('**Provider attempts:**');
    expect(md).toContain('- **Token usage:** Unavailable');
  });

  it('builds Level 2 JSON and Markdown exports with local_only review decision and honest token usage', () => {
    const v2Report = parseInvestigationReport(workerUnreachableFixture);
    expect(v2Report?.schema_version).toBe('2');
    if (!v2Report || v2Report.schema_version !== '2') return;

    const decision = {
      decision: 'revision_requested' as const,
      comment: 'Need worker logs first.',
      decidedAt: '2026-12-28T10:15:00Z',
      persistence: 'local_only' as const,
      trackingId: v2Report.tracking_id,
      investigationId: v2Report.investigation_id,
    };

    const pkg = buildReviewPackage(v2Report, decision);
    const md = formatReviewPackageMarkdown(pkg);
    expect(md).toContain('## Human Review Decision (Local-Only)');
    expect(md).toContain('Revision requested (`revision_requested`)');
    expect(md).toContain('Need worker logs first.');
    expect(md).toContain('prompt=`1620`, completion=`640`, total=`2260`');
    expect(md).toContain('- **Diagnosis basis:** `observed_probe_failure`');
    expect(md).toContain('execution_allowed=`false`');
    expect(md).toContain('GET /api/v1/pipeline/health');
    expect(md).toContain('Untrusted evidence isolated: `true`');

    const json = buildApprovalPackageJson(pkg, v2Report, {
      exportedAt: '2026-12-28T10:16:00Z',
    });
    expect(json.export_format).toBe('causalchain.approval_package.v1');
    expect(json.diagnosis_basis).toBe('observed_probe_failure');
    expect(json.review_decision).toEqual(decision);
    expect(json.usage).toEqual({
      prompt_tokens: 1620,
      completion_tokens: 640,
      total_tokens: 2260,
      tokens_reported: true,
    });
    expect(json.approval_package?.status).toBe('pending_review');
    expect(json.safety.approval_records_human_decision_only).toBe(true);
    expect(json.safety.automatic_remediation_performed).toBe(false);

    // Reject attaching another shipment's decision
    expect(() =>
      buildReviewPackage(v2Report, { ...decision, trackingId: 'CC-SHIP-B' }),
    ).toThrow(/Refusing to attach review decision/);

    // Refuse approving a withheld recommendation in reviewPackage builder and JSON export
    const withheldReport = parseInvestigationReport(falseAlarmFixture);
    expect(withheldReport?.schema_version).toBe('2');
    if (!withheldReport || withheldReport.schema_version !== '2') return;
    expect(() =>
      buildReviewPackage(withheldReport, {
        ...decision,
        decision: 'approved',
        trackingId: withheldReport.tracking_id,
        investigationId: withheldReport.investigation_id,
      }),
    ).toThrow(/withheld or missing recommendations cannot be approved/i);

    const withheldPkg = buildReviewPackage(withheldReport);
    expect(() =>
      buildApprovalPackageJson(
        { ...withheldPkg, reviewDecision: { ...withheldPkg.reviewDecision, decision: 'approved' } },
        withheldReport,
      ),
    ).toThrow(/withheld or missing recommendation/i);

    // Verify tokens_reported: false exports Unavailable and preserves nulls + per-attempt counts
    const backlogReport = parseInvestigationReport(publicationBacklogFixture);
    expect(backlogReport?.schema_version).toBe('2');
    if (!backlogReport || backlogReport.schema_version !== '2') return;
    const backlogPkg = buildReviewPackage(backlogReport);
    const backlogMd = formatReviewPackageMarkdown(backlogPkg);
    expect(backlogMd).toContain('- **Token usage:** Unavailable');
    const backlogJson = buildApprovalPackageJson(backlogPkg, backlogReport);
    expect(backlogJson.usage).toEqual({
      prompt_tokens: null,
      completion_tokens: null,
      total_tokens: null,
      tokens_reported: false,
    });
  });
});
