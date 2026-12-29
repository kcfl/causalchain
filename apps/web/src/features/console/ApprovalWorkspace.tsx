import { useState, type ReactNode } from 'react';
import { formatLatencyMs, formatUtcTimestamp } from '../../lib/format';
import type {
  AnyInvestigationReport,
  DetectionClassification,
  RecommendationStatus,
} from '../../services/api/investigationReport';
import {
  decisionRequiresComment,
  formatReviewDecisionLabel,
  type LocalReviewDecision,
  type ReviewDecisionStatus,
} from './reviewDecision';
import {
  APPROVAL_DECISION_BOUNDARY_NOTE,
  formatClassificationLabel,
  formatSeverityLabel,
  type ReviewPackage,
  type ReviewPackageProvenance,
} from './reviewPackage';
import styles from './ConsolePage.module.css';

function getDecisionBadgeClass(status: ReviewDecisionStatus): string {
  switch (status) {
    case 'approved':
      return styles.statusHealthy;
    case 'rejected':
      return styles.statusDisconnected;
    case 'revision_requested':
      return styles.statusDegraded;
    case 'pending':
      return styles.statusConnecting;
  }
}

function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const reduceMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
}

export function OperatorJourneyRail({
  hasReport,
  isRunning,
  classification,
  recommendationStatus,
  decision,
}: {
  hasReport: boolean;
  isRunning: boolean;
  classification: DetectionClassification | null;
  recommendationStatus: RecommendationStatus | null;
  decision: ReviewDecisionStatus | null;
}) {
  const steps: { id: string; label: string; state: string; detail: string }[] = [
    {
      id: 'stage-alert',
      label: 'Alert',
      state: hasReport ? 'done' : 'idle',
      detail: hasReport ? 'Recorded' : 'Awaiting input',
    },
    {
      id: 'stage-trace',
      label: 'Investigation',
      state: isRunning ? 'active' : hasReport ? 'done' : 'idle',
      detail: isRunning ? 'Running…' : hasReport ? 'Evidence collected' : 'Not started',
    },
    {
      id: 'stage-diagnosis',
      label: 'Diagnosis',
      state: !hasReport ? 'idle' : classification === 'inconclusive' ? 'attention' : 'done',
      detail: !hasReport
        ? 'Pending'
        : classification
          ? formatClassificationLabel(classification)
          : 'Ready',
    },
    {
      id: 'stage-recommendation',
      label: 'Recommendation',
      state: !hasReport
        ? 'idle'
        : recommendationStatus === 'withheld'
          ? 'attention'
          : recommendationStatus === 'proposed'
            ? 'done'
            : 'muted',
      detail: !hasReport
        ? 'Pending'
        : recommendationStatus === 'proposed'
          ? 'Proposed'
          : recommendationStatus === 'withheld'
            ? 'Withheld'
            : 'Check only (v1)',
    },
    {
      id: 'stage-human-review',
      label: 'Human Review',
      state: !hasReport ? 'idle' : decision && decision !== 'pending' ? 'done' : 'attention',
      detail: !hasReport
        ? 'Locked'
        : decision === 'approved'
          ? 'Approved (local)'
          : decision === 'rejected'
            ? 'Rejected (local)'
            : decision === 'revision_requested'
              ? 'Revision (local)'
              : 'Pending review',
    },
  ];

  return (
    <nav className={styles.journeyRail} aria-label="Operator investigation workflow">
      <ol className={styles.journeyList}>
        {steps.map((step, index) => (
          <li key={step.id} className={styles.journeyStep} data-journey-state={step.state}>
            {hasReport ? (
              <button
                type="button"
                className={styles.journeyButton}
                onClick={() => scrollToSection(step.id)}
              >
                <span className={styles.journeyLabel}>
                  {index + 1}. {step.label}
                </span>
                <span className={styles.journeyDetail}>{step.detail}</span>
              </button>
            ) : (
              <div className={styles.journeyStatic}>
                <span className={styles.journeyLabel}>
                  {index + 1}. {step.label}
                </span>
                <span className={styles.journeyDetail}>{step.detail}</span>
              </div>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function IncidentSummaryGrid({ pkg }: { pkg: ReviewPackage }) {
  const durationText =
    pkg.provenance.elapsedMs !== undefined && pkg.provenance.elapsedMs !== null
      ? `${formatLatencyMs(pkg.provenance.elapsedMs)}${
          pkg.provenance.totalDeadlineSeconds
            ? ` / ${pkg.provenance.totalDeadlineSeconds}s budget`
            : ''
        }`
      : 'Unavailable';

  return (
    <div className={styles.summaryGrid} data-incident-summary="true">
      <div className={styles.summaryCell}>
        <span className={styles.summaryLabel}>Classification</span>
        <span className={styles.summaryValue}>
          {formatClassificationLabel(pkg.classification)}
        </span>
        <span className={styles.summaryHint}>
          {pkg.classificationSource === 'derived_from_v1_outcome'
            ? 'Derived from v1 outcome'
            : pkg.approvalPackage
              ? `Package: ${pkg.approvalPackage.status}`
              : 'Verified report'}
        </span>
      </div>
      <div className={styles.summaryCell}>
        <span className={styles.summaryLabel}>Severity / Domain</span>
        <span className={styles.summaryValue}>
          {pkg.severity ? formatSeverityLabel(pkg.severity) : 'Unavailable'}
        </span>
        <span className={styles.summaryHint} translate="no">
          {pkg.failureDomain ?? 'Domain unavailable (v1)'}
        </span>
      </div>
      <div className={styles.summaryCell}>
        <span className={styles.summaryLabel}>Confidence</span>
        <span className={styles.summaryValue}>
          {pkg.confidence ? pkg.confidence : 'Unavailable (v1)'}
        </span>
        <span className={styles.summaryHint}>
          {pkg.confidenceJustification ?? 'Not provided in schema v1'}
        </span>
      </div>
      <div className={styles.summaryCell}>
        <span className={styles.summaryLabel}>
          {pkg.lastObservedStage ? 'Stage / Duration' : 'Duration / Budget'}
        </span>
        <span className={`${styles.summaryValue} ${styles.mono}`} translate="no">
          {pkg.lastObservedStage ??
            (pkg.provenance.elapsedMs !== undefined && pkg.provenance.elapsedMs !== null
              ? formatLatencyMs(pkg.provenance.elapsedMs)
              : 'Unavailable')}
        </span>
        <span className={`${styles.summaryHint} ${styles.tabular}`}>
          {pkg.lastObservedStage
            ? durationText
            : pkg.provenance.totalDeadlineSeconds
              ? `${pkg.provenance.totalDeadlineSeconds}s total budget`
              : 'Budget unavailable'}
        </span>
      </div>
    </div>
  );
}

export function CausalTimelineSection({
  pkg,
  renderRefButtons,
}: {
  pkg: ReviewPackage;
  renderRefButtons: (refs: string[]) => ReactNode;
}) {
  return (
    <article
      id="stage-timeline"
      tabIndex={-1}
      className={styles.evidenceCard}
      aria-labelledby="causal-timeline-title"
      data-causal-timeline="true"
    >
      <div className={styles.sectionHeader}>
        <h3 id="causal-timeline-title" className={styles.evidenceCardTitle}>
          Causal Timeline
        </h3>
        <span className={styles.sectionMeta}>
          {pkg.schemaVersion === '2'
            ? 'Observed evidence timestamps (UTC) + unconfirmed alternatives'
            : 'Derived from observed evidence timestamps (UTC)'}
        </span>
      </div>
      <ol className={styles.timelineList}>
        {pkg.timeline.map((entry) => (
          <li key={entry.id} className={styles.timelineItem} data-timeline-kind={entry.kind}>
            <div className={styles.timelineMeta}>
              <span
                className={
                  entry.kind === 'observed' ? styles.kindObserved : styles.kindHypothesis
                }
              >
                {entry.kind === 'observed' ? 'Observed fact' : 'Hypothesis'}
              </span>
              <span className={`${styles.mono} ${styles.timelineComponent}`} translate="no">
                {entry.component}
              </span>
              <span className={`${styles.groupMeta} ${styles.tabular}`}>
                {entry.timestamp ? formatUtcTimestamp(entry.timestamp) : 'No timestamp'}
              </span>
              {entry.evidenceRefs.length > 0 && renderRefButtons(entry.evidenceRefs)}
            </div>
            <p className={styles.reportStatement}>{entry.summary}</p>
          </li>
        ))}
      </ol>
    </article>
  );
}

export function RemediationRecommendationSection({
  pkg,
  renderRefButtons,
}: {
  pkg: ReviewPackage;
  renderRefButtons: (refs: string[]) => ReactNode;
}) {
  if (pkg.schemaVersion === '1') {
    return (
      <article
        id="stage-recommendation"
        tabIndex={-1}
        className={styles.evidenceCard}
        aria-labelledby="recommendation-title"
        data-recommendation-state="unavailable_v1"
      >
        <div className={styles.findingHeader}>
          <h3 id="recommendation-title" className={styles.evidenceCardTitle}>
            Remediation Recommendation
          </h3>
          <span className={styles.modeTag}>Not in schema v1</span>
        </div>
        <p className={styles.reportSubtext}>
          This schema v1 report does not include a structured remediation package. Review the
          read-only verification step in <strong>Proposed Human Check</strong> above — no
          infrastructure changes are proposed or executed.
        </p>
      </article>
    );
  }

  const recStatus = pkg.recommendationStatus ?? 'withheld';
  const rec = pkg.recommendation;

  return (
    <article
      id="stage-recommendation"
      tabIndex={-1}
      className={styles.evidenceCard}
      aria-labelledby="recommendation-title"
      data-recommendation-state={recStatus}
    >
      <div className={styles.findingHeader}>
        <h3 id="recommendation-title" className={styles.evidenceCardTitle}>
          Remediation Recommendation
        </h3>
        <div className={styles.findingBadgeRow}>
          <span
            className={`${styles.statusBadge} ${
              recStatus === 'proposed' ? styles.statusDegraded : styles.statusStale
            }`}
          >
            {recStatus === 'proposed' ? 'Proposed · Not executed' : 'Recommendation withheld'}
          </span>
          {rec && renderRefButtons(rec.evidence_refs)}
        </div>
      </div>

      {recStatus === 'withheld' && (
        <div className={styles.uncertaintyBox} role="note">
          <h4 className={styles.uncertaintyTitle}>Why recommendation was withheld</h4>
          <p className={styles.reportStatement}>
            {pkg.withheldReason ?? 'Insufficient verified evidence to propose remediation safely.'}
          </p>
        </div>
      )}

      {rec && (
        <div className={styles.recGrid}>
          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>
              Proposed Remediation (Human-Executed Only)
            </h4>
            <p className={styles.reportStatement}>{rec.proposed_remediation}</p>
            <p className={styles.reportSubtext}>
              <strong>Justification:</strong> {rec.justification}
            </p>
            <h5 className={styles.subHeading}>Ordered Steps</h5>
            <ol className={styles.packageCompactList}>
              {rec.ordered_steps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
          </div>

          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Impact, Prerequisites &amp; Risks</h4>
            <p className={styles.reportSubtext}>
              <strong>Expected impact:</strong> {rec.impact}
            </p>
            <p className={styles.reportSubtext}>
              <strong>Affected components:</strong>{' '}
              {rec.affected_components.map((c, idx) => (
                <span key={c}>
                  {idx > 0 ? ', ' : ''}
                  <code className={styles.mono} translate="no">
                    {c}
                  </code>
                </span>
              ))}
            </p>
            {rec.prerequisites.length > 0 && (
              <>
                <h5 className={styles.subHeading}>Prerequisites</h5>
                <ul className={styles.packageCompactList}>
                  {rec.prerequisites.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </>
            )}
            <h5 className={styles.subHeading}>Risks &amp; Mitigations</h5>
            <ul className={styles.packageCompactList}>
              {rec.risks_and_mitigations.map((item, idx) => (
                <li key={idx}>
                  <strong>{item.risk}</strong> — {item.mitigation}
                </li>
              ))}
            </ul>
          </div>

          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Validation Checks (Read-Only)</h4>
            <ul className={styles.packageCompactList}>
              {rec.validation_checks.map((item, idx) => (
                <li key={idx}>
                  <code className={styles.mono} translate="no">
                    {item.check}
                  </code>{' '}
                  — <strong>Success:</strong> {item.success_criteria}{' '}
                  <span className={styles.modeTag}>read_only</span>
                </li>
              ))}
            </ul>
          </div>

          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Rollback Conditions &amp; Procedure</h4>
            <ul className={styles.packageCompactList}>
              {rec.rollback_conditions.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
            <h5 className={styles.subHeading}>Proposed Rollback Steps</h5>
            <ol className={styles.packageCompactList}>
              {rec.rollback_procedure.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ol>
          </div>
        </div>
      )}

      <p className={styles.evidenceHint}>
        {pkg.approvalPackage ? (
          <>
            Approval package{' '}
            <code className={styles.mono} translate="no">
              {pkg.approvalPackage.package_id}
            </code>{' '}
            · status{' '}
            <code className={styles.mono} translate="no">
              {pkg.approvalPackage.status}
            </code>{' '}
            · <code className={styles.mono}>human_approval_required=true</code> ·{' '}
            <code className={styles.mono}>execution_allowed=false</code>.
          </>
        ) : (
          <>
            Human approval required outside CausalChain.{' '}
            <code className={styles.mono}>execution_allowed=false</code>.
          </>
        )}
      </p>
    </article>
  );
}

export function HumanReviewGate({
  report,
  decision,
  canApprove,
  disabled,
  scopeNotice,
  onSaveDecision,
}: {
  report: AnyInvestigationReport;
  decision: LocalReviewDecision;
  canApprove: boolean;
  disabled: boolean;
  scopeNotice: string | null;
  onSaveDecision: (next: LocalReviewDecision) => boolean;
}) {
  const defaultChoice: ReviewDecisionStatus = canApprove ? 'approved' : 'revision_requested';
  const [selected, setSelected] = useState<ReviewDecisionStatus>(
    decision.decision === 'pending' || (!canApprove && decision.decision === 'approved')
      ? defaultChoice
      : decision.decision,
  );
  const [comment, setComment] = useState(decision.comment);
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const handleRequestConfirm = () => {
    if (disabled) return;
    if (!canApprove && selected === 'approved') {
      setValidationError(
        'Withheld or missing recommendations cannot be approved. Reject or request revision with a comment.',
      );
      return;
    }
    if (decisionRequiresComment(selected) && comment.trim().length === 0) {
      setValidationError(
        `Add a reviewer comment explaining why you chose ${formatReviewDecisionLabel(selected)}.`,
      );
      return;
    }
    setValidationError(null);
    setPendingConfirm(true);
  };

  const handleConfirm = () => {
    if (!canApprove && selected === 'approved') {
      setPendingConfirm(false);
      setValidationError(
        'Withheld or missing recommendations cannot be approved. Reject or request revision with a comment.',
      );
      return;
    }
    const saved = onSaveDecision({
      decision: selected,
      comment: comment.trim(),
      decidedAt: new Date().toISOString(),
      persistence: 'local_only',
      trackingId: report.tracking_id,
      investigationId: report.investigation_id,
    });
    setPendingConfirm(false);
    setStorageNotice(
      saved
        ? `Recorded locally for ${report.tracking_id} (${report.investigation_id.slice(0, 12)}). Not persisted to server.`
        : 'Recorded in memory for this view only; browser local storage was unavailable.',
    );
  };

  const handleReset = () => {
    const saved = onSaveDecision({
      decision: 'pending',
      comment: '',
      decidedAt: null,
      persistence: 'local_only',
      trackingId: report.tracking_id,
      investigationId: report.investigation_id,
    });
    setSelected(defaultChoice);
    setComment('');
    setPendingConfirm(false);
    setValidationError(null);
    setStorageNotice(
      saved
        ? 'Decision reset to pending review (local-only).'
        : 'Reset for this view only. The saved decision may reappear after a reload.',
    );
  };

  const options: { value: ReviewDecisionStatus; label: string; hint: string; blocked?: boolean }[] = [
    {
      value: 'approved',
      label: 'Approve recommendation',
      hint: canApprove
        ? 'Human concurs with the documented next step or proposal.'
        : 'Unavailable because the recommendation was withheld or absent.',
      blocked: !canApprove,
    },
    {
      value: 'rejected',
      label: 'Reject recommendation',
      hint: 'Human declines the recommendation (comment required).',
    },
    {
      value: 'revision_requested',
      label: 'Request revision',
      hint: 'More evidence or clarification is needed (comment required).',
    },
  ];

  return (
    <article
      id="stage-human-review"
      tabIndex={-1}
      className={styles.reviewGateCard}
      aria-labelledby="human-review-title"
      data-human-review-gate={decision.decision}
      data-review-persistence="local_only"
    >
      <div className={styles.findingHeader}>
        <div className={styles.findingBadgeRow}>
          <h3 id="human-review-title" className={styles.evidenceCardTitle}>
            Human Review Gate
          </h3>
          <span
            className={`${styles.statusBadge} ${getDecisionBadgeClass(decision.decision)}`}
            data-review-status={decision.decision}
          >
            {formatReviewDecisionLabel(decision.decision)}
          </span>
          <span className={styles.modeTag}>Local-only · Not persisted to server</span>
        </div>
        {decision.decidedAt && (
          <span className={`${styles.sectionMeta} ${styles.tabular}`}>
            Recorded (UTC): {formatUtcTimestamp(decision.decidedAt)}
          </span>
        )}
      </div>

      <p className={styles.boundaryBanner} role="note">
        <strong>Decision record only:</strong> {APPROVAL_DECISION_BOUNDARY_NOTE}
      </p>

      {scopeNotice && (
        <p className={styles.packageWarning} role="note">
          {scopeNotice}
        </p>
      )}

      {!canApprove && (
        <p className={styles.packageWarning} role="note" data-withheld-approval-lock="true">
          Recommendation is withheld or absent — approval is disabled. Use Reject or Request
          revision with a comment.
        </p>
      )}

      <fieldset className={styles.reviewFieldset} disabled={disabled}>
        <legend className={styles.evidenceLabel}>
          Review decision for{' '}
          <code className={styles.mono} translate="no">
            {report.tracking_id}
          </code>{' '}
          (
          <code className={styles.mono} translate="no">
            {report.investigation_id.slice(0, 12)}
          </code>
          )
        </legend>

        <div className={styles.decisionGrid}>
          {options.map((option) => (
            <label
              key={option.value}
              className={`${styles.decisionOption} ${
                selected === option.value ? styles.decisionOptionSelected : ''
              } ${option.blocked ? styles.decisionOptionDisabled : ''}`}
            >
              <input
                type="radio"
                name={`review-decision-${report.investigation_id}`}
                value={option.value}
                checked={selected === option.value}
                disabled={disabled || Boolean(option.blocked)}
                onChange={() => {
                  if (option.blocked) return;
                  setSelected(option.value);
                  setPendingConfirm(false);
                  if (validationError) setValidationError(null);
                }}
              />
              <span className={styles.decisionOptionText}>
                <strong>{option.label}</strong>
                <span>{option.hint}</span>
              </span>
            </label>
          ))}
        </div>

        <div className={styles.evidenceInputGroup}>
          <label
            htmlFor={`reviewer-comment-${report.investigation_id}`}
            className={styles.evidenceLabel}
          >
            Reviewer comments {decisionRequiresComment(selected) ? '(required)' : '(optional)'}
          </label>
          <textarea
            id={`reviewer-comment-${report.investigation_id}`}
            className={styles.reviewTextarea}
            rows={3}
            maxLength={1000}
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
              setPendingConfirm(false);
              if (validationError) setValidationError(null);
            }}
            placeholder="Record rationale, missing checks, or conditions for your decision…"
          />
          {validationError && (
            <p className={styles.evidenceError} role="alert">
              {validationError}
            </p>
          )}
        </div>

        {!pendingConfirm ? (
          <div className={styles.reportFormActions}>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={handleRequestConfirm}
              disabled={disabled}
            >
              Record review decision…
            </button>
            {decision.decision !== 'pending' && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={handleReset}
                disabled={disabled}
              >
                Reset to pending
              </button>
            )}
          </div>
        ) : (
          <div
            className={styles.confirmBox}
            role="region"
            aria-label="Confirm human review decision"
            data-review-confirm="true"
          >
            <p className={styles.reportStatement}>
              Confirm local decision: <strong>{formatReviewDecisionLabel(selected)}</strong> for{' '}
              <code className={styles.mono} translate="no">
                {report.tracking_id}
              </code>{' '}
              (investigation{' '}
              <code className={styles.mono} translate="no">
                {report.investigation_id.slice(0, 12)}
              </code>
              )?
            </p>
            {comment.trim() && (
              <p className={styles.reportSubtext}>
                <strong>Comment:</strong> {comment.trim()}
              </p>
            )}
            <p className={styles.evidenceHint}>
              This saves a local-only decision included in exported JSON/Markdown packages. No
              server state or investigated infrastructure is modified.
            </p>
            <div className={styles.reportFormActions}>
              <button type="button" className={styles.primaryButton} onClick={handleConfirm}>
                Confirm decision
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setPendingConfirm(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {storageNotice && (
        <p className={styles.exportConfirm} role="status" aria-live="polite">
          {storageNotice}
        </p>
      )}
    </article>
  );
}

function formatTokenValue(value: number | null | undefined): string {
  return typeof value === 'number' ? String(value) : 'Unavailable';
}

export function InvestigationTraceCard({ provenance }: { provenance: ReviewPackageProvenance }) {
  const usage = provenance.usage;
  const reported = Boolean(usage?.tokensReported);
  const attemptsWithTokens = (provenance.attempts ?? []).filter(
    (a) =>
      'prompt_tokens' in a &&
      (a.prompt_tokens !== null || a.completion_tokens !== null || a.total_tokens !== null),
  );

  return (
    <article
      id="stage-trace"
      tabIndex={-1}
      className={styles.evidenceCard}
      aria-labelledby="trace-heading"
      data-investigation-trace="true"
    >
      <div className={styles.findingHeader}>
        <h3 id="trace-heading" className={styles.evidenceCardTitle}>
          Investigation Trace &amp; Usage
        </h3>
        <span className={styles.sectionMeta}>
          Model:{' '}
          <code className={styles.mono} translate="no">
            {provenance.provider}/{provenance.model}
          </code>
        </span>
      </div>

      <div className={styles.evidenceColumns}>
        <div className={styles.packageBlock}>
          <h4 className={styles.packageBlockTitle}>
            Tool Calls ({provenance.toolCalls.length})
          </h4>
          <ul className={styles.toolCallList}>
            {provenance.toolCalls.map((call, idx) => (
              <li
                key={`${call.tool_name}-${call.evidence_ref}-${idx}`}
                className={styles.toolCallItem}
              >
                <code className={`${styles.mono} ${styles.attemptChip}`} translate="no">
                  {call.tool_name} args={JSON.stringify(call.arguments)} → {call.evidence_ref} (
                  {call.status}) · {formatLatencyMs(call.duration_ms)}
                </code>
              </li>
            ))}
          </ul>
        </div>

        <div className={styles.packageBlock}>
          <h4 className={styles.packageBlockTitle}>Reported Token Usage</h4>
          <dl className={styles.kvList}>
            <div className={styles.kvRow}>
              <dt>Prompt tokens</dt>
              <dd className={styles.mono} data-token-prompt="true">
                {formatTokenValue(usage?.promptTokens)}
              </dd>
            </div>
            <div className={styles.kvRow}>
              <dt>Completion tokens</dt>
              <dd className={styles.mono} data-token-completion="true">
                {formatTokenValue(usage?.completionTokens)}
              </dd>
            </div>
            <div className={styles.kvRow}>
              <dt>Total tokens</dt>
              <dd className={styles.mono} data-token-total="true">
                {formatTokenValue(usage?.totalTokens)}
              </dd>
            </div>
          </dl>
          {attemptsWithTokens.length > 0 && !reported && (
            <ul className={styles.toolCallList} aria-label="Per-attempt token usage">
              {attemptsWithTokens.map((attempt, idx) => (
                <li key={`${attempt.provider}-${attempt.model}-${idx}`} className={styles.toolCallItem}>
                  <code className={`${styles.mono} ${styles.attemptChip}`} translate="no">
                    {attempt.provider}/{attempt.model} ({attempt.status}): prompt=
                    {formatTokenValue('prompt_tokens' in attempt ? attempt.prompt_tokens : null)},
                    completion=
                    {formatTokenValue(
                      'completion_tokens' in attempt ? attempt.completion_tokens : null,
                    )}
                    , total={formatTokenValue('total_tokens' in attempt ? attempt.total_tokens : null)}
                  </code>
                </li>
              ))}
            </ul>
          )}
          <p className={styles.evidenceHint}>
            {reported
              ? 'Provider-reported token counts.'
              : 'Aggregate total incomplete or unavailable — null values are never coerced to zero.'}
          </p>
        </div>
      </div>
    </article>
  );
}
