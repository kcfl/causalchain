// Mirrors Level 1 (docs/investigation-report.md, POST /api/v1/investigations)
// and Level 2 (docs/level2-investigation-contract.md, POST /api/v2/investigations).
import {
  parsePipelineHealthResponse,
  type PipelineHealthResponse,
} from './pipelineHealth';
import { validateTrackingId } from './tracking';
import {
  parseTrackingEvidenceResponse,
  type TrackingEvidenceResponse,
} from './trackingEvidence';

export const INVESTIGATIONS_ENDPOINT = '/api/v1/investigations';
export const INVESTIGATIONS_V2_ENDPOINT = '/api/v2/investigations';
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
export type AllowedV2Tool = 'get_tracking_evidence' | 'get_pipeline_health';
export type EvidenceSourceV2 = 'tracking_evidence_api' | 'pipeline_health_api';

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

export interface ToolCallRecordV2 {
  tool_name: AllowedV2Tool;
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

export interface ModelAttemptRecordV2 extends ModelAttemptRecord {
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
}

export interface UsageMetadataV2 {
  provider: string;
  model: string;
  attempts: ModelAttemptRecordV2[];
  tool_calls: ToolCallRecordV2[];
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  tokens_reported: boolean;
  total_deadline_seconds: number | null;
  elapsed_ms: number | null;
}

export type DetectionClassification = 'incident' | 'false_alarm' | 'inconclusive';
export type FailureDomain =
  | 'none'
  | 'ingestion'
  | 'outbox_publication'
  | 'stream_transport'
  | 'tracking_projection'
  | 'worker_runtime'
  | 'data_quality'
  | 'dependency'
  | 'configuration'
  | 'schema'
  | 'unknown';
export type SeverityLevel = 'critical' | 'high' | 'medium' | 'low' | 'none';
export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'none';
export type DiagnosisBasis =
  | 'observed_probe_failure'
  | 'suspected_component_failure'
  | 'confirmed_root_cause'
  | 'no_pipeline_lag_observed'
  | 'inconclusive';
export type RecommendationStatus = 'proposed' | 'withheld';
export type ApprovalStatus = 'pending_review' | 'withheld';

export interface IncidentDetection {
  classification: DetectionClassification;
  failure_domain: FailureDomain;
  severity: SeverityLevel;
  justification: string;
  evidence_refs: string[];
}

export interface CausalStepV2 {
  step: number;
  component: string;
  observation: string;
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

export interface IncidentDiagnosis {
  diagnosis_basis?: DiagnosisBasis;
  root_cause: string | null;
  confidence: ConfidenceLevel;
  confidence_justification: string;
  causal_chain: CausalStepV2[];
  evidence_refs: string[];
  alternative_hypotheses: AlternativeExplanation[];
  missing_evidence: string[];
}

export interface TimelineEntryV2 {
  timestamp: string;
  component: string;
  event: string;
  evidence_refs: string[];
  field_paths: string[];
}

export interface RiskMitigationV2 {
  risk: string;
  mitigation: string;
}

export interface ValidationCheckV2 {
  check: string;
  success_criteria: string;
  read_only: true;
}

export interface RemediationRecommendationV2 {
  proposed_remediation: string;
  justification: string;
  evidence_refs: string[];
  prerequisites: string[];
  ordered_steps: string[];
  affected_components: string[];
  impact: string;
  risks_and_mitigations: RiskMitigationV2[];
  validation_checks: ValidationCheckV2[];
  rollback_conditions: string[];
  rollback_procedure: string[];
}

export interface ApprovalPackageV2 {
  package_id: string;
  investigation_id: string;
  generated_at: string;
  status: ApprovalStatus;
  human_approval_required: true;
  execution_allowed: false;
  withheld_reason: string | null;
}

export interface ModelMetadata {
  provider: string;
  model: string;
  tool_calls: ToolCallRecord[];
  attempts?: ModelAttemptRecord[];
  total_deadline_seconds?: number | null;
  elapsed_ms?: number | null;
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

export interface TrackingEvidenceRecordV2 {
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

export interface PipelineHealthEvidenceRecordV2 {
  ref_id: string;
  source: 'pipeline_health_api';
  tool_name: 'get_pipeline_health';
  target: string;
  status: EvidenceRecordStatus;
  http_status: number | null;
  observed_at: string;
  collected_at: string;
  error_code: string | null;
  error_detail: string | null;
  data: PipelineHealthResponse | null;
}

export type EvidenceRecordV2 = TrackingEvidenceRecordV2 | PipelineHealthEvidenceRecordV2;
export type AnyEvidenceRecord = EvidenceRecord | EvidenceRecordV2;

export interface ReportFinding {
  id: string;
  statement: string;
  certainty: 'observed' | 'uncertain';
  evidence_refs: string[];
  field_paths: string[];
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

export interface SafetyBoundaryV2 extends SafetyBoundary {
  untrusted_evidence_isolated: true;
  allowed_tools: AllowedV2Tool[];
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

export interface InvestigationReportV2 {
  schema_version: '2';
  investigation_id: string;
  generated_at: string;
  mode: 'model_backed';
  tracking_id: string;
  alert: StaleTrackingAlert;
  detection: IncidentDetection;
  diagnosis: IncidentDiagnosis;
  timeline: TimelineEntryV2[];
  findings: ReportFinding[];
  recommendation_status: RecommendationStatus;
  withheld_reason: string | null;
  recommendation: RemediationRecommendationV2 | null;
  approval_package: ApprovalPackageV2;
  evidence: EvidenceRecordV2[];
  uncertainty_notes: string[];
  usage: UsageMetadataV2;
  safety: SafetyBoundaryV2;
}

export type AnyInvestigationReport = InvestigationReport | InvestigationReportV2;

export function isInvestigationReportV2(
  report: AnyInvestigationReport,
): report is InvestigationReportV2 {
  return report.schema_version === '2';
}

export function isPipelineHealthRecord(
  rec: AnyEvidenceRecord,
): rec is PipelineHealthEvidenceRecordV2 {
  return rec.source === 'pipeline_health_api';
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
const ARRAY_INDEX_RE = /^(0|[1-9][0-9]*)$/;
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
const VALID_V2_TOOLS = new Set<string>(['get_tracking_evidence', 'get_pipeline_health']);
const VALID_CLASSIFICATIONS = new Set<string>(['incident', 'false_alarm', 'inconclusive']);
const VALID_FAILURE_DOMAINS = new Set<string>([
  'none',
  'ingestion',
  'outbox_publication',
  'stream_transport',
  'tracking_projection',
  'worker_runtime',
  'data_quality',
  'dependency',
  'configuration',
  'schema',
  'unknown',
]);
const VALID_SEVERITIES = new Set<string>(['critical', 'high', 'medium', 'low', 'none']);
const VALID_CONFIDENCE_LEVELS = new Set<string>(['high', 'medium', 'low', 'none']);
const VALID_DIAGNOSIS_BASES = new Set<string>([
  'observed_probe_failure',
  'suspected_component_failure',
  'confirmed_root_cause',
  'no_pipeline_lag_observed',
  'inconclusive',
]);
const VALID_RECOMMENDATION_STATUSES = new Set<string>(['proposed', 'withheld']);
const VALID_APPROVAL_STATUSES = new Set<string>(['pending_review', 'withheld']);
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

function isNullableNonNegInt(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return isStringArray(value) && value.length > 0 && value.every((item) => item.trim().length > 0);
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

function parseEvidenceRecordV1(value: unknown): EvidenceRecord | null {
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

function parseEvidenceRecordV2(value: unknown): EvidenceRecordV2 | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.ref_id !== 'string' ||
    !REF_ID_RE.test(value.ref_id) ||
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

  if (value.source === 'tracking_evidence_api' && value.tool_name === 'get_tracking_evidence') {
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

  if (value.source === 'pipeline_health_api' && value.tool_name === 'get_pipeline_health') {
    let data: PipelineHealthResponse | null = null;
    if (value.data !== null) {
      data = parsePipelineHealthResponse(value.data);
      if (!data) return null;
    }
    return {
      ref_id: value.ref_id,
      source: 'pipeline_health_api',
      tool_name: 'get_pipeline_health',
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

  return null;
}

function parseToolCallV1(value: unknown, knownRefs: Set<string>): ToolCallRecord | null {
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

function parseToolCallV2(value: unknown, knownRefs: Set<string>): ToolCallRecordV2 | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.tool_name !== 'string' ||
    !VALID_V2_TOOLS.has(value.tool_name) ||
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
    tool_name: value.tool_name as AllowedV2Tool,
    arguments: value.arguments as Record<string, string>,
    evidence_ref: value.evidence_ref,
    status: value.status as EvidenceRecordStatus,
    duration_ms: value.duration_ms,
  };
}

function parseModelAttemptV1(value: unknown): ModelAttemptRecord | null {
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

function parseModelAttemptV2(value: unknown): ModelAttemptRecordV2 | null {
  const base = parseModelAttemptV1(value);
  if (!base || !isRecord(value)) return null;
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
    ...base,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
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
  evidence: AnyEvidenceRecord[],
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
    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_RE.test(segment)) {
        return {
          raw: parsed.raw,
          refId: parsed.refId,
          path: parsed.path,
          found: false,
          value: undefined,
          error: 'not_found',
        };
      }
      const index = Number(segment);
      if (index < 0 || index >= current.length) {
        return {
          raw: parsed.raw,
          refId: parsed.refId,
          path: parsed.path,
          found: false,
          value: undefined,
          error: 'not_found',
        };
      }
      current = current[index];
      continue;
    }
    if (typeof current !== 'object' || current === null) {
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

function parseAlternatives(
  raw: unknown,
  knownRefs: Set<string>,
): AlternativeExplanation[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const alternatives: AlternativeExplanation[] = [];
  for (const alt of raw) {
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
  return alternatives;
}

function parseFindings(
  raw: unknown,
  knownRefs: Set<string>,
  evidence: AnyEvidenceRecord[],
): ReportFinding[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const findings: ReportFinding[] = [];
  for (const f of raw) {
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
  return findings;
}

function parseRecommendationV2(
  value: unknown,
  knownRefs: Set<string>,
): RemediationRecommendationV2 | null {
  if (!isRecord(value)) return null;
  if (
    !isNonEmptyString(value.proposed_remediation) ||
    !isNonEmptyString(value.justification) ||
    !isValidRefList(value.evidence_refs, knownRefs) ||
    !isStringArray(value.prerequisites ?? []) ||
    !isNonEmptyStringArray(value.ordered_steps) ||
    !isNonEmptyStringArray(value.affected_components) ||
    !isNonEmptyString(value.impact) ||
    !isNonEmptyStringArray(value.rollback_conditions) ||
    !isNonEmptyStringArray(value.rollback_procedure)
  ) {
    return null;
  }

  if (!Array.isArray(value.risks_and_mitigations) || value.risks_and_mitigations.length === 0) {
    return null;
  }
  const risksAndMitigations: RiskMitigationV2[] = [];
  for (const item of value.risks_and_mitigations) {
    if (!isRecord(item) || !isNonEmptyString(item.risk) || !isNonEmptyString(item.mitigation)) {
      return null;
    }
    risksAndMitigations.push({ risk: item.risk, mitigation: item.mitigation });
  }

  if (!Array.isArray(value.validation_checks) || value.validation_checks.length === 0) {
    return null;
  }
  const validationChecks: ValidationCheckV2[] = [];
  for (const item of value.validation_checks) {
    if (
      !isRecord(item) ||
      !isNonEmptyString(item.check) ||
      !isNonEmptyString(item.success_criteria) ||
      item.read_only !== true
    ) {
      return null;
    }
    validationChecks.push({
      check: item.check,
      success_criteria: item.success_criteria,
      read_only: true,
    });
  }

  return {
    proposed_remediation: value.proposed_remediation,
    justification: value.justification,
    evidence_refs: value.evidence_refs,
    prerequisites: (value.prerequisites ?? []) as string[],
    ordered_steps: value.ordered_steps,
    affected_components: value.affected_components,
    impact: value.impact,
    risks_and_mitigations: risksAndMitigations,
    validation_checks: validationChecks,
    rollback_conditions: value.rollback_conditions,
    rollback_procedure: value.rollback_procedure,
  };
}

function parseReportV1(value: Record<string, unknown>): InvestigationReport | null {
  if (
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
    const rec = parseEvidenceRecordV1(item);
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
    const parsedTc = parseToolCallV1(tc, knownRefs);
    if (!parsedTc) return null;
    toolCalls.push(parsedTc);
  }

  let attempts: ModelAttemptRecord[] | undefined;
  if (value.model.attempts !== undefined) {
    if (!Array.isArray(value.model.attempts)) return null;
    attempts = [];
    for (const item of value.model.attempts) {
      const parsedAttempt = parseModelAttemptV1(item);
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

  const findings = parseFindings(value.findings, knownRefs, evidence);
  const alternatives = parseAlternatives(value.alternative_explanations, knownRefs);
  if (!findings || !alternatives || !isStringArray(value.uncertainty_notes ?? [])) return null;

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

  return {
    schema_version: '1',
    investigation_id: value.investigation_id,
    generated_at: value.generated_at,
    mode: 'model_backed',
    model: {
      provider: value.model.provider,
      model: value.model.model,
      tool_calls: toolCalls,
      ...(attempts !== undefined ? { attempts } : {}),
      ...(totalDeadlineSeconds !== undefined
        ? { total_deadline_seconds: totalDeadlineSeconds }
        : {}),
      ...(elapsedMs !== undefined ? { elapsed_ms: elapsedMs } : {}),
    },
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
      read_only: true,
    },
    safety: {
      read_only_tools_only: true,
      database_credentials_exposed_to_model: false,
      automatic_remediation_performed: false,
      allowed_tools: value.safety.allowed_tools,
    },
  };
}

function parseReportV2(value: Record<string, unknown>): InvestigationReportV2 | null {
  if (
    !isNonEmptyString(value.investigation_id) ||
    !isValidUtcTimestamp(value.generated_at) ||
    value.mode !== 'model_backed' ||
    !isNonEmptyString(value.tracking_id)
  ) {
    return null;
  }

  const alert = parseAlert(value.alert);
  if (!alert) return null;

  if (!Array.isArray(value.evidence) || value.evidence.length === 0) return null;
  const evidence: EvidenceRecordV2[] = [];
  const knownRefs = new Set<string>();
  for (const item of value.evidence) {
    const rec = parseEvidenceRecordV2(item);
    if (!rec || knownRefs.has(rec.ref_id)) return null;
    if (
      rec.source === 'tracking_evidence_api' &&
      rec.data !== null &&
      rec.data.tracking_id !== value.tracking_id
    ) {
      return null;
    }
    knownRefs.add(rec.ref_id);
    evidence.push(rec);
  }

  const det = value.detection;
  if (
    !isRecord(det) ||
    typeof det.classification !== 'string' ||
    !VALID_CLASSIFICATIONS.has(det.classification) ||
    typeof det.failure_domain !== 'string' ||
    !VALID_FAILURE_DOMAINS.has(det.failure_domain) ||
    typeof det.severity !== 'string' ||
    !VALID_SEVERITIES.has(det.severity) ||
    !isNonEmptyString(det.justification) ||
    !isValidRefList(det.evidence_refs, knownRefs)
  ) {
    return null;
  }

  const diag = value.diagnosis;
  if (
    !isRecord(diag) ||
    (diag.diagnosis_basis !== undefined &&
      (typeof diag.diagnosis_basis !== 'string' ||
        !VALID_DIAGNOSIS_BASES.has(diag.diagnosis_basis))) ||
    !isNullableString(diag.root_cause ?? null) ||
    typeof diag.confidence !== 'string' ||
    !VALID_CONFIDENCE_LEVELS.has(diag.confidence) ||
    !isNonEmptyString(diag.confidence_justification) ||
    !Array.isArray(diag.causal_chain) ||
    !isValidRefList(diag.evidence_refs, knownRefs) ||
    !isStringArray(diag.missing_evidence ?? [])
  ) {
    return null;
  }

  const causalChain: CausalStepV2[] = [];
  for (const step of diag.causal_chain) {
    if (
      !isRecord(step) ||
      typeof step.step !== 'number' ||
      !Number.isInteger(step.step) ||
      step.step < 1 ||
      !isNonEmptyString(step.component) ||
      !isNonEmptyString(step.observation) ||
      !isValidRefList(step.evidence_refs, knownRefs) ||
      !isNonEmptyStringArray(step.field_paths)
    ) {
      return null;
    }
    if (
      step.field_paths.some(
        (fp) => !resolveFieldCitation(fp, step.evidence_refs as string[], evidence).found,
      )
    ) {
      return null;
    }
    causalChain.push({
      step: step.step,
      component: step.component,
      observation: step.observation,
      evidence_refs: step.evidence_refs,
      field_paths: step.field_paths,
    });
  }

  const altHypotheses = parseAlternatives(diag.alternative_hypotheses, knownRefs);
  if (!altHypotheses) return null;

  if (!Array.isArray(value.timeline) || value.timeline.length === 0) return null;
  const timeline: TimelineEntryV2[] = [];
  for (const item of value.timeline) {
    if (
      !isRecord(item) ||
      !isValidUtcTimestamp(item.timestamp) ||
      !isNonEmptyString(item.component) ||
      !isNonEmptyString(item.event) ||
      !isValidRefList(item.evidence_refs, knownRefs) ||
      !isNonEmptyStringArray(item.field_paths)
    ) {
      return null;
    }
    if (
      item.field_paths.some(
        (fp) => !resolveFieldCitation(fp, item.evidence_refs as string[], evidence).found,
      )
    ) {
      return null;
    }
    timeline.push({
      timestamp: item.timestamp,
      component: item.component,
      event: item.event,
      evidence_refs: item.evidence_refs,
      field_paths: item.field_paths,
    });
  }

  const findings = parseFindings(value.findings, knownRefs, evidence);
  if (!findings || !isStringArray(value.uncertainty_notes ?? [])) return null;

  if (
    typeof value.recommendation_status !== 'string' ||
    !VALID_RECOMMENDATION_STATUSES.has(value.recommendation_status) ||
    !isNullableString(value.withheld_reason ?? null)
  ) {
    return null;
  }

  let recommendation: RemediationRecommendationV2 | null = null;
  if (det.classification === 'incident' && causalChain.length === 0) return null;
  if (value.recommendation_status === 'proposed') {
    if (det.classification !== 'incident') return null;
    recommendation = parseRecommendationV2(value.recommendation, knownRefs);
    if (!recommendation) return null;
  } else if (value.recommendation !== null && value.recommendation !== undefined) {
    return null;
  }

  const pkg = value.approval_package;
  if (
    !isRecord(pkg) ||
    !isNonEmptyString(pkg.package_id) ||
    pkg.investigation_id !== value.investigation_id ||
    !isValidUtcTimestamp(pkg.generated_at) ||
    typeof pkg.status !== 'string' ||
    !VALID_APPROVAL_STATUSES.has(pkg.status) ||
    pkg.human_approval_required !== true ||
    pkg.execution_allowed !== false ||
    !isNullableString(pkg.withheld_reason ?? null)
  ) {
    return null;
  }
  const expectedPkgStatus = value.recommendation_status === 'proposed' ? 'pending_review' : 'withheld';
  if (pkg.status !== expectedPkgStatus) return null;

  const usage = value.usage;
  if (
    !isRecord(usage) ||
    !isNonEmptyString(usage.provider) ||
    !isNonEmptyString(usage.model) ||
    !Array.isArray(usage.attempts) ||
    usage.attempts.length === 0 ||
    !Array.isArray(usage.tool_calls) ||
    usage.tool_calls.length === 0 ||
    typeof usage.tokens_reported !== 'boolean' ||
    !isNullableNonNegInt(usage.prompt_tokens ?? null) ||
    !isNullableNonNegInt(usage.completion_tokens ?? null) ||
    !isNullableNonNegInt(usage.total_tokens ?? null)
  ) {
    return null;
  }

  const attempts: ModelAttemptRecordV2[] = [];
  for (const item of usage.attempts) {
    const parsedAttempt = parseModelAttemptV2(item);
    if (!parsedAttempt) return null;
    attempts.push(parsedAttempt);
  }

  const promptTokens = (usage.prompt_tokens ?? null) as number | null;
  const completionTokens = (usage.completion_tokens ?? null) as number | null;
  const totalTokens = (usage.total_tokens ?? null) as number | null;
  const sumOrNull = (values: (number | null)[]): number | null =>
    values.every((v): v is number => v !== null)
      ? values.reduce((acc, v) => acc + v, 0)
      : null;
  const expectedPrompt = sumOrNull(attempts.map((a) => a.prompt_tokens));
  const expectedCompletion = sumOrNull(attempts.map((a) => a.completion_tokens));
  const expectedTotal = sumOrNull(attempts.map((a) => a.total_tokens));
  const expectedReported =
    expectedPrompt !== null && expectedCompletion !== null && expectedTotal !== null;
  if (
    promptTokens !== expectedPrompt ||
    completionTokens !== expectedCompletion ||
    totalTokens !== expectedTotal ||
    usage.tokens_reported !== expectedReported
  ) {
    return null;
  }

  const toolCalls: ToolCallRecordV2[] = [];
  for (const item of usage.tool_calls) {
    const parsedTc = parseToolCallV2(item, knownRefs);
    if (!parsedTc) return null;
    toolCalls.push(parsedTc);
  }

  const rawDeadline = usage.total_deadline_seconds ?? null;
  if (
    rawDeadline !== null &&
    (typeof rawDeadline !== 'number' || !Number.isFinite(rawDeadline) || rawDeadline <= 0)
  ) {
    return null;
  }
  const rawElapsed = usage.elapsed_ms ?? null;
  if (
    rawElapsed !== null &&
    (typeof rawElapsed !== 'number' || !Number.isFinite(rawElapsed) || rawElapsed < 0)
  ) {
    return null;
  }

  const safety = value.safety;
  if (
    !isRecord(safety) ||
    safety.read_only_tools_only !== true ||
    safety.database_credentials_exposed_to_model !== false ||
    safety.automatic_remediation_performed !== false ||
    safety.untrusted_evidence_isolated !== true ||
    !Array.isArray(safety.allowed_tools) ||
    !safety.allowed_tools.every((t) => typeof t === 'string' && VALID_V2_TOOLS.has(t))
  ) {
    return null;
  }

  return {
    schema_version: '2',
    investigation_id: value.investigation_id,
    generated_at: value.generated_at,
    mode: 'model_backed',
    tracking_id: value.tracking_id,
    alert,
    detection: {
      classification: det.classification as DetectionClassification,
      failure_domain: det.failure_domain as FailureDomain,
      severity: det.severity as SeverityLevel,
      justification: det.justification,
      evidence_refs: det.evidence_refs,
    },
    diagnosis: {
      ...(diag.diagnosis_basis !== undefined
        ? { diagnosis_basis: diag.diagnosis_basis as DiagnosisBasis }
        : {}),
      root_cause: (diag.root_cause ?? null) as string | null,
      confidence: diag.confidence as ConfidenceLevel,
      confidence_justification: diag.confidence_justification,
      causal_chain: causalChain,
      evidence_refs: diag.evidence_refs,
      alternative_hypotheses: altHypotheses,
      missing_evidence: (diag.missing_evidence ?? []) as string[],
    },
    timeline,
    findings,
    recommendation_status: value.recommendation_status as RecommendationStatus,
    withheld_reason: (value.withheld_reason ?? null) as string | null,
    recommendation,
    approval_package: {
      package_id: pkg.package_id,
      investigation_id: pkg.investigation_id,
      generated_at: pkg.generated_at,
      status: pkg.status as ApprovalStatus,
      human_approval_required: true,
      execution_allowed: false,
      withheld_reason: (pkg.withheld_reason ?? null) as string | null,
    },
    evidence,
    uncertainty_notes: (value.uncertainty_notes ?? []) as string[],
    usage: {
      provider: usage.provider,
      model: usage.model,
      attempts,
      tool_calls: toolCalls,
      prompt_tokens: (usage.prompt_tokens ?? null) as number | null,
      completion_tokens: (usage.completion_tokens ?? null) as number | null,
      total_tokens: (usage.total_tokens ?? null) as number | null,
      tokens_reported: usage.tokens_reported,
      total_deadline_seconds: rawDeadline,
      elapsed_ms: rawElapsed,
    },
    safety: {
      read_only_tools_only: true,
      database_credentials_exposed_to_model: false,
      automatic_remediation_performed: false,
      untrusted_evidence_isolated: true,
      allowed_tools: safety.allowed_tools as AllowedV2Tool[],
    },
  };
}

export function parseInvestigationReport(value: unknown): AnyInvestigationReport | null {
  if (!isRecord(value)) return null;
  if (value.schema_version === '1') return parseReportV1(value);
  if (value.schema_version === '2') return parseReportV2(value);
  return null;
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

async function postInvestigation(
  endpoint: string,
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
    const response = await fetch(endpoint, {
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
      const expectedVersion = endpoint === INVESTIGATIONS_V2_ENDPOINT ? '2' : '1';
      if (
        !report ||
        report.tracking_id !== validation.value ||
        report.schema_version !== expectedVersion
      ) {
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

export function runInvestigation(
  trackingId: string,
  alertSummary: string = DEFAULT_STALE_ALERT_SUMMARY,
  options?: { signal?: AbortSignal; timeoutMs?: number; source?: string },
): Promise<InvestigationFetchResult> {
  return postInvestigation(INVESTIGATIONS_ENDPOINT, trackingId, alertSummary, options);
}

export function runInvestigationV2(
  trackingId: string,
  alertSummary: string = DEFAULT_STALE_ALERT_SUMMARY,
  options?: { signal?: AbortSignal; timeoutMs?: number; source?: string },
): Promise<InvestigationFetchResult> {
  return postInvestigation(INVESTIGATIONS_V2_ENDPOINT, trackingId, alertSummary, options);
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
