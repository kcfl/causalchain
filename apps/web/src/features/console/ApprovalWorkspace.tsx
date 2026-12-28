import { useState, type ReactNode } from 'react';
import { formatLatencyMs, formatUtcTimestamp } from '../../lib/format';
import type {
  AnyInvestigationReport,
  InvestigationClassification,
  RemediationRecommendationV2,
  TokenUsage,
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
  recommendation,
  decision,
}: {
  hasReport: boolean;
  isRunning: boolean;
  classification: InvestigationClassification | null;
  recommendation: RemediationRecommendationV2 | null;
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
      state: !hasReport
        ? 'idle'
        : classification === 'inconclusive'
          ? 'attention'
          : 'done',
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
        : recommendation?.status === 'withheld'
          ? 'attention'
          : recommendation
            ? 'done'
            : 'muted',
      detail: !hasReport
        ? 'Pending'
        : !recommendation
          ? 'Check only (v1)'
          : recommendation.status === 'proposed'
            ? 'Proposed'
            : recommendation.status === 'withheld'
              ? 'Withheld'
              : 'Not needed',
    },
    {
      id: 'stage-human-review',
      label: 'Human Review',
      state: !hasReport
        ? 'idle'
        : decision && decision !== 'pending'
          ? 'done'
          : 'attention',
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
  const confidenceText = pkg.confidence
    ? `${pkg.confidence.level}${pkg.confidence.score !== null ? ` (${Math.round(pkg.confidence.score * 100)}%)` : ''}`
    : 'Unavailable (v1 report)';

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
        {pkg.classificationSource === 'derived_from_v1_outcome' && (
          <span className={styles.summaryHint}>Derived from v1 outcome</span>
        )}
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
        <span className={styles.summaryValue}>{confidenceText}</span>
        <span className={styles.summaryHint}>
          {pkg.confidence ? pkg.confidence.explanation : 'Not provided in schema v1'}
        </span>
      </div>
      <div className={styles.summaryCell}>
        <span className={styles.summaryLabel}>Stage / Duration</span>
        <span className={`${styles.summaryValue} ${styles.mono}`} translate="no">
          {pkg.lastObservedStage}
        </span>
        <span className={`${styles.summaryHint} ${styles.tabular}`}>{durationText}</span>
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
            ? 'Reported timeline events (UTC)'
            : 'Derived from observed evidence timestamps (UTC)'}
        </span>
      </div>
      <ol className={styles.timelineList}>
        {pkg.timeline.map((entry) => (
          <li
            key={entry.id}
            className={styles.timelineItem}
            data-timeline-kind={entry.kind}
          >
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
  const rec = pkg.recommendation;

  if (!rec) {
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

  return (
    <article
      id="stage-recommendation"
      tabIndex={-1}
      className={styles.evidenceCard}
      aria-labelledby="recommendation-title"
      data-recommendation-state={rec.status}
    >
      <div className={styles.findingHeader}>
        <h3 id="recommendation-title" className={styles.evidenceCardTitle}>
          Remediation Recommendation
        </h3>
        <div className={styles.findingBadgeRow}>
          <span
            className={`${styles.statusBadge} ${
              rec.status === 'proposed'
                ? styles.statusDegraded
                : rec.status === 'withheld'
                  ? styles.statusStale
                  : styles.statusHealthy
            }`}
          >
            {rec.status === 'proposed'
              ? 'Proposed · Not executed'
              : rec.status === 'withheld'
                ? 'Recommendation withheld'
                : 'No remediation needed'}
          </span>
          {renderRefButtons(rec.evidence_refs)}
        </div>
      </div>

      {rec.status === 'withheld' && (
        <div className={styles.uncertaintyBox} role="note">
          <h4 className={styles.uncertaintyTitle}>Why recommendation was withheld</h4>
          <p className={styles.reportStatement}>
            {rec.withheld_reason ?? 'Insufficient verified evidence to propose remediation safely.'}
          </p>
        </div>
      )}

      {rec.status === 'not_needed' && (
        <p className={styles.reportStatement}>{rec.justification}</p>
      )}

      {rec.status === 'proposed' && (
        <div className={styles.recGrid}>
          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Proposed Actions (Human-Executed Only)</h4>
            <ol className={styles.reportList}>
              {rec.proposed_actions.map((action) => (
                <li key={action.id} className={styles.reportItem}>
                  <div className={styles.reportItemHeader}>
                    <strong className={styles.reportStatement}>{action.title}</strong>
                    <code className={styles.groupMeta} translate="no">
                      {action.target_component}
                    </code>
                  </div>
                  <p className={styles.reportSubtext}>{action.description}</p>
                  {action.read_only_instruction && (
                    <p className={styles.reportSubtext}>
                      <strong>Read-only reference:</strong>{' '}
                      <code className={styles.mono}>{action.read_only_instruction}</code>
                    </p>
                  )}
                </li>
              ))}
            </ol>
            <p className={styles.reportSubtext}>
              <strong>Justification:</strong> {rec.justification}
            </p>
          </div>

          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Impact, Prerequisites &amp; Risks</h4>
            <p className={styles.reportSubtext}>
              <strong>Expected impact:</strong> {rec.expected_impact || 'Unavailable'}
            </p>
            <p className={styles.reportSubtext}>
              <strong>Affected components:</strong>{' '}
              {rec.affected_components.length > 0 ? (
                rec.affected_components.map((c, idx) => (
                  <span key={c}>
                    {idx > 0 ? ', ' : ''}
                    <code className={styles.mono} translate="no">
                      {c}
                    </code>
                  </span>
                ))
              ) : (
                'None listed'
              )}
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
            {rec.risks_and_mitigations.length > 0 && (
              <>
                <h5 className={styles.subHeading}>Risks &amp; Mitigations</h5>
                <ul className={styles.packageCompactList}>
                  {rec.risks_and_mitigations.map((item, idx) => (
                    <li key={idx}>
                      <strong>{item.risk}</strong> — {item.mitigation}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Validation Checklist &amp; Success Criteria</h4>
            {rec.validation_checklist.length > 0 ? (
              <ul className={styles.packageCompactList}>
                {rec.validation_checklist.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className={styles.evidenceHint}>No validation steps listed.</p>
            )}
            {rec.success_criteria.length > 0 && (
              <>
                <h5 className={styles.subHeading}>Success Criteria</h5>
                <ul className={styles.packageCompactList}>
                  {rec.success_criteria.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </>
            )}
          </div>

          <div className={styles.recBlock}>
            <h4 className={styles.packageBlockTitle}>Rollback Conditions &amp; Procedure</h4>
            {rec.rollback_conditions.length > 0 ? (
              <ul className={styles.packageCompactList}>
                {rec.rollback_conditions.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className={styles.evidenceHint}>No rollback conditions listed.</p>
            )}
            {rec.rollback_procedure.length > 0 && (
              <>
                <h5 className={styles.subHeading}>Proposed Rollback Steps</h5>
                <ol className={styles.packageCompactList}>
                  {rec.rollback_procedure.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ol>
              </>
            )}
          </div>
        </div>
      )}

      <p className={styles.evidenceHint}>
        Human approval required outside CausalChain. Automated execution status:{' '}
        <code className={styles.mono}>executed=false</code>.
      </p>
    </article>
  );
}

export function HumanReviewGate({
  report,
  decision,
  disabled,
  scopeNotice,
  onSaveDecision,
}: {
  report: AnyInvestigationReport;
  decision: LocalReviewDecision;
  disabled: boolean;
  scopeNotice: string | null;
  onSaveDecision: (next: LocalReviewDecision) => boolean;
}) {
  const [selected, setSelected] = useState<ReviewDecisionStatus>(
    decision.decision === 'pending' ? 'approved' : decision.decision,
  );
  const [comment, setComment] = useState(decision.comment);
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const handleRequestConfirm = () => {
    if (disabled) return;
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
    onSaveDecision({
      decision: 'pending',
      comment: '',
      decidedAt: null,
      persistence: 'local_only',
      trackingId: report.tracking_id,
      investigationId: report.investigation_id,
    });
    setSelected('approved');
    setComment('');
    setPendingConfirm(false);
    setValidationError(null);
    setStorageNotice('Decision reset to pending review (local-only).');
  };

  const options: { value: ReviewDecisionStatus; label: string; hint: string }[] = [
    {
      value: 'approved',
      label: 'Approve recommendation',
      hint: 'Human concurs with the documented next step or proposal.',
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

      <fieldset className={styles.reviewFieldset} disabled={disabled}>
        <legend className={styles.evidenceLabel}>
          Review decision for{' '}
          <code className={styles.mono} translate="no">
            {report.tracking_id}
          </code>{' '}
          (<code className={styles.mono} translate="no">{report.investigation_id.slice(0, 12)}</code>)
        </legend>

        <div className={styles.decisionGrid}>
          {options.map((option) => (
            <label
              key={option.value}
              className={`${styles.decisionOption} ${
                selected === option.value ? styles.decisionOptionSelected : ''
              }`}
            >
              <input
                type="radio"
                name={`review-decision-${report.investigation_id}`}
                value={option.value}
                checked={selected === option.value}
                onChange={() => {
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
          <label htmlFor={`reviewer-comment-${report.investigation_id}`} className={styles.evidenceLabel}>
            Reviewer comments{' '}
            {decisionRequiresComment(selected) ? '(required)' : '(optional)'}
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
              Confirm local decision:{' '}
              <strong>{formatReviewDecisionLabel(selected)}</strong> for{' '}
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

export function InvestigationTraceCard({
  report,
  usage,
}: {
  report: AnyInvestigationReport;
  usage: TokenUsage | null | undefined;
}) {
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
            {report.model.provider}/{report.model.model}
          </code>
        </span>
      </div>

      <div className={styles.evidenceColumns}>
        <div className={styles.packageBlock}>
          <h4 className={styles.packageBlockTitle}>Tool Calls ({report.model.tool_calls.length})</h4>
          <ul className={styles.toolCallList}>
            {report.model.tool_calls.map((call, idx) => (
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
                {usage ? formatTokenValue(usage.prompt_tokens) : 'Unavailable'}
              </dd>
            </div>
            <div className={styles.kvRow}>
              <dt>Completion tokens</dt>
              <dd className={styles.mono} data-token-completion="true">
                {usage ? formatTokenValue(usage.completion_tokens) : 'Unavailable'}
              </dd>
            </div>
            <div className={styles.kvRow}>
              <dt>Total tokens</dt>
              <dd className={styles.mono} data-token-total="true">
                {usage ? formatTokenValue(usage.total_tokens) : 'Unavailable'}
              </dd>
            </div>
          </dl>
          <p className={styles.evidenceHint}>
            {usage
              ? 'Values reported by the investigator response.'
              : 'Token usage was not reported by the backend for this run.'}
          </p>
        </div>
      </div>
    </article>
  );
}
