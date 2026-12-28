// Mirrors PR #8 contract: POST /api/v1/investigations (docs/investigation-report.md).
import { validateTrackingId } from './tracking';
import {
  parseTrackingEvidenceResponse,
  type TrackingEvidenceResponse,
} from './trackingEvidence';

export const INVESTIGATIONS_ENDPOINT = '/api/v1/investigations';
export const DEFAULT_STALE_ALERT_SUMMARY =
  'Tracking status has not progressed as expected for this shipment.';

export type InvestigationOutcome =
  | 'awaiting_publication'
  | 'publication_failed'
  | 'published_projection_trailing'
  | 'caught_up'
  | 'insufficient_evidence';

export type LastObservedStage =
  | 'none'
  | 'accepted'
  | 'outbox_pending'
  | 'outbox_failed'
  | 'outbox_published'
  | 'projected'
  | 'unknown';

export type EvidenceRecordStatus = 'available' | 'not_found' | 'unavailable';

export interface StaleTrackingAlert {
  alert_id: string;
  alert_type: 'STALE_TRACKING';
  summary: string;
  source: string;
  triggered_at: string;
  last_seen_sequence: number | null;
  expected_max_age_seconds: number | null;
}

export interface InvestigationRequest {
  tracking_id: string;
  alert: {
    alert_id?: string;
    alert_type: 'STALE_TRACKING';
    summary: string;
    source?: string;
    triggered_at: string;
    last_seen_sequence?: number | null;
    expected_max_age_seconds?: number | null;
  };
}

export interface ToolCallRecord {
  tool_name: 'get_tracking_evidence';
  arguments: Record<string, string>;
  evidence_ref: string;
  status: EvidenceRecordStatus;
  duration_ms: number;
}

export type ModelAttemptStatus = 'accepted' | 'failed' | 'timed_out';

export interface ModelAttemptRecord {
  provider: string;
  model: string;
  status: ModelAttemptStatus;
  error_code: string | null;
  duration_ms: number;
}

export type InvestigationClassification = 'incident' | 'false_alarm' | 'inconclusive';

export type IncidentSeverity = 'low' | 'medium' | 'high' | 'critical' | 'unknown';

export type ConfidenceLevel = 'low' | 'medium' | 'high';

export interface TokenUsage {
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
}

export interface ConfidenceAssessment {
  level: ConfidenceLevel;
  score: number | null;
  explanation: string;
}

export interface TimelineEventV2 {
  id: string;
  timestamp: string;
  component: string;
  kind: 'observed' | 'hypothesis';
  summary: string;
  evidence_refs: string[];
}

export interface CausalChainStepV2 {
  id: string;
  component: string;
  description: string;
  status: 'observed' | 'inferred' | 'unknown';
  evidence_refs: string[];
}

export interface RemediationActionV2 {
  id: string;
  title: string;
  description: string;
  target_component: string;
  read_only_instruction: string | null;
}

export interface RiskMitigationV2 {
  risk: string;
  mitigation: string;
}

export type RecommendationStatus = 'proposed' | 'withheld' | 'not_needed';

export interface RemediationRecommendationV2 {
  status: RecommendationStatus;
  withheld_reason: string | null;
  proposed_actions: RemediationActionV2[];
  justification: string;
  prerequisites: string[];
  expected_impact: string;
  affected_components: string[];
  risks_and_mitigations: RiskMitigationV2[];
  validation_checklist: string[];
  success_criteria: string[];
  rollback_conditions: string[];
  rollback_procedure: string[];
  evidence_refs: string[];
  requires_human_approval: true;
  executed: false;
}

export interface ModelMetadata {
  provider: string;
  model: string;
  tool_calls: ToolCallRecord[];
  attempts?: ModelAttemptRecord[];
  total_deadline_seconds?: number | null;
  elapsed_ms?: number | null;
  usage?: TokenUsage | null;
}

export interface EvidenceRecord {
  ref_id: string;
  source: 'tracking_evidence_api';
  tool_name: 'get_tracking_evidence';
  target: string;
  status: EvidenceRecordStatus;
  http_status: number | null;
  observed_at: string;
  collected_at: string;
  error_code: string | null;
  error_detail: string | null;
  data: TrackingEvidenceResponse | null;
}

