import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CausalMark } from '../../app/CausalMark';
import { formatLatencyMs, formatUptime, formatUtcTimestamp } from '../../lib/format';
import {
  SYSTEM_STATUS_ENDPOINT,
  fetchSystemStatus,
  type DependencyCheck,
  type StatusFetchResult,
} from '../../services/api/systemStatus';
import styles from './ConsolePage.module.css';

type ConnectionState =
  | { phase: 'checking'; lastResult: StatusFetchResult | null }
  | { phase: 'ready'; result: Extract<StatusFetchResult, { ok: true }> }
  | { phase: 'disconnected'; result: Extract<StatusFetchResult, { ok: false }> };

function renderDependencyState(dep: DependencyCheck | null, checking: boolean) {
  if (checking) {
    return <span className={styles.skeletonRow} aria-label="Loading…" />;
  }
  if (!dep) {
    return <span className={styles.depUnknown}>Unavailable</span>;
  }
  return dep.status === 'healthy' ? (
    <span className={styles.depHealthy}>Healthy</span>
  ) : (
    <span className={styles.depUnhealthy}>Unhealthy</span>
  );
}

export function ConsolePage() {
  const [state, setState] = useState<ConnectionState>({
    phase: 'checking',
    lastResult: null,
  });

  const applyResult = useCallback((result: StatusFetchResult) => {
    if (result.ok) {
      setState({ phase: 'ready', result });
    } else {
      setState({ phase: 'disconnected', result });
    }
  }, []);

  const handleRefresh = useCallback(async () => {
    setState((prev) => ({
      phase: 'checking',
      lastResult: prev.phase === 'checking' ? prev.lastResult : prev.result,
    }));
    const result = await fetchSystemStatus();
    applyResult(result);
  }, [applyResult]);

  useEffect(() => {
    document.title = 'Console — CausalChain';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#0C1220');

    const controller = new AbortController();
    void fetchSystemStatus({ signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) {
        applyResult(result);
      }
    });
    return () => controller.abort();
  }, [applyResult]);

  const isChecking = state.phase === 'checking';
  const liveData = state.phase === 'ready' ? state.result.data : null;
  const errorResult = state.phase === 'disconnected' ? state.result : null;
  const lastCheckedAt =
    state.phase === 'ready'
      ? state.result.checkedAt
      : state.phase === 'disconnected'
        ? state.result.checkedAt
        : state.lastResult?.checkedAt ?? null;

  let badgeText = 'Checking backend…';
  let badgeClass = styles.statusChecking;
  if (liveData) {
    if (liveData.ready) {
      badgeText = 'Backend connected · Ready';
      badgeClass = styles.statusConnected;
    } else {
      badgeText = 'Backend connected · Not ready';
      badgeClass = styles.statusDegraded;
    }
  } else if (errorResult) {
    badgeText = 'Disconnected';
    badgeClass = styles.statusDisconnected;
  }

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
          <span className={styles.modeTag}>Read-only foundation</span>
        </div>

        <nav className={styles.navActions} aria-label="Console navigation">
          <Link to="/" className={styles.linkButton}>
            Back to overview
          </Link>
          <button
            type="button"
            className={styles.refreshButton}
            onClick={() => void handleRefresh()}
            disabled={isChecking}
          >
            {isChecking ? 'Checking…' : 'Refresh status'}
          </button>
        </nav>
      </header>

      <main id="console-main" className={styles.main}>
        <section className={styles.header}>
          <div className={styles.titleGroup}>
            <h1 className={styles.title}>Investigation Console</h1>
            <p className={styles.subtitle}>
              Operational status surface backed exclusively by{' '}
              <code className={styles.mono} translate="no">
                {SYSTEM_STATUS_ENDPOINT}
              </code>
              . No simulated metrics or fallback incidents are displayed when the backend is offline.
            </p>
          </div>
          <div
            className={`${styles.statusBadge} ${badgeClass}`}
            role="status"
            aria-live="polite"
          >
            {badgeText}
          </div>
        </section>

        {errorResult && (
          <section
            className={`${styles.noticePanel} ${styles.noticeDisconnected}`}
            aria-labelledby="connection-notice-title"
          >
            <h2 id="connection-notice-title" className={styles.noticeTitle}>
              Awaiting backend connection
            </h2>
            <p className={styles.noticeText}>
              {errorResult.message} Start the API service on the configured local target (default{' '}
              <code className={styles.mono} translate="no">
                http://127.0.0.1:8000
              </code>
              ) and select Refresh status.
            </p>
            <p className={styles.noticeMeta}>
              <span>
                Error class: <code className={styles.mono}>{errorResult.kind}</code>
              </span>
              {errorResult.statusCode !== undefined && (
                <span>
                  HTTP status: <code className={styles.mono}>{errorResult.statusCode}</code>
                </span>
              )}
              {lastCheckedAt && <span>Last checked: {formatUtcTimestamp(lastCheckedAt)}</span>}
            </p>
          </section>
        )}

        {isChecking && !liveData && (
          <section className={styles.noticePanel} aria-live="polite">
            <h2 className={styles.noticeTitle}>Contacting backend…</h2>
            <p className={styles.noticeText}>
              Requesting live readiness data from{' '}
              <code className={styles.mono} translate="no">
                {SYSTEM_STATUS_ENDPOINT}
              </code>
              .
            </p>
          </section>
        )}

        <section className={styles.section} aria-labelledby="runtime-status-heading">
          <h2 id="runtime-status-heading" className={styles.sectionTitle}>
            Runtime Status
          </h2>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Observed Value</th>
                  <th scope="col">Source</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Application</td>
                  <td className={styles.mono} translate="no">
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : (
                      liveData?.application ?? 'Unavailable'
                    )}
                  </td>
                  <td>API contract</td>
                </tr>
                <tr>
                  <td>Version</td>
                  <td className={styles.mono} translate="no">
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : (
                      liveData?.version ?? 'Unavailable'
                    )}
                  </td>
                  <td>API contract</td>
                </tr>
                <tr>
                  <td>Readiness</td>
                  <td>
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : liveData ? (
                      liveData.ready ? (
                        <span className={styles.depHealthy}>Ready</span>
                      ) : (
                        <span className={styles.depUnhealthy}>Not ready</span>
                      )
                    ) : (
                      <span className={styles.depUnknown}>Unavailable</span>
                    )}
                  </td>
                  <td>API contract</td>
                </tr>
                <tr>
                  <td>Uptime</td>
                  <td className={styles.mono}>
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : liveData ? (
                      formatUptime(liveData.uptime_seconds)
                    ) : (
                      'Unavailable'
                    )}
                  </td>
                  <td>API contract</td>
                </tr>
                <tr>
                  <td>Server timestamp</td>
                  <td className={styles.mono}>
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : liveData ? (
                      formatUtcTimestamp(liveData.timestamp)
                    ) : (
                      'Unavailable'
                    )}
                  </td>
                  <td>UTC ISO-8601</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.section} aria-labelledby="dependency-status-heading">
          <h2 id="dependency-status-heading" className={styles.sectionTitle}>
            Backend Dependencies
          </h2>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Dependency</th>
                  <th scope="col">Status</th>
                  <th scope="col">Latency</th>
                  <th scope="col">Error Code</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td translate="no">PostgreSQL</td>
                  <td>{renderDependencyState(liveData?.dependencies.postgres ?? null, isChecking)}</td>
                  <td className={styles.mono}>
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : liveData ? (
                      formatLatencyMs(liveData.dependencies.postgres.latency_ms)
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className={styles.mono} translate="no">
                    {liveData?.dependencies.postgres.error ?? '—'}
                  </td>
                </tr>
                <tr>
                  <td translate="no">Redis</td>
                  <td>{renderDependencyState(liveData?.dependencies.redis ?? null, isChecking)}</td>
                  <td className={styles.mono}>
                    {isChecking ? (
                      <span className={styles.skeletonRow} aria-label="Loading…" />
                    ) : liveData ? (
                      formatLatencyMs(liveData.dependencies.redis.latency_ms)
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className={styles.mono} translate="no">
                    {liveData?.dependencies.redis.error ?? '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.section} aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className={styles.sectionTitle}>
            Pending Backend Integrations
          </h2>
          <ul className={styles.scopeList}>
            <li className={styles.scopeItem}>
              <h3 className={styles.scopeName}>Live Service Topology</h3>
              <p className={styles.scopeDetail}>
                Awaiting topology and SSE telemetry endpoints from the backend service.
              </p>
            </li>
            <li className={styles.scopeItem}>
              <h3 className={styles.scopeName}>Evidence &amp; Hypotheses</h3>
              <p className={styles.scopeDetail}>
                Redacted evidence explorer and ranked causal findings require backend investigation APIs.
              </p>
            </li>
            <li className={styles.scopeItem}>
              <h3 className={styles.scopeName}>Human Approval</h3>
              <p className={styles.scopeDetail}>
                Remediation remains disabled and out-of-band until authorization contracts are finalized.
              </p>
            </li>
          </ul>
        </section>
      </main>

      <footer className={styles.footer}>
        <span>CausalChain Console Foundation · Phase 3A.1</span>
        <span>
          {lastCheckedAt ? `Last probe: ${formatUtcTimestamp(lastCheckedAt)}` : 'No probe completed yet'}
        </span>
      </footer>
    </div>
  );
}
