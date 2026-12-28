import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { formatLatencyMs, formatUtcTimestamp } from '../../lib/format';
import { validateTrackingId } from '../../services/api/tracking';
import {
  DEFAULT_STALE_ALERT_SUMMARY,
  formatCitationValue,
  formatOutcomeLabel,
  resolveFieldCitation,
  runInvestigation,
  type AnyInvestigationReport,
  type InvestigationClassification,
  type InvestigationFetchResult,
  type InvestigationOutcome,
} from '../../services/api/investigationReport';
import {
  buildReviewPackage,
  downloadApprovalPackageJson,
  downloadReviewPackageMarkdown,
} from './reviewPackage';
import {
  loadLocalReviewDecision,
  saveLocalReviewDecision,
  type LocalReviewDecision,
} from './reviewDecision';
import {
  CausalTimelineSection,
  HumanReviewGate,
  IncidentSummaryGrid,
  InvestigationTraceCard,
  OperatorJourneyRail,
  RemediationRecommendationSection,
} from './ApprovalWorkspace';
import styles from './ConsolePage.module.css';

function getClassificationBadgeClass(
  classification: InvestigationClassification,
  stale: boolean,
): string {
  if (stale) return styles.statusStale;
  switch (classification) {
    case 'false_alarm':
      return styles.statusHealthy;
    case 'incident':
      return styles.statusDegraded;
    case 'inconclusive':
      return styles.statusConnecting;
  }
}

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
  const [report, setReport] = useState<AnyInvestigationReport | null>(null);
  const [errorInfo, setErrorInfo] = useState<Extract<InvestigationFetchResult, { ok: false }> | null>(
    null,
  );
  const [failedTrackingId, setFailedTrackingId] = useState<string | null>(null);
  const [lastCompletedAt, setLastCompletedAt] = useState<Date | null>(null);
  const [highlightedRef, setHighlightedRef] = useState<string | null>(null);
  const [reviewPackageOpen, setReviewPackageOpen] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ kind: 'ok' | 'error'; message: string } | null>(
    null,
  );
  const [decisionMap, setDecisionMap] = useState<Record<string, LocalReviewDecision>>({});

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
    setReviewPackageOpen(false);
    setExportStatus(null);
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
      setFailedTrackingId(null);
      setLastCompletedAt(result.completedAt);
      setHighlightedRef(null);
      return;
    }

    setErrorInfo(result);
    setFailedTrackingId(validation.value);
  };

  const decisionKey = report ? `${report.tracking_id}::${report.investigation_id}` : null;
  const activeDecision = useMemo(() => {
    if (!report || !decisionKey) return null;
    return (
      decisionMap[decisionKey] ??
      loadLocalReviewDecision(report.tracking_id, report.investigation_id)
    );
  }, [decisionKey, decisionMap, report]);

  const handleSaveDecision = (next: LocalReviewDecision): boolean => {
    const key = `${next.trackingId}::${next.investigationId}`;
    setDecisionMap((prev) => ({ ...prev, [key]: next }));
    return saveLocalReviewDecision(next);
  };

  const reviewPackageResult = useMemo(() => {
    if (!report) return { pkg: null, error: null as string | null };
    try {
      return {
        pkg: buildReviewPackage(report, activeDecision ?? undefined),
        error: null as string | null,
      };
    } catch (err) {
      return {
        pkg: null,
        error: err instanceof Error ? err.message : 'Unable to build review package.',
      };
    }
  }, [activeDecision, report]);

  const reviewPackage = reviewPackageResult.pkg;
  const isStaleReport = errorInfo !== null && report !== null;
  const isCrossShipmentFailure =
    isStaleReport && failedTrackingId !== null && failedTrackingId !== report.tracking_id;
  const isSameShipmentStale = isStaleReport && !isCrossShipmentFailure;
  const packageScopeSuffix = isCrossShipmentFailure && report ? ` (${report.tracking_id})` : '';

  const handleExportMarkdown = () => {
    if (!reviewPackage || isRunning) return;
    try {
      const filename = downloadReviewPackageMarkdown(reviewPackage, {
        isPreviousObservation: isSameShipmentStale,
      });
      setExportStatus({ kind: 'ok', message: `Downloaded ${filename}` });
    } catch {
      setExportStatus({
        kind: 'error',
        message: 'Could not export the Markdown review package in this browser.',
      });
    }
  };

  const handleExportJson = () => {
    if (!reviewPackage || !report || isRunning) return;
    try {
      const filename = downloadApprovalPackageJson(reviewPackage, report, {
        isPreviousObservation: isSameShipmentStale,
      });
      setExportStatus({ kind: 'ok', message: `Downloaded ${filename}` });
    } catch {
      setExportStatus({
        kind: 'error',
        message: 'Could not export the JSON approval package in this browser.',
      });
    }
  };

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

      <OperatorJourneyRail
        hasReport={report !== null}
        isRunning={isRunning}
        classification={reviewPackage?.classification ?? null}
        recommendation={reviewPackage?.recommendation ?? null}
        decision={activeDecision?.decision ?? null}
      />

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
            {isCrossShipmentFailure
              ? `Investigation for ${failedTrackingId} failed — no report generated`
              : isStaleReport
                ? 'Investigation re-run failed — showing previous report'
                : errorInfo.kind === 'investigation_timeout'
                  ? 'Investigation reached its deadline'
                  : 'Investigation could not complete'}
          </h3>
          <p className={styles.noticeText}>
            {errorInfo.message}
            {isCrossShipmentFailure && report
              ? ` No report or review package was produced for ${failedTrackingId}. The dimmed report below belongs to ${report.tracking_id}, not ${failedTrackingId}.`
              : ''}
          </p>
          <p className={styles.noticeMeta}>
            {failedTrackingId && (
              <span>
                Requested:{' '}
                <code className={styles.mono} translate="no">
                  {failedTrackingId}
                </code>
              </span>
            )}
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
            id="stage-alert"
            tabIndex={-1}
            className={`${styles.findingPanel} ${getOutcomePanelClass(report.outcome, isStaleReport)}`}
          >
            <div className={styles.findingHeader}>
              <div className={styles.findingBadgeRow}>
                <span
                  className={`${styles.statusBadge} ${getOutcomeBadgeClass(report.outcome, isStaleReport)}`}
                  data-investigation-badge={report.outcome}
                >
                  {isCrossShipmentFailure
                    ? `Previous report (${report.tracking_id})`
                    : isStaleReport
                      ? 'Previous report'
                      : formatOutcomeLabel(report.outcome)}
                </span>
                {reviewPackage && (
                  <span
                    className={`${styles.statusBadge} ${getClassificationBadgeClass(reviewPackage.classification, isStaleReport)}`}
                    data-classification-badge={reviewPackage.classification}
                  >
                    {reviewPackage.classification === 'false_alarm'
                      ? 'False alarm'
                      : reviewPackage.classification === 'inconclusive'
                        ? 'Inconclusive'
                        : 'Incident'}
                  </span>
                )}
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

            <div className={styles.packageActionBar}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setReviewPackageOpen((open) => !open)}
                aria-expanded={reviewPackageOpen}
                aria-controls="review-package-panel"
                disabled={isRunning || !reviewPackage}
              >
                {reviewPackageOpen
                  ? `Hide review package${packageScopeSuffix}`
                  : `Review package${packageScopeSuffix}`}
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                onClick={handleExportMarkdown}
                disabled={isRunning || !reviewPackage}
              >
                Export Markdown{packageScopeSuffix}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={handleExportJson}
                disabled={isRunning || !reviewPackage}
              >
                Export JSON{packageScopeSuffix}
              </button>
              <span className={styles.evidenceHint}>
                Local export only — zero additional model calls.
              </span>
              {exportStatus && (
                <span
                  className={
                    exportStatus.kind === 'ok' ? styles.exportConfirm : styles.evidenceError
                  }
                  role={exportStatus.kind === 'ok' ? 'status' : 'alert'}
                  aria-live="polite"
                  translate="no"
                >
                  {exportStatus.message}
                </span>
              )}
              {reviewPackageResult.error && (
                <span className={styles.evidenceError} role="alert">
                  {reviewPackageResult.error}
                </span>
              )}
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

          {reviewPackage && <IncidentSummaryGrid pkg={reviewPackage} />}

          {reviewPackage && (
            <CausalTimelineSection pkg={reviewPackage} renderRefButtons={renderRefButtons} />
          )}

          {reviewPackageOpen && reviewPackage && (
            <article
              id="review-package-panel"
              className={styles.reviewPackagePanel}
              data-review-package={reviewPackage.trackingId}
              aria-labelledby="review-package-title"
            >
              <div className={styles.findingHeader}>
                <div className={styles.findingBadgeRow}>
                  <h3 id="review-package-title" className={styles.reviewPackageTitle}>
                    Review Package —{' '}
                    <code className={styles.mono} translate="no">
                      {reviewPackage.trackingId}
                    </code>
                  </h3>
                  <span className={styles.modeTag}>Verification only · Read-only</span>
                </div>
                <code className={`${styles.groupMeta} ${styles.breakAll}`} translate="no">
                  {reviewPackage.filename}
                </code>
              </div>

              {(isCrossShipmentFailure || isSameShipmentStale) && (
                <p className={styles.packageWarning} role="note">
                  {isCrossShipmentFailure
                    ? `Bound to ${reviewPackage.trackingId}. The separate request for ${failedTrackingId} failed and produced no report or review package.`
                    : `Previous completed observation for ${reviewPackage.trackingId}. Does not reflect the failed re-run.`}
                </p>
              )}

              <div className={styles.evidenceColumns}>
                <div className={styles.packageBlock}>
                  <h4 className={styles.packageBlockTitle}>Shipment &amp; Run</h4>
                  <dl className={styles.kvList}>
                    <div className={styles.kvRow}>
                      <dt>Tracking ID</dt>
                      <dd className={styles.mono} translate="no">
                        {reviewPackage.trackingId}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Shipment ID</dt>
                      <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                        {reviewPackage.shipmentId ?? 'Unavailable'}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Investigation ID</dt>
                      <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                        {reviewPackage.investigationId}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Outcome</dt>
                      <dd>{reviewPackage.outcomeLabel}</dd>
                    </div>
                  </dl>
                </div>

                <div className={styles.packageBlock}>
                  <h4 className={styles.packageBlockTitle}>Observation Times (UTC)</h4>
                  <ul className={styles.packageTimeList} aria-label="Observation times">
                    <li>
                      <strong>Alert triggered:</strong>{' '}
                      <span className={styles.tabular}>
                        {formatUtcTimestamp(reviewPackage.alert.triggered_at)}
                      </span>
                    </li>
                    <li>
                      <strong>Report generated:</strong>{' '}
                      <span className={styles.tabular}>
                        {formatUtcTimestamp(reviewPackage.generatedAt)}
                      </span>
                    </li>
                    {reviewPackage.observationTimes.map((item) => (
                      <li key={item.refId}>
                        <strong translate="no">{item.refId}:</strong> observed{' '}
                        <span className={styles.tabular}>
                          {formatUtcTimestamp(item.observedAt)}
                        </span>
                        ; collected{' '}
                        <span className={styles.tabular}>
                          {formatUtcTimestamp(item.collectedAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className={styles.packageBlock}>
                <h4 className={styles.packageBlockTitle}>Findings &amp; Cited Values</h4>
                <ol className={styles.reportList}>
                  {reviewPackage.findings.map((finding) => (
                    <li key={finding.id} className={styles.reportItem}>
                      <div className={styles.reportItemHeader}>
                        <span
                          className={
                            finding.certainty === 'observed'
                              ? styles.depHealthy
                              : styles.depStale
                          }
                        >
                          {finding.certainty === 'observed' ? 'Observed' : 'Uncertain'}
                        </span>
                        <code className={styles.groupMeta} translate="no">
                          {finding.id}
                        </code>
                        {renderRefButtons(finding.evidenceRefs)}
                      </div>
                      <p className={styles.reportStatement}>{finding.statement}</p>
                      {finding.citations.length > 0 && (
                        <ul className={styles.citationList}>
                          {finding.citations.map((citation, idx) => (
                            <li key={`${citation.raw}-${idx}`} className={styles.citationItem}>
                              <code className={styles.mono} translate="no">
                                {citation.label}
                              </code>{' '}
                              <span className={styles.citationEq}>=</span>{' '}
                              <code
                                className={`${styles.mono} ${
                                  citation.found ? styles.citationValue : styles.citationMissing
                                }`}
                                translate="no"
                              >
                                {citation.displayValue}
                              </code>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              </div>

              <div className={styles.packageBlock}>
                <h4 className={styles.packageBlockTitle}>
                  Cited Evidence ({reviewPackage.citedEvidence.length})
                </h4>
                <ul className={styles.packageCompactList}>
                  {reviewPackage.citedEvidence.map((rec) => (
                    <li key={rec.ref_id} className={styles.reportSubtext}>
                      <code className={styles.mono} translate="no">
                        {rec.ref_id}
                      </code>{' '}
                      · <span translate="no">{rec.status}</span>
                      {rec.http_status !== null ? ` (HTTP ${rec.http_status})` : ''} · observed{' '}
                      <span className={styles.tabular}>{formatUtcTimestamp(rec.observed_at)}</span>
                      {rec.data
                        ? ` · accepted ${formatSeq(rec.data.accepted?.sequence)} / outbox ${
                            rec.data.accepted?.outbox?.status ?? 'Unavailable'
                          } / projected ${formatSeq(rec.data.projection?.sequence)} · Redis pending=${
                            rec.data.redis_consumer_group.pending_entries ?? 'null'
                          }, lag=${rec.data.redis_consumer_group.lag ?? 'null'}, consumers=${
                            rec.data.redis_consumer_group.consumers ?? 'null'
                          }`
                        : rec.error_code
                          ? ` · error ${rec.error_code}`
                          : ''}
                    </li>
                  ))}
                </ul>
                {reviewPackage.uncitedEvidenceCount > 0 && (
                  <p className={styles.evidenceHint}>
                    {reviewPackage.uncitedEvidenceCount} additional collected evidence record
                    {reviewPackage.uncitedEvidenceCount === 1 ? ' is' : 's are'} not cited above.
                  </p>
                )}
              </div>

              <div className={styles.evidenceColumns}>
                <div className={styles.packageBlock}>
                  <h4 className={styles.packageBlockTitle}>Unresolved Explanations</h4>
                  <ul className={styles.reportList}>
                    {reviewPackage.unresolvedExplanations.map((alt) => (
                      <li key={alt.id} className={styles.reportItem}>
                        <p className={styles.reportStatement}>
                          <code className={styles.groupMeta} translate="no">
                            {alt.id}
                          </code>{' '}
                          {alt.explanation}
                        </p>
                        <p className={styles.reportSubtext}>
                          <strong>Why not proven:</strong> {alt.why_not_proven}
                        </p>
                        <p className={styles.reportSubtext}>
                          <strong>Required evidence:</strong> {alt.required_evidence}
                        </p>
                      </li>
                    ))}
                  </ul>
                  {reviewPackage.uncertaintyNotes.length > 0 && (
                    <div className={styles.uncertaintyBox}>
                      <h5 className={styles.uncertaintyTitle}>
                        Uncertainty &amp; Missing Evidence
                      </h5>
                      <ul className={styles.uncertaintyList}>
                        {reviewPackage.uncertaintyNotes.map((note, idx) => (
                          <li key={idx}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className={styles.packageBlock}>
                  <h4 className={styles.packageBlockTitle}>
                    Next Read-Only Check (Verification Step)
                  </h4>
                  <div className={styles.reportItemHeader}>
                    <span className={styles.modeTag}>Suggested verification step</span>
                    <span className={styles.depHealthy}>Not a remediation proposal</span>
                  </div>
                  <p className={styles.reportStatement}>
                    {reviewPackage.nextReadOnlyCheck.action}
                  </p>
                  <p className={styles.reportSubtext}>
                    <strong>Rationale:</strong> {reviewPackage.nextReadOnlyCheck.rationale}
                  </p>
                  <div className={styles.remediationNote}>
                    <strong>Remediation proposal:</strong>{' '}
                    {reviewPackage.remediationProposalNote}
                  </div>
                </div>
              </div>

              <details className={styles.packageDetails} data-package-details="true">
                <summary className={styles.packageDetailsSummary}>
                  Alert &amp; Model Provenance
                </summary>
                <div className={styles.packageDetailsBody}>
                  <dl className={styles.kvList}>
                    <div className={styles.kvRow}>
                      <dt>Alert ID</dt>
                      <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                        {reviewPackage.alert.alert_id}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Alert type</dt>
                      <dd className={styles.mono} translate="no">
                        {reviewPackage.alert.alert_type}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Alert source</dt>
                      <dd className={styles.mono} translate="no">
                        {reviewPackage.alert.source}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Alert summary</dt>
                      <dd>{reviewPackage.alert.summary}</dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Alert triggered</dt>
                      <dd className={styles.tabular}>
                        {formatUtcTimestamp(reviewPackage.alert.triggered_at)}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Last seen sequence</dt>
                      <dd className={styles.mono} translate="no">
                        {typeof reviewPackage.alert.last_seen_sequence === 'number'
                          ? String(reviewPackage.alert.last_seen_sequence)
                          : 'null'}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Expected max age (s)</dt>
                      <dd className={styles.mono} translate="no">
                        {typeof reviewPackage.alert.expected_max_age_seconds === 'number'
                          ? String(reviewPackage.alert.expected_max_age_seconds)
                          : 'null'}
                      </dd>
                    </div>
                    <div className={styles.kvRow}>
                      <dt>Accepted model</dt>
                      <dd className={`${styles.mono} ${styles.breakAll}`} translate="no">
                        {reviewPackage.provenance.provider}/{reviewPackage.provenance.model}
                      </dd>
                    </div>
                    {reviewPackage.provenance.totalDeadlineSeconds !== undefined && (
                      <div className={styles.kvRow}>
                        <dt>Total deadline</dt>
                        <dd className={styles.mono} translate="no">
                          {typeof reviewPackage.provenance.totalDeadlineSeconds === 'number'
                            ? `${reviewPackage.provenance.totalDeadlineSeconds}s`
                            : 'null'}
                        </dd>
                      </div>
                    )}
                    {reviewPackage.provenance.elapsedMs !== undefined && (
                      <div className={styles.kvRow}>
                        <dt>Elapsed time</dt>
                        <dd className={styles.mono} translate="no">
                          {typeof reviewPackage.provenance.elapsedMs === 'number'
                            ? formatLatencyMs(reviewPackage.provenance.elapsedMs)
                            : 'null'}
                        </dd>
                      </div>
                    )}
                  </dl>
                  {reviewPackage.provenance.attempts !== undefined && (
                    <div className={styles.attemptRow} data-package-attempts="true">
                      <span className={styles.attemptLabel}>Provider attempts:</span>
                      {reviewPackage.provenance.attempts.length === 0 ? (
                        <span className={styles.evidenceHint}>none recorded</span>
                      ) : (
                        reviewPackage.provenance.attempts.map((attempt, idx) => (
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
                            {attempt.provider}/{attempt.model}: {attempt.status} (error_code=
                            {attempt.error_code === null ? 'null' : attempt.error_code}) ·{' '}
                            {formatLatencyMs(attempt.duration_ms)}
                          </code>
                        ))
                      )}
                    </div>
                  )}
                  <div className={styles.toolCallSection} data-package-tool-calls="true">
                    <span className={styles.attemptLabel}>Tool calls:</span>
                    {reviewPackage.provenance.toolCalls.length === 0 ? (
                      <span className={styles.evidenceHint}>none recorded</span>
                    ) : (
                      <ul className={styles.toolCallList}>
                        {reviewPackage.provenance.toolCalls.map((call, idx) => (
                          <li
                            key={`${call.tool_name}-${call.evidence_ref}-${idx}`}
                            className={styles.toolCallItem}
                            data-tool-call-item="true"
                          >
                            <code
                              className={`${styles.mono} ${styles.attemptChip}`}
                              translate="no"
                            >
                              {call.tool_name} args={JSON.stringify(call.arguments)} →{' '}
                              {call.evidence_ref} ({call.status}) ·{' '}
                              {formatLatencyMs(call.duration_ms)}
                            </code>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </details>
            </article>
          )}

          <div
            id="stage-diagnosis"
            tabIndex={-1}
            className={styles.evidenceCard}
            aria-labelledby="report-findings-title"
          >
            <h3 id="report-findings-title" className={styles.evidenceCardTitle}>
              Root Cause Analysis &amp; Findings
            </h3>
            {reviewPackage && (
              <div className={styles.diagnosisLead}>
                <p className={styles.reportStatement}>
                  <strong>Primary diagnosis:</strong>{' '}
                  {reviewPackage.primaryDiagnosis ??
                    (reviewPackage.schemaVersion === '1'
                      ? 'Not stated separately in schema v1 report — inspect observed findings and alternatives below.'
                      : 'None confirmed from the collected evidence.')}
                </p>
                {reviewPackage.causalChain && reviewPackage.causalChain.length > 0 && (
                  <ol className={styles.causalChainList} aria-label="Causal chain">
                    {reviewPackage.causalChain.map((step) => (
                      <li key={step.id} className={styles.causalChainItem}>
                        <span
                          className={
                            step.status === 'observed'
                              ? styles.kindObserved
                              : step.status === 'inferred'
                                ? styles.kindHypothesis
                                : styles.modeTag
                          }
                        >
                          {step.status}
                        </span>
                        <code className={styles.mono} translate="no">
                          {step.component}
                        </code>
                        <span className={styles.reportSubtext}>{step.description}</span>
                        {renderRefButtons(step.evidence_refs)}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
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

          {reviewPackage && (
            <RemediationRecommendationSection
              pkg={reviewPackage}
              renderRefButtons={renderRefButtons}
            />
          )}

          {activeDecision && (
            <HumanReviewGate
              key={`${report.tracking_id}::${report.investigation_id}`}
              report={report}
              decision={activeDecision}
              disabled={isRunning || isCrossShipmentFailure}
              scopeNotice={
                isCrossShipmentFailure
                  ? `Review controls are locked while showing the previous report for ${report.tracking_id}. The separate request for ${failedTrackingId} failed.`
                  : isSameShipmentStale
                    ? `This decision applies only to the previous completed report (${report.investigation_id.slice(0, 12)}) for ${report.tracking_id}.`
                    : null
              }
              onSaveDecision={handleSaveDecision}
            />
          )}

          <InvestigationTraceCard report={report} usage={reviewPackage?.provenance.usage} />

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
