import { formatLatencyMs, formatUtcTimestamp } from '../../lib/format';
import type { ConsoleStatusKind } from '../../hooks/useSystemStatusPolling';
import type { PipelineHealthKind } from '../../hooks/usePipelineHealthPolling';
import type { PipelineHealthResponse } from '../../services/api/pipelineHealth';
import styles from './PipelineBoard.module.css';

interface PipelineBoardProps {
  systemKind: ConsoleStatusKind;
  redisHealthy: boolean | null;
  pipelineKind: PipelineHealthKind;
  health: PipelineHealthResponse | null;
  pipelineError: string | null;
  lastSuccessAt: Date | null;
  isFetching: boolean;
  onRefresh: () => void;
}

type Tone = 'ok' | 'wait' | 'stop' | 'unknown';

interface Station {
  name: string;
  job: string;
  value: string;
  unit: string;
  tone: Tone;
  state: string;
  meta: string | null;
}

function formatAgeSeconds(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 60) return `oldest ${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `oldest ${m}m ${s}s`;
}

function probeStateLabel(
  probe: PipelineHealthResponse['worker_probe'],
): { tone: Tone; state: string; meta: string | null } {
  const latency = probe.latency_ms !== null ? `probe ${formatLatencyMs(probe.latency_ms)}` : null;
  if (probe.status === 'healthy') {
    return {
      tone: 'ok',
      state: 'Healthy',
      meta: latency ?? (probe.failures_total !== null ? `${probe.failures_total} failures` : null),
    };
  }
  if (probe.status === 'unhealthy') {
    return {
      tone: 'stop',
      state: 'Unhealthy',
      meta: probe.error ?? probe.last_error_category ?? latency,
    };
  }
  if (probe.error === 'not_configured') {
    return { tone: 'unknown', state: 'Probe not configured', meta: null };
  }
  return {
    tone: 'stop',
    state: probe.error === 'unreachable' ? 'Unreachable' : 'Unavailable',
    meta: probe.error ?? null,
  };
}

export function PipelineBoard({
  systemKind,
  redisHealthy,
  pipelineKind,
  health,
  pipelineError,
  lastSuccessAt,
  isFetching,
  onRefresh,
}: PipelineBoardProps) {
  const hasHealth = health !== null;
  const stale = pipelineKind === 'stale';
  const outboxPending = health?.outbox.pending_count ?? null;
  const outboxFailed = health?.outbox.failed_count ?? null;
  const redisGroup = health?.redis_consumer_group ?? null;
  const workerProbe = health?.worker_probe ?? null;
  const publisherProbe = health?.publisher_probe ?? null;
  const totalShipments = health?.projections.total_shipments ?? null;
  const projectedShipments = health?.projections.projected_shipments ?? null;
  const unprojected =
    totalShipments !== null && projectedShipments !== null
      ? Math.max(0, totalShipments - projectedShipments)
      : null;

  const redisAvailable = redisGroup?.status === 'available' && redisHealthy !== false;
  const redisDown = redisHealthy === false || (hasHealth && redisGroup?.status === 'unavailable');

  const publisherInfo = publisherProbe
    ? probeStateLabel(publisherProbe)
    : { tone: 'unknown' as Tone, state: 'No probe data', meta: null };
  const workerInfo = workerProbe
    ? probeStateLabel(workerProbe)
    : { tone: 'unknown' as Tone, state: 'No probe data', meta: null };

  const outboxTone: Tone = !hasHealth
    ? 'unknown'
    : (outboxFailed ?? 0) > 0 || publisherInfo.tone === 'stop'
      ? 'stop'
      : (outboxPending ?? 0) > 0
        ? 'wait'
        : publisherInfo.tone === 'unknown'
          ? 'unknown'
          : 'ok';

  const outboxState = !hasHealth
    ? 'No data'
    : (outboxFailed ?? 0) > 0
      ? 'Sending failed'
      : publisherInfo.tone === 'stop'
        ? `Publisher ${publisherInfo.state.toLowerCase()}`
        : (outboxPending ?? 0) > 0
          ? 'Backlog waiting'
          : publisherInfo.tone === 'unknown'
            ? 'Clear · probe off'
            : 'Clear';

  const stations: Station[] = [
    {
      name: 'Scanner',
      job: 'Accepts each scan',
      value: totalShipments !== null ? String(totalShipments) : '–',
      unit: 'shipments tracked',
      tone: hasHealth ? (stale ? 'wait' : 'ok') : systemKind === 'disconnected' ? 'stop' : 'unknown',
      state: hasHealth
        ? stale
          ? 'Stale snapshot'
          : 'Observed'
        : systemKind === 'disconnected'
          ? 'API offline'
          : 'No pipeline data',
      meta: null,
    },
    {
      name: 'Outbox',
      job: 'Holds scans until sent',
      value: outboxPending !== null ? String(outboxPending) : '–',
      unit:
        outboxFailed !== null && outboxFailed > 0
          ? `waiting · ${outboxFailed} failed`
          : 'waiting to publish',
      tone: stale && hasHealth ? 'wait' : outboxTone,
      state: stale && hasHealth ? `Stale · ${outboxState}` : outboxState,
      meta: hasHealth
        ? (formatAgeSeconds(health.outbox.oldest_pending_age_seconds) ?? publisherInfo.meta)
        : null,
    },
    {
      name: 'Redis queue',
      job: 'Group-wide stream lag',
      value:
        redisAvailable && redisGroup?.lag !== null && redisGroup?.lag !== undefined
          ? String(redisGroup.lag)
          : '–',
      unit: redisAvailable
        ? `unacked: ${redisGroup?.pending_entries ?? '–'} · consumers: ${redisGroup?.consumers ?? '–'}`
        : 'group metrics unavailable',
      tone: !hasHealth
        ? redisHealthy === false
          ? 'stop'
          : 'unknown'
        : stale
          ? 'wait'
          : redisDown
            ? 'stop'
            : (redisGroup?.lag ?? 0) > 0 || (redisGroup?.pending_entries ?? 0) > 0
              ? 'wait'
              : 'ok',
      state:
        redisHealthy === false
          ? 'Not responding'
          : !hasHealth
            ? 'No data'
            : stale
              ? 'Stale snapshot'
              : redisGroup?.status === 'unavailable'
                ? (redisGroup.error ?? 'Unavailable')
                : (redisGroup?.lag ?? 0) > 0 || (redisGroup?.pending_entries ?? 0) > 0
                  ? 'Entries waiting'
                  : 'Clear',
      meta: redisGroup ? redisGroup.scope : null,
    },
    {
      name: 'Tracking worker',
      job: 'Independent health probe',
      value:
        workerProbe?.failures_total !== null && workerProbe?.failures_total !== undefined
          ? String(workerProbe.failures_total)
          : '–',
      unit: workerProbe?.failures_total !== null && workerProbe?.failures_total !== undefined
        ? 'projection failures total'
        : 'failures unavailable',
      tone: stale && hasHealth ? 'wait' : workerInfo.tone,
      state: stale && hasHealth ? `Stale · ${workerInfo.state}` : workerInfo.state,
      meta: workerInfo.meta,
    },
    {
      name: 'Tracking page',
      job: 'Projected customer view',
      value: projectedShipments !== null ? String(projectedShipments) : '–',
      unit:
        totalShipments !== null
          ? `of ${totalShipments} shipments visible`
          : 'shipments visible',
      tone: !hasHealth
        ? 'unknown'
        : stale
          ? 'wait'
          : (unprojected ?? 0) > 0
            ? 'wait'
            : 'ok',
      state: !hasHealth
        ? 'No data'
        : stale
          ? 'Stale snapshot'
          : (unprojected ?? 0) > 0
            ? `${unprojected} pending`
            : 'Projected',
      meta:
        health?.projections.latest_projected_at
          ? formatUtcTimestamp(health.projections.latest_projected_at)
          : null,
    },
  ];

  // Connectors animate strictly when fresh evidence shows the upstream handoff is healthy.
  const fresh = hasHealth && !stale;
  const flowing = [
    fresh && outboxTone !== 'stop',
    fresh && publisherInfo.tone === 'ok' && redisAvailable && !redisDown,
    fresh && redisAvailable && workerInfo.tone === 'ok',
    fresh && workerInfo.tone === 'ok' && (unprojected ?? 0) === 0,
  ];
  const pulseKeys = [
    totalShipments,
    outboxPending,
    redisGroup?.lag,
    projectedShipments,
  ];

  return (
    <section
      className={`${styles.board} ${stale ? styles.boardStale : ''}`}
      aria-labelledby="pipeline-board-title"
      data-pipeline-board={pipelineKind}
    >
      <div className={styles.header}>
        <div>
          <h2 id="pipeline-board-title" className={styles.title}>
            Live Shipment Pipeline
          </h2>
          <p className={styles.subtitle}>
            Read-only counts from{' '}
            <code className={styles.code} translate="no">
              GET /api/v1/pipeline/health
            </code>
            {health ? ` · Observed ${formatUtcTimestamp(health.observed_at)}` : ''}
            {stale && lastSuccessAt ? ` · Last good ${formatUtcTimestamp(lastSuccessAt)}` : ''}
          </p>
        </div>
        <button
          type="button"
          className={styles.refreshBtn}
          onClick={onRefresh}
          disabled={isFetching}
        >
          {isFetching ? 'Checking…' : 'Refresh pipeline'}
        </button>
      </div>

      {!hasHealth && pipelineKind === 'unavailable' && (
        <p className={styles.unavailableBanner} role="status" aria-live="polite">
          {pipelineError ?? 'Pipeline health telemetry is unavailable.'} Unavailable metrics stay
          blank (–) rather than fabricated.
        </p>
      )}

      {stale && (
        <p className={styles.staleBanner} role="status" aria-live="polite">
          {pipelineError
            ? `Pipeline refresh failed (${pipelineError}). Showing last observed snapshot.`
            : 'Pipeline snapshot is stale — current station states are unconfirmed.'}
        </p>
      )}

      <ol className={styles.line}>
        {stations.map((station, i) => (
          <li
            key={station.name}
            className={styles.station}
            data-station={station.name}
            data-tone={station.tone}
          >
            <div className={styles.stationHead}>
              <strong className={styles.name}>{station.name}</strong>
              <span className={styles.dot} aria-hidden="true" />
            </div>
            <span className={styles.job}>{station.job}</span>
            <span className={styles.value}>{station.value}</span>
            <span className={styles.unit}>{station.unit}</span>
            <span className={styles.state}>{station.state}</span>
            <span className={styles.meta} translate="no">
              {station.meta ?? '\u00a0'}
            </span>
            {i < stations.length - 1 && (
              <span className={styles.link} data-flowing={flowing[i]} aria-hidden="true">
                {flowing[i] && <i key={pulseKeys[i] ?? 'none'} />}
              </span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