export interface ReportFinding {
  id: string;
  statement: string;
  certainty: 'observed' | 'uncertain';
  evidence_refs: string[];
  field_paths: string[];
}

export interface AlternativeExplanation {
  id: string;
  explanation: string;
  why_not_proven: string;
  evidence_refs: string[];
  required_evidence: string;
}

export interface NextHumanCheck {
  action: string;
  rationale: string;
  evidence_refs: string[];
  read_only: true;
}

export interface SafetyBoundary {
  read_only_tools_only: true;
  database_credentials_exposed_to_model: false;
  automatic_remediation_performed: false;
  allowed_tools: string[];
}

export interface InvestigationReport {
  schema_version: '1';
  investigation_id: string;
  generated_at: string;
  mode: 'model_backed';
  model: ModelMetadata;
  tracking_id: string;
  alert: StaleTrackingAlert;
  outcome: InvestigationOutcome;
  last_observed_stage: LastObservedStage;
  evidence: EvidenceRecord[];
  findings: ReportFinding[];
  alternative_explanations: AlternativeExplanation[];
  uncertainty_notes: string[];
  next_check: NextHumanCheck;
  safety: SafetyBoundary;
}

export interface InvestigationReportV2 extends Omit<InvestigationReport, 'schema_version'> {
  // Provisional Level 2 shape until docs/level2-investigation-contract.md lands on origin.
  schema_version: '2';
  classification: InvestigationClassification;
  severity: IncidentSeverity;
  failure_domain: string;
  confidence: ConfidenceAssessment;
  timeline?: TimelineEventV2[];
  primary_diagnosis: string | null;
  causal_chain?: CausalChainStepV2[];
  recommendation: RemediationRecommendationV2;
}

export type AnyInvestigationReport = InvestigationReport | InvestigationReportV2;

export function isInvestigationReportV2(
  report: AnyInvestigationReport,
): report is InvestigationReportV2 {
  return report.schema_version === '2';
}

export type InvestigationErrorKind =
  | 'invalid_input'
  | 'model_unavailable'
  | 'invalid_model_output'
  | 'investigation_timeout'
  | 'unreachable'
  | 'timeout'
  | 'invalid_response'
  | 'aborted';

export type InvestigationFetchResult =
  | { ok: true; data: AnyInvestigationReport; completedAt: Date }
  | {
      ok: false;
      kind: InvestigationErrorKind;
      statusCode?: number;
      errorCode?: string;
      message: string;
      completedAt: Date;
    };

const UTC_ISO_RE = /(Z|[+-]\d{2}:\d{2})$/i;
const REF_ID_RE = /^ev-[1-9][0-9]*$/;
const VALID_OUTCOMES = new Set<string>([
  'awaiting_publication',
  'publication_failed',
  'published_projection_trailing',
  'caught_up',
  'insufficient_evidence',
]);
const VALID_STAGES = new Set<string>([
  'none',
  'accepted',
  'outbox_pending',
  'outbox_failed',
  'outbox_published',
  'projected',
  'unknown',
]);
const VALID_EVIDENCE_STATUSES = new Set<string>(['available', 'not_found', 'unavailable']);
const VALID_ATTEMPT_STATUSES = new Set<string>(['accepted', 'failed', 'timed_out']);
const VALID_CLASSIFICATIONS = new Set<string>(['incident', 'false_alarm', 'inconclusive']);
const VALID_SEVERITIES = new Set<string>(['low', 'medium', 'high', 'critical', 'unknown']);
const VALID_CONFIDENCE_LEVELS = new Set<string>(['low', 'medium', 'high']);
const VALID_RECOMMENDATION_STATUSES = new Set<string>(['proposed', 'withheld', 'not_needed']);
const VALID_CAUSAL_STATUSES = new Set<string>(['observed', 'inferred', 'unknown']);
const UNSAFE_PATH_SEGMENTS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isValidUtcTimestamp(value: unknown): value is string {
  return typeof value === 'string' && UTC_ISO_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function isNullablePosInt(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 1);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isValidRefList(value: unknown, knownRefs: Set<string>): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && knownRefs.has(item))
  );
}

