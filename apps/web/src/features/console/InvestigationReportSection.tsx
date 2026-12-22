import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { formatLatencyMs, formatUtcTimestamp } from '../../lib/format';
import { validateTrackingId } from '../../services/api/tracking';
import {
  DEFAULT_STALE_ALERT_SUMMARY,
  formatCitationValue,
  formatOutcomeLabel,
  resolveFieldCitation,
  runInvestigation,
  type InvestigationFetchResult,
  type InvestigationOutcome,
  type InvestigationReport,
} from '../../services/api/investigationReport';
import styles from './ConsolePage.module.css';

function getOutcomeBadgeClass(outcome: InvestigationOutcome, stale: boolean): string {
  if (stale) return styles.statusStale;
  switch (outcome) {
    case 'caught_up':
      return styles.statusHealthy;
    case 'publication_failed':
      return styles.statusDisconnected;
    case 'awaiting_publication':
    case 'published_projection_trailing':
      return styles.statusDegraded;
    case 'insufficient_evidence':
      return styles.statusConnecting;
  }
}

function getOutcomePanelClass(outcome: InvestigationOutcome, stale: boolean): string {
  if (stale) return styles.findingStale;
  switch (outcome) {
    case 'caught_up':
      return styles.findingHealthy;
    case 'publication_failed':
      return styles.noticeCritical;
    case 'awaiting_publication':
    case 'published_projection_trailing':
      return styles.noticeWarning;
    case 'insufficient_evidence':
      return '';
  }
}

function formatSeq(seq: number | null | undefined): string {
  return typeof seq === 'number' ? `#${seq}` : 'Unavailable';
}

