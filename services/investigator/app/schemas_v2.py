"""Level 2 (schema_version='2') investigation, recommendation, and approval contracts.

Level 1 (`app.schemas`, `schema_version='1'`) stays strictly unchanged for backward
compatibility. Level 2 adds structured detection, root-cause diagnosis with confidence,
evidence-backed timeline, risk/validation/rollback remediation recommendations (withheld
when unproven), human approval packages (`execution_allowed=False`), and honest token
usage accounting (nullable when provider omits usage).
"""

from __future__ import annotations

import re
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

_STOPPED_PUBLISHER_CLAIM_RE = re.compile(
    r"\b("
    r"(?:outbox[- ]?)?publisher\s+(?:is|was|has|appears?\s+to\s+be)\s+"
    r"(?:stopped|down|crashed|dead|offline|halted)"
    r"|(?:caused|blocked)\s+by\s+(?:a\s+|the\s+)?(?:stopped|down|crashed|dead|offline)\s+"
    r"(?:outbox[- ]?)?publisher"
    r"|root\s+cause\s+is\s+(?:a\s+|the\s+)?(?:stopped|down|crashed|dead|offline)\s+"
    r"(?:outbox[- ]?)?publisher"
    r")\b",
    re.IGNORECASE,
)
_NEGATION_OR_HEDGE_RE = re.compile(
    r"\b(?:no|not|cannot|can't|couldn't|never|without|whether|unconfirmed|unproven|"
    r"may|might|could|possibly|potentially|if)\b",
    re.IGNORECASE,
)
_DESTRUCTIVE_OR_AUTO_EXEC_RE = re.compile(
    r"\b(?:drop\s+table|truncate\s+table|delete\s+from|flushall|flushdb|xdel|xtrim|"
    r"auto(?:matically)?[- ]?(?:restart|remediate|execute|fix)|execute\s+automatically)\b",
    re.IGNORECASE,
)
_RESTART_ACTION_RE = re.compile(r"\b(?:restart|start|reboot|redeploy|kill|stop)\b", re.IGNORECASE)
_WORKER_TARGET_RE = re.compile(r"\b(?:tracking[- ]?)?worker\b", re.IGNORECASE)
_PUBLISHER_TARGET_RE = re.compile(r"\b(?:outbox[- ]?)?publisher\b", re.IGNORECASE)
_PUB_DRAIN_VALIDATION_RE = re.compile(
    r"\b(?:pending_count|pending\s+(?:rows?|events?|count|outbox)|outbox[.\s_]+pending|"
    r"outbox[.\s_]+status|published|publication\s+(?:drain|resum)|"
    r"drain(?:s|ed|ing)?\s+(?:the\s+)?(?:pending|outbox)|"
    r"backlog\s+(?:clears?|drains?|drops?|zero|0)|oldest_pending_age)\b",
    re.IGNORECASE,
)
_CLAIMED_PUBLISHED_RE = re.compile(
    r"\b(?:(?:is|was|are|were|has\s+been|already|remains?)\s+published"
    r"|published\s+(?:seq(?:uence)?|event|scan)"
    r"|publication\s+succeeded"
    r"|outbox(?:\.status)?\s*(?:==|=|:)\s*['\"]?published['\"]?)\b",
    re.IGNORECASE,
)
_CLAIMED_PENDING_EVENT_RE = re.compile(
    r"\b(?:(?:seq(?:uence)?\s*\d+|this\s+event|latest\s+(?:accepted\s+)?event|accepted\s+event)"
    r"\s+(?:is|was|remains?)\s+(?:still\s+)?(?:pending|unpublished|not\s+(?:yet\s+)?published)"
    r"|awaiting\s+publication"
    r"|un-?published\s+(?:seq(?:uence)?|event|scan)"
    r"|outbox(?:\.status)?\s*(?:==|=|:)\s*['\"]?pending['\"]?)\b",
    re.IGNORECASE,
)
_PUB_CONDITIONAL_PREFIX_RE = re.compile(
    r"\b(?:not|never|no(?:\s+longer)?|before|until|once|after|when|will|would|should|"
    r"expect\w*|verify|check|confirm|if|whether|can't|cannot|failed\s+to)\b",
    re.IGNORECASE,
)