function parseAlert(value: unknown): StaleTrackingAlert | null {
  if (!isRecord(value)) return null;
  const lastSeenSequence = value.last_seen_sequence ?? null;
  const expectedMaxAgeSeconds = value.expected_max_age_seconds ?? null;
  if (
    !isNonEmptyString(value.alert_id) ||
    value.alert_type !== 'STALE_TRACKING' ||
    !isNonEmptyString(value.summary) ||
    !isNonEmptyString(value.source) ||
    !isValidUtcTimestamp(value.triggered_at) ||
    !isNullablePosInt(lastSeenSequence) ||
    !isNullablePosInt(expectedMaxAgeSeconds)
  ) {
    return null;
  }
  return {
    alert_id: value.alert_id,
    alert_type: 'STALE_TRACKING',
    summary: value.summary,
    source: value.source,
    triggered_at: value.triggered_at,
    last_seen_sequence: lastSeenSequence,
    expected_max_age_seconds: expectedMaxAgeSeconds,
  };
}

function parseEvidenceRecord(value: unknown): EvidenceRecord | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ref_id !== 'string' ||
    !REF_ID_RE.test(value.ref_id) ||
    value.source !== 'tracking_evidence_api' ||
    value.tool_name !== 'get_tracking_evidence' ||
    !isNonEmptyString(value.target) ||
    typeof value.status !== 'string' ||
    !VALID_EVIDENCE_STATUSES.has(value.status) ||
    (value.http_status !== null &&
      (typeof value.http_status !== 'number' || !Number.isInteger(value.http_status))) ||
    !isValidUtcTimestamp(value.observed_at) ||
    !isValidUtcTimestamp(value.collected_at) ||
    !isNullableString(value.error_code) ||
    !isNullableString(value.error_detail)
  ) {
    return null;
  }

  let data: TrackingEvidenceResponse | null = null;
  if (value.data !== null) {
    data = parseTrackingEvidenceResponse(value.data);
    if (!data) return null;
  }

  return {
    ref_id: value.ref_id,
    source: 'tracking_evidence_api',
    tool_name: 'get_tracking_evidence',
    target: value.target,
    status: value.status as EvidenceRecordStatus,
    http_status: value.http_status,
    observed_at: value.observed_at,
    collected_at: value.collected_at,
    error_code: value.error_code,
    error_detail: value.error_detail,
    data,
  };
}

function parseToolCall(value: unknown, knownRefs: Set<string>): ToolCallRecord | null {
  if (!isRecord(value)) return null;
  if (
    value.tool_name !== 'get_tracking_evidence' ||
    !isRecord(value.arguments) ||
    !Object.values(value.arguments).every((v) => typeof v === 'string') ||
    typeof value.evidence_ref !== 'string' ||
    !knownRefs.has(value.evidence_ref) ||
    typeof value.status !== 'string' ||
    !VALID_EVIDENCE_STATUSES.has(value.status) ||
    typeof value.duration_ms !== 'number' ||
    !Number.isFinite(value.duration_ms) ||
    value.duration_ms < 0
  ) {
    return null;
  }
  return {
    tool_name: 'get_tracking_evidence',
    arguments: value.arguments as Record<string, string>,
    evidence_ref: value.evidence_ref,
    status: value.status as EvidenceRecordStatus,
    duration_ms: value.duration_ms,
  };
}

function parseModelAttempt(value: unknown): ModelAttemptRecord | null {
  if (!isRecord(value)) return null;
  if (
    !isNonEmptyString(value.provider) ||
    !isNonEmptyString(value.model) ||
    typeof value.status !== 'string' ||
    !VALID_ATTEMPT_STATUSES.has(value.status) ||
    !isNullableString(value.error_code ?? null) ||
    typeof value.duration_ms !== 'number' ||
    !Number.isFinite(value.duration_ms) ||
    value.duration_ms < 0
  ) {
    return null;
  }
  return {
    provider: value.provider,
    model: value.model,
    status: value.status as ModelAttemptStatus,
    error_code: (value.error_code ?? null) as string | null,
    duration_ms: value.duration_ms,
  };
}

export interface ParsedFieldCitation {
  raw: string;
  refId: string;
  path: string;
  segments: string[];
}

export interface ResolvedFieldCitation {
  raw: string;
  refId: string | null;
  path: string | null;
  found: boolean;
  value: unknown;
  error?: 'invalid_citation' | 'unknown_record' | 'uncited_record' | 'not_found';
}

