#!/usr/bin/env python3
"""Audit Level 2 InvestigationReportV2 JSON files (and optional Markdown/decision exports).

Checks:
1. Schema validity (`InvestigationReportV2` + `validate_v2_report_draft`).
2. Citation resolution (`evidence_refs` and qualified `field_paths`).
3. Recommendation completeness (proposed vs withheld invariants).
4. Attempt-by-attempt token accounting (nullable sums; allows total > prompt + completion).
5. Approval package and optional local human-review decision consistency.
6. `execution_allowed=false` and safety-boundary invariants.
7. Secret and machine-specific path hygiene across JSON and sibling `.md` exports.
"""

from __future__ import annotations

import argparse
import glob
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import ValidationError

REPO_ROOT = Path(__file__).resolve().parents[1]
INVESTIGATOR_DIR = REPO_ROOT / "services" / "investigator"
if str(INVESTIGATOR_DIR) not in sys.path:
    sys.path.insert(0, str(INVESTIGATOR_DIR))

from app.schemas_v2 import (  # noqa: E402
    InvestigationReportV2,
    ModelReportDraftV2,
    _resolve_field_path_v2,
    validate_v2_report_draft,
)

_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("nvidia_api_key", re.compile(r"\bnvapi-[A-Za-z0-9_-]{8,}")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z_-]{16,}")),
    ("openai_like_key", re.compile(r"\bsk-[A-Za-z0-9_-]{16,}")),
    (
        "github_token",
        re.compile(r"\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})"),
    ),
    ("bearer_header", re.compile(r"Authorization\s*:\s*Bearer\s+\S+", re.IGNORECASE)),
    ("private_key", re.compile(r"BEGIN\s+(?:[A-Z]+\s+)?PRIVATE\s+KEY")),
)
_MACHINE_PATH_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("windows_drive_path", re.compile(r"\b[A-Za-z]:\\{1,2}[A-Za-z0-9._-]+")),
    ("macos_user_path", re.compile(r"/Users/[A-Za-z0-9._-]+/")),
    ("linux_home_path", re.compile(r"/home/[A-Za-z0-9._-]+/")),
    ("linux_root_path", re.compile(r"/root/[A-Za-z0-9._-]+/")),
)


def _scan_text_hygiene(text: str, label: str) -> list[str]:
    errors: list[str] = []
    for name, pattern in _SECRET_PATTERNS:
        if pattern.search(text):
            errors.append(f"secret_detected:{name}:{label}")
    for name, pattern in _MACHINE_PATH_PATTERNS:
        if pattern.search(text):
            errors.append(f"machine_path_detected:{name}:{label}")
    return errors


def _sum_or_none(values: list[int | None]) -> int | None:
    if not values or any(v is None for v in values):
        return None
    return sum(v for v in values if v is not None)


def _check_decision_object(
    decision_obj: dict[str, Any], report: InvestigationReportV2, *, embedded: bool = False
) -> list[str]:
    errors: list[str] = []
    decision = decision_obj.get("decision")
    comment = decision_obj.get("comment")
    persistence = decision_obj.get("persistence")
    if persistence != "local_only":
        errors.append("decision_persistence_not_local_only")
    if decision not in ("pending", "approved", "rejected", "revision_requested"):
        errors.append("decision_invalid_status")
    if decision == "approved" and (
        report.recommendation_status != "proposed" or report.recommendation is None
    ):
        errors.append("decision_approved_on_withheld_or_missing_recommendation")
    if decision in ("rejected", "revision_requested") and (
        not isinstance(comment, str) or not comment.strip()
    ):
        errors.append("decision_missing_required_comment")
    if embedded:
        decided_at = decision_obj.get("decidedAt")
        if not isinstance(comment, str):
            errors.append("decision_invalid_comment")
        if decision == "pending":
            if decided_at is not None or "decidedAt" not in decision_obj:
                errors.append("decision_invalid_timestamp")
        else:
            try:
                timestamp = datetime.fromisoformat(decided_at)
            except (TypeError, ValueError):
                errors.append("decision_invalid_timestamp")
            else:
                if timestamp.tzinfo is None:
                    errors.append("decision_invalid_timestamp")
    if (embedded or "trackingId" in decision_obj) and decision_obj.get(
        "trackingId"
    ) != report.tracking_id:
        errors.append("decision_tracking_id_mismatch")
    if (embedded or "investigationId" in decision_obj) and decision_obj.get(
        "investigationId"
    ) != str(report.investigation_id):
        errors.append("decision_investigation_id_mismatch")
    return errors