def has_contradictory_publication_claim(text: str, outbox_status: str | None) -> bool:
    """Return True when observed-state prose contradicts the recorded outbox.status."""
    if not text or outbox_status not in ("PENDING", "FAILED", "PUBLISHED"):
        return False
    pattern = (
        _CLAIMED_PUBLISHED_RE
        if outbox_status in {"PENDING", "FAILED"}
        else (_CLAIMED_PENDING_EVENT_RE)
    )
    for match in pattern.finditer(text):
        prefix = text[max(0, match.start() - 36) : match.start()]
        if not _PUB_CONDITIONAL_PREFIX_RE.search(prefix):
            return True
    return False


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
DiagnosisBasis = Literal[
    "observed_probe_failure",
    "suspected_component_failure",
    "confirmed_root_cause",
    "no_pipeline_lag_observed",
    "inconclusive",
]
RecommendationStatus = Literal["proposed", "withheld"]
ApprovalStatus = Literal["pending_review", "withheld"]


def has_unsupported_stopped_publisher_claim(statement: str) -> bool:
    """Return True if a statement positively asserts a stopped/crashed publisher."""
    for match in _STOPPED_PUBLISHER_CLAIM_RE.finditer(statement):
        prefix = statement[max(0, match.start() - 48) : match.start()]
        if not _NEGATION_OR_HEDGE_RE.search(prefix):
            return True
    return False


def _has_unsafe_remediation_action(text: str) -> bool:
    return bool(_DESTRUCTIVE_OR_AUTO_EXEC_RE.search(text))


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

    diagnosis_basis: DiagnosisBasis = "inconclusive"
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
) -> Any:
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
    return node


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
    outbox_summary = pdata.get("outbox") if isinstance(pdata.get("outbox"), dict) else {}
    projections_summary = (
        pdata.get("projections") if isinstance(pdata.get("projections"), dict) else {}
    )

    acc_seq = comparison.get("accepted_sequence")
    proj_seq = comparison.get("projected_sequence")
    lag_events = comparison.get("projection_lag_events")
    projection = tdata.get("projection") if isinstance(tdata.get("projection"), dict) else None

    # Compare the summary with the actual events before relying on a catch-up flag.
    evidence_conflict = False
    if tracking_available and accepted is None:
        evidence_conflict = projection is not None or caught_up is True
    elif tracking_available and accepted is not None:
        evidence_conflict = (
            type(acc_seq) is not int
            or acc_seq < 1
            or accepted.get("sequence") != acc_seq
            or type(lag_events) is not int
        )
        if not evidence_conflict and projection is None:
            evidence_conflict = proj_seq is not None or lag_events != acc_seq or caught_up is True
        elif not evidence_conflict and projection is not None:
            evidence_conflict = (
                type(proj_seq) is not int
                or not 1 <= proj_seq <= acc_seq
                or projection.get("sequence") != proj_seq
                or lag_events != acc_seq - proj_seq
                or caught_up is not (acc_seq == proj_seq)
                or (
                    acc_seq == proj_seq
                    and (
                        not accepted.get("event_id")
                        or accepted["event_id"] != projection.get("event_id")
                    )
                )
            )

    worker_status = worker_probe.get("status") if pipeline_available else None
    worker_error = worker_probe.get("error") if pipeline_available else None
    pub_status = publisher_probe.get("status") if pipeline_available else None
    pub_error = publisher_probe.get("error") if pipeline_available else None

    worker_probe_failed = worker_status in ("unhealthy", "unavailable") and (
        worker_error != "not_configured"
    )
    pub_probe_failed = pub_status in ("unhealthy", "unavailable") and pub_error != "not_configured"
    outbox_pending_count = outbox_summary.get("pending_count") if pipeline_available else None
    outbox_failed_count = outbox_summary.get("failed_count") if pipeline_available else None
    total_shipments = projections_summary.get("total_shipments") if pipeline_available else None
    projected_shipments = (
        projections_summary.get("projected_shipments") if pipeline_available else None
    )
    redis_lag = redis_group.get("lag")
    redis_pending = redis_group.get("pending_entries")

    pipeline_anomaly = bool(
        worker_probe_failed
        or pub_probe_failed
        or (isinstance(outbox_pending_count, int) and outbox_pending_count > 0)
        or (isinstance(outbox_failed_count, int) and outbox_failed_count > 0)
        or (isinstance(redis_lag, int) and redis_lag > 0)
        or (isinstance(redis_pending, int) and redis_pending > 0)
        or (
            isinstance(total_shipments, int)
            and isinstance(projected_shipments, int)
            and projected_shipments < total_shipments
        )
    )

    return {
        "tracking": tracking,
        "pipeline": pipeline,
        "tracking_status": tracking.status if tracking is not None else "missing",
        "caught_up": caught_up,
        "has_accepted": accepted is not None,
        "outbox_status": outbox_status,
        "accepted_sequence": acc_seq,
        "projected_sequence": proj_seq,
        "projection_lag_events": lag_events,
        "evidence_conflict": evidence_conflict,
        "pipeline_anomaly": pipeline_anomaly,
        "worker_probe_status": worker_status,
        "worker_probe_error": worker_error,
        "worker_probe_failed": worker_probe_failed,
        "worker_probe_unconfigured": worker_error == "not_configured",
        "publisher_probe_status": pub_status,
        "publisher_probe_error": pub_error,
        "publisher_probe_failed": pub_probe_failed,
        "publisher_probe_unconfigured": pub_error == "not_configured",
        "outbox_pending_count": outbox_pending_count,
        "outbox_failed_count": outbox_failed_count,
        "redis_status": redis_group.get("status"),
        "redis_error": redis_group.get("error"),
        "redis_lag": redis_lag,
        "redis_pending": redis_pending,
        "redis_consumers": redis_group.get("consumers"),
    }


