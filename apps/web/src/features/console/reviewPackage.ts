import { formatUtcTimestamp } from '../../lib/format';
import {
  formatCitationValue,
  formatOutcomeLabel,
  resolveFieldCitation,
  type AlternativeExplanation,
  type EvidenceRecord,
  type InvestigationReport,
  type NextHumanCheck,
  type SafetyBoundary,
} from '../../services/api/investigationReport';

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

export interface ReviewPackage {
  filename: string;
  trackingId: string;
  shipmentId: string | null;
  investigationId: string;
  outcomeLabel: string;
  lastObservedStage: string;
  modelLabel: string;
  alertSummary: string;
  alertTriggeredAt: string;
  generatedAt: string;
  observationTimes: ReviewPackageObservationTime[];
  findings: ReviewPackageFinding[];
  citedEvidence: EvidenceRecord[];
  uncitedEvidenceCount: number;
  unresolvedExplanations: AlternativeExplanation[];
  uncertaintyNotes: string[];
  nextReadOnlyCheck: NextHumanCheck;
  remediationProposalNote: string;
  safety: SafetyBoundary;
}

export const NO_REMEDIATION_PROPOSAL_NOTE =
  'None — this read-only investigation suggests a verification step only and does not propose, approve, or execute any remediation.';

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

export function buildReviewPackageFilename(report: InvestigationReport): string {
  const tracking = sanitizeFilenameSegment(report.tracking_id);
  const invShort = sanitizeFilenameSegment(report.investigation_id).slice(0, 12);
  return `causalchain-review-${tracking}-${invShort}.md`;
}

export function buildReviewPackage(report: InvestigationReport): ReviewPackage {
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

  const citedEvidence = report.evidence.filter((rec) => citedRefSet.has(rec.ref_id));
  const uncitedEvidenceCount = report.evidence.length - citedEvidence.length;

  return {
    filename: buildReviewPackageFilename(report),
    trackingId: report.tracking_id,
    shipmentId,
    investigationId: report.investigation_id,
    outcomeLabel: formatOutcomeLabel(report.outcome),
    lastObservedStage: report.last_observed_stage,
    modelLabel: `${report.model.provider}/${report.model.model}`,
    alertSummary: report.alert.summary,
    alertTriggeredAt: report.alert.triggered_at,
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
    remediationProposalNote: NO_REMEDIATION_PROPOSAL_NOTE,
    safety: report.safety,
  };
}

function formatIsoLine(iso: string): string {
  return `${formatUtcTimestamp(iso)} (${inlineCode(iso)})`;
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
    `- **Outcome:** ${singleLine(pkg.outcomeLabel)}`,
    `- **Last observed stage:** ${inlineCode(pkg.lastObservedStage)}`,
    `- **Alert summary:** ${singleLine(pkg.alertSummary)}`,
    `- **Model:** ${inlineCode(pkg.modelLabel)}`,
    '',
    '## Observation Times (UTC)',
    '',
    `- **Alert triggered:** ${formatIsoLine(pkg.alertTriggeredAt)}`,
    `- **Report generated:** ${formatIsoLine(pkg.generatedAt)}`,
  );

  for (const item of pkg.observationTimes) {
    lines.push(
      `- **Evidence ${singleLine(item.refId)}:** observed ${formatIsoLine(item.observedAt)}; collected ${formatIsoLine(item.collectedAt)}`,
    );
  }

  lines.push('', '## Findings', '');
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

export function downloadReviewPackageMarkdown(
  pkg: ReviewPackage,
  options?: { isPreviousObservation?: boolean },
): string {
  const markdown = formatReviewPackageMarkdown(pkg, options);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = pkg.filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return pkg.filename;
}
