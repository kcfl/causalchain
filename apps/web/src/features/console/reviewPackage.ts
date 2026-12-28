import { formatLatencyMs, formatUtcTimestamp } from '../../lib/format';
import {
  formatCitationValue,
  formatOutcomeLabel,
  isInvestigationReportV2,
  resolveFieldCitation,
  type AlternativeExplanation,
  type AnyInvestigationReport,
  type CausalChainStepV2,
  type ConfidenceAssessment,
  type EvidenceRecord,
  type IncidentSeverity,
  type InvestigationClassification,
  type ModelAttemptRecord,
  type NextHumanCheck,
  type RemediationRecommendationV2,
  type SafetyBoundary,
  type StaleTrackingAlert,
  type TokenUsage,
  type ToolCallRecord,
} from '../../services/api/investigationReport';
import {
  createPendingReviewDecision,
  formatReviewDecisionLabel,
  type LocalReviewDecision,
} from './reviewDecision';

export interface ReviewPackageCitation {
  raw: string;
  label: string;
  found: boolean;
  displayValue: string;
}

export interface ReviewPackageFinding {
  id: string;
  certainty: 'observed' | 'uncertain';
  statement: string;
  evidenceRefs: string[];
  citations: ReviewPackageCitation[];
}

export interface ReviewPackageObservationTime {
  refId: string;
  observedAt: string;
  collectedAt: string;
}

export interface ReviewPackageTimelineEntry {
  id: string;
  timestamp: string | null;
  component: string;
  kind: 'observed' | 'hypothesis';
  summary: string;
  evidenceRefs: string[];
}

export interface ReviewPackageProvenance {
  provider: string;
  model: string;
  toolCalls: ToolCallRecord[];
  attempts?: ModelAttemptRecord[];
  totalDeadlineSeconds?: number | null;
  elapsedMs?: number | null;
  usage?: TokenUsage | null;
}

export interface ReviewPackage {
  filename: string;
  jsonFilename: string;
  schemaVersion: '1' | '2';
  trackingId: string;
  shipmentId: string | null;
  investigationId: string;
  outcomeLabel: string;
  lastObservedStage: string;
  classification: InvestigationClassification;
  classificationSource: 'v2_report' | 'derived_from_v1_outcome';
  severity: IncidentSeverity | null;
  failureDomain: string | null;
  confidence: ConfidenceAssessment | null;
  primaryDiagnosis: string | null;
  causalChain: CausalChainStepV2[] | null;
  timeline: ReviewPackageTimelineEntry[];
  recommendation: RemediationRecommendationV2 | null;
  alert: StaleTrackingAlert;
  provenance: ReviewPackageProvenance;
  generatedAt: string;
  observationTimes: ReviewPackageObservationTime[];
  findings: ReviewPackageFinding[];
  citedEvidence: EvidenceRecord[];
  uncitedEvidenceCount: number;
  unresolvedExplanations: AlternativeExplanation[];
  uncertaintyNotes: string[];
  nextReadOnlyCheck: NextHumanCheck;
  remediationProposalNote: string;
  reviewDecision: LocalReviewDecision;
  safety: SafetyBoundary;
}

export const NO_REMEDIATION_PROPOSAL_NOTE =
  'None — this read-only investigation suggests a verification step only and does not propose, approve, or execute any remediation.';

export const APPROVAL_DECISION_BOUNDARY_NOTE =
  'Approval records a human decision only. CausalChain does not execute fixes, apply changes, restart workers, or modify investigated infrastructure.';

function sanitizeFilenameSegment(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9._-]/g, '-') || 'unknown';
}

function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

function inlineCode(text: string): string {
  const clean = singleLine(text);
  let fence = '`';
  while (clean.includes(fence)) {
    fence += '`';
  }
  const padded = clean.startsWith('`') || clean.endsWith('`') ? ` ${clean} ` : clean;
  return `${fence}${padded}${fence}`;
}

export function buildReviewPackageFilename(report: AnyInvestigationReport): string {
  const tracking = sanitizeFilenameSegment(report.tracking_id);
  const invShort = sanitizeFilenameSegment(report.investigation_id).slice(0, 12);
  return `causalchain-review-${tracking}-${invShort}.md`;
}

