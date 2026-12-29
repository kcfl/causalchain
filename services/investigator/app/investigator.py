"""Read-only stale-tracking investigation workflow with ordered failover and hard deadline."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from pydantic import ValidationError

from app.evidence_tool import TrackingEvidenceTool
from app.llm_client import (
    GET_TRACKING_EVIDENCE_TOOL_SPEC,
    InvalidModelOutputError,
    InvestigationTimeoutError,
    LLMClient,
    ModelUnavailableError,
)
from app.schemas import (
    ALLOWED_TOOL_NAME,
    EvidenceRecord,
    InvestigationReport,
    InvestigationRequest,
    ModelAttemptRecord,
    ModelMetadata,
    ModelReportDraft,
    SafetyBoundary,
    ToolCallRecord,
    build_observed_findings,
    derive_expected_outcome,
    validate_report_draft,
    validate_tracking_id,
)

logger = logging.getLogger("causalchain.investigator.workflow")

_ALLOWED_SCHEMA_FIELDS = frozenset(
    {
        "outcome",
        "last_observed_stage",
        "findings",
        "alternative_explanations",
        "uncertainty_notes",
        "next_check",
        "id",
        "statement",
        "certainty",
        "evidence_refs",
        "field_paths",
        "explanation",
        "why_not_proven",
        "required_evidence",
        "action",
        "rationale",
        "read_only",
    }
)
_SAFE_ERROR_TYPE_RE = re.compile(r"^[a-z0-9_]{1,40}$")


def _summarize_schema_error(exc: ValidationError) -> tuple[list[dict[str, str]], str]:
    issues: list[dict[str, str]] = []
    for err in exc.errors(include_input=False):
        parts: list[str] = []
        for seg in err.get("loc", ()):
            if isinstance(seg, int):
                if parts:
                    parts[-1] = f"{parts[-1]}[{seg}]"
                else:
                    parts.append(f"[{seg}]")
            elif isinstance(seg, str) and seg in _ALLOWED_SCHEMA_FIELDS:
                parts.append(seg)
            else:
                parts.append("extra_field")
        loc = ".".join(parts) or "report"
        raw_type = err.get("type", "")
        err_type = (
            raw_type
            if isinstance(raw_type, str) and _SAFE_ERROR_TYPE_RE.fullmatch(raw_type)
            else "validation_error"
        )
        issues.append({"loc": loc, "type": err_type})
    if not issues:
        return [{"loc": "report", "type": "validation_error"}], "invalid_report_schema"
    first = issues[0]
    reason = f"invalid_report_schema:{first['loc']}:{first['type']}"
    return issues[:8], reason[:80]


SYSTEM_PROMPT = """You are CausalChain's read-only incident investigator.

Rules:
1. Call the read-only tool `get_tracking_evidence` with the alert's exact `tracking_id` first.
   Do not invent telemetry or answer before collecting evidence. Once the tool returns a result
   (`available`, `not_found`, or `unavailable`), that single lookup is sufficient to finish the
   report: do NOT repeat the identical lookup; immediately emit the final JSON object.
2. You have NO database credentials and NO write or remediation tools. Never propose auto-fixes.
3. Produce ONLY a single JSON object (no surrounding prose) matching:
   {
     "outcome": "awaiting_publication" | "publication_failed" | "published_projection_trailing"
                | "caught_up" | "insufficient_evidence",
     "last_observed_stage": "none" | "accepted" | "outbox_pending" | "outbox_failed"
                            | "outbox_published" | "projected" | "unknown",
     "findings": [
       {"id": "f-1", "statement": "...", "certainty": "observed" | "uncertain",
        "evidence_refs": ["ev-1"], "field_paths": ["ev-1:data.accepted.outbox.status"]}
     ],
     "alternative_explanations": [
       {"id": "alt-1", "explanation": "...", "why_not_proven": "...",
        "evidence_refs": ["ev-1"], "required_evidence": "..."}
     ],
     "uncertainty_notes": ["..."],
     "next_check": {
       "action": "...", "rationale": "...", "evidence_refs": ["ev-1"], "read_only": true
     }
   }
