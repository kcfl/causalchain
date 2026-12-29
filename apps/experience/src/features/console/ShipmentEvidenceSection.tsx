'use client';

import { useState, type FormEvent } from 'react';
import Link from '@/compat/next-link';
import { usePathname, useRouter, useSearchParams } from '@/compat/next-navigation';
import { AnimatedInput } from '../../components/AnimatedInput';
import { useTrackingEvidencePolling } from '../../hooks/useTrackingEvidencePolling';
import { formatUtcTimestamp } from '../../lib/format';
import { formatEventLabel, validateTrackingId } from '../../services/api/tracking';
import {
  describeEvidenceFinding,
  type EvidenceFindingTone,
  type TrackingEvidenceResponse,
} from '../../services/api/trackingEvidence';
import styles from './ConsolePage.module.css';

function getFindingBadgeClass(tone: EvidenceFindingTone, stale: boolean): string {
  if (stale) return styles.statusStale;
  switch (tone) {
    case 'healthy':
      return styles.statusHealthy;
    case 'lagging':
      return styles.statusDegraded;
    case 'incomplete':
      return styles.statusConnecting;
  }
}

function formatRetryInterval(ms: number | null): string {
  if (ms === null) return '—';
  return `${Math.round(ms / 1000)}\u00a0s`;
}

function formatSequence(seq: number | null): string {
  return seq === null ? 'None' : `#${seq}`;
}

function formatCount(value: number | null): string {
  return value === null ? 'Unavailable' : String(value);
}

function listUnavailableParts(evidence: TrackingEvidenceResponse): string[] {
  const missing: string[] = [];
  if (evidence.accepted === null) {
    missing.push('accepted scan');
  } else if (evidence.accepted.outbox === null) {
    missing.push('outbox publication record');
  }
  if (evidence.redis_consumer_group.status === 'unavailable') {
    const reason = evidence.redis_consumer_group.error ?? 'unavailable';
    missing.push(`Redis consumer-group metrics (${reason})`);
  }
  return missing;
}

