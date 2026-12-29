'use client';

import { Suspense, useEffect } from 'react';
import { SiteNav } from '../shared/SiteNav';
import { PaxFallbackSvg } from '../landing/pax/PaxFallbackSvg';
import {
  useSystemStatusPolling,
  type ConsoleStatusKind,
} from '../../hooks/useSystemStatusPolling';
import { formatLatencyMs, formatUptime, formatUtcTimestamp } from '../../lib/format';
import type { DependencyCheck } from '../../services/api/systemStatus';
import { InvestigationReportSection } from './InvestigationReportSection';
import { PipelineBoard, probeLabel } from './PipelineBoard';
import { ShipmentEvidenceSection } from './ShipmentEvidenceSection';
import { ShipmentRail } from './ShipmentRail';
import { usePipeline } from './usePipeline';
import styles from './ConsolePage.module.css';

function DependencyStatusCell({
  dep,
  kind,
}: {
  dep: DependencyCheck | null;
  kind: ConsoleStatusKind;
}) {
  if (kind === 'connecting' && !dep) {
    return <span className={styles.skeletonRow} aria-label="Loading…" />;
  }
  if (!dep) {
    return <span className={styles.depUnknown}>Unavailable</span>;
  }
  if (kind === 'stale') {
    return (
      <span className={styles.depStale}>
        {dep.status === 'healthy' ? 'Last seen healthy (stale)' : 'Last seen unhealthy (stale)'}
      </span>
    );
  }
  return dep.status === 'healthy' ? (
    <span className={styles.depHealthy}>Healthy</span>
  ) : (
    <span className={styles.depUnhealthy}>Unhealthy</span>
  );
}

function formatRetryInterval(ms: number | null): string {
  if (ms === null) return '—';
  return `${Math.round(ms / 1000)}\u00a0s`;
}