export function buildApprovalPackageJsonFilename(report: AnyInvestigationReport): string {
  const tracking = sanitizeFilenameSegment(report.tracking_id);
  const invShort = sanitizeFilenameSegment(report.investigation_id).slice(0, 12);
  return `causalchain-approval-${tracking}-${invShort}.json`;
}

function deriveClassificationFromV1(report: AnyInvestigationReport): InvestigationClassification {
  switch (report.outcome) {
    case 'caught_up':
      return 'false_alarm';
    case 'insufficient_evidence':
      return 'inconclusive';
    case 'awaiting_publication':
    case 'publication_failed':
    case 'published_projection_trailing':
      return 'incident';
  }
}

export function formatClassificationLabel(classification: InvestigationClassification): string {
  switch (classification) {
    case 'incident':
      return 'Incident';
    case 'false_alarm':
      return 'False alarm';
    case 'inconclusive':
      return 'Inconclusive';
  }
}

export function formatSeverityLabel(severity: IncidentSeverity | null): string {
  if (!severity) return 'Unavailable';
  switch (severity) {
    case 'low':
      return 'Low';
    case 'medium':
      return 'Medium';
    case 'high':
      return 'High';
    case 'critical':
      return 'Critical';
    case 'unknown':
      return 'Unknown';
  }
}

function deriveTimeline(report: AnyInvestigationReport): ReviewPackageTimelineEntry[] {
  if (isInvestigationReportV2(report) && report.timeline && report.timeline.length > 0) {
    const entries: ReviewPackageTimelineEntry[] = report.timeline.map((item) => ({
      id: item.id,
      timestamp: item.timestamp,
      component: item.component,
      kind: item.kind,
      summary: item.summary,
      evidenceRefs: item.evidence_refs,
    }));
    return entries.sort((a, b) => Date.parse(a.timestamp!) - Date.parse(b.timestamp!));
  }

  const observed: ReviewPackageTimelineEntry[] = [
    {
      id: 'tl-alert',
      timestamp: report.alert.triggered_at,
      component: report.alert.source,
      kind: 'observed',
      summary: `Alert triggered (${report.alert.alert_type}): ${report.alert.summary}`,
      evidenceRefs: [],
    },
  ];

  for (const rec of report.evidence) {
    const d = rec.data;
    if (d?.accepted) {
      observed.push({
        id: `tl-${rec.ref_id}-accepted-occurred`,
        timestamp: d.accepted.occurred_at,
        component: 'scanner',
        kind: 'observed',
        summary: `Scan #${d.accepted.sequence} (${d.accepted.event_type}) occurred at ${d.accepted.facility_id}.`,
        evidenceRefs: [rec.ref_id],
      });
      if (d.accepted.outbox?.published_at) {
        observed.push({
          id: `tl-${rec.ref_id}-outbox-published`,
          timestamp: d.accepted.outbox.published_at,
          component: 'outbox-publisher',
          kind: 'observed',
          summary: `Outbox record for scan #${d.accepted.sequence} marked ${d.accepted.outbox.status}.`,
          evidenceRefs: [rec.ref_id],
        });
      }
    }
    if (d?.projection) {
      observed.push({
        id: `tl-${rec.ref_id}-projected`,
        timestamp: d.projection.projected_at,
        component: 'tracking-worker',
        kind: 'observed',
        summary: `Projection updated to scan #${d.projection.sequence} (${d.projection.event_type} at ${d.projection.facility_id}).`,
        evidenceRefs: [rec.ref_id],
      });
    }
    observed.push({
      id: `tl-${rec.ref_id}-observed`,
      timestamp: rec.observed_at,
      component: 'tracking-evidence-api',
      kind: 'observed',
      summary: `Evidence ${rec.ref_id} returned ${rec.status}${
        rec.http_status !== null ? ` (HTTP ${rec.http_status})` : ''
      }${rec.error_code ? ` · ${rec.error_code}` : ''}.`,
      evidenceRefs: [rec.ref_id],
    });
  }

  observed.push({
    id: 'tl-report-generated',
    timestamp: report.generated_at,
    component: 'investigator',
    kind: 'observed',
    summary: `Report generated with outcome ${formatOutcomeLabel(report.outcome)} (stage: ${report.last_observed_stage}).`,
    evidenceRefs: [],
  });

  observed.sort((a, b) => Date.parse(a.timestamp!) - Date.parse(b.timestamp!));

  const hypotheses: ReviewPackageTimelineEntry[] = report.alternative_explanations.map((alt) => ({
    id: `tl-hyp-${alt.id}`,
    timestamp: null,
    component: 'unconfirmed',
    kind: 'hypothesis',
    summary: `${alt.id}: ${alt.explanation}`,
    evidenceRefs: alt.evidence_refs,
  }));

  return [...observed, ...hypotheses];
}

