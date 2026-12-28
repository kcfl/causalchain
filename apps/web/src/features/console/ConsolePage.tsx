import { useEffect } from 'react';
import { Link } from 'react-router';
import { CausalMark } from '../../app/CausalMark';
import {
  useSystemStatusPolling,
  type ConsoleStatusKind,
} from '../../hooks/useSystemStatusPolling';
import { usePipelineHealthPolling } from '../../hooks/usePipelineHealthPolling';
import { formatLatencyMs, formatUptime, formatUtcTimestamp } from '../../lib/format';
import type { DependencyCheck } from '../../services/api/systemStatus';
import styles from './ConsolePage.module.css';
import { InvestigationReportSection } from './InvestigationReportSection';
import { PipelineBoard } from './PipelineBoard';
import { RecentShipmentsRail } from './RecentShipmentsRail';
import { ShipmentEvidenceSection } from './ShipmentEvidenceSection';

function StatusBadgeLabel({ kind }: { kind: ConsoleStatusKind }) {
  switch (kind) {
    case 'connecting':
      return <>Connecting…</>;
    case 'healthy':
      return <>Healthy</>;
    case 'degraded':
      return <>Degraded</>;
    case 'stale':
      return <>Stale</>;
    case 'disconnected':
      return <>Disconnected</>;
  }
}

function getBadgeClass(kind: ConsoleStatusKind): string {
  switch (kind) {
    case 'connecting':
      return styles.statusConnecting;
    case 'healthy':
      return styles.statusHealthy;
    case 'degraded':
      return styles.statusDegraded;
    case 'stale':
      return styles.statusStale;
    case 'disconnected':
      return styles.statusDisconnected;
  }
}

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
  const pipeline = usePipelineHealthPolling();

  useEffect(() => {
    document.title = 'Live Console — CausalChain';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#0C1220');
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

  return (
    <div className={styles.page}>
      <a className="skip-link" href="#console-main">
        Skip to console content
      </a>

      <header className={styles.topbar}>
        <div className={styles.brandGroup}>
          <Link to="/" className={styles.brand}>
            <CausalMark size={22} />
            <span translate="no">CausalChain</span>
          </Link>
          <span className={styles.modeTag}>Read-only</span>
        </div>

        <nav className={styles.navActions} aria-label="Console navigation">
          <Link to="/" className={styles.linkButton}>
            Overview
          </Link>
          <Link to="/track" className={styles.linkButton}>
            Track shipment
          </Link>
          <button
            type="button"
            className={styles.refreshButton}
            onClick={() => {
              refreshNow();
              pipeline.refreshNow();
            }}
            disabled={isFetching}
          >
            {isFetching ? 'Checking…' : 'Refresh status'}
          </button>
        </nav>
      </header>

      <main id="console-main" className={styles.main}>
        <section className={styles.header}>
          <div className={styles.titleGroup}>
            <h1 className={styles.title}>Live System Status</h1>
            <p className={styles.subtitle}>
              Operational readiness across the investigation API, PostgreSQL, and Redis.
            </p>
          </div>
          <div className={styles.statusCluster}>
            <span className={styles.pollNote}>
              {isPaused
                ? 'Polling paused while tab is hidden'
                : nextRetryDelayMs
                  ? `Auto-check every ${formatRetryInterval(nextRetryDelayMs)}`
                  : 'Checking…'}
            </span>
            <div
              className={`${styles.statusBadge} ${getBadgeClass(kind)}`}
              data-status={kind}
              role="status"
              aria-live="polite"
            >
              <StatusBadgeLabel kind={kind} />
            </div>
          </div>
        </section>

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

        <PipelineBoard
          systemKind={kind}
          redisHealthy={redisHealthy}
          pipelineKind={pipeline.kind}
          health={pipeline.data}
          pipelineError={pipeline.lastError?.message ?? null}
          lastSuccessAt={pipeline.lastSuccessAt}
          isFetching={pipeline.isFetching}
          onRefresh={pipeline.refreshNow}
        />

        <div className={styles.consoleWorkspace}>
          <RecentShipmentsRail />
          <div className={styles.consoleWorkspaceMain}>
            <ShipmentEvidenceSection />
            <InvestigationReportSection />
          </div>
        </div>

        <p className={styles.scopeNote}>
          Read-only operator console. System dependency status and per-shipment pipeline evidence
          reflect live backend observations; no values or diagnoses are fabricated.
        </p>
      </main>

      <footer className={styles.footer}>
        <span>CausalChain · Live Console</span>
        <span>
          {lastCheckedAt ? `Last check: ${formatUtcTimestamp(lastCheckedAt)}` : 'Waiting for check'}
        </span>
      </footer>
    </div>
  );
}