export function ConsolePage() {
  const {
    kind,
    isFetching,
    isPaused,
    data,
    lastError,
    lastSuccessAt,
    lastCheckedAt,
    nextRetryDelayMs,
    refreshNow,
  } = useSystemStatusPolling();
  const { health, stats, shipments, refresh, loading } = usePipeline();

  useEffect(() => {
    document.title = 'Live Console — CausalChain';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#B8F2D6');
  }, []);

  const unhealthyDeps = data
    ? [
        data.dependencies.postgres.status !== 'healthy'
          ? `PostgreSQL (${data.dependencies.postgres.error ?? 'unhealthy'})`
          : null,
        data.dependencies.redis.status !== 'healthy'
          ? `Redis (${data.dependencies.redis.error ?? 'unhealthy'})`
          : null,
      ].filter((item): item is string => item !== null)
    : [];

  const isStale = kind === 'stale';

  const redisHealthy = data && !isStale ? data.dependencies.redis.status === 'healthy' : null;
  const behind = stats ? stats.shipment_events - stats.tracking_events : 0;
  const waiting = `${behind} ${behind === 1 ? 'scan is' : 'scans are'} waiting`;

  const [headline, detail, trouble] = ((): [string, string, boolean] => {
    switch (kind) {
      case 'healthy': {
        if (loading) return ['Checking the pipeline', 'Reading current scan counts and service health.', false];
        if (!health) return ['Pipeline health unavailable', 'The API is responding. Probe results are unavailable.', true];
        const worker = health.worker_probe;
        const publisher = health.publisher_probe;
        if (worker.status !== 'healthy' || publisher.status !== 'healthy') {
          const status = `Publisher · ${probeLabel(publisher)}. Tracking worker · ${probeLabel(worker)}.`;
          const title = worker.status === 'healthy' ? 'Check the publisher'
            : publisher.status === 'healthy' ? 'Check the tracking worker' : 'Check the pipeline';
          return [title, behind > 0 ? `${status} ${waiting} to reach tracking.` : status, true];
        }
        if (!stats) return ['Scan counts unavailable', 'Both pipeline probes are healthy. Refresh to check scan counts.', true];
        if (stats.outbox_failed) return ['Publication failed', 'Check failed outbox entries before retrying.', true];
        if (health.redis_consumer_group.status !== 'available') {
          return ['Queue status unknown', 'The Redis consumer group could not be checked.', true];
        }
        return behind > 0 || stats.outbox_pending > 0
          ? ['Tracking is catching up', behind > 0 ? `${waiting} to reach the tracking page.` : 'The outbox has pending scans.', false]
          : ['Everything is running', 'Every accepted scan is on the tracking page.', false];
      }
      case 'degraded':
        return ['Tracking updates may be late', 'Part of the system failed its last health check.', true];
      case 'stale':
        return ['Current health is unknown', 'The values below are from the last successful check.', true];
      case 'disconnected':
        return ['The backend is not answering', 'The console checks again automatically.', true];
      default:
        return ['Checking the system', 'This takes a moment.', false];
    }
  })();

  return (
    <div className={styles.page}>
      <a className="skip-link" href="#console-main">
        Skip to console content
      </a>

      <SiteNav
        items={[
          { label: 'Overview', href: '/' },
          { label: 'Track shipment', href: '/track' },
          { label: 'Live Console', href: '/console', current: true },
        ]}
        action={
          <button
            type="button"
            className={styles.navRefresh}
            onClick={() => {
              refreshNow();
              void refresh();
            }}
            disabled={isFetching}
          >
            {isFetching ? 'Checking…' : 'Refresh'}
          </button>
        }
      />

      <header className={styles.hero} data-status={kind}>
        <div className={styles.heroInner}>
          <div>
            <div role="status" aria-live="polite">
              <h1 className={styles.title}>{headline}</h1>
              <p className={styles.subtitle}>{detail}</p>
            </div>
            <p className={styles.checked}>
              {isPaused
                ? 'Checks pause while this tab is hidden.'
                : lastCheckedAt
                  ? `Last checked ${formatUtcTimestamp(lastCheckedAt)}`
                  : 'Waiting for the first check'}
            </p>
          </div>
          <PaxFallbackSvg emotion={trouble ? 'surprised' : kind === 'healthy' ? 'happy' : 'curious'} interactive={false} />
        </div>
      </header>

      <main id="console-main" className={styles.main}>
        <PipelineBoard health={health} stats={stats} redisHealthy={redisHealthy} />

        {kind === 'disconnected' && lastError && (
          <section
            className={`${styles.noticePanel} ${styles.noticeCritical}`}
            aria-labelledby="disconnected-title"
          >
            <h2 id="disconnected-title" className={styles.noticeTitle}>
              Backend unreachable
            </h2>
            <p className={styles.noticeText}>
              {lastError.message} Verify the service is running and wait for the next check or
              select Refresh status.
            </p>
            <p className={styles.noticeMeta}>
              <span>
                Error: <code className={styles.mono}>{lastError.kind}</code>
              </span>
              {lastError.statusCode !== undefined && (
                <span>
                  HTTP <code className={styles.mono}>{lastError.statusCode}</code>
                </span>
              )}
              {nextRetryDelayMs !== null && (
                <span>Next retry: {formatRetryInterval(nextRetryDelayMs)}</span>
              )}
              {lastCheckedAt && <span>Checked: {formatUtcTimestamp(lastCheckedAt)}</span>}
            </p>
          </section>
        )}

        {kind === 'stale' && (
          <section
            className={`${styles.noticePanel} ${styles.noticeWarning}`}
            aria-labelledby="stale-title"
          >
            <h2 id="stale-title" className={styles.noticeTitle}>
              Showing stale observations — current health unconfirmed
            </h2>
            <p className={styles.noticeText}>
              {lastError
                ? `${lastError.message} Values below reflect the last successful check and must not be read as current healthy state.`
                : 'No fresh status update arrived within the freshness window. Values below are out of date.'}
            </p>
            <p className={styles.noticeMeta}>
              {lastSuccessAt && (
                <span>Last successful observation: {formatUtcTimestamp(lastSuccessAt)}</span>
              )}
              {lastCheckedAt && <span>Last attempt: {formatUtcTimestamp(lastCheckedAt)}</span>}
              {nextRetryDelayMs !== null && (
                <span>Next retry: {formatRetryInterval(nextRetryDelayMs)}</span>
              )}
            </p>
          </section>
        )}

        {kind === 'degraded' && (
          <section
            className={`${styles.noticePanel} ${styles.noticeWarning}`}
            aria-labelledby="degraded-title"
          >
            <h2 id="degraded-title" className={styles.noticeTitle}>
              Service degraded — dependency check failing
            </h2>
            <p className={styles.noticeText}>
              The API is responding, but readiness failed for:{' '}
              <strong>{unhealthyDeps.join(', ') || 'one or more dependencies'}</strong>.
            </p>
          </section>
        )}

        <div className={styles.workspace}>
          <ShipmentRail shipments={shipments} loading={loading} onChanged={refresh} />
          <div className={styles.detail}>
            <Suspense fallback={null}>
              <ShipmentEvidenceSection />
            </Suspense>
            <Suspense fallback={null}>
              <InvestigationReportSection />
            </Suspense>
          </div>
        </div>

        <details className={styles.system}>
          <summary>System details</summary>
          <div className={styles.moreBody}>
        <section
          className={`${styles.summaryGrid} ${isStale ? styles.staleDim : ''}`}
          aria-label="Service summary"
        >
          <div className={styles.summaryCell}>
            <span className={styles.summaryLabel}>Service</span>
            <span className={`${styles.summaryValue} ${styles.mono}`} translate="no">
              {kind === 'connecting' && !data ? (
                <span className={styles.skeletonRow} aria-label="Loading…" />
              ) : (
                data?.application ?? 'Unavailable'
              )}
            </span>
          </div>
          <div className={styles.summaryCell}>
            <span className={styles.summaryLabel}>Version</span>
            <span className={`${styles.summaryValue} ${styles.mono}`} translate="no">
              {kind === 'connecting' && !data ? (
                <span className={styles.skeletonRow} aria-label="Loading…" />
              ) : (
                data?.version ?? 'Unavailable'
              )}
            </span>
          </div>
          <div className={styles.summaryCell}>
            <span className={styles.summaryLabel}>Uptime</span>
            <span className={`${styles.summaryValue} ${styles.mono}`}>
              {kind === 'connecting' && !data ? (
                <span className={styles.skeletonRow} aria-label="Loading…" />
              ) : data ? (
                formatUptime(data.uptime_seconds)
              ) : (
                'Unavailable'
              )}
            </span>
          </div>
          <div className={styles.summaryCell}>
            <span className={styles.summaryLabel}>Last observed</span>
            <span className={`${styles.summaryValue} ${styles.mono}`}>
              {lastSuccessAt ? formatUtcTimestamp(lastSuccessAt) : 'None yet'}
            </span>
          </div>
        </section>

        <section className={styles.section} aria-labelledby="dependencies-heading">
          <div className={styles.sectionHeader}>
            <h2 id="dependencies-heading" className={styles.sectionTitle}>
              Dependencies
            </h2>
            <span className={styles.sectionMeta}>
              {data
                ? `${isStale ? 'Stale observation from' : 'Observed'} ${formatUtcTimestamp(data.timestamp)}`
                : 'No live observation'}
            </span>
          </div>

          <div className={`${styles.tableWrap} ${isStale ? styles.staleDim : ''}`}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Dependency</th>
                  <th scope="col">State</th>
                  <th scope="col">Latency</th>
                  <th scope="col">Error</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td translate="no">PostgreSQL</td>
                  <td>
                    <DependencyStatusCell dep={data?.dependencies.postgres ?? null} kind={kind} />
                  </td>
                  <td className={styles.mono}>
                    {kind === 'connecting' && !data ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : data ? (
                      formatLatencyMs(data.dependencies.postgres.latency_ms)
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className={styles.mono} translate="no">
                    {data?.dependencies.postgres.error ?? '—'}
                  </td>
                </tr>
                <tr>
                  <td translate="no">Redis</td>
                  <td>
                    <DependencyStatusCell dep={data?.dependencies.redis ?? null} kind={kind} />
                  </td>
                  <td className={styles.mono}>
                    {kind === 'connecting' && !data ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : data ? (
                      formatLatencyMs(data.dependencies.redis.latency_ms)
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className={styles.mono} translate="no">
                    {data?.dependencies.redis.error ?? '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
          </div>
        </details>
      </main>
    </div>
  );
}