export function parseQualifiedFieldCitation(rawCitation: string): ParsedFieldCitation | null {
  if (!rawCitation || rawCitation !== rawCitation.trim() || /\s/.test(rawCitation)) {
    return null;
  }
  const colonIdx = rawCitation.indexOf(':');
  if (colonIdx <= 0 || colonIdx === rawCitation.length - 1) return null;
  const refId = rawCitation.slice(0, colonIdx);
  const path = rawCitation.slice(colonIdx + 1);
  if (!REF_ID_RE.test(refId) || path.includes(':')) return null;
  const segments = path.split('.');
  if (segments.some((seg) => !seg || UNSAFE_PATH_SEGMENTS.has(seg))) return null;
  return { raw: rawCitation, refId, path, segments };
}

export function resolveFieldCitation(
  rawCitation: string,
  citedRefs: string[],
  evidence: EvidenceRecord[],
): ResolvedFieldCitation {
  const parsed = parseQualifiedFieldCitation(rawCitation);
  if (!parsed) {
    return {
      raw: rawCitation,
      refId: null,
      path: null,
      found: false,
      value: undefined,
      error: 'invalid_citation',
    };
  }
  const record = evidence.find((item) => item.ref_id === parsed.refId);
  if (!record) {
    return {
      raw: parsed.raw,
      refId: parsed.refId,
      path: parsed.path,
      found: false,
      value: undefined,
      error: 'unknown_record',
    };
  }
  if (!citedRefs.includes(parsed.refId)) {
    return {
      raw: parsed.raw,
      refId: parsed.refId,
      path: parsed.path,
      found: false,
      value: undefined,
      error: 'uncited_record',
    };
  }

  let current: unknown = record;
  for (const segment of parsed.segments) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
      return {
        raw: parsed.raw,
        refId: parsed.refId,
        path: parsed.path,
        found: false,
        value: undefined,
        error: 'not_found',
      };
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return {
        raw: parsed.raw,
        refId: parsed.refId,
        path: parsed.path,
        found: false,
        value: undefined,
        error: 'not_found',
      };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return {
    raw: parsed.raw,
    refId: parsed.refId,
    path: parsed.path,
    found: true,
    value: current,
  };
}

export function formatCitationValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isNullableNonNegInt(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function parseTokenUsage(value: unknown): TokenUsage | null {
  if (!isRecord(value)) return null;
  const promptTokens = value.prompt_tokens ?? null;
  const completionTokens = value.completion_tokens ?? null;
  const totalTokens = value.total_tokens ?? null;
  if (
    !isNullableNonNegInt(promptTokens) ||
    !isNullableNonNegInt(completionTokens) ||
    !isNullableNonNegInt(totalTokens)
  ) {
    return null;
  }
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  };
}

function parseTimelineEventV2(value: unknown, knownRefs: Set<string>): TimelineEventV2 | null {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isValidUtcTimestamp(value.timestamp) ||
    !isNonEmptyString(value.component) ||
    (value.kind !== 'observed' && value.kind !== 'hypothesis') ||
    !isNonEmptyString(value.summary) ||
    !isValidRefList(value.evidence_refs, knownRefs)
  ) {
    return null;
  }
  return {
    id: value.id,
    timestamp: value.timestamp,
    component: value.component,
    kind: value.kind,
    summary: value.summary,
    evidence_refs: value.evidence_refs,
  };
}

function parseCausalChainStepV2(value: unknown, knownRefs: Set<string>): CausalChainStepV2 | null {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.component) ||
    !isNonEmptyString(value.description) ||
    typeof value.status !== 'string' ||
    !VALID_CAUSAL_STATUSES.has(value.status) ||
    !isValidRefList(value.evidence_refs, knownRefs)
  ) {
    return null;
  }
  return {
    id: value.id,
    component: value.component,
    description: value.description,
    status: value.status as CausalChainStepV2['status'],
    evidence_refs: value.evidence_refs,
  };
}