export function buildReviewPackage(
  report: AnyInvestigationReport,
  reviewDecision?: LocalReviewDecision,
): ReviewPackage {
  let shipmentId: string | null = null;
  for (const rec of report.evidence) {
    if (rec.data === null) continue;
    if (rec.data.tracking_id !== report.tracking_id) {
      throw new Error(
        `Refusing to build review package: evidence ${rec.ref_id} belongs to ${rec.data.tracking_id}, not ${report.tracking_id}.`,
      );
    }
    if (shipmentId === null) {
      shipmentId = rec.data.shipment_id;
    } else if (shipmentId !== rec.data.shipment_id) {
      throw new Error(
        `Refusing to build review package: evidence ${rec.ref_id} has a conflicting shipment ID.`,
      );
    }
  }

  if (
    reviewDecision &&
    (reviewDecision.trackingId !== report.tracking_id ||
      reviewDecision.investigationId !== report.investigation_id)
  ) {
    throw new Error(
      `Refusing to attach review decision from ${reviewDecision.trackingId} (${reviewDecision.investigationId}) to ${report.tracking_id} (${report.investigation_id}).`,
    );
  }

  const citedRefSet = new Set<string>();
  const findings: ReviewPackageFinding[] = report.findings.map((finding) => {
    for (const ref of finding.evidence_refs) citedRefSet.add(ref);
    const citations = finding.field_paths.map((raw) => {
      const resolved = resolveFieldCitation(raw, finding.evidence_refs, report.evidence);
      return {
        raw,
        label: resolved.refId && resolved.path ? `${resolved.refId}:${resolved.path}` : raw,
        found: resolved.found,
        displayValue: resolved.found
          ? formatCitationValue(resolved.value)
          : (resolved.error ?? 'not found'),
      };
    });
    return {
      id: finding.id,
      certainty: finding.certainty,
      statement: finding.statement,
      evidenceRefs: finding.evidence_refs,
      citations,
    };
  });

  for (const alt of report.alternative_explanations) {
    for (const ref of alt.evidence_refs) citedRefSet.add(ref);
  }
  for (const ref of report.next_check.evidence_refs) {
    citedRefSet.add(ref);
  }
  if (isInvestigationReportV2(report)) {
    for (const ref of report.recommendation.evidence_refs) {
      citedRefSet.add(ref);
    }
  }

  const citedEvidence = report.evidence.filter((rec) => citedRefSet.has(rec.ref_id));
  const uncitedEvidenceCount = report.evidence.length - citedEvidence.length;

  const provenance: ReviewPackageProvenance = {
    provider: report.model.provider,
    model: report.model.model,
    toolCalls: report.model.tool_calls,
    ...(report.model.attempts !== undefined ? { attempts: report.model.attempts } : {}),
    ...(report.model.total_deadline_seconds !== undefined
      ? { totalDeadlineSeconds: report.model.total_deadline_seconds }
      : {}),
    ...(report.model.elapsed_ms !== undefined ? { elapsedMs: report.model.elapsed_ms } : {}),
    ...(report.model.usage !== undefined ? { usage: report.model.usage } : {}),
  };

  const isV2 = isInvestigationReportV2(report);
  const remediationProposalNote = isV2
    ? report.recommendation.status === 'proposed'
      ? 'Proposed actions require explicit human review outside CausalChain. Nothing has been executed.'
      : report.recommendation.status === 'withheld'
        ? `Recommendation withheld: ${report.recommendation.withheld_reason ?? 'Insufficient verified evidence.'}`
        : 'No remediation needed based on the collected evidence.'
    : NO_REMEDIATION_PROPOSAL_NOTE;

  return {
    filename: buildReviewPackageFilename(report),
    jsonFilename: buildApprovalPackageJsonFilename(report),
    schemaVersion: report.schema_version,
    trackingId: report.tracking_id,
    shipmentId,
    investigationId: report.investigation_id,
    outcomeLabel: formatOutcomeLabel(report.outcome),
    lastObservedStage: report.last_observed_stage,
    classification: isV2 ? report.classification : deriveClassificationFromV1(report),
    classificationSource: isV2 ? 'v2_report' : 'derived_from_v1_outcome',
    severity: isV2 ? report.severity : null,
    failureDomain: isV2 ? report.failure_domain : null,
    confidence: isV2 ? report.confidence : null,
    primaryDiagnosis: isV2 ? report.primary_diagnosis : null,
    causalChain: isV2 ? (report.causal_chain ?? null) : null,
    timeline: deriveTimeline(report),
    recommendation: isV2 ? report.recommendation : null,
    alert: report.alert,
    provenance,
    generatedAt: report.generated_at,
    observationTimes: report.evidence.map((rec) => ({
      refId: rec.ref_id,
      observedAt: rec.observed_at,
      collectedAt: rec.collected_at,
    })),
    findings,
    citedEvidence,
    uncitedEvidenceCount,
    unresolvedExplanations: report.alternative_explanations,
    uncertaintyNotes: report.uncertainty_notes,
    nextReadOnlyCheck: report.next_check,
    remediationProposalNote,
    reviewDecision:
      reviewDecision ?? createPendingReviewDecision(report.tracking_id, report.investigation_id),
    safety: report.safety,
  };
}