_TRACKING_CANDIDATE_PATHS = (
    "status",
    "http_status",
    "error_code",
    "data.comparison.accepted_sequence",
    "data.comparison.projected_sequence",
    "data.comparison.projection_lag_events",
    "data.comparison.projection_caught_up",
    "data.accepted",
    "data.accepted.sequence",
    "data.accepted.event_type",
    "data.accepted.facility_id",
    "data.accepted.outbox",
    "data.accepted.outbox.status",
    "data.accepted.outbox.published_at",
    "data.accepted.outbox.last_error",
    "data.projection",
    "data.projection.sequence",
    "data.projection.event_type",
    "data.projection.facility_id",
    "data.redis_consumer_group.status",
    "data.redis_consumer_group.error",
    "data.redis_consumer_group.pending_entries",
    "data.redis_consumer_group.lag",
    "data.redis_consumer_group.consumers",
)

_PIPELINE_CANDIDATE_PATHS = (
    "status",
    "http_status",
    "error_code",
    "data.outbox.pending_count",
    "data.outbox.oldest_pending_age_seconds",
    "data.outbox.failed_count",
    "data.projections.total_shipments",
    "data.projections.projected_shipments",
    "data.redis_consumer_group.status",
    "data.redis_consumer_group.error",
    "data.redis_consumer_group.pending_entries",
    "data.redis_consumer_group.lag",
    "data.worker_probe.status",
    "data.worker_probe.error",
    "data.worker_probe.failures_total",
    "data.publisher_probe.status",
    "data.publisher_probe.error",
    "data.publisher_probe.failures_total",
)


def _path_exists(root: dict[str, Any], path: str) -> bool:
    node: Any = root
    for seg in path.split("."):
        if isinstance(node, dict) and seg in node:
            node = node[seg]
        elif isinstance(node, list) and seg.isdigit() and int(seg) < len(node):
            node = node[int(seg)]
        else:
            return False
    return True