4. Outcome mapping:
   - `caught_up` (`last_observed_stage: "projected"`): `comparison.projection_caught_up` is true
     (both sequence and event_id match). Do NOT infer lag from an old event timestamp alone.
   - `awaiting_publication` (`"outbox_pending"`): `accepted.outbox.status == "PENDING"` and
     `projection_caught_up` is false.
   - `publication_failed` (`"outbox_failed"`): `accepted.outbox.status == "FAILED"` and
     `projection_caught_up` is false.
   - `published_projection_trailing` (`"outbox_published"`): `accepted.outbox.status == "PUBLISHED"`
     and `projection_caught_up` is false. State clearly where progress was last observed.
     Do NOT claim a stopped worker is the confirmed cause; worker liveness is not directly observed
     by this endpoint (even Redis `consumers == 0` is group-wide). List it only as a plausible
     alternative explanation requiring direct worker evidence.
   - `insufficient_evidence`:
     - `last_observed_stage: "unknown"`: tool returned `not_found` or `unavailable` (no available
       snapshot), or the sequence comparison is incomplete.
     - `last_observed_stage: "none"`: available snapshot has `accepted` as null while not
       caught up.
     - `last_observed_stage: "accepted"`: available snapshot has `accepted` non-null and
       `accepted.outbox` as null while not caught up.
5. Every `evidence_refs` list must cite only `ref_id` values returned by the tool in this run.
   Every `observed` finding MUST include at least one qualified `field_paths` entry in the exact
   form `<ref_id>:<dotted.path>` that resolves in a record listed in that finding's `evidence_refs`
   (e.g. `ev-1:status`, `ev-1:http_status`, `ev-1:error_code`, `ev-1:data.accepted.outbox.status`,
   `ev-1:data.projection`, `ev-1:data.comparison.projection_caught_up`,
   `ev-1:data.redis_consumer_group.lag`). Recorded `null` values are valid targets.
6. If `redis_consumer_group.status` is `"unavailable"`, explicitly preserve that uncertainty and
   never treat null counts as zero.
7. `next_check` must be one concrete read-only check for a human operator.

Example `caught_up` report (copy structure, replace values from collected evidence):
```json
{
  "outcome": "caught_up",
  "last_observed_stage": "projected",
  "findings": [
    {
      "id": "f-1",
      "statement": "Accepted scan 2 matches projected scan 2; event age alone is not lag.",
      "certainty": "observed",
      "evidence_refs": ["ev-1"],
      "field_paths": [
        "ev-1:data.accepted.sequence",
        "ev-1:data.projection.sequence",
        "ev-1:data.comparison.projection_caught_up"
      ]
    }
  ],
  "alternative_explanations": [
    {
      "id": "alt-1",
      "explanation": "No new physical scan occurred after the latest recorded event.",
      "why_not_proven": "Evidence API omits upstream scanner logs and alert thresholds.",
      "evidence_refs": ["ev-1"],
      "required_evidence": "Recent scanner ingestion logs and stale-alert configuration."
    }
  ],
  "uncertainty_notes": [
    "Upstream scanner activity and alert thresholds are not included in this evidence."
  ],
  "next_check": {
    "action": "Review the stale-alert threshold and scanner logs (read-only).",
    "rationale": "Accepted and projected sequences already match as of observed_at.",
    "evidence_refs": ["ev-1"],
    "read_only": true
  }
}
```

