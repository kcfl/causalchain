"""Pydantic v2 contracts and evidence-traceability validators for investigations."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator

ALLOWED_TOOL_NAME = "get_tracking_evidence"
_TRACKING_ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{2,63}$")
_REF_ID_RE = re.compile(r"^ev-[1-9][0-9]*$")
_STOPPED_WORKER_CLAIM_RE = re.compile(
    r"\b("
    r"(?:tracking[- ]?)?worker\s+(?:is|was|has|appears?\s+to\s+be)\s+"
    r"(?:stopped|down|crashed|dead|offline|halted)"
    r"|(?:caused|blocked)\s+by\s+(?:a\s+|the\s+)?(?:stopped|down|crashed|dead|offline)\s+"
    r"(?:tracking[- ]?)?worker"
    r"|root\s+cause\s+is\s+(?:a\s+|the\s+)?(?:stopped|down|crashed|dead|offline)\s+"
    r"(?:tracking[- ]?)?worker"
    r")\b",
    re.IGNORECASE,
)
_NEGATION_OR_HEDGE_RE = re.compile(
    r"\b(?:no|not|cannot|can't|couldn't|never|without|whether|unconfirmed|unproven|"
    r"may|might|could|possibly|potentially|if)\b",
    re.IGNORECASE,
)

InvestigationOutcome = Literal[
    "awaiting_publication",
    "publication_failed",
    "published_projection_trailing",
    "caught_up",
    "insufficient_evidence",
]
LastObservedStage = Literal[
    "none",
    "accepted",
    "outbox_pending",
    "outbox_failed",
    "outbox_published",
    "projected",
    "unknown",
]


def validate_tracking_id(value: str) -> str:
    cleaned = value.strip()
    if not _TRACKING_ID_RE.match(cleaned):
        raise ValueError("tracking_id must match ^[A-Z0-9][A-Z0-9_-]{2,63}$")
    return cleaned


def _require_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("timestamp must be timezone-aware UTC")
    return value.astimezone(UTC)


class StaleTrackingAlert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    alert_id: str = Field(default_factory=lambda: str(uuid4()), min_length=1, max_length=128)
    alert_type: Literal["STALE_TRACKING"] = "STALE_TRACKING"
    summary: str = Field(min_length=1, max_length=500)
    source: str = Field(default="manual", min_length=1, max_length=128)
    triggered_at: datetime
    last_seen_sequence: int | None = Field(default=None, ge=1)
    expected_max_age_seconds: int | None = Field(default=None, ge=1)

    @field_validator("triggered_at")
    @classmethod
    def _check_triggered_at(cls, value: datetime) -> datetime:
        return _require_utc(value)


class InvestigationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracking_id: str
    alert: StaleTrackingAlert

    @field_validator("tracking_id")
    @classmethod
    def _check_tracking_id(cls, value: str) -> str:
        return validate_tracking_id(value)


class EvidenceRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ref_id: str
    source: Literal["tracking_evidence_api"] = "tracking_evidence_api"
    tool_name: Literal["get_tracking_evidence"] = ALLOWED_TOOL_NAME
    target: str
    status: Literal["available", "not_found", "unavailable"]
    http_status: int | None = None
    observed_at: datetime
    collected_at: datetime
    error_code: str | None = None
    error_detail: str | None = None
    data: dict[str, Any] | None = None

    @field_validator("ref_id")
    @classmethod
    def _check_ref_id(cls, value: str) -> str:
        if not _REF_ID_RE.match(value):
            raise ValueError("ref_id must match ^ev-[1-9][0-9]*$")
        return value

    @field_validator("observed_at", "collected_at")
    @classmethod
    def _check_times(cls, value: datetime) -> datetime:
        return _require_utc(value)


class ToolCallRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool_name: Literal["get_tracking_evidence"] = ALLOWED_TOOL_NAME
    arguments: dict[str, str]
    evidence_ref: str
    status: Literal["available", "not_found", "unavailable"]
    duration_ms: float = Field(ge=0.0)


class ModelAttemptRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str
    model: str
    status: Literal["accepted", "failed", "timed_out"]
    error_code: str | None = None
    duration_ms: float = Field(ge=0.0)


class ModelMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str
    model: str
    tool_calls: list[ToolCallRecord] = Field(min_length=1)
    attempts: list[ModelAttemptRecord] = Field(default_factory=list)
    total_deadline_seconds: float | None = Field(default=None, gt=0.0)
    elapsed_ms: float | None = Field(default=None, ge=0.0)


class EvidenceFinding(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    statement: str = Field(min_length=1, max_length=1000)
    certainty: Literal["observed", "uncertain"]
    evidence_refs: list[str] = Field(min_length=1)
    field_paths: list[str] = Field(default_factory=list)


class AlternativeExplanation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    explanation: str = Field(min_length=1, max_length=1000)
    why_not_proven: str = Field(min_length=1, max_length=1000)
    evidence_refs: list[str] = Field(min_length=1)
    required_evidence: str = Field(min_length=1, max_length=500)


class NextHumanCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str = Field(min_length=1, max_length=1000)
    rationale: str = Field(min_length=1, max_length=1000)
    evidence_refs: list[str] = Field(min_length=1)
    read_only: Literal[True] = True


class SafetyBoundary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    read_only_tools_only: Literal[True] = True
    database_credentials_exposed_to_model: Literal[False] = False
    automatic_remediation_performed: Literal[False] = False
    allowed_tools: list[str] = Field(default_factory=lambda: [ALLOWED_TOOL_NAME])


class ModelReportDraft(BaseModel):
    """Structured JSON the model must emit after reading tool evidence."""

    model_config = ConfigDict(extra="forbid")

    outcome: InvestigationOutcome
    last_observed_stage: LastObservedStage
    findings: list[EvidenceFinding] = Field(min_length=1)
    alternative_explanations: list[AlternativeExplanation] = Field(min_length=1)
    uncertainty_notes: list[str] = Field(default_factory=list)
    next_check: NextHumanCheck


class InvestigationReport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1"] = "1"
    investigation_id: UUID
    generated_at: datetime
    mode: Literal["model_backed"] = "model_backed"
    model: ModelMetadata
    tracking_id: str
    alert: StaleTrackingAlert
    outcome: InvestigationOutcome
    last_observed_stage: LastObservedStage
    evidence: list[EvidenceRecord] = Field(min_length=1)
    findings: list[EvidenceFinding] = Field(min_length=1)
    alternative_explanations: list[AlternativeExplanation] = Field(min_length=1)
    uncertainty_notes: list[str] = Field(default_factory=list)
    next_check: NextHumanCheck
    safety: SafetyBoundary = Field(default_factory=SafetyBoundary)

    @field_validator("generated_at")
    @classmethod
    def _check_generated_at(cls, value: datetime) -> datetime:
        return _require_utc(value)


class ErrorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    detail: str
    error_code: str


class LiveResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["alive"]
    service: str


class ReadyResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "not_ready"]
    evidence_api: Literal["healthy", "unhealthy"]
    llm_configured: bool


def derive_expected_outcome(
    evidence_records: list[EvidenceRecord],
) -> tuple[InvestigationOutcome, LastObservedStage, list[str]]:
    """Compute the strictly evidence-supported outcome and required uncertainty notes."""
    available = [rec for rec in evidence_records if rec.status == "available" and rec.data]
    if not available:
        last = evidence_records[-1]
        if last.status == "not_found":
            return (
                "insufficient_evidence",
                "unknown",
                [
                    "The tracking evidence API reported the shipment was not found; "
                    "no accepted or projected events could be verified."
                ],
            )
        reason = last.error_code or "unavailable"
        return (
            "insufficient_evidence",
            "unknown",
            [
                f"The tracking evidence API was unavailable ({reason}); "
                "no diagnostic conclusion could be confirmed."
            ],
        )

    data = available[-1].data or {}
    notes: list[str] = []
    redis_group = data.get("redis_consumer_group") or {}
    if redis_group.get("status") == "unavailable":
        err = redis_group.get("error") or "unavailable"
        notes.append(
            f"Redis consumer-group metrics were unavailable ({err}); "
            "missing counts were preserved as null and not coerced to zero."
        )

    comparison = data.get("comparison") or {}
    accepted = data.get("accepted")
    caught_up = comparison.get("projection_caught_up")

    if caught_up is True:
        return ("caught_up", "projected", notes)

    if accepted is None:
        notes.append("Latest accepted scan evidence was missing from the evidence snapshot.")
        return ("insufficient_evidence", "none", notes)

    outbox = accepted.get("outbox")
    if outbox is None:
        notes.append("Outbox publication evidence was missing for the latest accepted scan.")
        return ("insufficient_evidence", "accepted", notes)

    outbox_status = outbox.get("status")
    if outbox_status == "PENDING" and caught_up is False:
        return ("awaiting_publication", "outbox_pending", notes)
    if outbox_status == "FAILED" and caught_up is False:
        return ("publication_failed", "outbox_failed", notes)
    if outbox_status == "PUBLISHED" and caught_up is False:
        notes.append(
            "No direct tracking-worker liveness observation is included in the collected "
            "evidence; naming a stopped worker as the confirmed cause requires additional evidence."
        )
        return ("published_projection_trailing", "outbox_published", notes)

    notes.append("Accepted and projected sequence comparison was incomplete.")
    return ("insufficient_evidence", "unknown", notes)


def build_observed_findings(evidence_records: list[EvidenceRecord]) -> list[EvidenceFinding]:
    """Derive authoritative operator-facing findings directly from collected evidence."""
    available = [rec for rec in evidence_records if rec.status == "available" and rec.data]
    if not available:
        rec = evidence_records[-1]
        return [
            EvidenceFinding(
                id="f-1",
                statement=(
                    f"Evidence source reported status={rec.status} "
                    f"(error_code={rec.error_code or 'none'}); "
                    "sequence comparison is unavailable."
                ),
                certainty="uncertain",
                evidence_refs=[rec.ref_id],
                field_paths=[
                    f"{rec.ref_id}:status",
                    f"{rec.ref_id}:error_code",
                    f"{rec.ref_id}:http_status",
                ],
            )
        ]

    rec = available[-1]
    ref = rec.ref_id
    data = rec.data or {}
    comparison = data.get("comparison") or {}
    accepted = data.get("accepted")
    projection = data.get("projection")
    outbox = accepted.get("outbox") if isinstance(accepted, dict) else None
    outbox_status = outbox.get("status") if isinstance(outbox, dict) else None

    acc_seq = comparison.get("accepted_sequence")
    proj_seq = comparison.get("projected_sequence")
    lag = comparison.get("projection_lag_events")
    caught_up = comparison.get("projection_caught_up")

    field_paths = [
        f"{ref}:data.comparison.accepted_sequence",
        f"{ref}:data.comparison.projected_sequence",
        f"{ref}:data.comparison.projection_lag_events",
        f"{ref}:data.comparison.projection_caught_up",
    ]
    if projection is None:
        field_paths.append(f"{ref}:data.projection")
    if isinstance(accepted, dict) and isinstance(outbox, dict):
        field_paths.append(f"{ref}:data.accepted.outbox.status")
    elif isinstance(accepted, dict):
        field_paths.append(f"{ref}:data.accepted.outbox")
    else:
        field_paths.append(f"{ref}:data.accepted")

    if outbox_status:
        outbox_clause = f" Outbox status is {outbox_status}."
    elif accepted is not None:
        outbox_clause = " Outbox evidence is unavailable."
    else:
        outbox_clause = ""

    unit = "event" if lag == 1 else "events"
    certainty: Literal["observed", "uncertain"] = "observed"
    if caught_up is True:
        statement = (
            f"Accepted sequence {acc_seq} matches projected sequence {proj_seq} "
            f"(projection_caught_up=true).{outbox_clause}"
        )
    elif caught_up is False and proj_seq is None:
        statement = (
            f"Accepted sequence {acc_seq} has not been projected yet "
            f"(projected sequence is null, lag={lag} {unit}, "
            f"projection_caught_up=false).{outbox_clause}"
        )
    elif caught_up is False and acc_seq is not None and proj_seq is not None:
        statement = (
            f"Accepted sequence {acc_seq} is ahead of projected sequence {proj_seq} "
            f"(lag={lag} {unit}, projection_caught_up=false).{outbox_clause}"
        )
    else:
        certainty = "uncertain"
        statement = (
            f"Sequence comparison is incomplete (accepted_sequence={acc_seq}, "
            f"projected_sequence={proj_seq}, projection_caught_up={caught_up}).{outbox_clause}"
        )

    findings = [
        EvidenceFinding(
            id="f-1",
            statement=statement,
            certainty=certainty,
            evidence_refs=[ref],
            field_paths=field_paths,
        )
    ]

    redis_group = data.get("redis_consumer_group") or {}
    if redis_group.get("status") == "unavailable":
        err = redis_group.get("error") or "unavailable"
        findings.append(
            EvidenceFinding(
                id="f-2",
                statement=(
                    f"Redis consumer-group metrics are unavailable (error={err}); "
                    "group-wide counts remain null and were not coerced to zero."
                ),
                certainty="uncertain",
                evidence_refs=[ref],
                field_paths=[
                    f"{ref}:data.redis_consumer_group.status",
                    f"{ref}:data.redis_consumer_group.error",
                    f"{ref}:data.redis_consumer_group.pending_entries",
                    f"{ref}:data.redis_consumer_group.lag",
                    f"{ref}:data.redis_consumer_group.consumers",
                ],
            )
        )

    return findings


def has_unsupported_stopped_worker_claim(statement: str) -> bool:
    """Return True if a statement positively asserts a stopped/crashed worker."""
    for match in _STOPPED_WORKER_CLAIM_RE.finditer(statement):
        prefix = statement[max(0, match.start() - 48) : match.start()]
        if not _NEGATION_OR_HEDGE_RE.search(prefix):
            return True
    return False


def _resolve_field_citation(
    raw_citation: str,
    *,
    cited_refs: set[str],
    records_by_ref: dict[str, EvidenceRecord],
    context: str,
) -> None:
    if (
        not raw_citation
        or raw_citation != raw_citation.strip()
        or any(ch.isspace() for ch in raw_citation)
    ):
        raise ValueError(f"invalid_field_citation:{context}")
    if ":" not in raw_citation:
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
        if not isinstance(node, dict) or seg not in node:
            raise ValueError(f"nonexistent_field_path:{context}")
        # Key presence allows recorded null values (e.g. data.projection == null).
        node = node[seg]


def validate_report_draft(
    draft: ModelReportDraft,
    evidence_records: list[EvidenceRecord],
) -> tuple[InvestigationOutcome, LastObservedStage, list[str]]:
    """Enforce record + field citation integrity, evidence alignment, and worker discipline."""
    records_by_ref = {rec.ref_id: rec for rec in evidence_records}
    valid_refs = set(records_by_ref.keys())
    if not valid_refs:
        raise ValueError("no_evidence_collected")

    def _check_refs(refs: list[str], context: str) -> set[str]:
        if not refs:
            raise ValueError(f"missing_citations:{context}")
        unknown = [ref for ref in refs if ref not in valid_refs]
        if unknown:
            raise ValueError(f"unknown_citations:{context}")
        return set(refs)

    for idx, finding in enumerate(draft.findings, start=1):
        context = f"findings[{idx}]"
        cited_refs = _check_refs(finding.evidence_refs, context)
        if finding.certainty == "observed" and not finding.field_paths:
            raise ValueError(f"empty_field_paths:{context}")
        for path_entry in finding.field_paths:
            _resolve_field_citation(
                path_entry,
                cited_refs=cited_refs,
                records_by_ref=records_by_ref,
                context=context,
            )
        if finding.certainty == "observed" and has_unsupported_stopped_worker_claim(
            finding.statement
        ):
            raise ValueError(f"unsupported_worker_claim:{context}")

    for idx, alt in enumerate(draft.alternative_explanations, start=1):
        _check_refs(alt.evidence_refs, f"alternative_explanations[{idx}]")

    _check_refs(draft.next_check.evidence_refs, "next_check")

    expected_outcome, expected_stage, required_notes = derive_expected_outcome(evidence_records)
    if draft.outcome != expected_outcome:
        raise ValueError("outcome_mismatch")
    if draft.last_observed_stage != expected_stage:
        raise ValueError("last_observed_stage_mismatch")

    merged_notes = [note.strip() for note in draft.uncertainty_notes if note.strip()]
    existing_lower = " ".join(merged_notes).lower()
    for note in required_notes:
        probe = note[:40].lower()
        if probe not in existing_lower:
            merged_notes.append(note)

    return expected_outcome, expected_stage, merged_notes