function parseRecommendationV2(
  value: unknown,
  knownRefs: Set<string>,
): RemediationRecommendationV2 | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.status !== 'string' ||
    !VALID_RECOMMENDATION_STATUSES.has(value.status) ||
    !isNullableString(value.withheld_reason ?? null) ||
    !isNonEmptyString(value.justification) ||
    !isStringArray(value.prerequisites ?? []) ||
    typeof value.expected_impact !== 'string' ||
    !isStringArray(value.affected_components ?? []) ||
    !isStringArray(value.validation_checklist ?? []) ||
    !isStringArray(value.success_criteria ?? []) ||
    !isStringArray(value.rollback_conditions ?? []) ||
    !isStringArray(value.rollback_procedure ?? []) ||
    !isValidRefList(value.evidence_refs, knownRefs) ||
    value.requires_human_approval !== true ||
    value.executed !== false
  ) {
    return null;
  }

  const rawActions = value.proposed_actions ?? [];
  if (!Array.isArray(rawActions)) return null;
  const proposedActions: RemediationActionV2[] = [];
  for (const item of rawActions) {
    if (
      !isRecord(item) ||
      !isNonEmptyString(item.id) ||
      !isNonEmptyString(item.title) ||
      !isNonEmptyString(item.description) ||
      !isNonEmptyString(item.target_component) ||
      !isNullableString(item.read_only_instruction ?? null)
    ) {
      return null;
    }
    proposedActions.push({
      id: item.id,
      title: item.title,
      description: item.description,
      target_component: item.target_component,
      read_only_instruction: (item.read_only_instruction ?? null) as string | null,
    });
  }

  const rawRisks = value.risks_and_mitigations ?? [];
  if (!Array.isArray(rawRisks)) return null;
  const risksAndMitigations: RiskMitigationV2[] = [];
  for (const item of rawRisks) {
    if (!isRecord(item) || !isNonEmptyString(item.risk) || !isNonEmptyString(item.mitigation)) {
      return null;
    }
    risksAndMitigations.push({ risk: item.risk, mitigation: item.mitigation });
  }

  if (value.status === 'proposed' && proposedActions.length === 0) return null;
  if (value.status === 'withheld' && !isNonEmptyString(value.withheld_reason)) return null;

  return {
    status: value.status as RecommendationStatus,
    withheld_reason: (value.withheld_reason ?? null) as string | null,
    proposed_actions: proposedActions,
    justification: value.justification,
    prerequisites: (value.prerequisites ?? []) as string[],
    expected_impact: value.expected_impact,
    affected_components: (value.affected_components ?? []) as string[],
    risks_and_mitigations: risksAndMitigations,
    validation_checklist: (value.validation_checklist ?? []) as string[],
    success_criteria: (value.success_criteria ?? []) as string[],
    rollback_conditions: (value.rollback_conditions ?? []) as string[],
    rollback_procedure: (value.rollback_procedure ?? []) as string[],
    evidence_refs: value.evidence_refs,
    requires_human_approval: true,
    executed: false,
  };
}