export function ShipmentEvidenceSection() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const paramTracking = (searchParams.get('tracking') ?? '').trim();

  const [prevParam, setPrevParam] = useState(paramTracking);
  const [inputValue, setInputValue] = useState(paramTracking);
  const [formError, setFormError] = useState<string | null>(null);

  const setSearchParams = (next: URLSearchParams) => {
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  if (paramTracking !== prevParam) {
    setPrevParam(paramTracking);
    setInputValue(paramTracking);
    setFormError(null);
  }

  const {
    trackingId,
    kind,
    isFetching,
    isPaused,
    data,
    lastError,
    lastSuccessAt,
    lastCheckedAt,
    nextRetryDelayMs,
    refreshFailed,
    refreshNow,
  } = useTrackingEvidencePolling(paramTracking || null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = validateTrackingId(inputValue);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setFormError(null);
    if (result.value === paramTracking) {
      refreshNow();
      return;
    }
    const next = new URLSearchParams(searchParams.toString());
    next.set('tracking', result.value);
    setSearchParams(next);
  };

  const handleClear = () => {
    setInputValue('');
    setFormError(null);
    const next = new URLSearchParams(searchParams.toString());
    next.delete('tracking');
    setSearchParams(next);
  };

  const finding = data ? describeEvidenceFinding(data) : null;
  const unavailableParts = data ? listUnavailableParts(data) : [];

  const pollLabel =
    kind === 'idle' || kind === 'invalid_input' || kind === 'not_found'
      ? null
      : isPaused
        ? 'Polling paused while tab is hidden'
        : isFetching
          ? 'Checking evidence…'
          : nextRetryDelayMs
            ? `Auto-check every ${formatRetryInterval(nextRetryDelayMs)}`
            : 'Ready';

  return (
    <section
      id="shipment-evidence"
      className={styles.section}
      aria-labelledby="evidence-heading"
    >
      <div className={styles.sectionHeader}>
        <div className={styles.evidenceHeadingGroup}>
          <h2 id="evidence-heading" className={styles.sectionTitle}>
            Where is this shipment?
          </h2>
          <p className={styles.evidenceSubtitle}>
            Compare what the scanner accepted with what the customer sees.
          </p>
        </div>
        {pollLabel && <span className={styles.pollNote}>{pollLabel}</span>}
      </div>

      <form role="search" className={styles.evidenceForm} onSubmit={handleSubmit} noValidate>
        <div className={styles.evidenceInputGroup}>
          <label htmlFor="evidence-tracking-id" className={styles.evidenceLabel}>
            Tracking ID
          </label>
          <div className={styles.evidenceInputRow}>
            <AnimatedInput
              id="evidence-tracking-id"
              name="tracking_id"
              type="text"
              className={styles.evidenceInput}
              value={inputValue}
              onValueChange={(value) => {
                setInputValue(value);
                if (formError) setFormError(null);
              }}
              caretColor="var(--mint-ink)"
              placeholder="CC-DEMO-001"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={formError !== null}
              aria-describedby={
                formError ? 'evidence-id-hint evidence-id-error' : 'evidence-id-hint'
              }
            />
            <button type="submit" className={styles.primaryButton}>
              Inspect
            </button>
            {paramTracking && (
              <>
                <button
                  type="button"
                  className={styles.linkButton}
                  onClick={refreshNow}
                  disabled={isFetching}
                >
                  {isFetching ? 'Checking…' : 'Refresh evidence'}
                </button>
                <button type="button" className={styles.linkButton} onClick={handleClear}>
                  Clear
                </button>
              </>
            )}
          </div>
          <p id="evidence-id-hint" className={styles.evidenceHint}>
            3–64 uppercase letters, numbers, hyphens or underscores.
          </p>
          {formError && (
            <p id="evidence-id-error" className={styles.evidenceError} role="alert">
              {formError}
            </p>
          )}
        </div>
      </form>

      {kind === 'idle' && (
        <div className={styles.noticePanel} data-evidence-state="idle">
          <p className={styles.noticeText}>
            Pick a shipment from the list, or enter a tracking ID.
          </p>
        </div>
      )}

      {kind === 'invalid_input' && lastError && (
        <div
          className={`${styles.noticePanel} ${styles.noticeCritical}`}
          role="alert"
          data-evidence-state="invalid_input"
        >
          <h3 className={styles.noticeTitle}>Invalid tracking ID</h3>
          <p className={styles.noticeText}>{lastError.message}</p>
          <p className={styles.noticeMeta}>
            {paramTracking && (
              <span>
                Submitted: <code className={styles.mono} translate="no">{paramTracking}</code>
              </span>
            )}
            {lastError.statusCode !== undefined && (
              <span>
                HTTP <code className={styles.mono}>{lastError.statusCode}</code>
              </span>
            )}
            {lastError.errorCode && (
              <span>
                Code: <code className={styles.mono} translate="no">{lastError.errorCode}</code>
              </span>
            )}
          </p>
        </div>
      )}

      {kind === 'loading' && (
        <div
          className={styles.noticePanel}
          role="status"
          aria-live="polite"
          data-evidence-state="loading"
        >
          <p className={styles.noticeText}>
            Loading evidence for <code className={styles.mono} translate="no">{trackingId}</code>…
          </p>
          <span className={styles.skeletonRow} aria-hidden="true" />
        </div>
      )}

      {kind === 'not_found' && lastError && (
        <div
          className={styles.noticePanel}
          role="alert"
          data-evidence-state="not_found"
        >
          <h3 className={styles.noticeTitle}>
            Shipment <code className={styles.mono} translate="no">{paramTracking}</code> not found
          </h3>
          <p className={styles.noticeText}>
            {lastError.message} Verify the tracking ID and try again.
          </p>
          <p className={styles.noticeMeta}>
            {lastError.errorCode && (
              <span>
                Code: <code className={styles.mono} translate="no">{lastError.errorCode}</code>
              </span>
            )}
            {lastCheckedAt && <span>Checked: {formatUtcTimestamp(lastCheckedAt)}</span>}
          </p>
        </div>
      )}

      {kind === 'unavailable' && lastError && (
        <div
          className={`${styles.noticePanel} ${styles.noticeCritical}`}
          role="alert"
          data-evidence-state="unavailable"
        >
          <h3 className={styles.noticeTitle}>Shipment evidence unavailable</h3>
          <p className={styles.noticeText}>
            {lastError.message} No prior evidence observation is cached for{' '}
            <code className={styles.mono} translate="no">{trackingId}</code>.
          </p>
          <p className={styles.noticeMeta}>
            <span>Unavailable: accepted sequence, outbox publication, projected sequence, Redis consumer-group metrics</span>
            {lastError.statusCode !== undefined && (
              <span>
                HTTP <code className={styles.mono}>{lastError.statusCode}</code>
              </span>
            )}
            {lastError.errorCode && (
              <span>
                Code: <code className={styles.mono} translate="no">{lastError.errorCode}</code>
              </span>
            )}
            {lastCheckedAt && <span>Last attempt: {formatUtcTimestamp(lastCheckedAt)}</span>}
          </p>
        </div>
      )}

      {refreshFailed && lastError && (
        <div
          className={`${styles.noticePanel} ${styles.noticeWarning}`}
          role="status"
          aria-live="polite"
          data-evidence-refresh-failed="true"
        >
          <h3 className={styles.noticeTitle}>
            Evidence refresh failed — showing last successful observation
          </h3>
          <p className={styles.noticeText}>
            {lastError.message} Unavailable on refresh: current accepted sequence, outbox
            publication status, projected sequence, and Redis consumer-group metrics could not be
            re-verified.
          </p>
          <p className={styles.noticeMeta}>
            {lastSuccessAt && (
              <span>Last successful observation: {formatUtcTimestamp(lastSuccessAt)}</span>
            )}
            {data && (
              <span>Snapshot observed_at: {formatUtcTimestamp(data.observed_at)}</span>
            )}
            {lastCheckedAt && <span>Last attempt: {formatUtcTimestamp(lastCheckedAt)}</span>}
            {lastError.statusCode !== undefined && (
              <span>
                HTTP <code className={styles.mono}>{lastError.statusCode}</code>
              </span>
            )}
            {nextRetryDelayMs !== null && (
              <span>Next retry: {formatRetryInterval(nextRetryDelayMs)}</span>
            )}
          </p>
        </div>
      )}

      {kind === 'ready' && data && finding && (
        <div
          className={styles.evidenceResults}
          data-evidence-state="ready"
          data-evidence-tone={finding.tone}
        >
          {!refreshFailed && unavailableParts.length > 0 && (
            <div
              className={`${styles.noticePanel} ${styles.noticeWarning}`}
              role="status"
              aria-live="polite"
              data-evidence-partial="true"
            >
              <h3 className={styles.noticeTitle}>Partial evidence unavailable</h3>
              <p className={styles.noticeText}>
                Unavailable in this observation: {unavailableParts.join(', ')}. Remaining values
                below were read at {formatUtcTimestamp(data.observed_at)}.
              </p>
            </div>
          )}

          <div
            className={`${styles.findingPanel} ${
              refreshFailed
                ? styles.findingStale
                : finding.tone === 'lagging'
                  ? styles.noticeWarning
                  : finding.tone === 'healthy'
                    ? styles.findingHealthy
                    : ''
            } ${refreshFailed ? styles.staleDim : ''}`}
          >
            <div className={styles.findingHeader}>
              <div className={styles.findingBadgeRow}>
                <span
                  className={`${styles.statusBadge} ${getFindingBadgeClass(finding.tone, refreshFailed)}`}
                  data-evidence-badge={finding.tone}
                >
                  {refreshFailed ? 'Stale observation' : finding.badge}
                </span>
                <code className={`${styles.trackingIdTag} ${styles.mono}`} translate="no">
                  {data.tracking_id}
                </code>
              </div>
              <Link
                href={`/track/${encodeURIComponent(data.tracking_id)}`}
                className={styles.customerLink}
              >
                Open tracking page
              </Link>
            </div>
            <p className={styles.findingHeadline}>{finding.headline}</p>
            <p className={styles.findingWorkerNote}>{finding.workerNote}</p>
            <p className={styles.noticeMeta}>
              <span>
                Shipment ID:{' '}
                <code className={`${styles.mono} ${styles.breakAll}`} translate="no">
                  {data.shipment_id}
                </code>
              </span>
              <span>Observed (UTC): {formatUtcTimestamp(data.observed_at)}</span>
              {lastSuccessAt && (
                <span>Last fetched (UTC): {formatUtcTimestamp(lastSuccessAt)}</span>
              )}
            </p>
          </div>

          <div
            className={`${styles.summaryGrid} ${refreshFailed ? styles.staleDim : ''}`}
            aria-label="Sequence comparison"
          >
            <div className={styles.summaryCell}>
              <span className={styles.summaryLabel}>Scanner accepted</span>
              <span className={`${styles.summaryValue} ${styles.mono}`}>
                {data.comparison.accepted_sequence === null
                  ? 'Unavailable'
                  : formatSequence(data.comparison.accepted_sequence)}
              </span>
            </div>
            <div className={styles.summaryCell}>
              <span className={styles.summaryLabel}>Sent to queue</span>
              <span className={`${styles.summaryValue} ${styles.mono}`} translate="no">
                {data.accepted?.outbox
                  ? { PUBLISHED: 'Yes', PENDING: 'Not yet', FAILED: 'Failed' }[data.accepted.outbox.status]
                  : 'Unavailable'}
              </span>
            </div>
            <div className={styles.summaryCell}>
              <span className={styles.summaryLabel}>Customer sees</span>
              <span className={`${styles.summaryValue} ${styles.mono}`}>
                {formatSequence(data.comparison.projected_sequence)}
              </span>
            </div>
            <div className={styles.summaryCell}>
              <span className={styles.summaryLabel}>Behind by</span>
              <span className={`${styles.summaryValue} ${styles.mono}`}>
                {data.comparison.projection_lag_events === null
                  ? 'Unavailable'
                  : `${data.comparison.projection_lag_events} ${
                      data.comparison.projection_lag_events === 1 ? 'scan' : 'scans'
                    }`}
              </span>
            </div>
          </div>

          <details className={styles.more}>
            <summary>All evidence</summary>
            <div className={styles.moreBody}>
          <div className={`${styles.evidenceColumns} ${refreshFailed ? styles.staleDim : ''}`}>
            <article className={styles.evidenceCard} aria-labelledby="accepted-card-title">
              <h3 id="accepted-card-title" className={styles.evidenceCardTitle}>
                Accepted &amp; Outbox Publication
              </h3>
              {data.accepted ? (
                <dl className={styles.kvList}>
                  <div className={styles.kvRow}>
                    <dt>Accepted scan</dt>
                    <dd className={styles.mono}>
                      #{data.accepted.sequence} · {formatEventLabel(data.accepted.event_type)} (
                      <span translate="no">{data.accepted.event_type}</span>)
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Facility</dt>
                    <dd className={styles.mono} translate="no">{data.accepted.facility_id}</dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Occurred (UTC)</dt>
                    <dd className={styles.mono}>{formatUtcTimestamp(data.accepted.occurred_at)}</dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Ingested (UTC)</dt>
                    <dd className={styles.mono}>{formatUtcTimestamp(data.accepted.ingested_at)}</dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Event ID</dt>
                    <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                      {data.accepted.event_id}
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Correlation ID</dt>
                    <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                      {data.accepted.correlation_id}
                    </dd>
                  </div>
                  {data.accepted.outbox ? (
                    <>
                      <div className={styles.kvRow}>
                        <dt>Outbox status</dt>
                        <dd className={styles.mono} translate="no">
                          {data.accepted.outbox.status}
                        </dd>
                      </div>
                      <div className={styles.kvRow}>
                        <dt>Published (UTC)</dt>
                        <dd className={styles.mono}>
                          {data.accepted.outbox.published_at
                            ? formatUtcTimestamp(data.accepted.outbox.published_at)
                            : 'Not yet published'}
                        </dd>
                      </div>
                      <div className={styles.kvRow}>
                        <dt>Outbox created (UTC)</dt>
                        <dd className={styles.mono}>
                          {formatUtcTimestamp(data.accepted.outbox.created_at)}
                        </dd>
                      </div>
                      <div className={styles.kvRow}>
                        <dt>Attempts</dt>
                        <dd className={styles.mono}>{data.accepted.outbox.attempt_count}</dd>
                      </div>
                      <div className={styles.kvRow}>
                        <dt>Stream message ID</dt>
                        <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                          {data.accepted.outbox.stream_message_id ?? '—'}
                        </dd>
                      </div>
                      {data.accepted.outbox.last_error && (
                        <div className={styles.kvRow}>
                          <dt>Last outbox error</dt>
                          <dd className={`${styles.mono} ${styles.depUnhealthy}`} translate="no">
                            {data.accepted.outbox.last_error}
                          </dd>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className={styles.kvRow}>
                      <dt>Outbox evidence</dt>
                      <dd className={styles.depStale}>Unavailable (no outbox record found)</dd>
                    </div>
                  )}
                </dl>
              ) : (
                <p className={styles.noticeText}>Accepted scan record is unavailable.</p>
              )}
            </article>

            <article className={styles.evidenceCard} aria-labelledby="projection-card-title">
              <h3 id="projection-card-title" className={styles.evidenceCardTitle}>
                Projected Tracking State
              </h3>
              {data.projection ? (
                <dl className={styles.kvList}>
                  <div className={styles.kvRow}>
                    <dt>Projected scan</dt>
                    <dd className={styles.mono}>
                      #{data.projection.sequence} · {formatEventLabel(data.projection.event_type)} (
                      <span translate="no">{data.projection.event_type}</span>)
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Facility</dt>
                    <dd className={styles.mono} translate="no">{data.projection.facility_id}</dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Occurred (UTC)</dt>
                    <dd className={styles.mono}>
                      {formatUtcTimestamp(data.projection.occurred_at)}
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Ingested (UTC)</dt>
                    <dd className={styles.mono}>
                      {formatUtcTimestamp(data.projection.ingested_at)}
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Projected (UTC)</dt>
                    <dd className={styles.mono}>
                      {formatUtcTimestamp(data.projection.projected_at)}
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Event ID</dt>
                    <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                      {data.projection.event_id}
                    </dd>
                  </div>
                  <div className={styles.kvRow}>
                    <dt>Correlation ID</dt>
                    <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                      {data.projection.correlation_id}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className={styles.noticeText}>
                  No projected tracking event has been recorded yet for this shipment.
                </p>
              )}
            </article>
          </div>

          <div
            className={`${styles.tableWrap} ${refreshFailed ? styles.staleDim : ''}`}
            data-evidence-redis-status={data.redis_consumer_group.status}
          >
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Redis consumer group (group-wide)</th>
                  <th scope="col">State</th>
                  <th scope="col">Pending</th>
                  <th scope="col">Lag</th>
                  <th scope="col">Consumers</th>
                  <th scope="col">Error</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <span className={styles.mono} translate="no">
                      {data.redis_consumer_group.consumer_group}
                    </span>
                    <div className={styles.groupMeta} translate="no">
                      {data.redis_consumer_group.stream} · scope: consumer_group_wide
                    </div>
                  </td>
                  <td>
                    {data.redis_consumer_group.status === 'available' ? (
                      <span className={styles.depHealthy}>Available</span>
                    ) : (
                      <span className={styles.depStale}>Unavailable</span>
                    )}
                  </td>
                  <td className={styles.mono}>
                    {formatCount(data.redis_consumer_group.pending_entries)}
                  </td>
                  <td className={styles.mono}>{formatCount(data.redis_consumer_group.lag)}</td>
                  <td className={styles.mono}>
                    {formatCount(data.redis_consumer_group.consumers)}
                  </td>
                  <td className={styles.mono} translate="no">
                    {data.redis_consumer_group.error ?? '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className={styles.groupScopeNote}>
            Redis counts cover the entire consumer group, not just {data.tracking_id}. A value of
            0 pending entries cannot prove a specific shipment was processed; sequence comparison
            above uses PostgreSQL shipment records only.
          </p>
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