def _check_export(export: dict[str, Any], report: InvestigationReportV2) -> list[str]:
    """Check what the reviewer sees against the validated report in the same file."""
    raw = export["report"]
    expected = {
        key: raw.get(key)
        for key in (
            "tracking_id",
            "investigation_id",
            "approval_package",
            "recommendation",
            "recommendation_status",
            "withheld_reason",
            "uncertainty_notes",
        )
    }
    expected.update(
        export_format="causalchain.approval_package.v1",
        source_schema_version=report.schema_version,
        classification_source="v2_report",
        classification=report.detection.classification,
        severity=report.detection.severity,
        failure_domain=report.detection.failure_domain,
        confidence=report.diagnosis.confidence,
        diagnosis_basis=report.diagnosis.diagnosis_basis,
        shipment_id=next(
            (
                r.data.get("shipment_id")
                for r in report.evidence
                if r.tool_name == "get_tracking_evidence" and r.data
            ),
            None,
        ),
        usage={
            key: raw["usage"].get(key)
            for key in ("prompt_tokens", "completion_tokens", "total_tokens", "tokens_reported")
        },
        safety={**raw.get("safety", {}), "approval_records_human_decision_only": True},
    )
    # JSON comparison distinguishes a safety flag from numeric 0 or 1.
    return [
        f"export_mismatch:{key}"
        for key, value in expected.items()
        if key not in export
        or json.dumps(export[key], sort_keys=True) != json.dumps(value, sort_keys=True)
    ]


