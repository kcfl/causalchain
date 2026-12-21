import '@fontsource/bricolage-grotesque/latin-700.css';
import '@fontsource/bricolage-grotesque/latin-800.css';

import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CausalMark } from '../../app/CausalMark';
import { useTrackingPolling } from '../../hooks/useTrackingPolling';
import { formatUtcTimestamp } from '../../lib/format';
import {
  formatEventLabel,
  validateTrackingId,
  type ShipmentEventType,
} from '../../services/api/tracking';
import { PaxFallbackSvg } from '../landing/pax/PaxFallbackSvg';
import styles from './TrackingPage.module.css';

function getStatusBadgeClass(status: ShipmentEventType): string {
  switch (status) {
    case 'DELIVERED':
      return styles.statusDelivered;
    case 'DELIVERY_EXCEPTION':
      return styles.statusException;
    case 'OUT_FOR_DELIVERY':
      return styles.statusOutForDelivery;
    default:
      return styles.statusTransit;
  }
}

function formatRetryInterval(ms: number | null): string {
  if (ms === null) return '—';
  return `${Math.round(ms / 1000)}\u00a0s`;
}

export function TrackingPage() {
  const { trackingId: paramTrackingId } = useParams<{ trackingId?: string }>();
  const navigate = useNavigate();

  const decodedParam = paramTrackingId ? paramTrackingId.trim() : '';
  const [prevParam, setPrevParam] = useState(decodedParam);
  const [inputValue, setInputValue] = useState(decodedParam);
  const [formError, setFormError] = useState<string | null>(null);

  // Sync the input when route param changes (e.g. Back/Forward navigation) without an effect.
  if (decodedParam !== prevParam) {
    setPrevParam(decodedParam);
    setInputValue(decodedParam);
    setFormError(null);
  }

  const {
    trackingId,
    kind,
    isFetching,
    isPaused,
    data,
    processing,
    lastError,
    lastSuccessAt,
    lastCheckedAt,
    nextRetryDelayMs,
    connectionLost,
    refreshNow,
  } = useTrackingPolling(decodedParam || null);

  useEffect(() => {
    document.title = trackingId
      ? `Track ${trackingId} — CausalChain`
      : 'Track Shipment — CausalChain';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    metaTheme?.setAttribute('content', '#B8F2D6');
  }, [trackingId]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = validateTrackingId(inputValue);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setFormError(null);
    if (result.value === decodedParam) {
      refreshNow();
      return;
    }
    void navigate(`/track/${encodeURIComponent(result.value)}`);
  };

  const pollStatusLabel =
    kind === 'idle' || kind === 'invalid_input' || kind === 'not_found'
      ? null
      : isPaused
        ? 'Polling paused while tab is hidden'
        : isFetching
          ? 'Checking…'
          : nextRetryDelayMs
            ? `Auto-check every ${formatRetryInterval(nextRetryDelayMs)}`
            : 'Ready';

  const latestSequence = data?.events[data.events.length - 1]?.sequence ?? data?.last_sequence ?? 0;

  return (
    <div className={styles.page}>
      <a className="skip-link" href="#tracking-main">
        Skip to tracking content
      </a>

      <header className={styles.topbar}>
        <Link to="/" className={styles.brand}>
          <CausalMark size={24} />
          <span translate="no">CAUSALCHAIN</span>
        </Link>

        <nav className={styles.nav} aria-label="Primary navigation">
          <Link to="/" className={styles.navLink}>
            Overview
          </Link>
          <Link to="/track" className={styles.navLink} aria-current="page">
            Track shipment
          </Link>
          <Link to="/console" className={styles.navCta}>
            Live Console
          </Link>
        </nav>
      </header>

      <main id="tracking-main">
        <section className={styles.searchBand} aria-labelledby="tracking-title">
          <div className={styles.searchInner}>
            <div className={styles.searchCopy}>
              <p className={styles.kicker}>Read-only tracking projection</p>
              <h1 id="tracking-title" className={styles.title}>
                Track a shipment.
              </h1>
              <p className={styles.subtitle}>
                Inspect projected shipment status and event history served by the investigation API.
              </p>

              <form
                role="search"
                className={styles.searchForm}
                onSubmit={handleSubmit}
                noValidate
              >
                <div className={styles.inputGroup}>
                  <label htmlFor="tracking-id-input" className={styles.inputLabel}>
                    Tracking ID
                  </label>
                  <div className={styles.inputRow}>
                    <input
                      id="tracking-id-input"
                      name="tracking_id"
                      type="text"
                      className={styles.searchInput}
                      value={inputValue}
                      onChange={(e) => {
                        setInputValue(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      placeholder="e.g. CC-DEMO-001"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={formError !== null}
                      aria-describedby={
                        formError ? 'tracking-id-hint tracking-id-error' : 'tracking-id-hint'
                      }
                    />
                    <button type="submit" className={styles.searchButton}>
                      Track
                    </button>
                  </div>
                  <p id="tracking-id-hint" className={styles.inputHint}>
                    3–64 uppercase letters, numbers, hyphens, or underscores.
                  </p>
                  {formError && (
                    <p id="tracking-id-error" className={styles.inputError} role="alert">
                      {formError}
                    </p>
                  )}
                </div>
              </form>
            </div>

            <div className={styles.mascotWrap} aria-hidden="true">
              <PaxFallbackSvg
                emotion={kind === 'processing' ? 'curious' : kind === 'unavailable' ? 'surprised' : 'idle'}
                interactive={false}
              />
            </div>
          </div>
        </section>

        <section className={styles.contentBand} aria-label="Tracking results">
          <div className={styles.contentInner}>
            {kind === 'idle' && (
              <div className={styles.statePanel} data-tracking-state="idle">
                <h2 className={styles.stateTitle}>Enter a tracking ID to begin</h2>
                <p className={styles.stateText}>
                  CausalChain displays projected events recorded by the tracking worker. No sample
                  shipments are fabricated here. For live API, PostgreSQL, and Redis readiness, visit
                  the{' '}
                  <Link to="/console" className={styles.inlineLink}>
                    Live Console
                  </Link>
                  .
                </p>
              </div>
            )}

            {kind === 'invalid_input' && lastError && (
              <div
                className={`${styles.statePanel} ${styles.stateCritical}`}
                role="alert"
                data-tracking-state="invalid_input"
              >
                <div className={styles.stateHeader}>
                  <span className={`${styles.statusPill} ${styles.pillCritical}`}>
                    Invalid ID
                  </span>
                  {lastError.statusCode !== undefined && (
                    <span className={styles.monoMeta}>HTTP {lastError.statusCode}</span>
                  )}
                </div>
                <h2 className={styles.stateTitle}>Invalid tracking ID</h2>
                <p className={styles.stateText}>{lastError.message}</p>
                <p className={styles.stateMeta}>
                  {decodedParam && (
                    <span>
                      Submitted: <code className={styles.mono}>{decodedParam}</code>
                    </span>
                  )}
                  {lastError.errorCode && (
                    <span>
                      Code: <code className={styles.mono}>{lastError.errorCode}</code>
                    </span>
                  )}
                </p>
              </div>
            )}

            {kind === 'loading' && (
              <div
                className={styles.statePanel}
                role="status"
                aria-live="polite"
                data-tracking-state="loading"
              >
                <p className={styles.loadingTitle}>
                  Looking up <code className={styles.mono}>{trackingId}</code>…
                </p>
                <div className={styles.skeletonBar} />
                <div className={styles.skeletonBarShort} />
              </div>
            )}

            {kind === 'not_found' && lastError && (
              <div
                className={`${styles.statePanel} ${styles.stateNeutral}`}
                role="alert"
                data-tracking-state="not_found"
              >
                <div className={styles.stateHeader}>
                  <span className={`${styles.statusPill} ${styles.pillNeutral}`}>Not found</span>
                  <button
                    type="button"
                    className={styles.refreshButton}
                    onClick={refreshNow}
                    disabled={isFetching}
                  >
                    {isFetching ? 'Checking…' : 'Check again'}
                  </button>
                </div>
                <h2 className={styles.stateTitle}>
                  Shipment <code className={styles.mono}>{decodedParam}</code> not found
                </h2>
                <p className={styles.stateText}>
                  {lastError.message} Verify the tracking ID and try again.
                </p>
                <p className={styles.stateMeta}>
                  {lastError.errorCode && (
                    <span>
                      Code: <code className={styles.mono}>{lastError.errorCode}</code>
                    </span>
                  )}
                  {lastCheckedAt && <span>Checked: {formatUtcTimestamp(lastCheckedAt)}</span>}
                </p>
              </div>
            )}

            {kind === 'unavailable' && lastError && (
              <div
                className={`${styles.statePanel} ${styles.stateCritical}`}
                role="alert"
                data-tracking-state="unavailable"
              >
                <div className={styles.stateHeader}>
                  <span className={`${styles.statusPill} ${styles.pillCritical}`}>Unavailable</span>
                  <button
                    type="button"
                    className={styles.refreshButton}
                    onClick={refreshNow}
                    disabled={isFetching}
                  >
                    {isFetching ? 'Checking…' : 'Refresh'}
                  </button>
                </div>
                <h2 className={styles.stateTitle}>Tracking data temporarily unavailable</h2>
                <p className={styles.stateText}>
                  {lastError.message} No cached tracking record is available for{' '}
                  <code className={styles.mono}>{trackingId}</code>.
                </p>
                <p className={styles.stateMeta}>
                  {lastError.statusCode !== undefined && (
                    <span>
                      HTTP <code className={styles.mono}>{lastError.statusCode}</code>
                    </span>
                  )}
                  {lastError.errorCode && (
                    <span>
                      Code: <code className={styles.mono}>{lastError.errorCode}</code>
                    </span>
                  )}
                  {pollStatusLabel && <span>{pollStatusLabel}</span>}
                  {lastCheckedAt && <span>Last attempt: {formatUtcTimestamp(lastCheckedAt)}</span>}
                </p>
              </div>
            )}

            {connectionLost && lastError && (
              <div
                className={`${styles.noticeBanner} ${styles.noticeWarning}`}
                role="status"
                aria-live="polite"
                data-connection-lost="true"
              >
                <p className={styles.noticeTitle}>
                  Connection lost — showing last successful tracking observation
                </p>
                <p className={styles.noticeText}>
                  {lastError.message} Values below reflect the previous successful response and will
                  update automatically when connectivity returns.
                </p>
                <p className={styles.stateMeta}>
                  {lastSuccessAt && (
                    <span>Last successful observation: {formatUtcTimestamp(lastSuccessAt)}</span>
                  )}
                  {lastCheckedAt && <span>Last attempt: {formatUtcTimestamp(lastCheckedAt)}</span>}
                  {lastError.statusCode !== undefined && (
                    <span>
                      HTTP <code className={styles.mono}>{lastError.statusCode}</code>
                    </span>
                  )}
                  {pollStatusLabel && <span>{pollStatusLabel}</span>}
                </p>
              </div>
            )}

            {kind === 'processing' && processing && (
              <div
                className={`${styles.statePanel} ${styles.stateProcessing} ${
                  connectionLost ? styles.staleMuted : ''
                }`}
                role="status"
                aria-live="polite"
                data-tracking-state="processing"
              >
                <div className={styles.stateHeader}>
                  <span className={`${styles.statusPill} ${styles.pillProcessing}`}>
                    Processing
                  </span>
                  <div className={styles.headerActions}>
                    {pollStatusLabel && !connectionLost && (
                      <span className={styles.pollMeta}>{pollStatusLabel}</span>
                    )}
                    <button
                      type="button"
                      className={styles.refreshButton}
                      onClick={refreshNow}
                      disabled={isFetching}
                    >
                      {isFetching ? 'Checking…' : 'Refresh'}
                    </button>
                  </div>
                </div>
                <h2 className={styles.stateTitle}>
                  Initial projection pending for{' '}
                  <code className={styles.mono}>{processing.tracking_id}</code>
                </h2>
                <p className={styles.stateText}>
                  This shipment exists, and the tracking worker has not projected its first event
                  yet. CausalChain does not substitute unprojected scanner records here.
                </p>
                <p className={styles.stateMeta}>
                  <span>
                    Status: <code className={styles.mono}>{processing.status}</code>
                  </span>
                  {lastSuccessAt && (
                    <span>Last observed: {formatUtcTimestamp(lastSuccessAt)}</span>
                  )}
                </p>
              </div>
            )}

            {kind === 'ready' && data && (
              <div
                className={connectionLost ? styles.staleMuted : undefined}
                data-tracking-state="ready"
              >
                <div className={styles.resultHeader}>
                  <div className={styles.resultTitleGroup}>
                    <div className={styles.badgeRow}>
                      <span
                        className={`${styles.statusPill} ${getStatusBadgeClass(data.current_status)}`}
                        data-shipment-status={data.current_status}
                      >
                        {formatEventLabel(data.current_status)}
                      </span>
                      <span className={styles.routeTag} translate="no">
                        {data.origin_facility} → {data.destination_facility}
                      </span>
                      {connectionLost && <span className={styles.lastObsTag}>Last observed</span>}
                    </div>
                    <h2 className={styles.trackingHeading} translate="no">
                      {data.tracking_id}
                    </h2>
                  </div>

                  <div className={styles.headerActions}>
                    {pollStatusLabel && !connectionLost && (
                      <span className={styles.pollMeta}>{pollStatusLabel}</span>
                    )}
                    <button
                      type="button"
                      className={styles.refreshButton}
                      onClick={refreshNow}
                      disabled={isFetching}
                    >
                      {isFetching ? 'Refreshing…' : 'Refresh'}
                    </button>
                  </div>
                </div>

                <dl className={styles.summaryGrid}>
                  <div className={styles.summaryCell}>
                    <dt className={styles.summaryLabel}>Origin</dt>
                    <dd className={`${styles.summaryValue} ${styles.mono}`} translate="no">
                      {data.origin_facility}
                    </dd>
                  </div>
                  <div className={styles.summaryCell}>
                    <dt className={styles.summaryLabel}>Destination</dt>
                    <dd className={`${styles.summaryValue} ${styles.mono}`} translate="no">
                      {data.destination_facility}
                    </dd>
                  </div>
                  <div className={styles.summaryCell}>
                    <dt className={styles.summaryLabel}>Latest facility</dt>
                    <dd className={`${styles.summaryValue} ${styles.mono}`} translate="no">
                      {data.current_facility}
                    </dd>
                  </div>
                  <div className={styles.summaryCell}>
                    <dt className={styles.summaryLabel}>Last event (UTC)</dt>
                    <dd className={`${styles.summaryValue} ${styles.mono}`}>
                      {formatUtcTimestamp(data.last_event_at)}
                    </dd>
                  </div>
                  {data.last_ingested_at && (
                    <div className={styles.summaryCell}>
                      <dt className={styles.summaryLabel}>Last ingested (UTC)</dt>
                      <dd className={`${styles.summaryValue} ${styles.mono}`}>
                        {formatUtcTimestamp(data.last_ingested_at)}
                      </dd>
                    </div>
                  )}
                  <div className={styles.summaryCell}>
                    <dt className={styles.summaryLabel}>Last projected (UTC)</dt>
                    <dd className={`${styles.summaryValue} ${styles.mono}`}>
                      {formatUtcTimestamp(data.last_projected_at)}
                    </dd>
                  </div>
                  <div className={styles.summaryCell}>
                    <dt className={styles.summaryLabel}>Last update check</dt>
                    <dd className={`${styles.summaryValue} ${styles.mono}`}>
                      {lastSuccessAt ? formatUtcTimestamp(lastSuccessAt) : '—'}
                    </dd>
                  </div>
                </dl>

                <div className={styles.timelineSection}>
                  <div className={styles.timelineHeader}>
                    <h3 className={styles.timelineHeading}>Projected event timeline</h3>
                    <span className={styles.timelineCount}>
                      {data.events.length} {data.events.length === 1 ? 'event' : 'events'} ·
                      Ascending sequence (last #{data.last_sequence})
                    </span>
                  </div>

                  <ol className={styles.timeline} data-testid="tracking-timeline">
                    {data.events.map((ev) => {
                      const isLatest = ev.sequence === latestSequence;
                      const dotClass =
                        ev.event_type === 'DELIVERY_EXCEPTION'
                          ? styles.dotException
                          : ev.event_type === 'DELIVERED'
                            ? styles.dotDelivered
                            : isLatest
                              ? styles.dotLatest
                              : styles.dotDefault;

                      return (
                        <li
                          key={ev.event_id}
                          className={`${styles.timelineItem} ${isLatest ? styles.timelineItemLatest : ''}`}
                          data-sequence={ev.sequence}
                          data-latest={isLatest ? 'true' : undefined}
                        >
                          <span className={`${styles.timelineDot} ${dotClass}`} aria-hidden="true" />
                          <div className={styles.eventCard}>
                            <div className={styles.eventTopRow}>
                              <div className={styles.eventTitleGroup}>
                                <span className={styles.seqTag}>#{ev.sequence}</span>
                                <span className={styles.eventLabel}>
                                  {formatEventLabel(ev.event_type)}
                                </span>
                                <code className={styles.eventCode} translate="no">
                                  {ev.event_type}
                                </code>
                              </div>
                              <span className={styles.facilityTag} translate="no">
                                {ev.facility_id}
                              </span>
                            </div>

                            <dl className={styles.timeGrid}>
                              <div>
                                <dt className={styles.timeLabel}>Occurred</dt>
                                <dd className={styles.timeValue}>
                                  {formatUtcTimestamp(ev.occurred_at)}
                                </dd>
                              </div>
                              {ev.ingested_at && (
                                <div>
                                  <dt className={styles.timeLabel}>Ingested</dt>
                                  <dd className={styles.timeValue}>
                                    {formatUtcTimestamp(ev.ingested_at)}
                                  </dd>
                                </div>
                              )}
                              <div>
                                <dt className={styles.timeLabel}>Projected</dt>
                                <dd className={styles.timeValue}>
                                  {formatUtcTimestamp(ev.projected_at)}
                                </dd>
                              </div>
                            </dl>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </div>

                <p className={styles.scopeNote}>
                  Read-only projection history. Older event timestamps reflect reported occurrence
                  time and do not indicate a processing outage.
                </p>
              </div>
            )}
          </div>
        </section>
      </main>

      <div className={styles.footerWrap}>
        <footer className={styles.footer}>
          <span>CausalChain · Shipment Tracking</span>
          <span>
            {lastCheckedAt ? `Last check: ${formatUtcTimestamp(lastCheckedAt)}` : 'Read-only view'}
          </span>
        </footer>
      </div>
    </div>
  );
}
