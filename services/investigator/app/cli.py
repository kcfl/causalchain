"""CLI entrypoint for running one read-only stale-tracking investigation."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import UTC, datetime

from pydantic import ValidationError

from app.config import Settings
from app.evidence_tool import TrackingEvidenceTool
from app.investigator import TrackingInvestigator
from app.investigator_v2 import TrackingInvestigatorV2
from app.llm_client import (
    InvalidModelOutputError,
    InvestigationTimeoutError,
    ModelUnavailableError,
)
from app.main import _build_llm_clients
from app.schemas import InvestigationRequest, StaleTrackingAlert


async def _run(args: argparse.Namespace) -> int:
    try:
        cfg = Settings()
        triggered_at = (
            datetime.fromisoformat(args.triggered_at.replace("Z", "+00:00"))
            if args.triggered_at
            else datetime.now(UTC)
        )
        req = InvestigationRequest(
            tracking_id=args.tracking_id,
            alert=StaleTrackingAlert(
                alert_id=args.alert_id,
                summary=args.summary,
                source=args.source,
                triggered_at=triggered_at,
                last_seen_sequence=args.last_seen_sequence,
                expected_max_age_seconds=args.expected_max_age_seconds,
            ),
        )
    except (ValidationError, ValueError):
        sys.stderr.write("Invalid investigation configuration or alert input.\n")
        return 2

    tool = TrackingEvidenceTool(
        cfg.evidence_api_url,
        timeout_seconds=cfg.evidence_timeout_seconds,
    )
    investigator: TrackingInvestigator | TrackingInvestigatorV2
    if args.schema_version == "2":
        investigator = TrackingInvestigatorV2(
            evidence_tool=tool,
            llm_clients=_build_llm_clients(cfg),
            max_tool_rounds=max(cfg.max_tool_rounds, 4),
            total_timeout_seconds=cfg.total_timeout_seconds,
            primary_timeout_seconds=cfg.primary_timeout_seconds,
        )
    else:
        investigator = TrackingInvestigator(
            evidence_tool=tool,
            llm_clients=_build_llm_clients(cfg),
            max_tool_rounds=cfg.max_tool_rounds,
            total_timeout_seconds=cfg.total_timeout_seconds,
            primary_timeout_seconds=cfg.primary_timeout_seconds,
        )
    try:
        report = await investigator.investigate(req)
    except InvestigationTimeoutError as exc:
        sys.stderr.write(f"INVESTIGATION_TIMEOUT: {exc}\n")
        return 5
    except ModelUnavailableError as exc:
        sys.stderr.write(f"MODEL_UNAVAILABLE: {exc}\n")
        return 3
    except InvalidModelOutputError as exc:
        sys.stderr.write(f"INVALID_MODEL_OUTPUT: {exc}\n")
        return 4

    sys.stdout.write(json.dumps(report.model_dump(mode="json"), indent=2) + "\n")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Run one read-only CausalChain investigation.")
    parser.add_argument("--tracking-id", required=True)
    parser.add_argument("--summary", required=True)
    parser.add_argument("--alert-id", default="alert-manual-cli")
    parser.add_argument("--source", default="cli")
    parser.add_argument("--triggered-at", default="")
    parser.add_argument("--last-seen-sequence", type=int, default=None)
    parser.add_argument("--expected-max-age-seconds", type=int, default=None)
    parser.add_argument("--schema-version", choices=["1", "2"], default="1")
    raise SystemExit(asyncio.run(_run(parser.parse_args())))


if __name__ == "__main__":
    main()