function formatIsoLine(iso: string): string {
  return `${formatUtcTimestamp(iso)} (${inlineCode(iso)})`;
}

function formatPlainLatencyMs(value: number): string {
  return formatLatencyMs(value).replace(/\u00a0/g, ' ');
}

function formatNullableNumber(value: number | null): string {
  return typeof value === 'number' ? String(value) : 'null';
}

function formatTokenCount(value: number | null | undefined): string {
  return typeof value === 'number' ? String(value) : 'Unavailable';
}

function formatEvidenceLines(rec: EvidenceRecord): string[] {
  const lines = [
    `- **${singleLine(rec.ref_id)}** — status: ${inlineCode(rec.status)}${
      rec.http_status !== null ? ` (HTTP ${rec.http_status})` : ''
    } · tool: ${inlineCode(rec.tool_name)} · target: ${inlineCode(rec.target)}`,
    `  - Observed: ${formatIsoLine(rec.observed_at)}`,
    `  - Collected: ${formatIsoLine(rec.collected_at)}`,
  ];
  if (rec.error_code) {
    lines.push(
      `  - Error: ${inlineCode(rec.error_code)}${rec.error_detail ? ` — ${singleLine(rec.error_detail)}` : ''}`,
    );
  } else if (rec.error_detail) {
    lines.push(`  - Detail: ${singleLine(rec.error_detail)}`);
  }

  const d = rec.data;
  if (d) {
    const accepted = d.accepted
      ? `#${d.accepted.sequence} · ${d.accepted.event_type} · ${d.accepted.facility_id} (occurred ${formatIsoLine(d.accepted.occurred_at)})`
      : 'Unavailable';
    const outbox = d.accepted?.outbox
      ? `${d.accepted.outbox.status}${
          d.accepted.outbox.published_at
            ? ` (published ${formatIsoLine(d.accepted.outbox.published_at)})`
            : ''
        }`
      : 'Unavailable';
    const projection = d.projection
      ? `#${d.projection.sequence} · ${d.projection.event_type} · ${d.projection.facility_id} (projected ${formatIsoLine(d.projection.projected_at)})`
      : 'None projected yet';
    const redis = d.redis_consumer_group;
    lines.push(
      `  - Accepted scan: ${accepted}`,
      `  - Outbox status: ${outbox}`,
      `  - Projected scan: ${projection}`,
      `  - Comparison: accepted_sequence=${d.comparison.accepted_sequence ?? 'null'}, projected_sequence=${d.comparison.projected_sequence ?? 'null'}, projection_lag_events=${d.comparison.projection_lag_events ?? 'null'}, projection_caught_up=${d.comparison.projection_caught_up ?? 'null'}`,
      `  - Redis consumer group (${inlineCode(redis.scope)}): status=${redis.status}, pending_entries=${redis.pending_entries ?? 'null'}, lag=${redis.lag ?? 'null'}, consumers=${redis.consumers ?? 'null'}${redis.error ? `, error=${redis.error}` : ''}`,
    );
  }
  return lines;
}