def classify_v2_evidence_eligibility(signals: dict[str, Any]) -> dict[str, Any]:
    """Single source of truth for classification, recommendation, and prompt eligibility."""
    incomplete_or_conflicting = (
        signals["tracking_status"] != "available"
        or signals["evidence_conflict"]
        or not isinstance(signals["caught_up"], bool)
        or (
            signals["caught_up"] is True
            and signals["pipeline"] is not None
            and signals["pipeline"].status != "available"
        )
        or (
            signals["caught_up"] is not True
            and (
                not signals["has_accepted"]
                or signals["outbox_status"] not in ("PENDING", "PUBLISHED", "FAILED")
            )
        )
    )
    if incomplete_or_conflicting:
        return {
            "branch": "incomplete_or_conflicting",
            "allowed_classifications": ["inconclusive"],
            "recommendation_eligible": False,
            "required_null_fields": ["root_cause", "recommendation"],
            "prompt_profile": "withheld",
        }
    if signals["caught_up"] is True:
        if signals["pipeline_anomaly"]:
            return {
                "branch": "caught_up_with_anomaly",
                "allowed_classifications": ["incident", "inconclusive"],
                "recommendation_eligible": True,
                "required_null_fields": [],
                "prompt_profile": "full",
            }
        return {
            "branch": "caught_up_no_anomaly",
            "allowed_classifications": ["false_alarm", "inconclusive"],
            "recommendation_eligible": False,
            "required_null_fields": ["root_cause", "recommendation"],
            "prompt_profile": "withheld",
        }
    return {
        "branch": "lagging_incident",
        "allowed_classifications": ["incident"],
        "recommendation_eligible": True,
        "required_null_fields": [],
        "prompt_profile": "full",
    }


