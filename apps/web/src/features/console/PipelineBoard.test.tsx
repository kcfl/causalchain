import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PipelineBoard } from './PipelineBoard';
import { parsePipelineHealthResponse } from '../../services/api/pipelineHealth';
import workerUnreachableFixture from '../../test-fixtures/level2/incident_worker_unreachable.json';

const WORKER_DOWN_HEALTH = parsePipelineHealthResponse(
  workerUnreachableFixture.evidence[1]!.data!,
)!;

describe('PipelineBoard', () => {
  it('renders real station counts and probe status with zero demo fault controls', () => {
    render(
      <PipelineBoard
        systemKind="healthy"
        redisHealthy={true}
        pipelineKind="live"
        health={WORKER_DOWN_HEALTH}
        pipelineError={null}
        lastSuccessAt={new Date('2026-12-28T10:20:00Z')}
        isFetching={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText('Live Shipment Pipeline')).toBeInTheDocument();
    expect(screen.getByText('Scanner')).toBeInTheDocument();
    expect(screen.getByText('Outbox')).toBeInTheDocument();
    expect(screen.getByText('Redis queue')).toBeInTheDocument();
    expect(screen.getByText('Tracking worker')).toBeInTheDocument();
    expect(screen.getByText('Tracking page')).toBeInTheDocument();
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
    expect(screen.getByText('failures unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/probe failures total/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /pause worker|stop redis|pause publisher|reset demo/i })).toBeNull();

    // Verify populated worker failures_total displays 'projection failures total'
    const withFailures = structuredClone(WORKER_DOWN_HEALTH);
    withFailures.worker_probe.failures_total = 3;
    render(
      <PipelineBoard
        systemKind="healthy"
        redisHealthy={true}
        pipelineKind="live"
        health={withFailures}
        pipelineError={null}
        lastSuccessAt={new Date('2026-12-28T10:20:00Z')}
        isFetching={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText('projection failures total')).toBeInTheDocument();
  });

  it('shows unavailable placeholders and never coerces missing Redis metrics to zero', () => {
    const missingRedis = structuredClone(WORKER_DOWN_HEALTH);
    missingRedis.redis_consumer_group = {
      scope: 'consumer_group_wide',
      status: 'unavailable',
      stream: 'causalchain:shipments:v1',
      consumer_group: 'tracking-projector-v1',
      pending_entries: null,
      lag: null,
      consumers: null,
      consumer_details: [],
      error: 'timeout',
    };

    render(
      <PipelineBoard
        systemKind="degraded"
        redisHealthy={false}
        pipelineKind="live"
        health={missingRedis}
        pipelineError={null}
        lastSuccessAt={new Date('2026-12-28T10:20:00Z')}
        isFetching={false}
        onRefresh={vi.fn()}
      />,
    );

    const redisStation = document.querySelector('[data-station="Redis queue"]')!;
    expect(redisStation).toHaveAttribute('data-tone', 'stop');
    expect(redisStation).toHaveTextContent('–');
    expect(redisStation).toHaveTextContent('Not responding');
  });

  it('shows honest unavailable state when /api/v1/pipeline/health is not exposed', () => {
    render(
      <PipelineBoard
        systemKind="healthy"
        redisHealthy={true}
        pipelineKind="unavailable"
        health={null}
        pipelineError="Pipeline health endpoint is not exposed by the connected backend."
        lastSuccessAt={null}
        isFetching={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Pipeline health endpoint is not exposed by the connected backend\./i),
    ).toBeInTheDocument();
    expect(screen.getAllByText('–').length).toBe(5);
  });
});
