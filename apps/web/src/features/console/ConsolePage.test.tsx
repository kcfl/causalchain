import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STALE_ALERT_SUMMARY } from '../../services/api/investigationReport';
import { ConsolePage } from './ConsolePage';
import workerUnreachableFixture from '../../test-fixtures/level2/incident_worker_unreachable.json';
import falseAlarmFixture from '../../test-fixtures/level2/false_alarm_caught_up.json';
import notFoundFixture from '../../test-fixtures/level2/insufficient_evidence_not_found.json';

beforeEach(() => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderConsole(initialEntry = '/console') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ConsolePage />
    </MemoryRouter>,
  );
}

function makeSystemStatusBody() {
  return {
    application: 'causalchain-api',
    version: '0.1.0',
    timestamp: '2026-12-20T06:00:00Z',
    ready: true,
    status: 'ready',
    uptime_seconds: 125,
    dependencies: {
      postgres: { status: 'healthy', latency_ms: 2.4 },
      redis: { status: 'healthy', latency_ms: 0.9 },
    },
  };
}

function makeEvidenceFixture(overrides?: Record<string, unknown>) {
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
    ...overrides,
  };
}

describe('ConsolePage', () => {
  it('shows honest disconnected state and Unavailable fields when backend is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Disconnected')).toBeInTheDocument();
    });
    expect(screen.getByText('Backend unreachable')).toBeInTheDocument();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/');
  });

  it('renders live values when backend is healthy and refreshes manually', async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            application: 'causalchain-api',
            version: '0.1.0',
            timestamp: '2026-12-20T06:00:00Z',
            ready: true,
            status: 'ready',
            uptime_seconds: 125,
            dependencies: {
              postgres: { status: 'healthy', latency_ms: 2.4 },
              redis: { status: 'healthy', latency_ms: 0.9 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Healthy', { selector: '[data-status="healthy"]' })).toBeInTheDocument();
    });
    expect(screen.getByText('causalchain-api')).toBeInTheDocument();
    expect(screen.getByText('2m 5s')).toBeInTheDocument();
    expect(screen.getByText('2.4 ms')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => {
      const statusCalls = fetchMock.mock.calls.filter(([input]) =>
        String(input).includes('/api/v1/system/status'),
      );
      expect(statusCalls).toHaveLength(2);
    });
  });

  it('displays degraded banner and unhealthy error code when Redis fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            application: 'causalchain-api',
            version: '0.1.0',
            timestamp: '2026-12-20T06:01:00Z',
            ready: false,
            status: 'not_ready',
            uptime_seconds: 185,
            dependencies: {
              postgres: { status: 'healthy', latency_ms: 2.1 },
              redis: { status: 'unhealthy', error: 'unavailable' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    renderConsole();

    await waitFor(() => {
      expect(screen.getByText('Degraded')).toBeInTheDocument();
    });
    expect(screen.getByText(/Redis \(unavailable\)/i)).toBeInTheDocument();
  });

  it('shows accepted/published vs tracking scan without inventing a stopped worker diagnosis', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/evidence')) {
          return Promise.resolve(
            new Response(JSON.stringify(makeEvidenceFixture()), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole('/console?tracking=CC-EVID-001');

    await waitFor(() => {
      expect(
        screen.getByText('Scan 3 was accepted and published. Tracking currently shows scan 2.'),
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/No direct worker liveness observation/i)).toBeInTheDocument();
    expect(screen.getByText(/scope: consumer_group_wide/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Customer tracking view' })).toHaveAttribute(
      'href',
      '/track/CC-EVID-001',
    );
  });

  it('does not show a lag warning for an old shipment whose accepted and projected sequences match', async () => {
    const oldMatched = makeEvidenceFixture({
      tracking_id: 'CC-OLD-999',
      accepted: {
        event_id: '22222222-2222-4222-8222-222222222222',
        sequence: 3,
        event_type: 'DELIVERED',
        facility_id: 'MAA',
        correlation_id: '33333333-3333-4333-8333-333333333333',
        occurred_at: '2020-01-10T08:00:00Z',
        ingested_at: '2020-01-10T08:00:01Z',
        outbox: {
          outbox_id: '44444444-4444-4444-8444-444444444444',
          status: 'PUBLISHED',
          created_at: '2020-01-10T08:00:01Z',
          published_at: '2020-01-10T08:00:02Z',
          attempt_count: 1,
          stream_message_id: '1578643202000-0',
          last_error: null,
        },
      },
      projection: {
        event_id: '22222222-2222-4222-8222-222222222222',
        sequence: 3,
        event_type: 'DELIVERED',
        facility_id: 'MAA',
        correlation_id: '33333333-3333-4333-8333-333333333333',
        occurred_at: '2020-01-10T08:00:00Z',
        ingested_at: '2020-01-10T08:00:01Z',
        projected_at: '2020-01-10T08:00:03Z',
      },
      comparison: {
        accepted_sequence: 3,
        projected_sequence: 3,
        projection_lag_events: 0,
        projection_caught_up: true,
      },
      redis_consumer_group: {
        scope: 'consumer_group_wide',
        status: 'available',
        stream: 'causalchain:shipments:v1',
        consumer_group: 'tracking-projector-v1',
        pending_entries: 0,
        lag: 0,
        consumers: 1,
        error: null,
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/evidence')) {
          return Promise.resolve(
            new Response(JSON.stringify(oldMatched), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole('/console?tracking=CC-OLD-999');

    await waitFor(() => {
      expect(screen.getByText('Projection matches accepted scan 3.')).toBeInTheDocument();
    });
    expect(screen.getByText('Caught up')).toBeInTheDocument();
    expect(screen.queryByText(/Projection lagging/i)).not.toBeInTheDocument();
  });

  it('preserves last successful observation with timestamp and unavailable list when refresh fails', async () => {
    let evidenceCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/evidence')) {
          evidenceCalls += 1;
          if (evidenceCalls >= 2) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  detail: 'Tracking evidence is temporarily unavailable.',
                  error_code: 'DATABASE_UNAVAILABLE',
                }),
                { status: 503, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify(makeEvidenceFixture()), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole('/console?tracking=CC-EVID-001');

    await waitFor(() => {
      expect(
        screen.getByText('Scan 3 was accepted and published. Tracking currently shows scan 2.'),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh evidence' }));

    await waitFor(() => {
      expect(
        screen.getByText('Evidence refresh failed — showing last successful observation'),
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/Last successful observation:/i)).toBeInTheDocument();
    expect(screen.getByText(/Unavailable on refresh:/i)).toBeInTheDocument();
    expect(
      screen.getByText('Scan 3 was accepted and published. Tracking currently shows scan 2.'),
    ).toBeInTheDocument();
  });

  it('flags partial Redis unavailability without coercing null values to zero', async () => {
    const partial = makeEvidenceFixture({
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
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/evidence')) {
          return Promise.resolve(
            new Response(JSON.stringify(partial), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole('/console?tracking=CC-EVID-001');

    await waitFor(() => {
      expect(screen.getByText('Partial evidence unavailable')).toBeInTheDocument();
    });
    expect(screen.getByText(/Redis consumer-group metrics \(timeout\)/i)).toBeInTheDocument();
  });

  it('renders investigation report, jumps to cited evidence, and preserves previous report on 503', async () => {
    const reportFixture = {
      schema_version: '1',
      investigation_id: 'inv-console-001',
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
            duration_ms: 12.5,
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
          data: makeEvidenceFixture({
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
          }),
        },
      ],
      findings: [
        {
          id: 'f-1',
          statement: 'Scan 3 was accepted and published; tracking remains at scan 2.',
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
          explanation: 'Worker processing may be delayed behind earlier stream entries.',
          why_not_proven: 'Redis metrics were unavailable and no worker liveness record exists.',
          evidence_refs: ['ev-1'],
          required_evidence: 'Read-only tracking-worker status and logs.',
        },
      ],
      uncertainty_notes: [
        'Redis consumer-group metrics were unavailable (timeout); missing counts were preserved as null.',
      ],
      next_check: {
        action: 'Inspect tracking-worker container status and recent logs.',
        rationale: 'Confirm whether the worker is running and draining stream entries.',
        evidence_refs: ['ev-1'],
        read_only: true,
      },
      safety: {
        read_only_tools_only: true,
        database_credentials_exposed_to_model: false,
        automatic_remediation_performed: false,
        allowed_tools: ['get_tracking_evidence'],
      },
    };

    let investigationCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/investigations')) {
          investigationCalls += 1;
          if (investigationCalls === 2) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  detail: 'Investigation model is not configured.',
                  error_code: 'MODEL_UNAVAILABLE',
                }),
                { status: 503, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify(reportFixture), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole();

    expect(screen.getByLabelText('Alert wording')).toHaveValue(DEFAULT_STALE_ALERT_SUMMARY);
    fireEvent.change(screen.getByLabelText('Investigation contract version'), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-EVID-001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(screen.getByText('Published — projection trailing')).toBeInTheDocument();
    });
    expect(
      screen.getByText('Scan 3 was accepted and published; tracking remains at scan 2.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Worker processing may be delayed behind earlier stream entries.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Inspect tracking-worker container status and recent logs.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Read-only tools only')).toBeInTheDocument();
    expect(screen.getByText(/No DB credentials exposed to model/i)).toBeInTheDocument();
    expect(screen.getByText(/pending=null · lag=null · consumers=null/i)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Jump to evidence ev-1' })[0]!);
    const evRecord = document.getElementById('evidence-record-ev-1');
    expect(evRecord).toHaveAttribute('data-highlighted', 'true');
    expect(evRecord).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));
    await waitFor(() => {
      expect(
        screen.getByText('Investigation re-run failed — showing previous report'),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('MODEL_UNAVAILABLE')).toBeInTheDocument();
    expect(
      screen.getByText('Scan 3 was accepted and published; tracking remains at scan 2.'),
    ).toBeInTheDocument();
  });

  it('shows MODEL_UNAVAILABLE clearly when no previous report exists', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/investigations')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                detail: 'LLM endpoint is not configured.',
                error_code: 'MODEL_UNAVAILABLE',
              }),
              { status: 503, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation contract version'), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-NOLLM-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(screen.getByText('Investigation could not complete')).toBeInTheDocument();
    });
    expect(screen.getByText('LLM endpoint is not configured.')).toBeInTheDocument();
    expect(screen.getByText('MODEL_UNAVAILABLE')).toBeInTheDocument();
  });

  it('renders one row per qualified citation across two distinct records including false, 0, and null', async () => {
    const evidenceData = makeEvidenceFixture({
      tracking_id: 'CC-CITE-001',
      accepted: {
        ...makeEvidenceFixture().accepted!,
        outbox: {
          ...(makeEvidenceFixture().accepted as { outbox: Record<string, unknown> }).outbox,
          attempt_count: 0,
        },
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
    });
    const reportFixture = {
      schema_version: '1',
      investigation_id: 'inv-cite-001',
      generated_at: '2026-12-22T18:00:05Z',
      mode: 'model_backed',
      model: {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tool_calls: [
          {
            tool_name: 'get_tracking_evidence',
            arguments: { tracking_id: 'CC-CITE-001' },
            evidence_ref: 'ev-1',
            status: 'unavailable',
            duration_ms: 11,
          },
          {
            tool_name: 'get_tracking_evidence',
            arguments: { tracking_id: 'CC-CITE-001' },
            evidence_ref: 'ev-2',
            status: 'available',
            duration_ms: 15,
          },
        ],
        attempts: [
          {
            provider: 'gemini',
            model: 'gemini-3.8-flash',
            status: 'failed',
            error_code: 'http_429',
            duration_ms: 35,
          },
          {
            provider: 'nvidia_nemotron',
            model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
            status: 'accepted',
            error_code: null,
            duration_ms: 1210,
          },
        ],
        total_deadline_seconds: 60,
        elapsed_ms: 1245,
      },
      tracking_id: 'CC-CITE-001',
      alert: {
        alert_id: 'alert-cite-001',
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
          target: '/api/v1/tracking/CC-CITE-001/evidence',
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
          target: '/api/v1/tracking/CC-CITE-001/evidence',
          status: 'available',
          http_status: 200,
          observed_at: '2026-12-22T18:00:02Z',
          collected_at: '2026-12-22T18:00:02.100Z',
          error_code: null,
          error_detail: null,
          data: evidenceData,
        },
      ],
      findings: [
        {
          id: 'f-1',
          statement: 'First read failed; second read showed published scan lagging with null Redis counts.',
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
      ],
      alternative_explanations: [
        {
          id: 'alt-1',
          explanation: 'Consumer processing may be delayed.',
          why_not_proven: 'Redis metrics are unavailable.',
          evidence_refs: ['ev-2'],
          required_evidence: 'Direct worker health check.',
        },
      ],
      uncertainty_notes: ['Redis consumer-group metrics unavailable.'],
      next_check: {
        action: 'Check worker health.',
        rationale: 'Verify worker liveness.',
        evidence_refs: ['ev-2'],
        read_only: true,
      },
      safety: {
        read_only_tools_only: true,
        database_credentials_exposed_to_model: false,
        automatic_remediation_performed: false,
        allowed_tools: ['get_tracking_evidence'],
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/investigations')) {
          return Promise.resolve(
            new Response(JSON.stringify(reportFixture), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation contract version'), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-CITE-001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(screen.getByText('Published — projection trailing')).toBeInTheDocument();
    });
    expect(screen.getByText(/gemini\/gemini-3\.8-flash: failed \(http_429\)/i)).toBeInTheDocument();
    expect(
      screen.getByText(/nvidia_nemotron\/nvidia\/nemotron-3\.5-lightning-30b-a3b: accepted/i),
    ).toBeInTheDocument();

    const citationList = screen.getByRole('list', { name: 'Cited field values' });
    const rows = citationList.querySelectorAll('[data-citation-item="true"]');
    expect(rows).toHaveLength(6);
    expect(rows[0]).toHaveTextContent('ev-1:status = "unavailable"');
    expect(rows[1]).toHaveTextContent('ev-2:status = "available"');
    expect(rows[2]).toHaveTextContent('ev-2:data.accepted.outbox.status = "PUBLISHED"');
    expect(rows[3]).toHaveTextContent('ev-2:data.comparison.projection_caught_up = false');
    expect(rows[4]).toHaveTextContent('ev-2:data.accepted.outbox.attempt_count = 0');
    expect(rows[5]).toHaveTextContent('ev-2:data.redis_consumer_group.pending_entries = null');
  });

  it('shows deadline message for 504 INVESTIGATION_TIMEOUT and proxy message for gateway 504', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/investigations')) {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  detail: 'Investigation exceeded the 60s total deadline before returning a validated report.',
                  error_code: 'INVESTIGATION_TIMEOUT',
                }),
                { status: 504, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          return Promise.resolve(
            new Response('Gateway Timeout', {
              status: 504,
              headers: { 'Content-Type': 'text/plain' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation contract version'), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-TIME-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(screen.getByText('Investigation reached its deadline')).toBeInTheDocument();
    });
    expect(screen.getByText('INVESTIGATION_TIMEOUT')).toBeInTheDocument();
    expect(screen.queryByText(/Local API proxy timed out/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));
    await waitFor(() => {
      expect(
        screen.getByText('Local API proxy timed out reaching the investigator service.'),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Investigation could not complete')).toBeInTheDocument();
  });

  it('opens Review package, exports Markdown with zero extra model calls, and never exports A under B after B fails', async () => {
    const reportA = {
      schema_version: '1',
      investigation_id: 'inv-ship-a-0001',
      generated_at: '2026-12-22T18:05:05Z',
      mode: 'model_backed',
      model: {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tool_calls: [
          {
            tool_name: 'get_tracking_evidence',
            arguments: { tracking_id: 'CC-SHIP-A' },
            evidence_ref: 'ev-1',
            status: 'available',
            duration_ms: 14,
          },
        ],
      },
      tracking_id: 'CC-SHIP-A',
      alert: {
        alert_id: 'alert-a-1',
        alert_type: 'STALE_TRACKING',
        summary: DEFAULT_STALE_ALERT_SUMMARY,
        source: 'operator-console',
        triggered_at: '2026-12-22T18:05:00Z',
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
          status: 'available',
          http_status: 200,
          observed_at: '2026-12-22T18:05:02Z',
          collected_at: '2026-12-22T18:05:02.100Z',
          error_code: null,
          error_detail: null,
          data: makeEvidenceFixture({
            tracking_id: 'CC-SHIP-A',
            shipment_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          }),
        },
      ],
      findings: [
        {
          id: 'f-1',
          statement: 'Shipment A accepted scan 3 ahead of projected scan 2.',
          certainty: 'observed',
          evidence_refs: ['ev-1'],
          field_paths: ['ev-1:data.comparison.accepted_sequence'],
        },
      ],
      alternative_explanations: [
        {
          id: 'alt-1',
          explanation: 'Worker may be delayed.',
          why_not_proven: 'No direct worker liveness record.',
          evidence_refs: ['ev-1'],
          required_evidence: 'Read-only worker logs.',
        },
      ],
      uncertainty_notes: ['Direct worker liveness is absent.'],
      next_check: {
        action: 'Inspect tracking-worker status in read-only mode.',
        rationale: 'Verify whether stream processing is advancing.',
        evidence_refs: ['ev-1'],
        read_only: true,
      },
      safety: {
        read_only_tools_only: true,
        database_credentials_exposed_to_model: false,
        automatic_remediation_performed: false,
        allowed_tools: ['get_tracking_evidence'],
      },
    };

    const investigationCalls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/investigations')) {
          const body = JSON.parse(String(init?.body)) as { tracking_id: string };
          investigationCalls.push(body.tracking_id);
          if (body.tracking_id === 'CC-SHIP-B') {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  detail: 'Investigation model temporarily unavailable.',
                  error_code: 'MODEL_UNAVAILABLE',
                }),
                { status: 503, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify(reportA), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    const exportedParts: string[] = [];
    const downloadedFiles: string[] = [];
    const OriginalBlob = globalThis.Blob;
    vi.stubGlobal(
      'Blob',
      class CapturingBlob extends OriginalBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          if (parts && options?.type?.includes('text/markdown')) {
            exportedParts.push(parts.map(String).join(''));
          }
        }
      },
    );
    const createObjectUrl = vi.fn().mockReturnValue('blob:mock-review-package');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadedFiles.push(this.download);
    });

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation contract version'), {
      target: { value: '1' },
    });
    const idInput = screen.getByLabelText('Investigation Tracking ID');
    fireEvent.change(idInput, { target: { value: 'CC-SHIP-A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(screen.getByText('Published — projection trailing')).toBeInTheDocument();
    });

    // Open review package and export Markdown for A -> zero extra model calls.
    fireEvent.click(screen.getByRole('button', { name: 'Review package' }));
    const pkgPanel = document.getElementById('review-package-panel');
    expect(pkgPanel).toHaveAttribute('data-review-package', 'CC-SHIP-A');
    expect(pkgPanel).toHaveTextContent('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(pkgPanel).toHaveTextContent('Not a remediation proposal');
    expect(pkgPanel).toHaveTextContent('Remediation proposal:');
    const detailsEl = pkgPanel?.querySelector('details');
    expect(detailsEl).not.toBeNull();
    expect(detailsEl).not.toHaveAttribute('open');
    expect(detailsEl).toHaveTextContent('alert-a-1');
    expect(detailsEl).toHaveTextContent('operator-console');
    expect(detailsEl).not.toHaveTextContent('Total deadline');
    expect(detailsEl).not.toHaveTextContent('Provider attempts');

    fireEvent.click(screen.getByRole('button', { name: 'Export Markdown' }));
    expect(investigationCalls).toEqual(['CC-SHIP-A']);
    expect(downloadedFiles[0]).toBe('causalchain-review-CC-SHIP-A-inv-ship-a-0.md');
    expect(exportedParts[0]).toContain('CC-SHIP-A');
    expect(exportedParts[0]).toContain('not a remediation proposal');
    expect(exportedParts[0]).toContain('## Alert & Model Provenance');
    expect(exportedParts[0]).toContain('`alert-a-1`');
    expect(exportedParts[0]).not.toContain('**Provider attempts:**');

    // Now start an investigation for B and make B fail.
    fireEvent.change(idInput, { target: { value: 'CC-SHIP-B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(
        screen.getByText('Investigation for CC-SHIP-B failed — no report generated'),
      ).toBeInTheDocument();
    });
    expect(investigationCalls).toEqual(['CC-SHIP-A', 'CC-SHIP-B']);
    expect(document.getElementById('review-package-panel')).toBeNull();
    expect(screen.getByText('Previous report (CC-SHIP-A)')).toBeInTheDocument();

    // Reopening and exporting stays strictly bound to CC-SHIP-A, never CC-SHIP-B.
    fireEvent.click(screen.getByRole('button', { name: 'Review package (CC-SHIP-A)' }));
    const reboundPanel = document.getElementById('review-package-panel');
    expect(reboundPanel).toHaveAttribute('data-review-package', 'CC-SHIP-A');
    expect(reboundPanel).toHaveTextContent(
      'Bound to CC-SHIP-A. The separate request for CC-SHIP-B failed and produced no report or review package.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Export Markdown (CC-SHIP-A)' }));
    expect(investigationCalls).toEqual(['CC-SHIP-A', 'CC-SHIP-B']);
    expect(downloadedFiles[1]).toBe('causalchain-review-CC-SHIP-A-inv-ship-a-0.md');
    expect(exportedParts[1]).toContain('CC-SHIP-A');
    expect(exportedParts[1]).not.toContain('CC-SHIP-B');
  });

  it('shows full alert, fallback attempts, deadline, and recorded zero elapsed time in review package details and export', async () => {
    const fallbackReport = {
      schema_version: '1',
      investigation_id: 'inv-fallback-01',
      generated_at: '2026-12-22T18:10:05Z',
      mode: 'model_backed',
      model: {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tool_calls: [
          {
            tool_name: 'get_tracking_evidence',
            arguments: { tracking_id: 'CC-FB-001' },
            evidence_ref: 'ev-1',
            status: 'available',
            duration_ms: 0,
          },
        ],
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
            duration_ms: 1420.5,
          },
        ],
        total_deadline_seconds: 60,
        elapsed_ms: 0,
      },
      tracking_id: 'CC-FB-001',
      alert: {
        alert_id: 'alert-fb-001',
        alert_type: 'STALE_TRACKING',
        summary: 'Tracking stalled after pickup.',
        source: 'tracking-monitor',
        triggered_at: '2026-12-22T18:10:00Z',
        last_seen_sequence: 2,
        expected_max_age_seconds: 900,
      },
      outcome: 'published_projection_trailing',
      last_observed_stage: 'outbox_published',
      evidence: [
        {
          ref_id: 'ev-1',
          source: 'tracking_evidence_api',
          tool_name: 'get_tracking_evidence',
          target: '/api/v1/tracking/CC-FB-001/evidence',
          status: 'available',
          http_status: 200,
          observed_at: '2026-12-22T18:10:02Z',
          collected_at: '2026-12-22T18:10:02.050Z',
          error_code: null,
          error_detail: null,
          data: makeEvidenceFixture({ tracking_id: 'CC-FB-001' }),
        },
      ],
      findings: [
        {
          id: 'f-1',
          statement: 'Accepted scan 3 ahead of projected scan 2.',
          certainty: 'observed',
          evidence_refs: ['ev-1'],
          field_paths: ['ev-1:data.comparison.accepted_sequence'],
        },
      ],
      alternative_explanations: [
        {
          id: 'alt-1',
          explanation: 'Worker may be delayed.',
          why_not_proven: 'Worker liveness absent.',
          evidence_refs: ['ev-1'],
          required_evidence: 'Read-only worker logs.',
        },
      ],
      uncertainty_notes: [],
      next_check: {
        action: 'Check worker status in read-only mode.',
        rationale: 'Verify stream consumption.',
        evidence_refs: ['ev-1'],
        read_only: true,
      },
      safety: {
        read_only_tools_only: true,
        database_credentials_exposed_to_model: false,
        automatic_remediation_performed: false,
        allowed_tools: ['get_tracking_evidence'],
      },
    };

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/investigations')) {
        return Promise.resolve(
          new Response(JSON.stringify(fallbackReport), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(makeSystemStatusBody()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const exportedParts: string[] = [];
    const OriginalBlob = globalThis.Blob;
    vi.stubGlobal(
      'Blob',
      class CapturingBlob extends OriginalBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          if (parts && options?.type?.includes('text/markdown')) {
            exportedParts.push(parts.map(String).join(''));
          }
        }
      },
    );
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn().mockReturnValue('blob:mock-fallback'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation contract version'), {
      target: { value: '1' },
    });
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-FB-001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(screen.getByText('Published — projection trailing')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review package' }));
    const details = document.querySelector('#review-package-panel details')!;
    expect(details).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText('Alert & Model Provenance'));
    expect(details).toHaveTextContent('alert-fb-001');
    expect(details).toHaveTextContent('tracking-monitor');
    expect(details).toHaveTextContent('60s');
    expect(details).toHaveTextContent('0 ms');
    expect(details).toHaveTextContent(
      'gemini/gemini-3.8-flash: failed (error_code=http_429) · 0 ms',
    );
    expect(details).toHaveTextContent(
      'nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b: accepted (error_code=null) · 1,420.5 ms',
    );
    const toolCallItems = details.querySelectorAll('[data-tool-call-item="true"]');
    expect(toolCallItems).toHaveLength(fallbackReport.model.tool_calls.length);
    for (const [idx, call] of fallbackReport.model.tool_calls.entries()) {
      expect(toolCallItems[idx]).toHaveTextContent(
        `${call.tool_name} args=${JSON.stringify(call.arguments)} → ${call.evidence_ref} (${call.status}) · ${call.duration_ms} ms`,
      );
    }

    const callsBeforeExport = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/api/v1/investigations'),
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'Export Markdown' }));
    const callsAfterExport = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/api/v1/investigations'),
    ).length;
    expect(callsAfterExport).toBe(callsBeforeExport);
    expect(exportedParts[0]).toContain('- **Alert ID:** `alert-fb-001`');
    expect(exportedParts[0]).toContain('- **Alert last seen sequence:** `2`');
    expect(exportedParts[0]).toContain('- **Alert expected max age (s):** `900`');
    expect(exportedParts[0]).toContain('- **Total deadline:** `60s`');
    expect(exportedParts[0]).toContain('- **Elapsed time:** `0 ms`');
    expect(exportedParts[0]).toContain(
      '`gemini/gemini-3.8-flash`: `failed` (error_code=`http_429`) — `0 ms`',
    );
    expect(exportedParts[0]).toContain(
      '`nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`) — `1,420.5 ms`',
    );
    for (const call of fallbackReport.model.tool_calls) {
      expect(exportedParts[0]).toContain(
        `\`${call.tool_name}\` args=\`${JSON.stringify(call.arguments)}\` → \`${call.evidence_ref}\` (\`${call.status}\`) — \`${call.duration_ms} ms\``,
      );
    }
  });

  it('renders Level 2 diagnosis, proposed recommendation, local-only approval gate with comment validation, and JSON export without mutating controls', async () => {
    window.localStorage.clear();
    const v2Report = workerUnreachableFixture;

    const fetchMock = vi.fn().mockImplementation((input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/investigations')) {
        return Promise.resolve(
          new Response(JSON.stringify(v2Report), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(makeSystemStatusBody()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const exportedJson: string[] = [];
    const OriginalBlob = globalThis.Blob;
    vi.stubGlobal(
      'Blob',
      class CapturingBlob extends OriginalBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          if (parts && options?.type?.includes('application/json')) {
            exportedJson.push(parts.map(String).join(''));
          }
        }
      },
    );
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn().mockReturnValue('blob:mock-l2'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-L2-FIXTURE-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(
        screen.getByText(workerUnreachableFixture.diagnosis.root_cause),
      ).toBeInTheDocument();
    });
    expect(document.querySelector('[data-diagnosis-basis="observed_probe_failure"]')).toBeInTheDocument();
    expect(
      document.querySelector('[data-causal-citation-raw="ev-2:data.worker_probe.status"]'),
    ).toHaveTextContent('ev-2:data.worker_probe.status = "unavailable"');

    // No mutating remediation controls exist anywhere
    expect(screen.queryByRole('button', { name: /execute fix|apply changes|restart worker/i })).toBeNull();
    expect(screen.getByText('Local-only · Not persisted to server')).toBeInTheDocument();
    expect(document.querySelector('[data-token-prompt="true"]')).toHaveTextContent('1620');
    expect(document.querySelector('[data-token-total="true"]')).toHaveTextContent('2260');
    expect(document.querySelector('[data-evidence-record="ev-2"]')).toBeInTheDocument();

    // Reject requires a comment before confirming
    fireEvent.click(screen.getByRole('radio', { name: /Reject recommendation/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Record review decision…' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Add a reviewer comment/i);

    fireEvent.change(screen.getByLabelText(/Reviewer comments/i), {
      target: { value: 'Wait for worker liveness logs.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record review decision…' }));
    expect(document.querySelector('[data-review-confirm="true"]')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm decision' }));

    expect(document.querySelector('[data-review-status="rejected"]')).toHaveTextContent(
      'Rejected recommendation',
    );

    const callsBeforeExport = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/api/v2/investigations'),
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    const callsAfterExport = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/api/v2/investigations'),
    ).length;
    expect(callsAfterExport).toBe(callsBeforeExport);

    const parsedExport = JSON.parse(exportedJson[0]!) as {
      diagnosis_basis: string | null;
      review_decision: { decision: string; comment: string; persistence: string };
      usage: {
        prompt_tokens: number | null;
        completion_tokens: number | null;
        total_tokens: number | null;
        tokens_reported: boolean;
      };
      approval_package: { status: string; execution_allowed: boolean };
      safety: { approval_records_human_decision_only: boolean };
    };
    expect(parsedExport.diagnosis_basis).toBe('observed_probe_failure');
    expect(parsedExport.review_decision).toMatchObject({
      decision: 'rejected',
      comment: 'Wait for worker liveness logs.',
      persistence: 'local_only',
    });
    expect(parsedExport.usage).toEqual({
      prompt_tokens: 1620,
      completion_tokens: 640,
      total_tokens: 2260,
      tokens_reported: true,
    });
    expect(parsedExport.approval_package).toMatchObject({
      status: 'pending_review',
      execution_allowed: false,
    });
    expect(parsedExport.safety.approval_records_human_decision_only).toBe(true);
  });

  it('displays withheld recommendation on false_alarm and inconclusive not_found v2 reports', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes('/api/v2/investigations')) {
          calls += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify(calls === 1 ? falseAlarmFixture : notFoundFixture),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeSystemStatusBody()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    renderConsole();
    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-L2-FIXTURE-03' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(document.querySelector('[data-recommendation-state="withheld"]')).toBeInTheDocument();
    });
    expect(document.querySelector('[data-classification-badge="false_alarm"]')).toHaveTextContent(
      'False alarm',
    );
    expect(
      screen.getByText('No remediation proposed: tracking projection is caught up (false alarm).'),
    ).toBeInTheDocument();
    expect(screen.getByText('None confirmed from the collected evidence.')).toBeInTheDocument();
    expect(document.querySelector('[data-withheld-approval-lock="true"]')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Approve recommendation/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Investigation Tracking ID'), {
      target: { value: 'CC-L2-UNKNOWN-04' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Investigate shipment' }));

    await waitFor(() => {
      expect(document.querySelector('[data-classification-badge="inconclusive"]')).toHaveTextContent(
        'Inconclusive',
      );
    });
    expect(document.querySelector('[data-token-total="true"]')).toHaveTextContent('Unavailable');
    expect(
      screen.getByText('Remediation withheld because the shipment was not found.'),
    ).toBeInTheDocument();
  });
});
