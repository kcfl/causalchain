"""Read-only stale-tracking investigation workflow using a single scoped tool."""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from pydantic import ValidationError

from app.evidence_tool import TrackingEvidenceTool
from app.llm_client import (
    GET_TRACKING_EVIDENCE_TOOL_SPEC,
    InvalidModelOutputError,
    LLMClient,
    ModelUnavailableError,
)
from app.schemas import (
    ALLOWED_TOOL_NAME,
    EvidenceRecord,
    InvestigationReport,
    InvestigationRequest,
    ModelMetadata,
    ModelReportDraft,
    SafetyBoundary,
    ToolCallRecord,
    validate_report_draft,
    validate_tracking_id,
)

logger = logging.getLogger("causalchain.investigator.workflow")

SYSTEM_PROMPT = """You are CausalChain's read-only incident investigator.

Rules:
1. Call the read-only tool `get_tracking_evidence` with the alert's exact `tracking_id` first.
   Do not invent telemetry or answer before collecting evidence.
2. You have NO database credentials and NO write or remediation tools. Never propose auto-fixes.
3. Produce ONLY a single JSON object (no surrounding prose) matching:
   {
     "outcome": "awaiting_publication" | "publication_failed" | "published_projection_trailing"
                | "caught_up" | "insufficient_evidence",
     "last_observed_stage": "none" | "accepted" | "outbox_pending" | "outbox_failed"
                            | "outbox_published" | "projected" | "unknown",
     "findings": [
       {"id": "f-1", "statement": "...", "certainty": "observed" | "uncertain",
        "evidence_refs": ["ev-1"], "field_paths": ["accepted.outbox.status"]}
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
   - `insufficient_evidence`: tool returned `not_found` or `unavailable`, `accepted` is null, or
     `accepted.outbox` is null while not caught up.
5. Every `evidence_refs` list must cite only `ref_id` values returned by the tool in this run.
6. If `redis_consumer_group.status` is `"unavailable"`, explicitly preserve that uncertainty and
   never treat null counts as zero.
7. `next_check` must be one concrete read-only check for a human operator.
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


class TrackingInvestigator:
    """Executes one read-only evidence-grounded investigation."""

    def __init__(
        self,
        *,
        evidence_tool: TrackingEvidenceTool,
        llm_client: LLMClient,
        max_tool_rounds: int = 3,
    ) -> None:
        self._evidence_tool = evidence_tool
        self._llm = llm_client
        self._max_tool_rounds = max_tool_rounds

    async def investigate(self, request: InvestigationRequest) -> InvestigationReport:
        if not self._llm.is_configured:
            raise ModelUnavailableError("not_configured")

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
            reply = await self._llm.complete(messages, [GET_TRACKING_EVIDENCE_TOOL_SPEC])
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

                ref_id = f"ev-{len(evidence_records) + 1}"
                record, duration_ms = await self._evidence_tool.fetch(arg_tid, ref_id=ref_id)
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
        else:
            raise InvalidModelOutputError("max_tool_rounds_exceeded")

        if not evidence_records:
            raise InvalidModelOutputError("no_evidence_collected")
        if final_content is None or not final_content.strip():
            raise InvalidModelOutputError("empty_model_output")

        draft_dict = _extract_json_object(final_content)
        try:
            draft = ModelReportDraft.model_validate(draft_dict)
        except ValidationError:
            raise InvalidModelOutputError("invalid_report_schema") from None

        try:
            outcome, stage, uncertainty_notes = validate_report_draft(draft, evidence_records)
        except ValueError as exc:
            logger.warning(
                "investigator_report_rejected",
                extra={"tracking_id": request.tracking_id, "reason": str(exc)},
            )
            raise InvalidModelOutputError(str(exc)) from None

        report = InvestigationReport(
            investigation_id=uuid4(),
            generated_at=datetime.now(UTC),
            model=ModelMetadata(
                provider=self._llm.provider_name,
                model=self._llm.model_name,
                tool_calls=tool_calls,
            ),
            tracking_id=request.tracking_id,
            alert=request.alert,
            outcome=outcome,
            last_observed_stage=stage,
            evidence=evidence_records,
            findings=draft.findings,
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
                "outcome": report.outcome,
                "last_observed_stage": report.last_observed_stage,
                "evidence_count": len(report.evidence),
            },
        )
        return report