export function formatReviewPackageMarkdown(
  pkg: ReviewPackage,
  options?: { isPreviousObservation?: boolean },
): string {
  const lines: string[] = [
    `# CausalChain Review Package — ${singleLine(pkg.trackingId)}`,
    '',
  ];

  if (options?.isPreviousObservation) {
    lines.push(
      `> Note: Previous completed observation for ${inlineCode(pkg.trackingId)}. Does not reflect a subsequent failed re-run.`,
      '',
    );
  }

  lines.push(
    '## Identification',
    '',
    `- **Tracking ID:** ${inlineCode(pkg.trackingId)}`,
    `- **Shipment ID:** ${pkg.shipmentId ? inlineCode(pkg.shipmentId) : 'Unavailable (no available evidence payload)'}`,
    `- **Investigation ID:** ${inlineCode(pkg.investigationId)}`,
    `- **Schema version:** ${inlineCode(pkg.schemaVersion)}`,
    `- **Classification:** ${formatClassificationLabel(pkg.classification)}${
      pkg.classificationSource === 'derived_from_v1_outcome' ? ' (derived from v1 outcome)' : ''
    }`,
    `- **Severity:** ${formatSeverityLabel(pkg.severity)}`,
    `- **Failure domain:** ${pkg.failureDomain ? singleLine(pkg.failureDomain) : 'Unavailable'}`,
    `- **Confidence:** ${
      pkg.confidence
        ? `${pkg.confidence.level}${
            pkg.confidence.score !== null ? ` (${pkg.confidence.score})` : ''
          } — ${singleLine(pkg.confidence.explanation)}`
        : 'Unavailable'
    }`,
    `- **Outcome:** ${singleLine(pkg.outcomeLabel)}`,
    `- **Last observed stage:** ${inlineCode(pkg.lastObservedStage)}`,
    '',
    '## Observation Times (UTC)',
    '',
    `- **Alert triggered:** ${formatIsoLine(pkg.alert.triggered_at)}`,
    `- **Report generated:** ${formatIsoLine(pkg.generatedAt)}`,
  );

  for (const item of pkg.observationTimes) {
    lines.push(
      `- **Evidence ${singleLine(item.refId)}:** observed ${formatIsoLine(item.observedAt)}; collected ${formatIsoLine(item.collectedAt)}`,
    );
  }

  lines.push('', '## Findings', '');
  if (pkg.primaryDiagnosis) {
    lines.push(`- **Primary diagnosis:** ${singleLine(pkg.primaryDiagnosis)}`, '');
  }
  for (const finding of pkg.findings) {
    const label = finding.certainty === 'observed' ? 'Observed' : 'Uncertain';
    lines.push(
      `- **[${label}] ${singleLine(finding.id)}** (${finding.evidenceRefs.map(inlineCode).join(', ')}): ${singleLine(finding.statement)}`,
    );
    for (const citation of finding.citations) {
      lines.push(`  - ${inlineCode(citation.label)} = ${inlineCode(citation.displayValue)}`);
    }
  }

  lines.push('', '## Cited Evidence', '');
  if (pkg.citedEvidence.length === 0) {
    lines.push('- None cited.');
  } else {
    for (const rec of pkg.citedEvidence) {
      lines.push(...formatEvidenceLines(rec));
    }
  }
  if (pkg.uncitedEvidenceCount > 0) {
    lines.push(
      '',
      `_${pkg.uncitedEvidenceCount} additional collected evidence record${pkg.uncitedEvidenceCount === 1 ? ' is' : 's are'} not cited above._`,
    );
  }

  lines.push('', '## Unresolved Explanations & Uncertainty', '');
  for (const alt of pkg.unresolvedExplanations) {
    lines.push(
      `- **${singleLine(alt.id)}** (${alt.evidence_refs.map(inlineCode).join(', ')}): ${singleLine(alt.explanation)}`,
      `  - Why not proven: ${singleLine(alt.why_not_proven)}`,
      `  - Required evidence: ${singleLine(alt.required_evidence)}`,
    );
  }
  if (pkg.uncertaintyNotes.length > 0) {
    lines.push('', '**Uncertainty & missing evidence:**', '');
    for (const note of pkg.uncertaintyNotes) {
      lines.push(`- ${singleLine(note)}`);
    }
  }

  lines.push(
    '',
    '## Next Read-Only Check (Verification Step)',
    '',
    '- **Type:** Suggested verification step (`read_only: true`) — **not a remediation proposal**',
    `- **Action:** ${singleLine(pkg.nextReadOnlyCheck.action)}`,
    `- **Rationale:** ${singleLine(pkg.nextReadOnlyCheck.rationale)}`,
    `- **Cited evidence:** ${pkg.nextReadOnlyCheck.evidence_refs.map(inlineCode).join(', ')}`,
    '',
    '## Remediation Proposal',
    '',
    `- ${pkg.remediationProposalNote}`,
  );

  if (pkg.recommendation) {
    lines.push(
      `- **Status:** ${inlineCode(pkg.recommendation.status)}`,
      `- **Justification:** ${singleLine(pkg.recommendation.justification)}`,
      `- **Expected impact:** ${singleLine(pkg.recommendation.expected_impact || 'Unavailable')}`,
      `- **Affected components:** ${
        pkg.recommendation.affected_components.length > 0
          ? pkg.recommendation.affected_components.map(inlineCode).join(', ')
          : 'None listed'
      }`,
    );
    if (pkg.recommendation.proposed_actions.length > 0) {
      lines.push('- **Proposed actions (human-executed only):**');
      for (const act of pkg.recommendation.proposed_actions) {
        lines.push(
          `  - **${singleLine(act.title)}** (${inlineCode(act.target_component)}): ${singleLine(act.description)}`,
        );
      }
    }
    if (pkg.recommendation.prerequisites.length > 0) {
      lines.push('- **Prerequisites:**');
      for (const item of pkg.recommendation.prerequisites) lines.push(`  - ${singleLine(item)}`);
    }
    if (pkg.recommendation.risks_and_mitigations.length > 0) {
      lines.push('- **Risks & mitigations:**');
      for (const item of pkg.recommendation.risks_and_mitigations) {
        lines.push(`  - ${singleLine(item.risk)} → ${singleLine(item.mitigation)}`);
      }
    }
    if (pkg.recommendation.validation_checklist.length > 0) {
      lines.push('- **Validation checklist:**');
      for (const item of pkg.recommendation.validation_checklist) {
        lines.push(`  - [ ] ${singleLine(item)}`);
      }
    }
    if (pkg.recommendation.success_criteria.length > 0) {
      lines.push('- **Success criteria:**');
      for (const item of pkg.recommendation.success_criteria) lines.push(`  - ${singleLine(item)}`);
    }
    if (pkg.recommendation.rollback_conditions.length > 0) {
      lines.push('- **Rollback conditions:**');
      for (const item of pkg.recommendation.rollback_conditions) {
        lines.push(`  - ${singleLine(item)}`);
      }
    }
    if (pkg.recommendation.rollback_procedure.length > 0) {
      lines.push('- **Proposed rollback procedure:**');
      for (const item of pkg.recommendation.rollback_procedure) {
        lines.push(`  - ${singleLine(item)}`);
      }
    }
  }

  lines.push(
    '',
    '## Human Review Decision (Local-Only)',
    '',
    `- **Decision:** ${formatReviewDecisionLabel(pkg.reviewDecision.decision)} (${inlineCode(pkg.reviewDecision.decision)})`,
    `- **Persistence:** ${inlineCode('local_only')} (browser storage only — not persisted to backend server)`,
    `- **Recorded at:** ${pkg.reviewDecision.decidedAt ? formatIsoLine(pkg.reviewDecision.decidedAt) : 'Not yet decided'}`,
    `- **Reviewer comment:** ${pkg.reviewDecision.comment.trim() ? singleLine(pkg.reviewDecision.comment) : 'None'}`,
    `- **Boundary:** ${APPROVAL_DECISION_BOUNDARY_NOTE}`,
    '',
    '## Alert & Model Provenance',
    '',
    `- **Alert ID:** ${inlineCode(pkg.alert.alert_id)}`,
    `- **Alert type:** ${inlineCode(pkg.alert.alert_type)}`,
    `- **Alert source:** ${inlineCode(pkg.alert.source)}`,
    `- **Alert summary:** ${singleLine(pkg.alert.summary)}`,
    `- **Alert triggered:** ${formatIsoLine(pkg.alert.triggered_at)}`,
    `- **Alert last seen sequence:** ${inlineCode(formatNullableNumber(pkg.alert.last_seen_sequence))}`,
    `- **Alert expected max age (s):** ${inlineCode(formatNullableNumber(pkg.alert.expected_max_age_seconds))}`,
    `- **Accepted provider/model:** ${inlineCode(`${pkg.provenance.provider}/${pkg.provenance.model}`)}`,
  );

  if (pkg.provenance.totalDeadlineSeconds !== undefined) {
    const deadlineText =
      typeof pkg.provenance.totalDeadlineSeconds === 'number'
        ? `${pkg.provenance.totalDeadlineSeconds}s`
        : 'null';
    lines.push(`- **Total deadline:** ${inlineCode(deadlineText)}`);
  }

  if (pkg.provenance.elapsedMs !== undefined) {
    const elapsedText =
      typeof pkg.provenance.elapsedMs === 'number'
        ? formatPlainLatencyMs(pkg.provenance.elapsedMs)
        : 'null';
    lines.push(`- **Elapsed time:** ${inlineCode(elapsedText)}`);
  }

  if (pkg.provenance.usage !== undefined && pkg.provenance.usage !== null) {
    lines.push(
      `- **Token usage:** prompt=${inlineCode(formatTokenCount(pkg.provenance.usage.prompt_tokens))}, completion=${inlineCode(formatTokenCount(pkg.provenance.usage.completion_tokens))}, total=${inlineCode(formatTokenCount(pkg.provenance.usage.total_tokens))}`,
    );
  } else {
    lines.push('- **Token usage:** Unavailable');
  }

  if (pkg.provenance.attempts !== undefined) {
    if (pkg.provenance.attempts.length === 0) {
      lines.push('- **Provider attempts:** none recorded');
    } else {
      lines.push('- **Provider attempts:**');
      for (const attempt of pkg.provenance.attempts) {
        const errorCode = attempt.error_code === null ? 'null' : attempt.error_code;
        lines.push(
          `  - ${inlineCode(`${attempt.provider}/${attempt.model}`)}: ${inlineCode(attempt.status)} (error_code=${inlineCode(errorCode)}) — ${inlineCode(formatPlainLatencyMs(attempt.duration_ms))}`,
        );
      }
    }
  }

  if (pkg.provenance.toolCalls.length === 0) {
    lines.push('- **Tool calls:** none recorded');
  } else {
    lines.push('- **Tool calls:**');
    for (const call of pkg.provenance.toolCalls) {
      lines.push(
        `  - ${inlineCode(call.tool_name)} args=${inlineCode(JSON.stringify(call.arguments))} → ${inlineCode(call.evidence_ref)} (${inlineCode(call.status)}) — ${inlineCode(formatPlainLatencyMs(call.duration_ms))}`,
      );
    }
  }

  lines.push(
    '',
    '## Safety Boundary',
    '',
    `- Read-only tools only: ${inlineCode(String(pkg.safety.read_only_tools_only))}`,
    `- Database credentials exposed to model: ${inlineCode(String(pkg.safety.database_credentials_exposed_to_model))}`,
    `- Automatic remediation performed: ${inlineCode(String(pkg.safety.automatic_remediation_performed))}`,
    `- Allowed tools: ${pkg.safety.allowed_tools.length > 0 ? pkg.safety.allowed_tools.map(inlineCode).join(', ') : 'none'}`,
    '',
  );

  return lines.join('\n');
}

