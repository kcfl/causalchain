'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from '@/compat/next-link';
import { useRouter, useParams } from '@/compat/next-navigation';
import { SiteNav } from '../shared/SiteNav';
import navStyles from '../shared/SiteNav.module.css';
import { useTrackingPolling } from '../../hooks/useTrackingPolling';
import { formatUtcTimestamp } from '../../lib/format';
import { validateTrackingId } from '../../services/api/tracking';
import type { PaxEmotion } from '../landing/pax/paxTypes';
import { ShipmentResult } from './ShipmentResult';
import { TrackingHero } from './TrackingHero';
import { LiveShipmentList, TrackingScanner } from './LiveShipmentTools';
import styles from './TrackingPage.module.css';

function formatRetryInterval(ms: number | null): string {
  if (ms === null) return '—';
  return `${Math.round(ms / 1000)}\u00a0s`;
}

export function TrackingPage() {
  const { trackingId: paramTrackingId } = useParams<{ trackingId?: string }>();
  const router = useRouter();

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
  const consoleHref = trackingId && kind !== 'invalid_input'
    ? `/console?tracking=${encodeURIComponent(trackingId)}`
    : '/console';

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
    router.push(`/track/${encodeURIComponent(result.value)}`);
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

  const mood: PaxEmotion =
    kind === 'processing' || kind === 'loading'
      ? 'curious'
      : kind === 'unavailable' || kind === 'not_found'
        ? 'surprised'
        : data?.current_status === 'DELIVERED'
          ? 'love'
          : 'idle';

  return (
    <div className={styles.page}>
      <a className="skip-link" href="#tracking-main">
        Skip to tracking content
      </a>

      <SiteNav
        items={[
          { label: 'Overview', href: '/' },
          { label: 'Track shipment', href: '/track', current: true },
        ]}
        action={<Link className={navStyles.cta} href={consoleHref}>Live Console</Link>}
      />

      <main id="tracking-main">
        <TrackingHero
          value={inputValue}
          error={formError}
          mood={mood}
          onSubmit={handleSubmit}
          onChange={(value) => {
            setInputValue(value);
            if (formError) setFormError(null);
          }}
        />

        <section className={styles.contentBand} aria-label="Tracking results">
          <div className={styles.contentInner}>
            {kind === 'idle' && <LiveShipmentList />}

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
                <LiveShipmentList limit={3} />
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
                  First scan is on its way for{' '}
                  <code className={styles.mono}>{processing.tracking_id}</code>
                </h2>
                <p className={styles.stateText}>
                  The shipment exists, but its first scan has not reached this page yet. This page updates by
                  itself.
                </p>
                <p className={styles.stateMeta}>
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
                <ShipmentResult
                  data={data}
                  stale={connectionLost}
                  isFetching={isFetching}
                  onRefresh={refreshNow}
                />

                {!connectionLost && (
                  <TrackingScanner
                    key={`${data.tracking_id}-${data.last_sequence}`}
                    data={data}
                    onRefresh={refreshNow}
                  />
                )}
                <p className={styles.scopeNote}>
                  {pollStatusLabel}. <Link href={consoleHref} className={styles.inlineLink}>Inspect in Live Console</Link>
                  {' · '}<Link href="/track" className={styles.inlineLink}>Recent shipments</Link>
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
            {lastCheckedAt ? `Last check: ${formatUtcTimestamp(lastCheckedAt)}` : 'Waiting for a tracking ID'}
          </span>
        </footer>
      </div>
    </div>
  );
}