def build_v2_observed_context(evidence_records: list[EvidenceRecordV2]) -> dict[str, Any]:
    """Derive valid citation paths and factual boundary constraints from collected evidence."""
    valid_field_paths: list[str] = []
    for rec in evidence_records:
        dumped = rec.model_dump(mode="json")
        candidates = (
            _TRACKING_CANDIDATE_PATHS
            if rec.tool_name == ALLOWED_TOOL_NAME
            else _PIPELINE_CANDIDATE_PATHS
        )
        for path in candidates:
            if _path_exists(dumped, path):
                valid_field_paths.append(f"{rec.ref_id}:{path}")

    signals = derive_v2_signals(evidence_records)
    eligibility = classify_v2_evidence_eligibility(signals)
    if signals["tracking_status"] != "available":
        boundary = "tracking_evidence_unavailable_or_missing"
    elif signals["evidence_conflict"]:
        boundary = "conflicting_evidence"
    elif eligibility["branch"] == "incomplete_or_conflicting":
        boundary = "incomplete_evidence"
    elif signals["caught_up"] is True:
        boundary = (
            "caught_up_with_pipeline_anomaly"
            if signals["pipeline_anomaly"]
            else "caught_up_no_pipeline_anomaly"
        )
    elif signals["outbox_status"] == "PENDING":
        boundary = "at_outbox_publication_pending"
    elif signals["outbox_status"] == "FAILED":
        boundary = "at_outbox_publication_failed"
    elif signals["outbox_status"] == "PUBLISHED":
        boundary = "after_outbox_publication_projection_trailing"
    else:
        boundary = "unknown"

    excluded_domains: list[str] = []
    if signals["caught_up"] is False:
        if signals["outbox_status"] in ("PENDING", "FAILED"):
            excluded_domains.extend(["worker_runtime", "tracking_projection", "stream_transport"])
        elif signals["outbox_status"] == "PUBLISHED":
            excluded_domains.append("outbox_publication")
        if signals["worker_probe_status"] == "healthy" and "worker_runtime" not in excluded_domains:
            excluded_domains.append("worker_runtime")

    pub_state: str | None = None
    pub_fact = "Publication state is unknown or unavailable; do not assert published or pending."
    if (
        signals["tracking_status"] == "available"
        and signals["has_accepted"]
        and not (signals["evidence_conflict"])
    ):
        raw_ob = signals["outbox_status"]
        if raw_ob == "PENDING":
            pub_state = "PENDING"
            pub_fact = (
                "Latest accepted event is NOT yet published (outbox.status=PENDING); "
                "never describe it as published in observed-state prose."
            )
        elif raw_ob == "FAILED":
            pub_state = "FAILED"
            pub_fact = (
                "Latest accepted event publication FAILED (outbox.status=FAILED); "
                "never describe it as published."
            )
        elif raw_ob == "PUBLISHED":
            pub_state = "PUBLISHED"
            pub_fact = (
                "Latest accepted event IS published (outbox.status=PUBLISHED); "
                "never describe this event as pending/awaiting publication."
            )

    return {
        "server_derived_context": True,
        "observed_boundary": boundary,
        "publication_state": pub_state,
        "publication_fact": pub_fact,
        "allowed_classifications": eligibility["allowed_classifications"],
        "recommendation_eligible": eligibility["recommendation_eligible"],
        "required_null_fields": eligibility["required_null_fields"],
        "prompt_profile": eligibility["prompt_profile"],
        "excluded_incident_domains": excluded_domains,
        "observed_signals": {
            "accepted_sequence": signals["accepted_sequence"],
            "projected_sequence": signals["projected_sequence"],
            "projection_lag_events": signals["projection_lag_events"],
            "projection_caught_up": signals["caught_up"],
            "outbox_status": signals["outbox_status"],
            "worker_probe_status": signals["worker_probe_status"],
            "worker_probe_error": signals["worker_probe_error"],
            "publisher_probe_status": signals["publisher_probe_status"],
            "publisher_probe_error": signals["publisher_probe_error"],
            "redis_status": signals["redis_status"],
            "redis_lag": signals["redis_lag"],
            "redis_pending": signals["redis_pending"],
            "outbox_pending_count": signals["outbox_pending_count"],
            "outbox_failed_count": signals["outbox_failed_count"],
            "pipeline_anomaly": signals["pipeline_anomaly"],
        },
        "valid_field_paths": valid_field_paths,
        "note": (
            "Copy causal_chain[].field_paths ONLY from valid_field_paths. "
            "Observed HTTP probe failures mark failure boundaries, not confirmed process exit."
        ),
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

    def _append_note(text: str) -> None:
        probe = text[:36].lower()
        if probe not in " ".join(notes).lower():
            notes.append(text)

    signals = derive_v2_signals(evidence_records)
    caught_up = signals["caught_up"]
    outbox_status = signals["outbox_status"]
    worker_probe_status = signals["worker_probe_status"]
    worker_probe_error = signals["worker_probe_error"]
    worker_probe_failed = signals["worker_probe_failed"]
    worker_probe_unconfigured = signals["worker_probe_unconfigured"]
    publisher_probe_status = signals["publisher_probe_status"]
    publisher_probe_error = signals["publisher_probe_error"]
    publisher_probe_failed = signals["publisher_probe_failed"]
    publisher_probe_unconfigured = signals["publisher_probe_unconfigured"]
    evidence_conflict = signals["evidence_conflict"]
    pipeline_anomaly = signals["pipeline_anomaly"]
    notes = [note.strip() for note in draft.uncertainty_notes if note.strip()]

    # No current read-only HTTP probe inspects process exit codes or logs, so confirmed
    # root cause cannot be established automatically from probe output alone.
    if draft.diagnosis.diagnosis_basis == "confirmed_root_cause":
        raise ValueError("unsupported_confirmed_root_cause")

    # Never assert a stopped/crashed worker or publisher from HTTP probes alone.
    if draft.diagnosis.root_cause:
        if has_unsupported_stopped_worker_claim(draft.diagnosis.root_cause):
            raise ValueError("unsupported_worker_root_cause")
        if has_unsupported_stopped_publisher_claim(draft.diagnosis.root_cause):
            raise ValueError("unsupported_publisher_root_cause")

    # observed_probe_failure requires an actual failed HTTP probe (not healthy/not_configured).
    if draft.diagnosis.diagnosis_basis == "observed_probe_failure" and not (
        worker_probe_failed or publisher_probe_failed
    ):
        raise ValueError("invalid_diagnosis_basis_no_probe_failure")

    # Evidence-backed classification enforcement (reuses shared eligibility logic).
    eligibility = classify_v2_evidence_eligibility(signals)
    branch = eligibility["branch"]
    if branch == "incomplete_or_conflicting":
        if draft.detection.classification != "inconclusive":
            raise ValueError("classification_mismatch_expected_inconclusive")
        if draft.diagnosis.diagnosis_basis != "inconclusive":
            raise ValueError("diagnosis_basis_must_be_inconclusive")
        if draft.diagnosis.root_cause is not None:
            raise ValueError("unsupported_root_cause_on_insufficient_evidence")
        if draft.recommendation is not None:
            raise ValueError("recommendation_must_be_withheld_on_insufficient_evidence")
        if draft.detection.severity != "none":
            raise ValueError("severity_must_be_none_when_inconclusive")
        if draft.diagnosis.confidence != "none":
            raise ValueError("confidence_must_be_none_when_inconclusive")
        if evidence_conflict:
            _append_note(
                "Evidence records contain conflicting sequence or catch-up fields; "
                "diagnosis and remediation are withheld until consistent snapshots are collected."
            )
    elif branch == "caught_up_with_anomaly":
        # Matching sequences for one tracking ID cannot dismiss an active pipeline anomaly.
        if draft.detection.classification == "false_alarm":
            raise ValueError("false_alarm_blocked_by_pipeline_anomaly")
        if draft.diagnosis.confidence == "high":
            raise ValueError("overconfident_diagnosis_without_direct_root_cause_evidence")
        if draft.detection.classification == "inconclusive":
            if draft.diagnosis.root_cause is not None:
                raise ValueError("unsupported_root_cause_on_insufficient_evidence")
            if draft.recommendation is not None:
                raise ValueError("recommendation_must_be_withheld_on_insufficient_evidence")
            if draft.detection.severity != "none":
                raise ValueError("severity_must_be_none_when_inconclusive")
            if draft.diagnosis.confidence != "none":
                raise ValueError("confidence_must_be_none_when_inconclusive")
        elif draft.detection.classification == "incident":
            if draft.detection.severity == "none" or draft.detection.failure_domain == "none":
                raise ValueError("incident_requires_domain_and_severity")
        _append_note(
            "This shipment's accepted and projected sequences match, but pipeline-wide "
            "health shows an active anomaly or backlog affecting the broader platform."
        )
    elif branch == "caught_up_no_anomaly":
        if draft.detection.classification not in {"false_alarm", "inconclusive"}:
            raise ValueError("classification_mismatch_expected_false_alarm")
        if draft.detection.classification == "false_alarm":
            if draft.detection.failure_domain != "none":
                raise ValueError("failure_domain_must_be_none_on_false_alarm")
            if draft.detection.severity != "none":
                raise ValueError("severity_must_be_none_on_false_alarm")
            if draft.diagnosis.diagnosis_basis != "no_pipeline_lag_observed":
                raise ValueError("diagnosis_basis_mismatch_expected_no_lag")
            if draft.diagnosis.confidence == "high":
                raise ValueError("overconfident_false_alarm_without_source_logs")
        else:
            if draft.detection.severity != "none":
                raise ValueError("severity_must_be_none_when_inconclusive")
            if draft.diagnosis.confidence != "none":
                raise ValueError("confidence_must_be_none_when_inconclusive")
        if draft.diagnosis.root_cause is not None:
            raise ValueError("unsupported_root_cause_on_false_alarm")
        if draft.recommendation is not None:
            raise ValueError("recommendation_must_be_withheld_on_false_alarm")
        _append_note(
            "Matching sequences establish projection catch-up for this tracking ID only; "
            "upstream scanner outages or alert-threshold issues are not ruled out."
        )
    elif branch == "lagging_incident":
        if draft.detection.classification != "incident":
            raise ValueError("classification_mismatch_expected_incident")
        if draft.detection.severity == "none":
            raise ValueError("incident_requires_nonzero_severity")
        if draft.detection.failure_domain == "none":
            raise ValueError("incident_requires_failure_domain")
        if draft.diagnosis.confidence == "high":
            raise ValueError("overconfident_diagnosis_without_direct_root_cause_evidence")

        # Domain alignment against observed outbox stage and probes.
        if outbox_status in ("PENDING", "FAILED") and draft.detection.failure_domain in {
            "worker_runtime",
            "tracking_projection",
            "stream_transport",
        }:
            raise ValueError("domain_evidence_mismatch_outbox_pending")
        if outbox_status == "PUBLISHED" and draft.detection.failure_domain == "outbox_publication":
            raise ValueError("domain_evidence_mismatch_outbox_published")
        if draft.detection.failure_domain == "worker_runtime" and worker_probe_status == "healthy":
            raise ValueError("domain_probe_contradiction_worker_healthy")
        if (
            draft.detection.failure_domain == "outbox_publication"
            and publisher_probe_status == "healthy"
            and draft.diagnosis.diagnosis_basis == "observed_probe_failure"
        ):
            raise ValueError("invalid_diagnosis_basis_no_probe_failure")

        # Unconfigured probes cannot support medium confidence for component-runtime claims.
        if (
            draft.detection.failure_domain == "worker_runtime"
            and (worker_probe_unconfigured or worker_probe_status is None)
            and draft.diagnosis.confidence != "low"
            and draft.diagnosis.confidence != "none"
        ):
            raise ValueError("overconfident_diagnosis_without_worker_probe")
        if (
            draft.detection.failure_domain == "outbox_publication"
            and (publisher_probe_unconfigured or publisher_probe_status is None)
            and draft.diagnosis.confidence != "low"
            and draft.diagnosis.confidence != "none"
        ):
            raise ValueError("overconfident_diagnosis_without_publisher_probe")

        if outbox_status == "PUBLISHED":
            if worker_probe_failed:
                _append_note(
                    f"tracking-worker probe returned {worker_probe_status} "
                    f"({worker_probe_error or 'error'}); timeout, DNS, or network failures "
                    "cannot independently prove process stoppage."
                )
            elif worker_probe_status == "healthy":
                _append_note(
                    "tracking-worker health probe reported healthy despite projection lag; "
                    "inspect sequence-gap buffering, pending stream entries, and worker logs."
                )
            else:
                _append_note(
                    "No independent failed tracking-worker probe was observed; "
                    "worker stoppage cannot be confirmed from a trailing projection alone."
                )
        if outbox_status == "PENDING":
            if publisher_probe_failed:
                _append_note(
                    f"outbox-publisher probe returned {publisher_probe_status} "
                    f"({publisher_probe_error or 'error'}); timeout, DNS, or network failures "
                    "cannot independently prove process stoppage."
                )
            elif publisher_probe_status == "healthy":
                _append_note(
                    "outbox-publisher health probe reported healthy while outbox rows remain "
                    "PENDING; inspect publisher retry logs, Redis availability, and DB locks."
                )
            else:
                _append_note(
                    "No independent failed outbox-publisher probe was observed; "
                    "publisher stoppage cannot be confirmed from PENDING outbox rows alone."
                )

    if draft.detection.classification == "incident" and not draft.diagnosis.causal_chain:
        raise ValueError("incident_requires_causal_chain")

    if signals["tracking_status"] == "available" and not evidence_conflict:
        observed_texts = [
            draft.detection.justification,
            *(step.observation for step in draft.diagnosis.causal_chain),
        ]
        if draft.diagnosis.root_cause:
            observed_texts.append(draft.diagnosis.root_cause)
        if draft.recommendation is not None:
            observed_texts.append(draft.recommendation.justification)
        if any(has_contradictory_publication_claim(t, outbox_status) for t in observed_texts):
            raise ValueError("justification_publication_state_mismatch")

    # Validate recommendation citations, domain alignment, and human-only safety.
    if draft.recommendation is not None:
        rec = draft.recommendation
        rec_refs = _check_refs(rec.evidence_refs, "recommendation")
        if not any(records_by_ref[r].status == "available" for r in rec_refs):
            raise ValueError("recommendation_lacks_available_evidence")

        all_rec_text = " ".join(
            [
                rec.proposed_remediation,
                rec.justification,
                *rec.ordered_steps,
                *rec.rollback_procedure,
                *rec.prerequisites,
                *(risk.mitigation for risk in rec.risks_and_mitigations),
                *(vc.check for vc in rec.validation_checks),
            ]
        )
        if _has_unsafe_remediation_action(all_rec_text):
            raise ValueError("unsafe_remediation_action")

        for action in [rec.proposed_remediation, *rec.ordered_steps]:
            if not _RESTART_ACTION_RE.search(action):
                continue
            has_pipeline_ref = any(
                records_by_ref[r].tool_name == PIPELINE_HEALTH_TOOL_NAME
                and records_by_ref[r].status == "available"
                for r in rec_refs
            )
            if not has_pipeline_ref:
                raise ValueError("recommendation_missing_probe_evidence")
            if draft.detection.failure_domain == "worker_runtime" and worker_probe_unconfigured:
                raise ValueError("recommendation_unsupported_by_unconfigured_probe")
            if (
                draft.detection.failure_domain == "outbox_publication"
                and publisher_probe_unconfigured
            ):
                raise ValueError("recommendation_unsupported_by_unconfigured_probe")
            if (
                draft.detection.failure_domain == "outbox_publication"
                and _WORKER_TARGET_RE.search(action)
                and not _PUBLISHER_TARGET_RE.search(action)
            ):
                raise ValueError("recommendation_domain_mismatch")
            if (
                draft.detection.failure_domain == "worker_runtime"
                and _PUBLISHER_TARGET_RE.search(action)
                and not _WORKER_TARGET_RE.search(action)
            ):
                raise ValueError("recommendation_domain_mismatch")
            if (worker_probe_status == "healthy" and _WORKER_TARGET_RE.search(action)) or (
                publisher_probe_status == "healthy" and _PUBLISHER_TARGET_RE.search(action)
            ):
                raise ValueError("recommendation_contradicts_healthy_probe")

        vc_text = " ".join(
            f"{vc.check} {vc.success_criteria}" for vc in rec.validation_checks
        ).lower()
        if draft.detection.failure_domain == "outbox_publication" and not (
            _PUB_DRAIN_VALIDATION_RE.search(vc_text)
        ):
            raise ValueError("validation_check_domain_mismatch")
        if (
            draft.detection.failure_domain == "worker_runtime"
            and any(tok in vc_text for tok in ("publisher_probe", "pending_count"))
            and not any(tok in vc_text for tok in ("worker", "projection", "lag"))
        ):
            raise ValueError("validation_check_domain_mismatch")

        rec_status: RecommendationStatus = "proposed"
        withheld_reason: str | None = None
    else:
        rec_status = "withheld"
        withheld_reason = (draft.withheld_reason or "").strip() or (
            "No remediation proposed because no actionable confirmed incident was established."
            if caught_up is True and not pipeline_anomaly
            else "Remediation withheld pending sufficient corroborating evidence."
        )

    if signals["redis_status"] == "unavailable":
        err = signals["redis_error"] or "unavailable"
        _append_note(
            f"Redis consumer-group metrics were unavailable ({err}); "
            "missing counts were preserved as null and not coerced to zero."
        )

    if signals["pipeline"] is None:
        _append_note(
            "Independent pipeline health evidence (get_pipeline_health) was not collected; "
            "worker and publisher runtime states remain unverified."
        )
    elif signals["pipeline"].status != "available":
        _append_note(
            "The pipeline health lookup failed. Worker and publisher health remain unverified."
        )

    return rec_status, withheld_reason, notes