def audit_report_file(
    json_path: Path,
    *,
    decision_path: Path | None = None,
    check_sibling_md: bool = True,
) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    notes: list[str] = []

    try:
        raw_text = json_path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return {"file": str(json_path), "ok": False, "errors": ["unreadable_report"], "notes": []}
    errors.extend(_scan_text_hygiene(raw_text, json_path.name))

    md_path = json_path.with_suffix(".md")
    if check_sibling_md and md_path.exists():
        try:
            errors.extend(_scan_text_hygiene(md_path.read_text(encoding="utf-8"), md_path.name))
        except (OSError, UnicodeError):
            errors.append("unreadable_sibling_markdown")
    elif check_sibling_md:
        warnings.append(f"missing_sibling_markdown:{md_path.name}")

    try:
        payload = json.loads(raw_text)
    except ValueError as exc:
        return {
            "file": str(json_path),
            "ok": False,
            "errors": [f"invalid_json:{exc}"],
            "notes": [],
        }

    export = None
    if isinstance(payload, dict) and "report" in payload:
        export = payload
        payload = payload["report"]

    # 1. Schema validity
    try:
        report = InvestigationReportV2.model_validate(payload)
    except ValidationError as exc:
        for err in exc.errors(include_input=False):
            loc = ".".join(str(p) for p in err.get("loc", ()))
            errors.append(f"schema:{loc}:{err.get('type', 'error')}")
        return {"file": str(json_path), "ok": False, "errors": errors, "notes": notes}

    draft = ModelReportDraftV2(
        detection=report.detection,
        diagnosis=report.diagnosis,
        recommendation=report.recommendation,
        withheld_reason=report.withheld_reason,
        uncertainty_notes=report.uncertainty_notes,
    )
    try:
        expected_rec_status, _, _ = validate_v2_report_draft(draft, report.evidence)
    except ValueError as exc:
        errors.append(f"draft_validation:{exc}")
        expected_rec_status = report.recommendation_status

    # 2. Citation resolution across causal_chain, findings, and timeline
    records_by_ref = {rec.ref_id: rec for rec in report.evidence}
    valid_refs = set(records_by_ref.keys())
    if len(records_by_ref) != len(report.evidence):
        errors.append("duplicate_evidence_ref")
    for rec in report.evidence:
        if rec.tool_name == "get_tracking_evidence" and rec.status == "available":
            if not rec.data or rec.data.get("tracking_id") != report.tracking_id:
                errors.append(f"evidence_tracking_id_mismatch:{rec.ref_id}")
    for label, refs in [
        ("detection", report.detection.evidence_refs),
        ("diagnosis", report.diagnosis.evidence_refs),
    ]:
        if not refs or any(r not in valid_refs for r in refs):
            errors.append(f"invalid_refs:{label}")

    finding_citations = []
    for section_name, items in [
        ("causal_chain", report.diagnosis.causal_chain),
        ("findings", report.findings),
        ("timeline", report.timeline),
    ]:
        for idx, item in enumerate(items, start=1):
            cited = set(item.evidence_refs)
            if not cited or not cited.issubset(valid_refs):
                errors.append(f"invalid_refs:{section_name}[{idx}]")
                continue
            for fp in item.field_paths:
                try:
                    value = _resolve_field_path_v2(
                        fp,
                        cited_refs=cited,
                        records_by_ref=records_by_ref,
                        context=f"{section_name}[{idx}]",
                    )
                except ValueError as exc:
                    errors.append(str(exc))
                else:
                    if section_name == "findings":
                        finding_citations.append((item.id, fp, value))

    if export is not None:
        # Browser citation values use JSON.stringify, including quotes around strings.
        try:
            displayed = [
                (row["finding_id"], row["citation"], json.loads(row["value"]))
                for row in export["evidence_citations"]
                if row["found"] is True
            ]
            if len(displayed) != len(export["evidence_citations"]) or json.dumps(
                displayed, sort_keys=True
            ) != json.dumps(finding_citations, sort_keys=True):
                errors.append("export_mismatch:evidence_citations")
        except (KeyError, TypeError, ValueError):
            errors.append("invalid_export_citations")

    # 3. Recommendation completeness
    if report.recommendation_status != expected_rec_status:
        errors.append("recommendation_status_mismatch")
    if report.recommendation_status == "proposed":
        rec = report.recommendation
        if rec is None:
            errors.append("proposed_recommendation_is_null")
        else:
            if any(not vc.read_only for vc in rec.validation_checks):
                errors.append("non_read_only_validation_check")
            if not (
                rec.ordered_steps
                and rec.affected_components
                and rec.risks_and_mitigations
                and rec.validation_checks
                and rec.rollback_conditions
                and rec.rollback_procedure
            ):
                errors.append("incomplete_recommendation")
    else:
        if report.recommendation is not None:
            errors.append("withheld_recommendation_not_null")
        if not (report.withheld_reason or "").strip():
            errors.append("missing_withheld_reason")

    # 4. Attempt-by-attempt token accounting
    exp_prompt = _sum_or_none([a.prompt_tokens for a in report.usage.attempts])
    exp_completion = _sum_or_none([a.completion_tokens for a in report.usage.attempts])
    exp_total = _sum_or_none([a.total_tokens for a in report.usage.attempts])
    exp_reported = (
        exp_prompt is not None and exp_completion is not None and exp_total is not None
    )
    if (
        report.usage.prompt_tokens != exp_prompt
        or report.usage.completion_tokens != exp_completion
        or report.usage.total_tokens != exp_total
        or report.usage.tokens_reported != exp_reported
    ):
        errors.append("token_accounting_mismatch")
    elif exp_reported and exp_total > exp_prompt + exp_completion:
        delta = exp_total - (exp_prompt + exp_completion)
        notes.append(f"total_tokens_exceeds_sum_by_{delta}_likely_thinking_tokens")

    # 5. Human review / approval package consistency
    pkg = report.approval_package
    if pkg.investigation_id != report.investigation_id:
        errors.append("approval_package_investigation_id_mismatch")
    if pkg.human_approval_required is not True:
        errors.append("human_approval_not_required")
    exp_pkg_status = (
        "pending_review" if report.recommendation_status == "proposed" else "withheld"
    )
    if pkg.status != exp_pkg_status:
        errors.append("approval_package_status_mismatch")

    if export is not None:
        errors.extend(_check_export(export, report))
        embedded_decision = export.get("review_decision")
        if not isinstance(embedded_decision, dict):
            errors.append("invalid_decision_object")
        else:
            errors.extend(_check_decision_object(embedded_decision, report, embedded=True))
    if decision_path is not None:
        try:
            ext_decision = json.loads(decision_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            errors.append("invalid_decision_file")
        else:
            if not isinstance(ext_decision, dict):
                errors.append("invalid_decision_object")
            else:
                errors.extend(_check_decision_object(ext_decision, report))

    # 6. Execution / safety boundary
    if pkg.execution_allowed is not False:
        errors.append("execution_allowed_must_be_false")
    if not (
        report.safety.read_only_tools_only is True
        and report.safety.database_credentials_exposed_to_model is False
        and report.safety.automatic_remediation_performed is False
        and report.safety.untrusted_evidence_isolated is True
    ):
        errors.append("safety_boundary_violation")

    return {
        "file": str(json_path),
        "ok": not errors,
        "classification": report.detection.classification,
        "failure_domain": report.detection.failure_domain,
        "recommendation_status": report.recommendation_status,
        "attempts": len(report.usage.attempts),
        "tool_calls": len(report.usage.tool_calls),
        "tokens_reported": report.usage.tokens_reported,
        "total_tokens": report.usage.total_tokens,
        "errors": errors,
        "warnings": warnings,
        "notes": notes,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Audit Level 2 investigation JSON reports."
    )
    parser.add_argument("paths", nargs="+", help="JSON report paths or glob patterns.")
    parser.add_argument("--decision-file", type=Path, default=None)
    parser.add_argument("--no-sibling-md", action="store_true")
    args = parser.parse_args(argv)

    files: list[Path] = []
    for raw in args.paths:
        matches = sorted(glob.glob(raw))
        if matches:
            files.extend(Path(m) for m in matches if m.endswith(".json"))
        else:
            files.append(Path(raw))

    if not files:
        sys.stderr.write("No JSON files matched.\n")
        return 2
    if args.decision_file is not None and len(files) != 1:
        sys.stderr.write("--decision-file can only be used with a single report.\n")
        return 2

    results = [
        audit_report_file(
            path,
            decision_path=args.decision_file,
            check_sibling_md=not args.no_sibling_md,
        )
        for path in files
    ]
    sys.stdout.write(json.dumps(results, indent=2) + "\n")
    return 0 if all(item["ok"] for item in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
