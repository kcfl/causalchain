"""Level 2 (schema_version='2') investigation, recommendation, and approval contracts.

Level 1 (`app.schemas`, `schema_version='1'`) stays strictly unchanged for backward
compatibility. Level 2 adds structured detection, root-cause diagnosis with confidence,
evidence-backed timeline, risk/validation/rollback remediation recommendations (withheld
when unproven), human approval packages (`execution_allowed=False`), and honest token
usage accounting (nullable when provider omits usage).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas import (
    ALLOWED_TOOL_NAME,
    AlternativeExplanation,
    EvidenceFinding,
    StaleTrackingAlert,
    _require_utc,
    has_unsupported_stopped_worker_claim,
)

PIPELINE_HEALTH_TOOL_NAME = "get_pipeline_health"
ALLOWED_V2_TOOL_NAMES: tuple[str, ...] = (ALLOWED_TOOL_NAME, PIPELINE_HEALTH_TOOL_NAME)

AllowedV2Tool = Literal["get_tracking_evidence", "get_pipeline_health"]
EvidenceSourceV2 = Literal["tracking_evidence_api", "pipeline_health_api"]
EvidenceStatusV2 = Literal["available", "not_found", "unavailable"]

DetectionClassification = Literal["incident", "false_alarm", "inconclusive"]
FailureDomain = Literal[
    "none",
    "ingestion",
    "outbox_publication",
    "stream_transport",
    "tracking_projection",
    "worker_runtime",
    "data_quality",
    "dependency",
    "configuration",
    "schema",
    "unknown",
]
SeverityLevel = Literal["critical", "high", "medium", "low", "none"]
ConfidenceLevel = Literal["high", "medium", "low", "none"]
RecommendationStatus = Literal["proposed", "withheld"]
ApprovalStatus = Literal["pending_review", "withheld"]


class EvidenceRecordV2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ref_id: str = Field(pattern=r"^ev-[1-9][0-9]*$")
    source: EvidenceSourceV2
    tool_name: AllowedV2Tool
    target: str = Field(min_length=1, max_length=256)
    status: EvidenceStatusV2
    http_status: int | None = None
    observed_at: datetime
    collected_at: datetime
    error_code: str | None = None
    error_detail: str | None = None
    data: dict[str, Any] | None = None

    @field_validator("observed_at", "collected_at")
    @classmethod
    def _check_times(cls, value: datetime) -> datetime:
        return _require_utc(value)


class ToolCallRecordV2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool_name: AllowedV2Tool
    arguments: dict[str, str]
    evidence_ref: str = Field(pattern=r"^ev-[1-9][0-9]*$")
    status: EvidenceStatusV2
    duration_ms: float = Field(ge=0.0)


class ModelAttemptRecordV2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str
    model: str
    status: Literal["accepted", "failed", "timed_out"]
    error_code: str | None = None
    duration_ms: float = Field(ge=0.0)
    prompt_tokens: int | None = Field(default=None, ge=0)
    completion_tokens: int | None = Field(default=None, ge=0)
    total_tokens: int | None = Field(default=None, ge=0)


class UsageMetadataV2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str
    model: str
    attempts: list[ModelAttemptRecordV2] = Field(min_length=1)
    tool_calls: list[ToolCallRecordV2] = Field(min_length=1)
    # Summed strictly when every attempt reported integer counts; null otherwise.
    prompt_tokens: int | None = Field(default=None, ge=0)
    completion_tokens: int | None = Field(default=None, ge=0)
    total_tokens: int | None = Field(default=None, ge=0)
    tokens_reported: bool = False
    total_deadline_seconds: float | None = Field(default=None, gt=0.0)
    elapsed_ms: float | None = Field(default=None, ge=0.0)


class IncidentDetection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    classification: DetectionClassification
    failure_domain: FailureDomain
    severity: SeverityLevel
    justification: str = Field(min_length=1, max_length=1000)
    evidence_refs: list[str] = Field(min_length=1)


class CausalStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step: int = Field(ge=1)
    component: str = Field(min_length=1, max_length=128)
    observation: str = Field(min_length=1, max_length=1000)
    evidence_refs: list[str] = Field(min_length=1)
    field_paths: list[str] = Field(min_length=1)


class IncidentDiagnosis(BaseModel):
    model_config = ConfigDict(extra="forbid")

    root_cause: str | None = Field(default=None, max_length=1000)
    confidence: ConfidenceLevel
    confidence_justification: str = Field(min_length=1, max_length=1000)
    causal_chain: list[CausalStep] = Field(default_factory=list)
    evidence_refs: list[str] = Field(min_length=1)
    alternative_hypotheses: list[AlternativeExplanation] = Field(min_length=1)
    missing_evidence: list[str] = Field(default_factory=list)


class TimelineEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timestamp: datetime
    component: str = Field(min_length=1, max_length=128)
    event: str = Field(min_length=1, max_length=500)
    evidence_refs: list[str] = Field(min_length=1)
    field_paths: list[str] = Field(min_length=1)

    @field_validator("timestamp")
    @classmethod
    def _check_ts(cls, value: datetime) -> datetime:
        return _require_utc(value)


class RiskMitigation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    risk: str = Field(min_length=1, max_length=500)
    mitigation: str = Field(min_length=1, max_length=500)


class ValidationCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    check: str = Field(min_length=1, max_length=500)
    success_criteria: str = Field(min_length=1, max_length=500)
    read_only: Literal[True] = True


class RemediationRecommendation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    proposed_remediation: str = Field(min_length=1, max_length=1000)
    justification: str = Field(min_length=1, max_length=1000)
    evidence_refs: list[str] = Field(min_length=1)
    prerequisites: list[str] = Field(default_factory=list)
    ordered_steps: list[str] = Field(min_length=1)
    affected_components: list[str] = Field(min_length=1)
    impact: str = Field(min_length=1, max_length=1000)
    risks_and_mitigations: list[RiskMitigation] = Field(min_length=1)
    validation_checks: list[ValidationCheck] = Field(min_length=1)
    rollback_conditions: list[str] = Field(min_length=1)
    rollback_procedure: list[str] = Field(min_length=1)


class ApprovalPackage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    package_id: UUID
    investigation_id: UUID
    generated_at: datetime
    status: ApprovalStatus
    human_approval_required: Literal[True] = True
    execution_allowed: Literal[False] = False
    withheld_reason: str | None = Field(default=None, max_length=500)

    @field_validator("generated_at")
    @classmethod
    def _check_generated(cls, value: datetime) -> datetime:
        return _require_utc(value)


class SafetyBoundaryV2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    read_only_tools_only: Literal[True] = True
    database_credentials_exposed_to_model: Literal[False] = False
    automatic_remediation_performed: Literal[False] = False
    untrusted_evidence_isolated: Literal[True] = True
    allowed_tools: list[AllowedV2Tool] = Field(default_factory=lambda: list(ALLOWED_V2_TOOL_NAMES))


class ModelReportDraftV2(BaseModel):
    """Strict structured JSON draft emitted by the model for Level 2 investigations."""

    model_config = ConfigDict(extra="forbid")

    detection: IncidentDetection
    diagnosis: IncidentDiagnosis
    recommendation: RemediationRecommendation | None = None
    withheld_reason: str | None = Field(default=None, max_length=500)
    uncertainty_notes: list[str] = Field(default_factory=list)


class InvestigationReportV2(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["2"] = "2"
    investigation_id: UUID
    generated_at: datetime
    mode: Literal["model_backed"] = "model_backed"
    tracking_id: str
    alert: StaleTrackingAlert
    detection: IncidentDetection
    diagnosis: IncidentDiagnosis
    timeline: list[TimelineEntry] = Field(min_length=1)
    findings: list[EvidenceFinding] = Field(min_length=1)
    recommendation_status: RecommendationStatus
    withheld_reason: str | None = None
    recommendation: RemediationRecommendation | None = None
    approval_package: ApprovalPackage
    evidence: list[EvidenceRecordV2] = Field(min_length=1)
    uncertainty_notes: list[str] = Field(default_factory=list)
    usage: UsageMetadataV2
    safety: SafetyBoundaryV2 = Field(default_factory=SafetyBoundaryV2)

    @field_validator("generated_at")
    @classmethod
    def _check_generated_at(cls, value: datetime) -> datetime:
        return _require_utc(value)


def _resolve_field_path_v2(
    raw_citation: str,
    *,
    cited_refs: set[str],
    records_by_ref: dict[str, EvidenceRecordV2],
    context: str,
) -> None:
    if (
        not raw_citation
        or raw_citation != raw_citation.strip()
        or any(ch.isspace() for ch in raw_citation)
        or ":" not in raw_citation
    ):
        raise ValueError(f"invalid_field_citation:{context}")
    ref_id, path = raw_citation.split(":", 1)
    if not ref_id or not path or ":" in path:
        raise ValueError(f"invalid_field_citation:{context}")
    if ref_id not in records_by_ref:
        raise ValueError(f"unknown_field_record:{context}")
    if ref_id not in cited_refs:
        raise ValueError(f"uncited_field_record:{context}")
    segments = path.split(".")
    if any(not seg for seg in segments):
        raise ValueError(f"invalid_field_citation:{context}")

    node: Any = records_by_ref[ref_id].model_dump(mode="json")
    for seg in segments:
        if isinstance(node, dict) and seg in node:
            node = node[seg]
        elif isinstance(node, list) and seg.isdigit() and int(seg) < len(node):
            node = node[int(seg)]
        else:
            raise ValueError(f"nonexistent_field_path:{context}")


def _latest_record(
    evidence_records: list[EvidenceRecordV2], tool_name: AllowedV2Tool
) -> EvidenceRecordV2 | None:
    matches = [rec for rec in evidence_records if rec.tool_name == tool_name]
    return matches[-1] if matches else None


def derive_v2_signals(
    evidence_records: list[EvidenceRecordV2],
) -> dict[str, Any]:
    """Summarize strictly observed facts from tracking and pipeline-health evidence."""
    tracking = _latest_record(evidence_records, ALLOWED_TOOL_NAME)
    pipeline = _latest_record(evidence_records, PIPELINE_HEALTH_TOOL_NAME)

    tracking_available = tracking is not None and tracking.status == "available" and tracking.data
    tdata = tracking.data if tracking_available and tracking is not None else {}
    comparison = tdata.get("comparison") if isinstance(tdata.get("comparison"), dict) else {}
    accepted = tdata.get("accepted") if isinstance(tdata.get("accepted"), dict) else None
    outbox = accepted.get("outbox") if isinstance(accepted, dict) else None
    outbox_status = outbox.get("status") if isinstance(outbox, dict) else None
    caught_up = comparison.get("projection_caught_up")

    pipeline_available = pipeline is not None and pipeline.status == "available" and pipeline.data
    pdata = pipeline.data if pipeline_available and pipeline is not None else {}
    worker_probe = pdata.get("worker_probe") if isinstance(pdata.get("worker_probe"), dict) else {}
    publisher_probe = (
        pdata.get("publisher_probe") if isinstance(pdata.get("publisher_probe"), dict) else {}
    )
    redis_group = (
        pdata.get("redis_consumer_group")
        if isinstance(pdata.get("redis_consumer_group"), dict)
        else (
            tdata.get("redis_consumer_group")
            if isinstance(tdata.get("redis_consumer_group"), dict)
            else {}
        )
    )

    return {
        "tracking": tracking,
        "pipeline": pipeline,
        "tracking_status": tracking.status if tracking is not None else "missing",
        "caught_up": caught_up,
        "has_accepted": accepted is not None,
        "outbox_status": outbox_status,
        "accepted_sequence": comparison.get("accepted_sequence"),
        "projected_sequence": comparison.get("projected_sequence"),
        "projection_lag_events": comparison.get("projection_lag_events"),
        "worker_probe_status": worker_probe.get("status") if pipeline_available else None,
        "worker_probe_error": worker_probe.get("error") if pipeline_available else None,
        "publisher_probe_status": publisher_probe.get("status") if pipeline_available else None,
        "publisher_probe_error": publisher_probe.get("error") if pipeline_available else None,
        "redis_status": redis_group.get("status"),
        "redis_error": redis_group.get("error"),
        "redis_lag": redis_group.get("lag"),
        "redis_pending": redis_group.get("pending_entries"),
        "redis_consumers": redis_group.get("consumers"),
    }


def _parse_iso_utc(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    norm = raw.replace("Z", "+00:00") if raw.endswith("Z") else raw
    try:
        dt = datetime.fromisoformat(norm)
    except ValueError:
        return None
    if dt.tzinfo is None or dt.utcoffset() is None:
        return None
    return dt.astimezone(UTC)


def build_v2_timeline(evidence_records: list[EvidenceRecordV2]) -> list[TimelineEntry]:
    """Deterministically construct a UTC-ordered timeline strictly from collected evidence."""
    entries: list[TimelineEntry] = []
    for rec in evidence_records:
        ref = rec.ref_id
        if rec.tool_name == ALLOWED_TOOL_NAME and rec.status == "available" and rec.data:
            data = rec.data
            accepted = data.get("accepted")
            if isinstance(accepted, dict):
                seq = accepted.get("sequence")
                etype = accepted.get("event_type")
                fac = accepted.get("facility_id")
                occ = _parse_iso_utc(accepted.get("occurred_at"))
                if occ is not None:
                    entries.append(
                        TimelineEntry(
                            timestamp=occ,
                            component="shipment-scanner",
                            event=f"Shipment event seq {seq} ({etype}) occurred at {fac}.",
                            evidence_refs=[ref],
                            field_paths=[f"{ref}:data.accepted.occurred_at"],
                        )
                    )
                ing = _parse_iso_utc(accepted.get("ingested_at"))
                if ing is not None:
                    entries.append(
                        TimelineEntry(
                            timestamp=ing,
                            component="shipment-scanner",
                            event=f"Scanner committed event seq {seq} ({etype}) to PostgreSQL.",
                            evidence_refs=[ref],
                            field_paths=[f"{ref}:data.accepted.ingested_at"],
                        )
                    )
                outbox = accepted.get("outbox")
                if isinstance(outbox, dict):
                    pub = _parse_iso_utc(outbox.get("published_at"))
                    if pub is not None:
                        entries.append(
                            TimelineEntry(
                                timestamp=pub,
                                component="outbox-publisher",
                                event=(
                                    f"Outbox published event seq {seq} to Redis Streams "
                                    f"(status={outbox.get('status')})."
                                ),
                                evidence_refs=[ref],
                                field_paths=[
                                    f"{ref}:data.accepted.outbox.published_at",
                                    f"{ref}:data.accepted.outbox.status",
                                ],
                            )
                        )
            projection = data.get("projection")
            if isinstance(projection, dict):
                proj_ts = _parse_iso_utc(projection.get("projected_at"))
                if proj_ts is not None:
                    entries.append(
                        TimelineEntry(
                            timestamp=proj_ts,
                            component="tracking-worker",
                            event=(
                                f"Tracking projection updated to seq {projection.get('sequence')} "
                                f"({projection.get('event_type')} at "
                                f"{projection.get('facility_id')})."
                            ),
                            evidence_refs=[ref],
                            field_paths=[f"{ref}:data.projection.projected_at"],
                        )
                    )
            entries.append(
                TimelineEntry(
                    timestamp=rec.observed_at,
                    component="tracking-evidence-api",
                    event=(
                        f"Evidence API snapshot assembled "
                        f"(accepted={data.get('comparison', {}).get('accepted_sequence')}, "
                        f"projected={data.get('comparison', {}).get('projected_sequence')})."
                    ),
                    evidence_refs=[ref],
                    field_paths=[f"{ref}:observed_at"],
                )
            )
        elif rec.tool_name == PIPELINE_HEALTH_TOOL_NAME and rec.status == "available" and rec.data:
            data = rec.data
            worker = data.get("worker_probe") if isinstance(data.get("worker_probe"), dict) else {}
            pub = (
                data.get("publisher_probe") if isinstance(data.get("publisher_probe"), dict) else {}
            )
            entries.append(
                TimelineEntry(
                    timestamp=rec.observed_at,
                    component="pipeline-health-api",
                    event=(
                        f"Independent pipeline probe observed worker={worker.get('status')} "
                        f"(error={worker.get('error')}), publisher={pub.get('status')} "
                        f"(error={pub.get('error')})."
                    ),
                    evidence_refs=[ref],
                    field_paths=[
                        f"{ref}:observed_at",
                        f"{ref}:data.worker_probe.status",
                        f"{ref}:data.publisher_probe.status",
                    ],
                )
            )
        else:
            entries.append(
                TimelineEntry(
                    timestamp=rec.observed_at,
                    component=rec.source,
                    event=(
                        f"{rec.tool_name} returned status={rec.status} "
                        f"(error_code={rec.error_code or 'none'})."
                    ),
                    evidence_refs=[ref],
                    field_paths=[f"{ref}:status", f"{ref}:error_code"],
                )
            )

    entries.sort(key=lambda item: item.timestamp)
    return entries


def build_v2_findings(evidence_records: list[EvidenceRecordV2]) -> list[EvidenceFinding]:
    """Derive deterministic operator-facing facts across tracking and pipeline evidence."""
    findings: list[EvidenceFinding] = []
    tracking = _latest_record(evidence_records, ALLOWED_TOOL_NAME)
    if tracking is None:
        raise ValueError("no_tracking_evidence")

    tref = tracking.ref_id
    if tracking.status != "available" or not tracking.data:
        findings.append(
            EvidenceFinding(
                id="f-1",
                statement=(
                    f"Tracking evidence API reported status={tracking.status} "
                    f"(error_code={tracking.error_code or 'none'}); "
                    "sequence comparison is unavailable."
                ),
                certainty="uncertain",
                evidence_refs=[tref],
                field_paths=[f"{tref}:status", f"{tref}:error_code", f"{tref}:http_status"],
            )
        )
    else:
        data = tracking.data
        comp = data.get("comparison") or {}
        accepted = data.get("accepted")
        outbox = accepted.get("outbox") if isinstance(accepted, dict) else None
        outbox_status = outbox.get("status") if isinstance(outbox, dict) else None
        acc_seq = comp.get("accepted_sequence")
        proj_seq = comp.get("projected_sequence")
        lag = comp.get("projection_lag_events")
        caught_up = comp.get("projection_caught_up")
        fpaths = [
            f"{tref}:data.comparison.accepted_sequence",
            f"{tref}:data.comparison.projected_sequence",
            f"{tref}:data.comparison.projection_lag_events",
            f"{tref}:data.comparison.projection_caught_up",
        ]
        if data.get("projection") is None:
            fpaths.append(f"{tref}:data.projection")
        if isinstance(accepted, dict) and isinstance(outbox, dict):
            fpaths.append(f"{tref}:data.accepted.outbox.status")
        elif isinstance(accepted, dict):
            fpaths.append(f"{tref}:data.accepted.outbox")
        else:
            fpaths.append(f"{tref}:data.accepted")
        outbox_clause = f" Outbox status is {outbox_status}." if outbox_status else ""
        unit = "event" if lag == 1 else "events"
        certainty: Literal["observed", "uncertain"] = "observed"
        if caught_up is True:
            stmt = (
                f"Accepted sequence {acc_seq} matches projected sequence {proj_seq} "
                f"(projection_caught_up=true).{outbox_clause}"
            )
        elif caught_up is False and proj_seq is None:
            stmt = (
                f"Accepted sequence {acc_seq} has not been projected yet "
                f"(projected sequence is null, lag={lag} {unit}, "
                f"projection_caught_up=false).{outbox_clause}"
            )
        elif caught_up is False and acc_seq is not None and proj_seq is not None:
            stmt = (
                f"Accepted sequence {acc_seq} is ahead of projected sequence {proj_seq} "
                f"(lag={lag} {unit}, projection_caught_up=false).{outbox_clause}"
            )
        else:
            certainty = "uncertain"
            stmt = (
                f"Sequence comparison is incomplete (accepted_sequence={acc_seq}, "
                f"projected_sequence={proj_seq}, projection_caught_up={caught_up}).{outbox_clause}"
            )
        findings.append(
            EvidenceFinding(
                id="f-1",
                statement=stmt,
                certainty=certainty,
                evidence_refs=[tref],
                field_paths=fpaths,
            )
        )

    pipeline = _latest_record(evidence_records, PIPELINE_HEALTH_TOOL_NAME)
    if pipeline is not None:
        pref = pipeline.ref_id
        if pipeline.status == "available" and pipeline.data:
            pdata = pipeline.data
            wp = pdata.get("worker_probe") if isinstance(pdata.get("worker_probe"), dict) else {}
            pp = (
                pdata.get("publisher_probe")
                if isinstance(pdata.get("publisher_probe"), dict)
                else {}
            )
            pg_out = pdata.get("outbox") if isinstance(pdata.get("outbox"), dict) else {}
            findings.append(
                EvidenceFinding(
                    id=f"f-{len(findings) + 1}",
                    statement=(
                        f"Independent pipeline health observed worker_probe={wp.get('status')} "
                        f"(error={wp.get('error')}), publisher_probe={pp.get('status')} "
                        f"(error={pp.get('error')}), "
                        f"outbox_pending={pg_out.get('pending_count')}."
                    ),
                    certainty="observed",
                    evidence_refs=[pref],
                    field_paths=[
                        f"{pref}:data.worker_probe.status",
                        f"{pref}:data.worker_probe.error",
                        f"{pref}:data.publisher_probe.status",
                        f"{pref}:data.publisher_probe.error",
                        f"{pref}:data.outbox.pending_count",
                    ],
                )
            )
        else:
            findings.append(
                EvidenceFinding(
                    id=f"f-{len(findings) + 1}",
                    statement=(
                        f"Independent pipeline health API reported status={pipeline.status} "
                        f"(error_code={pipeline.error_code or 'none'})."
                    ),
                    certainty="uncertain",
                    evidence_refs=[pref],
                    field_paths=[f"{pref}:status", f"{pref}:error_code"],
                )
            )

    if tracking.status == "available" and tracking.data:
        rg = tracking.data.get("redis_consumer_group") or {}
        if rg.get("status") == "unavailable":
            findings.append(
                EvidenceFinding(
                    id=f"f-{len(findings) + 1}",
                    statement=(
                        f"Redis consumer-group metrics are unavailable "
                        f"(error={rg.get('error') or 'unavailable'}); "
                        "counts remain null and were not coerced to zero."
                    ),
                    certainty="uncertain",
                    evidence_refs=[tref],
                    field_paths=[
                        f"{tref}:data.redis_consumer_group.status",
                        f"{tref}:data.redis_consumer_group.error",
                        f"{tref}:data.redis_consumer_group.pending_entries",
                        f"{tref}:data.redis_consumer_group.lag",
                        f"{tref}:data.redis_consumer_group.consumers",
                    ],
                )
            )
    return findings


def validate_v2_report_draft(
    draft: ModelReportDraftV2,
    evidence_records: list[EvidenceRecordV2],
) -> tuple[RecommendationStatus, str | None, list[str]]:
    """Enforce citation integrity, detection consistency, root-cause discipline, and safety."""
    records_by_ref = {rec.ref_id: rec for rec in evidence_records}
    valid_refs = set(records_by_ref.keys())
    if not valid_refs:
        raise ValueError("no_evidence_collected")

    def _check_refs(refs: list[str], context: str) -> set[str]:
        if not refs:
            raise ValueError(f"missing_citations:{context}")
        if any(ref not in valid_refs for ref in refs):
            raise ValueError(f"unknown_citations:{context}")
        return set(refs)

    _check_refs(draft.detection.evidence_refs, "detection")
    _check_refs(draft.diagnosis.evidence_refs, "diagnosis")
    for idx, step in enumerate(draft.diagnosis.causal_chain, start=1):
        ctx = f"causal_chain[{idx}]"
        cited = _check_refs(step.evidence_refs, ctx)
        for fp in step.field_paths:
            _resolve_field_path_v2(fp, cited_refs=cited, records_by_ref=records_by_ref, context=ctx)
    for idx, alt in enumerate(draft.diagnosis.alternative_hypotheses, start=1):
        _check_refs(alt.evidence_refs, f"alternative_hypotheses[{idx}]")

    signals = derive_v2_signals(evidence_records)
    tracking_status = signals["tracking_status"]
    caught_up = signals["caught_up"]
    outbox_status = signals["outbox_status"]
    worker_probe_status = signals["worker_probe_status"]
    publisher_probe_status = signals["publisher_probe_status"]
    notes = [note.strip() for note in draft.uncertainty_notes if note.strip()]

    # Evidence-backed classification enforcement.
    if tracking_status != "available" or (
        caught_up is not True and (not signals["has_accepted"] or outbox_status is None)
    ):
        if draft.detection.classification != "inconclusive":
            raise ValueError("classification_mismatch_expected_inconclusive")
        if draft.diagnosis.root_cause is not None:
            raise ValueError("unsupported_root_cause_on_insufficient_evidence")
        if draft.recommendation is not None:
            raise ValueError("recommendation_must_be_withheld_on_insufficient_evidence")
        if draft.detection.severity != "none":
            raise ValueError("severity_must_be_none_when_inconclusive")
        if draft.diagnosis.confidence != "none":
            raise ValueError("confidence_must_be_none_when_inconclusive")
    elif caught_up is True:
        if draft.detection.classification != "false_alarm":
            raise ValueError("classification_mismatch_expected_false_alarm")
        if draft.detection.failure_domain != "none":
            raise ValueError("failure_domain_must_be_none_on_false_alarm")
        if draft.detection.severity != "none":
            raise ValueError("severity_must_be_none_on_false_alarm")
        if draft.diagnosis.root_cause is not None:
            raise ValueError("unsupported_root_cause_on_false_alarm")
        if draft.recommendation is not None:
            raise ValueError("recommendation_must_be_withheld_on_false_alarm")
    elif caught_up is False:
        if draft.detection.classification != "incident":
            raise ValueError("classification_mismatch_expected_incident")
        if draft.detection.severity == "none":
            raise ValueError("incident_requires_nonzero_severity")
        if draft.detection.failure_domain == "none":
            raise ValueError("incident_requires_failure_domain")

        # Worker-stopped diagnosis requires independent worker-health evidence.
        has_direct_worker_unhealthy = worker_probe_status in {"unavailable", "unhealthy"}
        if draft.diagnosis.root_cause and has_unsupported_stopped_worker_claim(
            draft.diagnosis.root_cause
        ):
            if not has_direct_worker_unhealthy:
                raise ValueError("unsupported_worker_root_cause")
        if outbox_status == "PUBLISHED" and not has_direct_worker_unhealthy:
            if draft.diagnosis.confidence == "high":
                raise ValueError("overconfident_diagnosis_without_worker_evidence")
            caveat = (
                "No independent unhealthy tracking-worker observation was collected; "
                "a stopped worker cannot be confirmed from a trailing projection alone."
            )
            if caveat[:36].lower() not in " ".join(notes).lower():
                notes.append(caveat)
        if outbox_status == "PENDING" and publisher_probe_status not in {
            "unavailable",
            "unhealthy",
        }:
            if draft.diagnosis.confidence == "high":
                raise ValueError("overconfident_diagnosis_without_publisher_evidence")

    # Validate recommendation citations and human-only safety when proposed.
    if draft.recommendation is not None:
        _check_refs(draft.recommendation.evidence_refs, "recommendation")
        rec_status: RecommendationStatus = "proposed"
        withheld_reason: str | None = None
    else:
        rec_status = "withheld"
        withheld_reason = (draft.withheld_reason or "").strip() or (
            "No remediation proposed because no actionable confirmed incident was established."
            if caught_up is True
            else "Remediation withheld pending sufficient corroborating evidence."
        )

    if signals["redis_status"] == "unavailable":
        err = signals["redis_error"] or "unavailable"
        rcaveat = (
            f"Redis consumer-group metrics were unavailable ({err}); "
            "missing counts were preserved as null and not coerced to zero."
        )
        if rcaveat[:32].lower() not in " ".join(notes).lower():
            notes.append(rcaveat)

    if signals["pipeline"] is None:
        pcaveat = (
            "Independent pipeline health evidence (get_pipeline_health) was not collected; "
            "worker and publisher runtime states remain unverified."
        )
        if pcaveat[:36].lower() not in " ".join(notes).lower():
            notes.append(pcaveat)

    return rec_status, withheld_reason, notes