export function InvestigationReportSection() {
  const [searchParams] = useSearchParams();
  const paramTracking = (searchParams.get('tracking') ?? '').trim();

  const [prevParam, setPrevParam] = useState(paramTracking);
  const [trackingInput, setTrackingInput] = useState(paramTracking);
  const [alertSummary, setAlertSummary] = useState(DEFAULT_STALE_ALERT_SUMMARY);
  const [formError, setFormError] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [report, setReport] = useState<InvestigationReport | null>(null);
  const [errorInfo, setErrorInfo] = useState<Extract<InvestigationFetchResult, { ok: false }> | null>(
    null,
  );
  const [lastCompletedAt, setLastCompletedAt] = useState<Date | null>(null);
  const [highlightedRef, setHighlightedRef] = useState<string | null>(null);

  const controllerRef = useRef<AbortController | null>(null);

  if (paramTracking !== prevParam) {
    setPrevParam(paramTracking);
    setTrackingInput(paramTracking);
    setFormError(null);
  }

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  const handleJumpToEvidence = (refId: string) => {
    setHighlightedRef(refId);
    const el = document.getElementById(`evidence-record-${refId}`);
    if (el) {
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      el.focus({ preventScroll: true });
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateTrackingId(trackingInput);
    if (!validation.ok) {
      setFormError(validation.message);
      return;
    }
    setFormError(null);

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setIsRunning(true);
    const result = await runInvestigation(validation.value, alertSummary, {
      signal: controller.signal,
    });
    if (controller.signal.aborted || (!result.ok && result.kind === 'aborted')) {
      return;
    }
    controllerRef.current = null;
    setIsRunning(false);

    if (result.ok) {
      setReport(result.data);
      setErrorInfo(null);
      setLastCompletedAt(result.completedAt);
      setHighlightedRef(null);
      return;
    }

    setErrorInfo(result);
  };

  const isStaleReport = errorInfo !== null && report !== null;

  const renderRefButtons = (refs: string[]) => (
    <div className={styles.refRow} aria-label="Cited evidence">
      {refs.map((refId) => (
        <button
          key={refId}
          type="button"
          className={styles.refChip}
          onClick={() => handleJumpToEvidence(refId)}
          aria-label={`Jump to evidence ${refId}`}
        >
          {refId}
        </button>
      ))}
    </div>
  );

  return (
    <section
      id="investigation-report"
      className={styles.section}
      aria-labelledby="investigation-heading"
    >
      <div className={styles.sectionHeader}>
        <div className={styles.evidenceHeadingGroup}>
          <h2 id="investigation-heading" className={styles.sectionTitle}>
            Read-Only Investigation Report
          </h2>
          <p className={styles.evidenceSubtitle}>
            Run a scoped investigation against the evidence API using read-only tools only. Every
            finding cites its collected evidence record.
          </p>
        </div>
        {isRunning && (
          <span className={styles.pollNote} role="status" aria-live="polite">
            Running investigation…
          </span>
        )}
      </div>

      <form className={styles.evidenceForm} onSubmit={handleSubmit} noValidate>
        <div className={styles.reportFormGrid}>
          <div className={styles.evidenceInputGroup}>
            <label htmlFor="investigate-tracking-id" className={styles.evidenceLabel}>
              Investigation Tracking ID
            </label>
            <input
              id="investigate-tracking-id"
              name="investigation_tracking_id"
              type="text"
              className={styles.evidenceInput}
              value={trackingInput}
              onChange={(e) => {
                setTrackingInput(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="e.g. CC-DEMO-001…"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={formError !== null}
              aria-describedby={formError ? 'investigate-id-error' : undefined}
            />
            {formError && (
              <p id="investigate-id-error" className={styles.evidenceError} role="alert">
                {formError}
              </p>
            )}
          </div>

          <div className={styles.evidenceInputGroup}>
            <label htmlFor="investigate-alert-summary" className={styles.evidenceLabel}>
              Alert wording
            </label>
            <input
              id="investigate-alert-summary"
              name="alert_summary"
              type="text"
              className={styles.evidenceInput}
              value={alertSummary}
              onChange={(e) => setAlertSummary(e.target.value)}
              maxLength={500}
              autoComplete="off"
            />
          </div>
        </div>

        <div className={styles.reportFormActions}>
          <button type="submit" className={styles.primaryButton} disabled={isRunning}>
            {isRunning ? 'Investigating…' : 'Investigate shipment'}
          </button>
          <span className={styles.evidenceHint}>
            Uses only the tracking ID and alert wording above — no hidden scenario hints.
          </span>
        </div>
      </form>

      {errorInfo && (
        <div
          className={`${styles.noticePanel} ${
            isStaleReport ? styles.noticeWarning : styles.noticeCritical
          }`}
          role="alert"
          data-investigation-error={errorInfo.kind}
        >
          <h3 className={styles.noticeTitle}>
            {isStaleReport
              ? 'Investigation re-run failed — showing previous report'
              : errorInfo.kind === 'investigation_timeout'
                ? 'Investigation reached its deadline'
                : 'Investigation could not complete'}
          </h3>
          <p className={styles.noticeText}>{errorInfo.message}</p>
          <p className={styles.noticeMeta}>
            {errorInfo.statusCode !== undefined && (
              <span>
                HTTP <code className={styles.mono}>{errorInfo.statusCode}</code>
              </span>
            )}
            {errorInfo.errorCode && (
              <span>
                Code: <code className={styles.mono} translate="no">{errorInfo.errorCode}</code>
              </span>
            )}
            {isStaleReport && lastCompletedAt && (
              <span>Previous report completed: {formatUtcTimestamp(lastCompletedAt)}</span>
            )}
            <span>Attempted: {formatUtcTimestamp(errorInfo.completedAt)}</span>
          </p>
        </div>
      )}

      {!report && !errorInfo && !isRunning && (
        <div className={styles.noticePanel} data-investigation-state="idle">
          <p className={styles.noticeText}>
            Select Investigate shipment to generate an evidence-backed report. No conclusions or
            diagnoses are generated until the investigator service runs.
          </p>
        </div>
      )}

      {report && (
        <div
          className={`${styles.evidenceResults} ${isStaleReport ? styles.staleDim : ''}`}
          data-investigation-state="ready"
          data-investigation-outcome={report.outcome}
        >
          <div
            className={`${styles.findingPanel} ${getOutcomePanelClass(report.outcome, isStaleReport)}`}
          >
            <div className={styles.findingHeader}>
              <div className={styles.findingBadgeRow}>
                <span
                  className={`${styles.statusBadge} ${getOutcomeBadgeClass(report.outcome, isStaleReport)}`}
                  data-investigation-badge={report.outcome}
                >
                  {isStaleReport ? 'Previous report' : formatOutcomeLabel(report.outcome)}
                </span>
                <code className={`${styles.trackingIdTag} ${styles.mono}`} translate="no">
                  {report.tracking_id}
                </code>
                <span className={styles.modeTag}>
                  Stage: <code className={styles.mono} translate="no">{report.last_observed_stage}</code>
                </span>
              </div>
              <span className={styles.pollNote}>
                Generated (UTC): {formatUtcTimestamp(report.generated_at)}
              </span>
            </div>

            <p className={styles.noticeMeta}>
              <span>
                Model:{' '}
                <code className={styles.mono} translate="no">
                  {report.model.provider}/{report.model.model}
                </code>
              </span>
              <span>
                Evidence observed (UTC):{' '}
                {report.evidence.map((ev) => formatUtcTimestamp(ev.observed_at)).join(', ')}
              </span>
              <span>
                Investigation ID:{' '}
                <code className={`${styles.mono} ${styles.breakAll}`} translate="no">
                  {report.investigation_id}
                </code>
              </span>
              {report.model.elapsed_ms !== undefined && report.model.elapsed_ms !== null && (
                <span>
                  Elapsed: {formatLatencyMs(report.model.elapsed_ms)}
                  {report.model.total_deadline_seconds
                    ? ` / ${report.model.total_deadline_seconds}s budget`
                    : ''}
                </span>
              )}
            </p>

            {report.model.attempts && report.model.attempts.length > 0 && (
              <div className={styles.attemptRow} data-model-attempts="true">
                <span className={styles.attemptLabel}>Provider attempts:</span>
                {report.model.attempts.map((attempt, idx) => (
                  <code
                    key={`${attempt.provider}-${attempt.model}-${idx}`}
                    className={`${styles.mono} ${styles.attemptChip} ${
                      attempt.status === 'accepted'
                        ? styles.attemptAccepted
                        : attempt.status === 'timed_out'
                          ? styles.attemptTimedOut
                          : styles.attemptFailed
                    }`}
                    translate="no"
                  >
                    {attempt.provider}/{attempt.model}: {attempt.status}
                    {attempt.error_code ? ` (${attempt.error_code})` : ''} ·{' '}
                    {formatLatencyMs(attempt.duration_ms)}
                  </code>
                ))}
              </div>
            )}
          </div>

          <div className={styles.evidenceCard} aria-labelledby="report-findings-title">
            <h3 id="report-findings-title" className={styles.evidenceCardTitle}>
              Findings
            </h3>
            <ol className={styles.reportList}>
              {report.findings.map((finding) => (
                <li key={finding.id} className={styles.reportItem}>
                  <div className={styles.reportItemHeader}>
                    <span
                      className={
                        finding.certainty === 'observed' ? styles.depHealthy : styles.depStale
                      }
                    >
                      {finding.certainty === 'observed' ? 'Observed' : 'Uncertain'}
                    </span>
                    <code className={styles.groupMeta} translate="no">
                      {finding.id}
                    </code>
                    {renderRefButtons(finding.evidence_refs)}
                  </div>
                  <p className={styles.reportStatement}>{finding.statement}</p>
                  {finding.field_paths.length > 0 && (
                    <ul className={styles.citationList} aria-label="Cited field values">
                      {finding.field_paths.map((rawCitation, idx) => {
                        const resolved = resolveFieldCitation(
                          rawCitation,
                          finding.evidence_refs,
                          report.evidence,
                        );
                        const displayValue = resolved.found
                          ? formatCitationValue(resolved.value)
                          : resolved.error ?? 'not found';
                        return (
                          <li
                            key={`${rawCitation}-${idx}`}
                            className={styles.citationItem}
                            data-citation-item="true"
                            data-citation-raw={rawCitation}
                            data-citation-ref={resolved.refId ?? undefined}
                            data-citation-path={resolved.path ?? undefined}
                            data-citation-found={resolved.found ? 'true' : 'false'}
                          >
                            <code className={styles.mono} translate="no">
                              {resolved.refId && resolved.path
                                ? `${resolved.refId}:${resolved.path}`
                                : rawCitation}
                            </code>{' '}
                            <span className={styles.citationEq}>=</span>{' '}
                            <code
                              className={`${styles.mono} ${
                                resolved.found ? styles.citationValue : styles.citationMissing
                              }`}
                              translate="no"
                            >
                              {displayValue}
                            </code>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          </div>

          <div className={styles.evidenceColumns}>
            <article className={styles.evidenceCard} aria-labelledby="report-alt-title">
              <h3 id="report-alt-title" className={styles.evidenceCardTitle}>
                Alternative Explanations
              </h3>
              <ul className={styles.reportList}>
                {report.alternative_explanations.map((alt) => (
                  <li key={alt.id} className={styles.reportItem}>
                    <div className={styles.reportItemHeader}>
                      <code className={styles.groupMeta} translate="no">
                        {alt.id}
                      </code>
                      {renderRefButtons(alt.evidence_refs)}
                    </div>
                    <p className={styles.reportStatement}>{alt.explanation}</p>
                    <p className={styles.reportSubtext}>
                      <strong>Why not proven:</strong> {alt.why_not_proven}
                    </p>
                    <p className={styles.reportSubtext}>
                      <strong>Required evidence:</strong> {alt.required_evidence}
                    </p>
                  </li>
                ))}
              </ul>
            </article>

            <article className={styles.evidenceCard} aria-labelledby="report-next-check-title">
              <h3 id="report-next-check-title" className={styles.evidenceCardTitle}>
                Proposed Human Check
              </h3>
              <div className={styles.reportItemHeader}>
                <span className={styles.modeTag}>Read-only</span>
                {renderRefButtons(report.next_check.evidence_refs)}
              </div>
              <p className={styles.reportStatement}>{report.next_check.action}</p>
              <p className={styles.reportSubtext}>
                <strong>Rationale:</strong> {report.next_check.rationale}
              </p>

              {report.uncertainty_notes.length > 0 && (
                <div className={styles.uncertaintyBox}>
                  <h4 className={styles.uncertaintyTitle}>Uncertainty &amp; Missing Evidence</h4>
                  <ul className={styles.uncertaintyList}>
                    {report.uncertainty_notes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              )}
            </article>
          </div>

          <div className={styles.evidenceCard} aria-labelledby="report-evidence-title">
            <h3 id="report-evidence-title" className={styles.evidenceCardTitle}>
              Collected Evidence Records
            </h3>
            <div className={styles.evidenceRecordStack}>
              {report.evidence.map((rec) => {
                const isActive = highlightedRef === rec.ref_id;
                const d = rec.data;
                return (
                  <article
                    key={rec.ref_id}
                    id={`evidence-record-${rec.ref_id}`}
                    tabIndex={-1}
                    data-evidence-record={rec.ref_id}
                    data-highlighted={isActive ? 'true' : undefined}
                    className={`${styles.evidenceRecord} ${
                      isActive ? styles.evidenceRecordActive : ''
                    }`}
                  >
                    <div className={styles.reportItemHeader}>
                      <code className={`${styles.mono} ${styles.refBadge}`} translate="no">
                        {rec.ref_id}
                      </code>
                      <span
                        className={
                          rec.status === 'available' ? styles.depHealthy : styles.depStale
                        }
                      >
                        {rec.status}
                      </span>
                      <code className={styles.groupMeta} translate="no">
                        {rec.tool_name} · {rec.target}
                        {rec.http_status !== null ? ` (HTTP ${rec.http_status})` : ''}
                      </code>
                    </div>

                    <p className={styles.noticeMeta}>
                      <span>Observed (UTC): {formatUtcTimestamp(rec.observed_at)}</span>
                      <span>Collected (UTC): {formatUtcTimestamp(rec.collected_at)}</span>
                      {rec.error_code && (
                        <span>
                          Error: <code className={styles.mono} translate="no">{rec.error_code}</code>
                        </span>
                      )}
                    </p>

                    {rec.error_detail && (
                      <p className={styles.reportSubtext}>{rec.error_detail}</p>
                    )}

                    {d && (
                      <dl className={styles.kvList}>
                        <div className={styles.kvRow}>
                          <dt>Accepted scan</dt>
                          <dd className={styles.mono}>
                            {d.accepted
                              ? `${formatSeq(d.accepted.sequence)} · ${d.accepted.event_type} · ${d.accepted.facility_id}`
                              : 'Unavailable'}
                          </dd>
                        </div>
                        <div className={styles.kvRow}>
                          <dt>Outbox status</dt>
                          <dd className={styles.mono} translate="no">
                            {d.accepted?.outbox
                              ? `${d.accepted.outbox.status}${
                                  d.accepted.outbox.published_at
                                    ? ` (published ${formatUtcTimestamp(d.accepted.outbox.published_at)})`
                                    : ''
                                }`
                              : 'Unavailable'}
                          </dd>
                        </div>
                        <div className={styles.kvRow}>
                          <dt>Projected scan</dt>
                          <dd className={styles.mono}>
                            {d.projection
                              ? `${formatSeq(d.projection.sequence)} · ${d.projection.event_type} · ${d.projection.facility_id}`
                              : 'None projected yet'}
                          </dd>
                        </div>
                        <div className={styles.kvRow}>
                          <dt>Redis group</dt>
                          <dd className={styles.mono} translate="no">
                            {d.redis_consumer_group.status} · pending=
                            {d.redis_consumer_group.pending_entries ?? 'null'} · lag=
                            {d.redis_consumer_group.lag ?? 'null'} · consumers=
                            {d.redis_consumer_group.consumers ?? 'null'} (consumer_group_wide)
                          </dd>
                        </div>
                      </dl>
                    )}
                  </article>
                );
              })}
            </div>
          </div>

          <div className={styles.safetyStrip} aria-label="Investigator safety boundary">
            <span>Read-only tools only</span>
            <span>No DB credentials exposed to model</span>
            <span>No automatic remediation performed</span>
            <span>
              Tool calls:{' '}
              {report.model.tool_calls
                .map(
                  (tc) => `${tc.tool_name} → ${tc.evidence_ref} (${formatLatencyMs(tc.duration_ms)})`,
                )
                .join(', ')}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