export function parseInvestigationReport(value: unknown): AnyInvestigationReport | null {
  if (!isRecord(value)) return null;
  const schemaVersion = value.schema_version;
  if (
    (schemaVersion !== '1' && schemaVersion !== '2') ||
    !isNonEmptyString(value.investigation_id) ||
    !isValidUtcTimestamp(value.generated_at) ||
    value.mode !== 'model_backed' ||
    !isNonEmptyString(value.tracking_id) ||
    typeof value.outcome !== 'string' ||
    !VALID_OUTCOMES.has(value.outcome) ||
    typeof value.last_observed_stage !== 'string' ||
    !VALID_STAGES.has(value.last_observed_stage)
  ) {
    return null;
  }

  const alert = parseAlert(value.alert);
  if (!alert) return null;

  if (!Array.isArray(value.evidence) || value.evidence.length === 0) return null;
  const evidence: EvidenceRecord[] = [];
  const knownRefs = new Set<string>();
  for (const item of value.evidence) {
    const rec = parseEvidenceRecord(item);
    if (!rec || knownRefs.has(rec.ref_id)) return null;
    if (rec.data !== null && rec.data.tracking_id !== value.tracking_id) return null;
    knownRefs.add(rec.ref_id);
    evidence.push(rec);
  }

  if (
    !isRecord(value.model) ||
    !isNonEmptyString(value.model.provider) ||
    !isNonEmptyString(value.model.model) ||
    !Array.isArray(value.model.tool_calls) ||
    value.model.tool_calls.length === 0
  ) {
    return null;
  }
  const toolCalls: ToolCallRecord[] = [];
  for (const tc of value.model.tool_calls) {
    const parsedTc = parseToolCall(tc, knownRefs);
    if (!parsedTc) return null;
    toolCalls.push(parsedTc);
  }

  let attempts: ModelAttemptRecord[] | undefined;
  if (value.model.attempts !== undefined) {
    if (!Array.isArray(value.model.attempts)) return null;
    attempts = [];
    for (const item of value.model.attempts) {
      const parsedAttempt = parseModelAttempt(item);
      if (!parsedAttempt) return null;
      attempts.push(parsedAttempt);
    }
  }

  let totalDeadlineSeconds: number | null | undefined;
  if (value.model.total_deadline_seconds !== undefined) {
    const rawDeadline = value.model.total_deadline_seconds;
    if (
      rawDeadline !== null &&
      (typeof rawDeadline !== 'number' || !Number.isFinite(rawDeadline) || rawDeadline <= 0)
    ) {
      return null;
    }
    totalDeadlineSeconds = rawDeadline;
  }

  let elapsedMs: number | null | undefined;
  if (value.model.elapsed_ms !== undefined) {
    const rawElapsed = value.model.elapsed_ms;
    if (
      rawElapsed !== null &&
      (typeof rawElapsed !== 'number' || !Number.isFinite(rawElapsed) || rawElapsed < 0)
    ) {
      return null;
    }
    elapsedMs = rawElapsed;
  }

  let usage: TokenUsage | null | undefined;
  if (value.model.usage !== undefined) {
    if (value.model.usage === null) {
      usage = null;
    } else {
      const parsedUsage = parseTokenUsage(value.model.usage);
      if (!parsedUsage) return null;
      usage = parsedUsage;
    }
  }

  if (!Array.isArray(value.findings) || value.findings.length === 0) return null;
  const findings: ReportFinding[] = [];
  for (const f of value.findings) {
    if (
      !isRecord(f) ||
      !isNonEmptyString(f.id) ||
      !isNonEmptyString(f.statement) ||
      (f.certainty !== 'observed' && f.certainty !== 'uncertain') ||
      !isValidRefList(f.evidence_refs, knownRefs) ||
      !isStringArray(f.field_paths ?? [])
    ) {
      return null;
    }
    const evidenceRefs = f.evidence_refs;
    const fieldPaths = (f.field_paths ?? []) as string[];
    if (f.certainty === 'observed' && fieldPaths.length === 0) return null;
    if (
      fieldPaths.some(
        (entry) => !resolveFieldCitation(entry, evidenceRefs as string[], evidence).found,
      )
    ) {
      return null;
    }
    findings.push({
      id: f.id,
      statement: f.statement,
      certainty: f.certainty,
      evidence_refs: evidenceRefs as string[],
      field_paths: fieldPaths,
    });
  }

  if (
    !Array.isArray(value.alternative_explanations) ||
    value.alternative_explanations.length === 0
  ) {
    return null;
  }
  const alternatives: AlternativeExplanation[] = [];
  for (const alt of value.alternative_explanations) {
    if (
      !isRecord(alt) ||
      !isNonEmptyString(alt.id) ||
      !isNonEmptyString(alt.explanation) ||
      !isNonEmptyString(alt.why_not_proven) ||
      !isValidRefList(alt.evidence_refs, knownRefs) ||
      !isNonEmptyString(alt.required_evidence)
    ) {
      return null;
    }
    alternatives.push({
      id: alt.id,
      explanation: alt.explanation,
      why_not_proven: alt.why_not_proven,
      evidence_refs: alt.evidence_refs,
      required_evidence: alt.required_evidence,
    });
  }

  if (!isStringArray(value.uncertainty_notes ?? [])) return null;

  if (
    !isRecord(value.next_check) ||
    !isNonEmptyString(value.next_check.action) ||
    !isNonEmptyString(value.next_check.rationale) ||
    !isValidRefList(value.next_check.evidence_refs, knownRefs) ||
    value.next_check.read_only !== true
  ) {
    return null;
  }

  if (
    !isRecord(value.safety) ||
    value.safety.read_only_tools_only !== true ||
    value.safety.database_credentials_exposed_to_model !== false ||
    value.safety.automatic_remediation_performed !== false ||
    !isStringArray(value.safety.allowed_tools)
  ) {
    return null;
  }

  const baseModel: ModelMetadata = {
    provider: value.model.provider,
    model: value.model.model,
    tool_calls: toolCalls,
    ...(attempts !== undefined ? { attempts } : {}),
    ...(totalDeadlineSeconds !== undefined
      ? { total_deadline_seconds: totalDeadlineSeconds }
      : {}),
    ...(elapsedMs !== undefined ? { elapsed_ms: elapsedMs } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };

  const baseCommon = {
    investigation_id: value.investigation_id,
    generated_at: value.generated_at,
    mode: 'model_backed' as const,
    model: baseModel,
    tracking_id: value.tracking_id,
    alert,
    outcome: value.outcome as InvestigationOutcome,
    last_observed_stage: value.last_observed_stage as LastObservedStage,
    evidence,
    findings,
    alternative_explanations: alternatives,
    uncertainty_notes: (value.uncertainty_notes ?? []) as string[],
    next_check: {
      action: value.next_check.action,
      rationale: value.next_check.rationale,
      evidence_refs: value.next_check.evidence_refs,
      read_only: true as const,
    },
    safety: {
      read_only_tools_only: true as const,
      database_credentials_exposed_to_model: false as const,
      automatic_remediation_performed: false as const,
      allowed_tools: value.safety.allowed_tools,
    },
  };

  if (schemaVersion === '1') {
    return { schema_version: '1', ...baseCommon };
  }

  if (
    typeof value.classification !== 'string' ||
    !VALID_CLASSIFICATIONS.has(value.classification) ||
    typeof value.severity !== 'string' ||
    !VALID_SEVERITIES.has(value.severity) ||
    !isNonEmptyString(value.failure_domain) ||
    !isRecord(value.confidence) ||
    typeof value.confidence.level !== 'string' ||
    !VALID_CONFIDENCE_LEVELS.has(value.confidence.level) ||
    !isNonEmptyString(value.confidence.explanation) ||
    !isNullableString(value.primary_diagnosis ?? null)
  ) {
    return null;
  }

  const rawScore = value.confidence.score ?? null;
  if (rawScore !== null && (typeof rawScore !== 'number' || !Number.isFinite(rawScore) || rawScore < 0 || rawScore > 1)) {
    return null;
  }

  let timeline: TimelineEventV2[] | undefined;
  if (value.timeline !== undefined) {
    if (!Array.isArray(value.timeline)) return null;
    timeline = [];
    for (const item of value.timeline) {
      const parsed = parseTimelineEventV2(item, knownRefs);
      if (!parsed) return null;
      timeline.push(parsed);
    }
  }

  let causalChain: CausalChainStepV2[] | undefined;
  if (value.causal_chain !== undefined) {
    if (!Array.isArray(value.causal_chain)) return null;
    causalChain = [];
    for (const item of value.causal_chain) {
      const parsed = parseCausalChainStepV2(item, knownRefs);
      if (!parsed) return null;
      causalChain.push(parsed);
    }
  }

  const recommendation = parseRecommendationV2(value.recommendation, knownRefs);
  if (!recommendation) return null;

  return {
    schema_version: '2',
    ...baseCommon,
    classification: value.classification as InvestigationClassification,
    severity: value.severity as IncidentSeverity,
    failure_domain: value.failure_domain,
    confidence: {
      level: value.confidence.level as ConfidenceLevel,
      score: rawScore,
      explanation: value.confidence.explanation,
    },
    ...(timeline !== undefined ? { timeline } : {}),
    primary_diagnosis: (value.primary_diagnosis ?? null) as string | null,
    ...(causalChain !== undefined ? { causal_chain: causalChain } : {}),
    recommendation,
  };
}

function readSanitizedError(payload: unknown): { detail?: string; errorCode?: string } {
  if (!isRecord(payload)) return {};
  const errorCode =
    typeof payload.error_code === 'string' && payload.error_code.length <= 64
      ? payload.error_code
      : undefined;
  const detail =
    typeof payload.detail === 'string' && payload.detail.trim().length > 0
      ? payload.detail.trim().slice(0, 240)
      : undefined;
  return { detail, errorCode };
}

export async function runInvestigation(
  trackingId: string,
  alertSummary: string = DEFAULT_STALE_ALERT_SUMMARY,
  options?: { signal?: AbortSignal; timeoutMs?: number; source?: string },
): Promise<InvestigationFetchResult> {
  const startedAt = new Date();
  const validation = validateTrackingId(trackingId);
  if (!validation.ok) {
    return {
      ok: false,
      kind: 'invalid_input',
      statusCode: 422,
      errorCode: 'INVALID_INPUT',
      message: validation.message,
      completedAt: startedAt,
    };
  }
  const summary = alertSummary.trim() || DEFAULT_STALE_ALERT_SUMMARY;

  const requestBody: InvestigationRequest = {
    tracking_id: validation.value,
    alert: {
      alert_type: 'STALE_TRACKING',
      summary: summary.slice(0, 500),
      source: options?.source ?? 'operator-console',
      triggered_at: startedAt.toISOString(),
    },
  };

  const timeoutMs = options?.timeoutMs ?? 70000;
  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;

  const timerId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => {
    callerAborted = true;
    controller.abort();
  };

  if (options?.signal) {
    if (options.signal.aborted) {
      window.clearTimeout(timerId);
      return {
        ok: false,
        kind: 'aborted',
        message: 'Investigation request was cancelled.',
        completedAt: startedAt,
      };
    }
    options.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(INVESTIGATIONS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
    const completedAt = new Date();
    let payload: unknown = null;
    let parsedJson = false;
    try {
      payload = await response.json();
      parsedJson = true;
    } catch {
      payload = null;
    }

    if (response.status === 200) {
      const report = parsedJson ? parseInvestigationReport(payload) : null;
      if (!report) {
        return {
          ok: false,
          kind: 'invalid_response',
          statusCode: 200,
          message: 'Investigation report did not match the expected schema or citation rules.',
          completedAt,
        };
      }
      return { ok: true, data: report, completedAt };
    }

    const { detail, errorCode } = readSanitizedError(payload);

    if (response.status === 422) {
      return {
        ok: false,
        kind: 'invalid_input',
        statusCode: 422,
        errorCode: errorCode ?? 'INVALID_INPUT',
        message: detail ?? 'The investigation request was rejected.',
        completedAt,
      };
    }

    if (response.status === 502) {
      return {
        ok: false,
        kind: errorCode === 'INVALID_MODEL_OUTPUT' ? 'invalid_model_output' : 'unreachable',
        statusCode: 502,
        errorCode,
        message:
          detail ??
          (errorCode === 'INVALID_MODEL_OUTPUT'
            ? 'Investigation model returned an output that failed evidence checks.'
            : 'Local API proxy could not reach the investigator service.'),
        completedAt,
      };
    }

    if (response.status === 503) {
      return {
        ok: false,
        kind: 'model_unavailable',
        statusCode: 503,
        errorCode: errorCode ?? 'MODEL_UNAVAILABLE',
        message:
          detail ?? 'Investigation model is not configured or temporarily unavailable.',
        completedAt,
      };
    }

    if (response.status === 504) {
      if (errorCode === 'INVESTIGATION_TIMEOUT') {
        return {
          ok: false,
          kind: 'investigation_timeout',
          statusCode: 504,
          errorCode,
          message:
            detail ??
            'The investigation reached its total deadline before returning a validated report.',
          completedAt,
        };
      }
      return {
        ok: false,
        kind: 'unreachable',
        statusCode: 504,
        errorCode,
        message: 'Local API proxy timed out reaching the investigator service.',
        completedAt,
      };
    }

    return {
      ok: false,
      kind: 'model_unavailable',
      statusCode: response.status,
      errorCode,
      message: detail ?? `Investigator returned HTTP ${response.status}.`,
      completedAt,
    };
  } catch {
    if (callerAborted) {
      return {
        ok: false,
        kind: 'aborted',
        message: 'Investigation request was cancelled.',
        completedAt: new Date(),
      };
    }
    return {
      ok: false,
      kind: timedOut ? 'timeout' : 'unreachable',
      message: timedOut
        ? 'Timed out waiting for the investigation report.'
        : 'Could not reach the investigator service.',
      completedAt: new Date(),
    };
  } finally {
    window.clearTimeout(timerId);
    options?.signal?.removeEventListener('abort', forwardAbort);
  }
}

export function formatOutcomeLabel(outcome: InvestigationOutcome): string {
  switch (outcome) {
    case 'awaiting_publication':
      return 'Awaiting publication';
    case 'publication_failed':
      return 'Publication failed';
    case 'published_projection_trailing':
      return 'Published — projection trailing';
    case 'caught_up':
      return 'Caught up';
    case 'insufficient_evidence':
      return 'Insufficient evidence';
  }
}