export interface ApprovalPackageJsonExport {
  export_format: 'causalchain.approval_package.v1';
  exported_at: string;
  is_previous_observation: boolean;
  tracking_id: string;
  shipment_id: string | null;
  investigation_id: string;
  source_schema_version: '1' | '2';
  classification: InvestigationClassification;
  classification_source: 'v2_report' | 'derived_from_v1_outcome';
  severity: IncidentSeverity | null;
  failure_domain: string | null;
  confidence: ConfidenceAssessment | null;
  evidence_citations: {
    finding_id: string;
    citation: string;
    found: boolean;
    value: string;
  }[];
  uncertainty_notes: string[];
  recommendation: RemediationRecommendationV2 | null;
  usage: TokenUsage | null;
  review_decision: LocalReviewDecision;
  safety: SafetyBoundary & { approval_records_human_decision_only: true };
  report: AnyInvestigationReport;
}

export function buildApprovalPackageJson(
  pkg: ReviewPackage,
  report: AnyInvestigationReport,
  options?: { isPreviousObservation?: boolean; exportedAt?: string },
): ApprovalPackageJsonExport {
  if (
    report.tracking_id !== pkg.trackingId ||
    report.investigation_id !== pkg.investigationId
  ) {
    throw new Error(
      `Refusing to export JSON approval package: report ${report.tracking_id} does not match package ${pkg.trackingId}.`,
    );
  }
  return {
    export_format: 'causalchain.approval_package.v1',
    exported_at: options?.exportedAt ?? new Date().toISOString(),
    is_previous_observation: Boolean(options?.isPreviousObservation),
    tracking_id: pkg.trackingId,
    shipment_id: pkg.shipmentId,
    investigation_id: pkg.investigationId,
    source_schema_version: pkg.schemaVersion,
    classification: pkg.classification,
    classification_source: pkg.classificationSource,
    severity: pkg.severity,
    failure_domain: pkg.failureDomain,
    confidence: pkg.confidence,
    evidence_citations: pkg.findings.flatMap((finding) =>
      finding.citations.map((c) => ({
        finding_id: finding.id,
        citation: c.label,
        found: c.found,
        value: c.displayValue,
      })),
    ),
    uncertainty_notes: pkg.uncertaintyNotes,
    recommendation: pkg.recommendation,
    usage: pkg.provenance.usage ?? null,
    review_decision: { ...pkg.reviewDecision, persistence: 'local_only' },
    safety: {
      ...pkg.safety,
      approval_records_human_decision_only: true,
    },
    report,
  };
}

function triggerBlobDownload(content: string, mimeType: string, filename: string): string {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

export function downloadReviewPackageMarkdown(
  pkg: ReviewPackage,
  options?: { isPreviousObservation?: boolean },
): string {
  const markdown = formatReviewPackageMarkdown(pkg, options);
  return triggerBlobDownload(markdown, 'text/markdown;charset=utf-8', pkg.filename);
}

export function downloadApprovalPackageJson(
  pkg: ReviewPackage,
  report: AnyInvestigationReport,
  options?: { isPreviousObservation?: boolean },
): string {
  const payload = buildApprovalPackageJson(pkg, report, options);
  return triggerBlobDownload(
    `${JSON.stringify(payload, null, 2)}\n`,
    'application/json;charset=utf-8',
    pkg.jsonFilename,
  );
}