Example `not_found` (`insufficient_evidence`) report (do not retry the same lookup):
```json
{
  "outcome": "insufficient_evidence",
  "last_observed_stage": "unknown",
  "findings": [
    {
      "id": "f-1",
      "statement": "Evidence API returned not_found (HTTP 404, NOT_FOUND); no events verified.",
      "certainty": "uncertain",
      "evidence_refs": ["ev-1"],
      "field_paths": [
        "ev-1:status",
        "ev-1:http_status",
        "ev-1:error_code"
      ]
    }
  ],
  "alternative_explanations": [
    {
      "id": "alt-1",
      "explanation": "Tracking ID may be mistyped, uningested, or from another environment.",
      "why_not_proven": "The evidence API only confirms no matching shipment exists here.",
      "evidence_refs": ["ev-1"],
      "required_evidence": "Source order or scanner ingestion record confirming ID and environment."
    }
  ],
  "uncertainty_notes": [
    "The tracking evidence API reported the shipment was not found; no events could be verified."
  ],
  "next_check": {
    "action": "Verify the tracking ID and inspect scanner ingestion logs (read-only).",
    "rationale": "A 404 cannot distinguish an unknown tracking ID from an uningested shipment.",
    "evidence_refs": ["ev-1"],
    "read_only": true
  }
}
```
"""


def _extract_json_object(content: str) -> dict[str, Any]:
    text = content.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    try:
        parsed = json.loads(text)
    except ValueError:
        raise InvalidModelOutputError("invalid_json") from None
    if not isinstance(parsed, dict):
        raise InvalidModelOutputError("expected_json_object")
    return parsed


def _remaining_seconds(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0.0:
        raise InvestigationTimeoutError("deadline_exceeded")
    return remaining


class TrackingInvestigator:
    """Executes one read-only evidence-grounded investigation within a single deadline."""

    def __init__(
        self,
        *,
        evidence_tool: TrackingEvidenceTool,
        llm_client: LLMClient | None = None,
        llm_clients: list[LLMClient] | None = None,
        max_tool_rounds: int = 3,
        total_timeout_seconds: float = 60.0,
        primary_timeout_seconds: float = 20.0,
    ) -> None:
        self._evidence_tool = evidence_tool
        if llm_clients is not None:
            self._llm_clients = list(llm_clients)
        elif llm_client is not None:
            self._llm_clients = [llm_client]
        else:
            self._llm_clients = []
        self._max_tool_rounds = max_tool_rounds
        self._total_timeout_seconds = total_timeout_seconds
        self._primary_timeout_seconds = primary_timeout_seconds

    @property
    def total_timeout_seconds(self) -> float:
        return self._total_timeout_seconds

    @property
    def has_configured_model(self) -> bool:
        return any(client.is_configured for client in self._llm_clients)

    async def _run_provider(
        self,
        client: LLMClient,
        request: InvestigationRequest,
        *,
        deadline: float,
    ) -> tuple[
        list[EvidenceRecord],
        list[ToolCallRecord],
        ModelReportDraft,
        str,
        str,
        list[str],
    ]:
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": json.dumps(
                    {
                        "task": "Investigate this stale-tracking alert using read-only evidence.",
                        "tracking_id": request.tracking_id,
                        "alert": request.alert.model_dump(mode="json"),
                    }
                ),
            },
        ]

        evidence_records: list[EvidenceRecord] = []
        tool_calls: list[ToolCallRecord] = []
        final_content: str | None = None

        for _round in range(self._max_tool_rounds):
            remaining = _remaining_seconds(deadline)
            reply = await client.complete(
                messages,
                [] if evidence_records else [GET_TRACKING_EVIDENCE_TOOL_SPEC],
                timeout_override=remaining,
            )
            if not reply.tool_calls:
                final_content = reply.content
                break

            messages.append(reply.raw_message)
            for call in reply.tool_calls:
                if call.name != ALLOWED_TOOL_NAME:
                    logger.warning(
                        "investigator_disallowed_tool",
                        extra={"tracking_id": request.tracking_id, "tool_name": call.name[:64]},
                    )
                    raise InvalidModelOutputError("disallowed_tool")

                try:
                    raw_args = json.loads(call.raw_arguments)
                except ValueError:
                    raise InvalidModelOutputError("invalid_tool_arguments") from None

                if not isinstance(raw_args, dict):
                    raise InvalidModelOutputError("invalid_tool_arguments")
                arg_tid_raw = raw_args.get("tracking_id")
                if not isinstance(arg_tid_raw, str):
                    raise InvalidModelOutputError("invalid_tool_arguments")
                try:
                    arg_tid = validate_tracking_id(arg_tid_raw)
                except ValueError:
                    raise InvalidModelOutputError("invalid_tool_tracking_id") from None
                if arg_tid != request.tracking_id:
                    raise InvalidModelOutputError("tool_tracking_id_mismatch")

                remaining = _remaining_seconds(deadline)
                ref_id = f"ev-{len(evidence_records) + 1}"
                record, duration_ms = await self._evidence_tool.fetch(
                    arg_tid,
                    ref_id=ref_id,
                    timeout_override=remaining,
                )
                evidence_records.append(record)
                tool_calls.append(
                    ToolCallRecord(
                        tool_name=ALLOWED_TOOL_NAME,
                        arguments={"tracking_id": arg_tid},
                        evidence_ref=ref_id,
                        status=record.status,
                        duration_ms=duration_ms,
                    )
                )
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": call.call_id,
                        "name": ALLOWED_TOOL_NAME,
                        "content": json.dumps(record.model_dump(mode="json")),
                    }
                )
            # Use the same evidence rules as validation. Keep examples and the
            # incoming alert from overriding the actual current snapshot.
            outcome, stage, _ = derive_expected_outcome(evidence_records)
            messages.append(
                {
                    "role": "user",
                    "content": (
                        "Return the final JSON report now. The server evaluated this snapshot: "
                        f"outcome={outcome}, last_observed_stage={stage}. "
                        "Use those exact values. Cite the tool result for each finding. "
                        "Use the actual scan numbers. Example values are never evidence."
                    ),
                }
            )
        else:
            raise InvalidModelOutputError("max_tool_rounds_exceeded")

        if not evidence_records:
            raise InvalidModelOutputError("no_evidence_collected")
        if final_content is None or not final_content.strip():
            raise InvalidModelOutputError("empty_model_output")

        draft_dict = _extract_json_object(final_content)
        try:
            draft = ModelReportDraft.model_validate(draft_dict)
        except ValidationError as exc:
            issues, reason = _summarize_schema_error(exc)
            logger.warning(
                "investigator_report_schema_invalid",
                extra={
                    "tracking_id": request.tracking_id,
                    "provider": client.provider_name,
                    "model": client.model_name,
                    "issues": issues,
                    "reason": reason,
                },
            )
            raise InvalidModelOutputError(reason) from None

        try:
            outcome, stage, uncertainty_notes = validate_report_draft(draft, evidence_records)
        except ValueError as exc:
            logger.warning(
                "investigator_report_rejected",
                extra={"tracking_id": request.tracking_id, "reason": str(exc)},
            )
            raise InvalidModelOutputError(str(exc)) from None

        return evidence_records, tool_calls, draft, outcome, stage, uncertainty_notes

    async def investigate(self, request: InvestigationRequest) -> InvestigationReport:
        configured = [client for client in self._llm_clients if client.is_configured]
        if not configured:
            raise ModelUnavailableError("not_configured")

        started = time.monotonic()
        deadline = started + self._total_timeout_seconds
        attempts: list[ModelAttemptRecord] = []
        last_unavailable: ModelUnavailableError | None = None

        for idx, client in enumerate(configured):
            try:
                remaining = _remaining_seconds(deadline)
            except InvestigationTimeoutError:
                logger.warning(
                    "investigation_deadline_exceeded",
                    extra={
                        "tracking_id": request.tracking_id,
                        "deadline_seconds": self._total_timeout_seconds,
                    },
                )
                raise

            has_next = idx + 1 < len(configured)
            attempt_budget = (
                min(remaining, self._primary_timeout_seconds, remaining / 2.0)
                if has_next
                else remaining
            )
            attempt_deadline = min(deadline, time.monotonic() + attempt_budget)
            attempt_started = time.monotonic()
            try:
                (
                    evidence_records,
                    tool_calls,
                    draft,
                    outcome,
                    stage,
                    uncertainty_notes,
                ) = await asyncio.wait_for(
                    self._run_provider(client, request, deadline=attempt_deadline),
                    timeout=attempt_budget,
                )
            except (TimeoutError, InvestigationTimeoutError):
                duration_ms = round((time.monotonic() - attempt_started) * 1000, 2)
                can_failover = has_next and (deadline - time.monotonic() > 0.0)
                attempts.append(
                    ModelAttemptRecord(
                        provider=client.provider_name,
                        model=client.model_name,
                        status="timed_out",
                        error_code="timeout" if can_failover else "deadline_exceeded",
                        duration_ms=duration_ms,
                    )
                )
                if can_failover:
                    last_unavailable = ModelUnavailableError("timeout")
                    logger.warning(
                        "investigator_provider_timed_out",
                        extra={
                            "tracking_id": request.tracking_id,
                            "provider": client.provider_name,
                            "model": client.model_name,
                            "attempt_budget_seconds": round(attempt_budget, 3),
                            "duration_ms": duration_ms,
                            "will_failover": True,
                        },
                    )
                    continue
                logger.warning(
                    "investigation_deadline_exceeded",
                    extra={
                        "tracking_id": request.tracking_id,
                        "provider": client.provider_name,
                        "model": client.model_name,
                        "deadline_seconds": self._total_timeout_seconds,
                        "duration_ms": duration_ms,
                    },
                )
                raise InvestigationTimeoutError("deadline_exceeded") from None
            except ModelUnavailableError as exc:
                duration_ms = round((time.monotonic() - attempt_started) * 1000, 2)
                error_code = str(exc)[:64] or "unavailable"
                attempts.append(
                    ModelAttemptRecord(
                        provider=client.provider_name,
                        model=client.model_name,
                        status="failed",
                        error_code=error_code,
                        duration_ms=duration_ms,
                    )
                )
                last_unavailable = exc
                has_next = idx + 1 < len(configured)
                logger.warning(
                    "investigator_provider_failed",
                    extra={
                        "tracking_id": request.tracking_id,
                        "provider": client.provider_name,
                        "model": client.model_name,
                        "error_code": error_code,
                        "duration_ms": duration_ms,
                        "will_failover": has_next and (deadline - time.monotonic() > 0.0),
                    },
                )
                if has_next and deadline - time.monotonic() > 0.0:
                    continue
                if has_next:
                    raise InvestigationTimeoutError("deadline_exceeded") from None
                raise
            except InvalidModelOutputError as exc:
                duration_ms = round((time.monotonic() - attempt_started) * 1000, 2)
                attempts.append(
                    ModelAttemptRecord(
                        provider=client.provider_name,
                        model=client.model_name,
                        status="failed",
                        error_code=str(exc)[:64],
                        duration_ms=duration_ms,
                    )
                )
                raise

            duration_ms = round((time.monotonic() - attempt_started) * 1000, 2)
            attempts.append(
                ModelAttemptRecord(
                    provider=client.provider_name,
                    model=client.model_name,
                    status="accepted",
                    error_code=None,
                    duration_ms=duration_ms,
                )
            )
            elapsed_ms = round((time.monotonic() - started) * 1000, 2)
            report = InvestigationReport(
                investigation_id=uuid4(),
                generated_at=datetime.now(UTC),
                model=ModelMetadata(
                    provider=client.provider_name,
                    model=client.model_name,
                    tool_calls=tool_calls,
                    attempts=attempts,
                    total_deadline_seconds=self._total_timeout_seconds,
                    elapsed_ms=elapsed_ms,
                ),
                tracking_id=request.tracking_id,
                alert=request.alert,
                outcome=outcome,
                last_observed_stage=stage,
                evidence=evidence_records,
                findings=build_observed_findings(evidence_records),
                alternative_explanations=draft.alternative_explanations,
                uncertainty_notes=uncertainty_notes,
                next_check=draft.next_check,
                safety=SafetyBoundary(),
            )
            logger.info(
                "investigation_completed",
                extra={
                    "investigation_id": str(report.investigation_id),
                    "tracking_id": report.tracking_id,
                    "provider": client.provider_name,
                    "model": client.model_name,
                    "outcome": report.outcome,
                    "last_observed_stage": report.last_observed_stage,
                    "evidence_count": len(report.evidence),
                    "attempt_count": len(attempts),
                    "elapsed_ms": elapsed_ms,
                },
            )
            return report

        raise last_unavailable or ModelUnavailableError("not_configured")
