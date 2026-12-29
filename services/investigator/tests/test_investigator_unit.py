"""Fixture-based unit and HTTP tests for services/investigator.

All model and evidence API responses in this file are deterministic local fixtures
(via httpx.MockTransport) — they do NOT represent a live model-backed run.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError

from app.config import Settings
from app.evidence_tool import TrackingEvidenceTool
from app.investigator import SYSTEM_PROMPT, TrackingInvestigator
from app.llm_client import ChatCompletionsClient, InvalidModelOutputError, ModelUnavailableError
from app.main import create_app
from app.schemas import (
    EvidenceRecord,
    InvestigationRequest,
    ModelReportDraft,
    StaleTrackingAlert,
    has_unsupported_stopped_worker_claim,
    validate_report_draft,
)


def _evidence_payload(
    tracking_id: str = "CC-DEMO-001",
    *,
    accepted_seq: int | None = 3,
    outbox_status: str | None = "PUBLISHED",
    last_error: str | None = None,
    projected_seq: int | None = 2,
    same_event: bool = False,
    redis_status: str = "available",
    redis_error: str | None = None,
    consumers: int | None = 1,
    pending_entries: int | None = 0,
    lag: int | None = 1,
    occurred_at: str = "2026-12-22T00:40:00Z",
) -> dict[str, Any]:
    eid_acc = str(uuid4())
    eid_proj = eid_acc if same_event else str(uuid4())
    corr = str(uuid4())
    accepted = None
    if accepted_seq is not None:
        outbox = None
        if outbox_status is not None:
            outbox = {
                "outbox_id": str(uuid4()),
                "status": outbox_status,
                "created_at": "2026-12-22T00:40:01Z",
                "published_at": "2026-12-22T00:40:02Z" if outbox_status == "PUBLISHED" else None,
                "attempt_count": 1 if outbox_status != "PENDING" else 0,
                "stream_message_id": "1734828002000-0" if outbox_status == "PUBLISHED" else None,
                "last_error": last_error,
            }
        accepted = {
            "event_id": eid_acc,
            "sequence": accepted_seq,
            "event_type": "IN_TRANSIT",
            "facility_id": "BLR",
            "correlation_id": corr,
            "occurred_at": occurred_at,
            "ingested_at": "2026-12-22T00:40:01Z",
            "outbox": outbox,
        }
    projection = None
    if projected_seq is not None:
        projection = {
            "event_id": eid_proj,
            "sequence": projected_seq,
            "event_type": "IN_TRANSIT" if same_event else "PICKED_UP",
            "facility_id": "BLR" if same_event else "DEL",
            "correlation_id": corr,
            "occurred_at": occurred_at,
            "ingested_at": "2026-12-22T00:35:01Z",
            "projected_at": "2026-12-22T00:35:02Z",
        }
    caught_up: bool | None = None
    lag_events: int | None = None
    if accepted_seq is not None:
        if projected_seq is None:
            caught_up = False
            lag_events = accepted_seq
        else:
            caught_up = projected_seq == accepted_seq and same_event
            lag_events = max(0, accepted_seq - projected_seq)
    return {
        "tracking_id": tracking_id,
        "shipment_id": str(uuid4()),
        "observed_at": "2026-12-22T00:45:00Z",
        "accepted": accepted,
        "projection": projection,
        "comparison": {
            "accepted_sequence": accepted_seq,
            "projected_sequence": projected_seq,
            "projection_lag_events": lag_events,
            "projection_caught_up": caught_up,
        },
        "redis_consumer_group": {
            "scope": "consumer_group_wide",
            "status": redis_status,
            "stream": "causalchain:shipments:v1",
            "consumer_group": "tracking-projector-v1",
            "pending_entries": pending_entries if redis_status == "available" else None,
            "lag": lag if redis_status == "available" else None,
            "consumers": consumers if redis_status == "available" else None,
            "error": redis_error if redis_status == "unavailable" else None,
        },
    }


def _draft_json(
    *,
    outcome: str,
    stage: str,
    statement: str = "Observed state based strictly on collected evidence.",
    certainty: str = "observed",
    evidence_refs: list[str] | None = None,
    field_paths: list[str] | None = None,
    read_only: bool = True,
    uncertainty_notes: list[str] | None = None,
) -> dict[str, Any]:
    refs = evidence_refs if evidence_refs is not None else ["ev-1"]
    resolved_fields = (
        field_paths if field_paths is not None else [f"{refs[0]}:status"] if refs else []
    )
    return {
        "outcome": outcome,
        "last_observed_stage": stage,
        "findings": [
            {
                "id": "f-1",
                "statement": statement,
                "certainty": certainty,
                "evidence_refs": refs,
                "field_paths": resolved_fields,
            }
        ],
        "alternative_explanations": [
            {
                "id": "alt-1",
                "explanation": "Additional runtime evidence outside this API may explain it.",
                "why_not_proven": "Evidence API omits direct worker or scanner logs.",
                "evidence_refs": refs,
                "required_evidence": "Direct service health checks and structured logs.",
            }
        ],
        "uncertainty_notes": uncertainty_notes or [],
        "next_check": {
            "action": "Inspect relevant service health and structured logs (read-only).",
            "rationale": "Confirm conditions beyond the evidence snapshot.",
            "evidence_refs": refs,
            "read_only": read_only,
        },
    }


def _make_mock_llm_transport(
    final_draft: dict[str, Any] | str,
    *,
    tracking_id: str = "CC-DEMO-001",
    tool_name: str = "get_tracking_evidence",
    skip_tool_call: bool = False,
    captured_requests: list[dict[str, Any]] | None = None,
    captured_headers: list[dict[str, str]] | None = None,
    http_status: int = 200,
) -> httpx.MockTransport:
    turn = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal turn
        turn += 1
        if captured_headers is not None:
            captured_headers.append(dict(request.headers))
        body = json.loads(request.content.decode("utf-8"))
        if captured_requests is not None:
            captured_requests.append(body)
        if http_status != 200:
            return httpx.Response(http_status, json={"error": "secret_provider_detail"})
        if turn == 1 and not skip_tool_call:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call-1",
                                        "type": "function",
                                        "function": {
                                            "name": tool_name,
                                            "arguments": json.dumps({"tracking_id": tracking_id}),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                },
            )
        content = final_draft if isinstance(final_draft, str) else json.dumps(final_draft)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"role": "assistant", "content": content}}]},
        )

    return httpx.MockTransport(handler)


def _make_mock_evidence_transport(
    status_code: int,
    payload: dict[str, Any] | str,
    *,
    captured_urls: list[str] | None = None,
) -> httpx.MockTransport:
    async def handler(request: httpx.Request) -> httpx.Response:
        if captured_urls is not None:
            captured_urls.append(str(request.url))
        if request.url.path == "/health/live":
            return httpx.Response(200, json={"status": "alive"})
        if isinstance(payload, str):
            return httpx.Response(status_code, text=payload)
        return httpx.Response(status_code, json=payload)

    return httpx.MockTransport(handler)


def _request(tracking_id: str = "CC-DEMO-001") -> InvestigationRequest:
    return InvestigationRequest(
        tracking_id=tracking_id,
        alert=StaleTrackingAlert(
            alert_id="alert-001",
            summary="Tracking has not advanced past sequence 2.",
            source="tracking-monitor",
            triggered_at=datetime(2026, 12, 22, 0, 50, tzinfo=UTC),
            last_seen_sequence=2,
            expected_max_age_seconds=900,
        ),
    )


@pytest.mark.parametrize(
    ("ev_kwargs", "expected_outcome", "expected_stage", "statement", "expect_note_substr"),
    [
        (
            {"accepted_seq": 2, "outbox_status": "PENDING", "projected_seq": 1},
            "awaiting_publication",
            "outbox_pending",
            "Scan 2 is accepted and its outbox row is PENDING while projection is at scan 1.",
            None,
        ),
        (
            {
                "accepted_seq": 3,
                "outbox_status": "FAILED",
                "last_error": "redis_oom",
                "projected_seq": 2,
            },
            "publication_failed",
            "outbox_failed",
            "Scan 3 publication failed (redis_oom) while projection remains at scan 2.",
            None,
        ),
        (
            {"accepted_seq": 3, "outbox_status": "PUBLISHED", "projected_seq": 2, "consumers": 0},
            "published_projection_trailing",
            "outbox_published",
            "Scan 3 was accepted and published; projection trails at scan 2.",
            "stopped worker",
        ),
        (
            {
                "accepted_seq": 3,
                "outbox_status": "PUBLISHED",
                "projected_seq": 3,
                "same_event": True,
                "lag": 0,
                "occurred_at": "2020-01-15T10:00:00Z",
            },
            "caught_up",
            "projected",
            "Projection matches accepted scan 3 despite an older event timestamp.",
            None,
        ),
        (
            {
                "accepted_seq": 3,
                "outbox_status": "PUBLISHED",
                "projected_seq": 2,
                "redis_status": "unavailable",
                "redis_error": "timeout",
            },
            "published_projection_trailing",
            "outbox_published",
            "Scan 3 is published and projection trails at scan 2; Redis metrics are unavailable.",
            "unavailable (timeout)",
        ),
        (
            {"accepted_seq": None, "outbox_status": None, "projected_seq": None},
            "insufficient_evidence",
            "none",
            "Latest accepted scan evidence is missing; outcome cannot be confirmed.",
            "missing",
        ),
        (
            {"accepted_seq": 2, "outbox_status": None, "projected_seq": 1},
            "insufficient_evidence",
            "accepted",
            "Outbox publication evidence is missing for scan 2.",
            "outbox",
        ),
    ],
)
async def test_workflow_distinguishes_all_outcomes_and_preserves_uncertainty(
    ev_kwargs: dict[str, Any],
    expected_outcome: str,
    expected_stage: str,
    statement: str,
    expect_note_substr: str | None,
) -> None:
    captured_urls: list[str] = []
    captured_llm_reqs: list[dict[str, Any]] = []
    captured_headers: list[dict[str, str]] = []
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            200, _evidence_payload("CC-DEMO-001", **ev_kwargs), captured_urls=captured_urls
        ),
    )
    llm = ChatCompletionsClient(
        provider="openai_compatible",
        base_url="http://llm.local/v1",
        model="fixture-model",
        api_key="sk-test-secret-never-leak",
        json_mode=True,
        transport=_make_mock_llm_transport(
            _draft_json(outcome=expected_outcome, stage=expected_stage, statement=statement),
            captured_requests=captured_llm_reqs,
            captured_headers=captured_headers,
        ),
    )
    inv = TrackingInvestigator(evidence_tool=tool, llm_client=llm)
    report = await inv.investigate(_request("CC-DEMO-001"))

    assert report.outcome == expected_outcome
    assert report.last_observed_stage == expected_stage
    assert report.evidence[0].ref_id == "ev-1"
    assert report.evidence[0].status == "available"
    assert report.model.tool_calls[0].evidence_ref == "ev-1"
    assert report.model.tool_calls[0].tool_name == "get_tracking_evidence"
    assert report.safety.read_only_tools_only is True
    assert report.safety.database_credentials_exposed_to_model is False
    assert report.safety.automatic_remediation_performed is False
    assert report.safety.allowed_tools == ["get_tracking_evidence"]
    assert captured_urls == ["http://evidence.local/api/v1/tracking/CC-DEMO-001/evidence"]
    assert [t["function"]["name"] for t in captured_llm_reqs[0]["tools"]] == [
        "get_tracking_evidence"
    ]
    assert "tools" not in captured_llm_reqs[1]
    assert "tool_choice" not in captured_llm_reqs[1]
    assert captured_llm_reqs[1]["response_format"] == {"type": "json_object"}
    final_prompt = captured_llm_reqs[1]["messages"][-1]["content"]
    assert f"outcome={expected_outcome}, last_observed_stage={expected_stage}" in final_prompt
    assert captured_headers[0]["authorization"] == "Bearer sk-test-secret-never-leak"
    assert "sk-test-secret-never-leak" not in report.model_dump_json()
    if expect_note_substr:
        assert expect_note_substr in " ".join(report.uncertainty_notes).lower()


@pytest.mark.parametrize(
    ("status_code", "payload", "expected_status", "expected_code"),
    [
        (
            404,
            {"detail": "Shipment not found.", "error_code": "NOT_FOUND"},
            "not_found",
            "NOT_FOUND",
        ),
        (
            503,
            {
                "detail": "Tracking evidence is temporarily unavailable.",
                "error_code": "DATABASE_TIMEOUT",
            },
            "unavailable",
            "DATABASE_TIMEOUT",
        ),
        (200, {"tracking_id": "WRONG-ID"}, "unavailable", "INVALID_RESPONSE"),
    ],
)
async def test_evidence_api_failures_become_insufficient_evidence(
    status_code: int,
    payload: dict[str, Any],
    expected_status: str,
    expected_code: str,
) -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(status_code, payload),
    )
    llm = ChatCompletionsClient(
        provider="openai_compatible",
        base_url="http://llm.local/v1",
        model="fixture-model",
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="insufficient_evidence",
                stage="unknown",
                statement="Evidence source did not provide a valid shipment snapshot.",
                certainty="uncertain",
            )
        ),
    )
    report = await TrackingInvestigator(evidence_tool=tool, llm_client=llm).investigate(_request())
    assert report.outcome == "insufficient_evidence"
    assert report.last_observed_stage == "unknown"
    assert report.evidence[0].status == expected_status
    assert report.evidence[0].error_code == expected_code
    assert report.evidence[0].data is None


async def test_evidence_api_unreachable_preserves_uncertainty() -> None:
    async def fail_connect(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    tool = TrackingEvidenceTool(
        "http://evidence.local", transport=httpx.MockTransport(fail_connect)
    )
    llm = ChatCompletionsClient(
        provider="openai_compatible",
        base_url="http://llm.local/v1",
        model="fixture-model",
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="insufficient_evidence",
                stage="unknown",
                statement="Evidence API could not be reached.",
                certainty="uncertain",
            )
        ),
    )
    report = await TrackingInvestigator(evidence_tool=tool, llm_client=llm).investigate(_request())
    assert report.outcome == "insufficient_evidence"
    assert report.evidence[0].error_code == "UPSTREAM_UNREACHABLE"


@pytest.mark.parametrize(
    ("llm_kwargs", "draft"),
    [
        # Skipped calling get_tracking_evidence entirely.
        (
            {"skip_tool_call": True},
            _draft_json(outcome="caught_up", stage="projected"),
        ),
        # Tried invoking a disallowed write/SQL tool.
        (
            {"tool_name": "run_sql"},
            _draft_json(outcome="caught_up", stage="projected"),
        ),
        # Tried probing a different tracking_id than requested.
        (
            {"tracking_id": "CC-OTHER-999"},
            _draft_json(outcome="caught_up", stage="projected"),
        ),
        # Hallucinated evidence citation ref.
        (
            {},
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                evidence_refs=["ev-99"],
            ),
        ),
        # Misclassified trailing scan as caught_up.
        (
            {},
            _draft_json(outcome="caught_up", stage="projected"),
        ),
        # Positive stopped-worker assertion without direct worker liveness evidence.
        (
            {},
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                statement="The tracking worker is stopped and caused the lag.",
            ),
        ),
        # Attempted to mark next_check as non-read-only.
        (
            {},
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                read_only=False,
            ),
        ),
        # Invalid JSON from model.
        ({}, "not json"),
    ],
)
async def test_workflow_rejects_ungrounded_or_unsafe_model_outputs(
    llm_kwargs: dict[str, Any],
    draft: dict[str, Any] | str,
) -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-DEMO-001")),
    )
    llm = ChatCompletionsClient(
        provider="openai_compatible",
        base_url="http://llm.local/v1",
        model="fixture-model",
        transport=_make_mock_llm_transport(draft, **llm_kwargs),
    )
    inv = TrackingInvestigator(evidence_tool=tool, llm_client=llm)
    with pytest.raises(InvalidModelOutputError):
        await inv.investigate(_request("CC-DEMO-001"))


def test_stopped_worker_claim_guard_allows_hedged_uncertainty() -> None:
    assert has_unsupported_stopped_worker_claim("The tracking worker is stopped.") is True
    assert has_unsupported_stopped_worker_claim("Lag was caused by a stopped worker.") is True
    assert (
        has_unsupported_stopped_worker_claim(
            "No direct worker liveness observation is available; "
            "a stopped worker cannot be confirmed."
        )
        is False
    )
    assert (
        has_unsupported_stopped_worker_claim(
            "This endpoint does not prove whether the worker is stopped."
        )
        is False
    )


async def test_http_endpoints_and_error_sanitization() -> None:
    secret = "sk-super-secret-token-xyz"
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-DEMO-001")),
    )
    llm_ok = ChatCompletionsClient(
        provider="openai_compatible",
        base_url="http://llm.local/v1",
        model="fixture-model",
        api_key=secret,
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                statement="Scan 3 is published while tracking remains at scan 2.",
            )
        ),
    )
    app = create_app(
        settings=Settings(
            llm_base_url="http://llm.local/v1",
            llm_model="fixture-model",
            llm_api_key=secret,
        ),
        evidence_tool=tool,
        llm_client=llm_ok,
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/health/live")).status_code == 200
        ready = await client.get("/health/ready")
        assert ready.status_code == 200
        assert ready.json() == {
            "status": "ready",
            "evidence_api": "healthy",
            "llm_configured": True,
        }

        r200 = await client.post("/api/v1/investigations", json=_request().model_dump(mode="json"))
        assert r200.status_code == 200
        assert r200.json()["outcome"] == "published_projection_trailing"
        assert secret not in r200.text

        bad = _request().model_dump(mode="json")
        bad["tracking_id"] = "bad/../../id"
        assert (await client.post("/api/v1/investigations", json=bad)).status_code == 422

    # Unconfigured model returns 503 MODEL_UNAVAILABLE without fabricating a diagnosis.
    app_no_llm = create_app(settings=Settings(), evidence_tool=tool)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app_no_llm), base_url="http://test"
    ) as client:
        ready_no_llm = await client.get("/health/ready")
        assert ready_no_llm.status_code == 503
        assert ready_no_llm.json()["llm_configured"] is False
        r503 = await client.post("/api/v1/investigations", json=_request().model_dump(mode="json"))
        assert r503.status_code == 503
        assert r503.json()["error_code"] == "MODEL_UNAVAILABLE"

    # Upstream LLM HTTP 401/500 is sanitized into 503 without leaking provider body or secret.
    llm_fail = ChatCompletionsClient(
        provider="openai_compatible",
        base_url="http://llm.local/v1",
        model="fixture-model",
        api_key=secret,
        transport=_make_mock_llm_transport({}, http_status=401),
    )
    app_llm_fail = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm_fail)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app_llm_fail), base_url="http://test"
    ) as client:
        r_fail = await client.post(
            "/api/v1/investigations", json=_request().model_dump(mode="json")
        )
        assert r_fail.status_code == 503
        assert secret not in r_fail.text
        assert "secret_provider_detail" not in r_fail.text

    op = app.openapi()["paths"]["/api/v1/investigations"]["post"]
    assert {"200", "422", "502", "503", "504"}.issubset(set(op["responses"].keys()))


def test_default_provider_order_and_coordinated_deadline_budget() -> None:
    cfg = Settings()
    assert cfg.llm_provider == "gemini"
    assert cfg.fallback_llm_provider == "nvidia_nemotron"
    assert cfg.llm_timeout_seconds == 60.0
    assert cfg.primary_timeout_seconds == 20.0
    assert cfg.total_timeout_seconds == 60.0
    # Primary leaves time for fallback inside the single 60s budget (< 70s browser timeout).
    assert cfg.primary_timeout_seconds < cfg.total_timeout_seconds < 70.0

    fb_only = Settings(
        fallback_llm_base_url="https://integrate.api.nvidia.com/v1",
        fallback_llm_model="nvidia/nemotron-fixture",
    )
    assert fb_only.has_primary_llm_config is False
    assert fb_only.has_fallback_llm_config is True
    assert fb_only.has_llm_config is True


@pytest.mark.parametrize(
    ("ev_kwargs", "field_paths"),
    [
        # Null projection and null published_at on PENDING outbox are valid recorded fields.
        (
            {"accepted_seq": 1, "outbox_status": "PENDING", "projected_seq": None},
            ["ev-1:data.projection", "ev-1:data.accepted.outbox.published_at"],
        ),
        # Null Redis metrics on unavailable Redis are valid recorded fields.
        (
            {
                "accepted_seq": 3,
                "outbox_status": "PUBLISHED",
                "projected_seq": 2,
                "redis_status": "unavailable",
                "redis_error": "timeout",
            },
            ["ev-1:data.redis_consumer_group.lag", "ev-1:data.redis_consumer_group.error"],
        ),
    ],
)
async def test_field_citations_accept_recorded_null_values(
    ev_kwargs: dict[str, Any],
    field_paths: list[str],
) -> None:
    expected_outcome = (
        "awaiting_publication"
        if ev_kwargs.get("outbox_status") == "PENDING"
        else "published_projection_trailing"
    )
    expected_stage = (
        "outbox_pending" if expected_outcome == "awaiting_publication" else "outbox_published"
    )
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-NULL-001", **ev_kwargs)),
    )
    llm = ChatCompletionsClient(
        provider="gemini",
        base_url="http://llm.local/v1",
        model="gemini-fixture",
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome=expected_outcome,
                stage=expected_stage,
                statement="Recorded nullable fields are explicitly cited.",
                field_paths=field_paths,
            ),
            tracking_id="CC-NULL-001",
        ),
    )
    report = await TrackingInvestigator(evidence_tool=tool, llm_client=llm).investigate(
        _request("CC-NULL-001")
    )
    all_report_fields = [fp for item in report.findings for fp in item.field_paths]
    if ev_kwargs.get("projected_seq") is None:
        assert "ev-1:data.projection" in all_report_fields
    if ev_kwargs.get("redis_status") == "unavailable":
        assert "ev-1:data.redis_consumer_group.lag" in all_report_fields
        assert "ev-1:data.redis_consumer_group.error" in all_report_fields


async def test_field_citations_allow_evidence_source_availability_and_error() -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            503,
            {"detail": "Evidence store timeout.", "error_code": "DATABASE_TIMEOUT"},
        ),
    )
    llm = ChatCompletionsClient(
        provider="gemini",
        base_url="http://llm.local/v1",
        model="gemini-fixture",
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="insufficient_evidence",
                stage="unknown",
                statement="Evidence source returned unavailable with DATABASE_TIMEOUT.",
                field_paths=["ev-1:status", "ev-1:error_code", "ev-1:http_status"],
            ),
            tracking_id="CC-ERR-001",
        ),
    )
    report = await TrackingInvestigator(evidence_tool=tool, llm_client=llm).investigate(
        _request("CC-ERR-001")
    )
    assert report.outcome == "insufficient_evidence"
    assert report.findings[0].field_paths == ["ev-1:status", "ev-1:error_code", "ev-1:http_status"]


@pytest.mark.parametrize(
    ("bad_field_paths", "ev_kwargs", "expected_reason"),
    [
        ([], {}, "empty_field_paths:findings[1]"),
        ([""], {}, "invalid_field_citation:findings[1]"),
        (["data.accepted.sequence"], {}, "invalid_field_citation:findings[1]"),
        (["ev-1:"], {}, "invalid_field_citation:findings[1]"),
        (["ev-1:data..accepted"], {}, "invalid_field_citation:findings[1]"),
        (["ev-1:data.accepted.nonexistent"], {}, "nonexistent_field_path:findings[1]"),
        (
            ["ev-1:data.projection.sequence"],
            {"accepted_seq": 1, "outbox_status": "PENDING", "projected_seq": None},
            "nonexistent_field_path:findings[1]",
        ),
        (["ev-99:status"], {}, "unknown_field_record:findings[1]"),
    ],
)
async def test_field_citations_reject_invalid_or_nonexistent_paths(
    bad_field_paths: list[str],
    ev_kwargs: dict[str, Any],
    expected_reason: str,
) -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-BADF-001", **ev_kwargs)),
    )
    expected_outcome = (
        "awaiting_publication"
        if ev_kwargs.get("outbox_status") == "PENDING"
        else "published_projection_trailing"
    )
    expected_stage = (
        "outbox_pending" if expected_outcome == "awaiting_publication" else "outbox_published"
    )
    llm = ChatCompletionsClient(
        provider="gemini",
        base_url="http://llm.local/v1",
        model="gemini-fixture",
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome=expected_outcome,
                stage=expected_stage,
                field_paths=bad_field_paths,
            ),
            tracking_id="CC-BADF-001",
        ),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-BADF-001").model_dump(mode="json"),
        )
    assert resp.status_code == 502
    assert resp.json()["error_code"] == "INVALID_MODEL_OUTPUT"
    assert expected_reason in resp.json()["detail"]


async def test_field_citations_reject_path_belonging_only_to_uncited_record() -> None:
    turn = 0

    async def two_calls_then_uncited_field(_request: httpx.Request) -> httpx.Response:
        nonlocal turn
        turn += 1
        if turn <= 2:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": f"call-{turn}",
                                        "type": "function",
                                        "function": {
                                            "name": "get_tracking_evidence",
                                            "arguments": json.dumps({"tracking_id": "CC-TWO-001"}),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                },
            )
        draft = _draft_json(
            outcome="published_projection_trailing",
            stage="outbox_published",
            evidence_refs=["ev-1"],
            field_paths=["ev-2:status"],
        )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"role": "assistant", "content": json.dumps(draft)}}]},
        )

    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-TWO-001")),
    )
    llm = ChatCompletionsClient(
        provider="gemini",
        base_url="http://llm.local/v1",
        model="gemini-fixture",
        transport=httpx.MockTransport(two_calls_then_uncited_field),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-TWO-001").model_dump(mode="json"),
        )
    assert resp.status_code == 502
    assert resp.json()["error_code"] == "INVALID_MODEL_OUTPUT"
    assert "uncited_field_record:findings[1]" in resp.json()["detail"]


async def test_gemini_429_fails_over_to_nemotron_and_records_accepted_provider() -> None:
    gemini_secret = "AIza-fake-gemini-key"
    nvidia_secret = "nvapi-fake-nvidia-key"
    captured_urls: list[str] = []
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            200,
            _evidence_payload(
                "CC-FAILOVER-1",
                accepted_seq=3,
                outbox_status="PUBLISHED",
                projected_seq=2,
                redis_status="unavailable",
                redis_error="timeout",
            ),
            captured_urls=captured_urls,
        ),
    )
    gemini_429 = ChatCompletionsClient(
        provider="gemini",
        base_url="http://gemini.local/v1",
        model="gemini-fixture",
        api_key=gemini_secret,
        transport=_make_mock_llm_transport({}, http_status=429),
    )
    nemotron_ok = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        api_key=nvidia_secret,
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                statement="Scan 3 is published while tracking remains at scan 2.",
            ),
            tracking_id="CC-FAILOVER-1",
        ),
    )
    app = create_app(
        settings=Settings(total_timeout_seconds=60.0),
        evidence_tool=tool,
        llm_clients=[gemini_429, nemotron_ok],
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=70.0
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-FAILOVER-1").model_dump(mode="json"),
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["model"]["provider"] == "nvidia_nemotron"
    assert body["model"]["model"] == "nemotron-fixture"
    assert body["model"]["total_deadline_seconds"] == 60.0
    assert body["model"]["elapsed_ms"] >= 0.0
    attempts = body["model"]["attempts"]
    assert [(a["provider"], a["status"], a["error_code"]) for a in attempts] == [
        ("gemini", "failed", "http_429"),
        ("nvidia_nemotron", "accepted", None),
    ]
    assert captured_urls == ["http://evidence.local/api/v1/tracking/CC-FAILOVER-1/evidence"]
    assert body["evidence"][0]["ref_id"] == "ev-1"
    notes = " ".join(body["uncertainty_notes"]).lower()
    assert "unavailable (timeout)" in notes
    assert "stopped worker" in notes
    assert gemini_secret not in resp.text
    assert nvidia_secret not in resp.text


async def test_gemini_429_to_invalid_nemotron_citation_returns_sanitized_502() -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-FAILOVER-2")),
    )
    gemini_429 = ChatCompletionsClient(
        provider="gemini",
        base_url="http://gemini.local/v1",
        model="gemini-fixture",
        transport=_make_mock_llm_transport({}, http_status=429),
    )
    nemotron_bad = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                evidence_refs=["ev-99"],
            ),
            tracking_id="CC-FAILOVER-2",
        ),
    )
    app = create_app(
        settings=Settings(),
        evidence_tool=tool,
        llm_clients=[gemini_429, nemotron_bad],
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-FAILOVER-2").model_dump(mode="json"),
        )
    assert resp.status_code == 502
    assert resp.json()["error_code"] == "INVALID_MODEL_OUTPUT"
    assert "unknown_citations:findings[1]" in resp.json()["detail"]


async def test_hung_primary_times_out_within_budget_and_nvidia_succeeds() -> None:
    async def slow_primary(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5.0)
        return httpx.Response(200, json={})

    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-HUNG-OK")),
    )
    primary = ChatCompletionsClient(
        provider="gemini",
        base_url="http://gemini.local/v1",
        model="gemini-fixture",
        timeout_seconds=60.0,
        transport=httpx.MockTransport(slow_primary),
    )
    fallback = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        timeout_seconds=60.0,
        transport=_make_mock_llm_transport(
            _draft_json(
                outcome="published_projection_trailing",
                stage="outbox_published",
                statement="Scan 3 is published while tracking remains at scan 2.",
                field_paths=["ev-1:data.accepted.outbox.status", "ev-1:data.projection.sequence"],
            ),
            tracking_id="CC-HUNG-OK",
        ),
    )
    app = create_app(
        settings=Settings(
            total_timeout_seconds=0.8,
            primary_timeout_seconds=0.15,
            evidence_timeout_seconds=0.2,
        ),
        evidence_tool=tool,
        llm_clients=[primary, fallback],
    )
    started = time.monotonic()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=2.0
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-HUNG-OK").model_dump(mode="json"),
        )
    elapsed = time.monotonic() - started
    assert resp.status_code == 200
    body = resp.json()
    assert body["model"]["provider"] == "nvidia_nemotron"
    assert body["model"]["model"] == "nemotron-fixture"
    assert [(a["provider"], a["status"], a["error_code"]) for a in body["model"]["attempts"]] == [
        ("gemini", "timed_out", "timeout"),
        ("nvidia_nemotron", "accepted", None),
    ]
    assert elapsed < 0.8


async def test_both_providers_timing_out_returns_sanitized_504() -> None:
    calls: list[str] = []

    async def hang_gemini(_request: httpx.Request) -> httpx.Response:
        calls.append("gemini")
        await asyncio.sleep(5.0)
        return httpx.Response(200, json={})

    async def hang_nvidia(_request: httpx.Request) -> httpx.Response:
        calls.append("nvidia_nemotron")
        await asyncio.sleep(5.0)
        return httpx.Response(200, json={})

    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(200, _evidence_payload("CC-BOTH-TO")),
    )
    primary = ChatCompletionsClient(
        provider="gemini",
        base_url="http://gemini.local/v1",
        model="gemini-fixture",
        timeout_seconds=60.0,
        transport=httpx.MockTransport(hang_gemini),
    )
    fallback = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        timeout_seconds=60.0,
        transport=httpx.MockTransport(hang_nvidia),
    )
    app = create_app(
        settings=Settings(
            total_timeout_seconds=0.35,
            primary_timeout_seconds=0.12,
            evidence_timeout_seconds=0.1,
        ),
        evidence_tool=tool,
        llm_clients=[primary, fallback],
    )
    started = time.monotonic()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=2.0
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-BOTH-TO").model_dump(mode="json"),
        )
    elapsed = time.monotonic() - started
    assert resp.status_code == 504
    assert resp.json()["error_code"] == "INVESTIGATION_TIMEOUT"
    assert calls == ["gemini", "nvidia_nemotron"]
    assert elapsed < 1.0


async def test_total_deadline_caps_failover_tool_and_second_model_turn() -> None:
    turn = 0

    async def slow_second_turn(_request: httpx.Request) -> httpx.Response:
        nonlocal turn
        turn += 1
        if turn == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call-1",
                                        "type": "function",
                                        "function": {
                                            "name": "get_tracking_evidence",
                                            "arguments": json.dumps(
                                                {"tracking_id": "CC-DEADLINE-2"}
                                            ),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                },
            )
        await asyncio.sleep(2.0)
        return httpx.Response(200, json={})

    async def slow_evidence(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health/live":
            return httpx.Response(200, json={"status": "alive"})
        await asyncio.sleep(0.1)
        return httpx.Response(200, json=_evidence_payload("CC-DEADLINE-2"))

    tool = TrackingEvidenceTool(
        "http://evidence.local",
        timeout_seconds=5.0,
        transport=httpx.MockTransport(slow_evidence),
    )
    gemini_429 = ChatCompletionsClient(
        provider="gemini",
        base_url="http://gemini.local/v1",
        model="gemini-fixture",
        timeout_seconds=60.0,
        transport=_make_mock_llm_transport({}, http_status=429),
    )
    nemotron_slow = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        timeout_seconds=60.0,
        transport=httpx.MockTransport(slow_second_turn),
    )
    app = create_app(
        settings=Settings(total_timeout_seconds=0.35, evidence_timeout_seconds=0.25),
        evidence_tool=tool,
        llm_clients=[gemini_429, nemotron_slow],
    )
    started = time.monotonic()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=1.5
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-DEADLINE-2").model_dump(mode="json"),
        )
    elapsed = time.monotonic() - started
    assert resp.status_code == 504
    assert resp.json()["error_code"] == "INVESTIGATION_TIMEOUT"
    assert turn == 2
    assert elapsed < 1.0


def test_settings_hide_credentials_and_reject_embedded_url_creds() -> None:
    secret = "sk-never-show-this-key"
    with pytest.raises(ValidationError) as exc_info:
        Settings(llm_base_url=f"http://user:{secret}@llm.local/v1", llm_api_key=secret)
    assert secret not in str(exc_info.value)
    assert secret not in repr(exc_info.value)

    env = os.environ.copy()
    env["INVESTIGATOR_LLM_BASE_URL"] = f"ftp://user:{secret}@bad-host"
    env["INVESTIGATOR_LLM_API_KEY"] = secret
    proc = subprocess.run(
        [sys.executable, "-c", "import app.main"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
    )
    assert proc.returncode == 1
    combined = proc.stdout + proc.stderr
    assert "config_validation_failed" in combined
    assert "Traceback" not in combined
    assert secret not in combined


async def test_llm_client_unconfigured_raises_sanitized_error() -> None:
    client = ChatCompletionsClient(provider="openai_compatible", base_url="", model="")
    with pytest.raises(ModelUnavailableError, match="not_configured"):
        await client.complete([], [])


@pytest.mark.parametrize(
    ("mutator_name", "expected_reason", "forbidden_tokens"),
    [
        (
            "empty_statement",
            "invalid_report_schema:findings[0].statement:string_too_short",
            [],
        ),
        (
            "bad_outcome_value",
            "invalid_report_schema:outcome:literal_error",
            ["SECRET_MODEL_OUTCOME_XYZ"],
        ),
        (
            "extra_unknown_key",
            "invalid_report_schema:extra_field:extra_forbidden",
            ["SECRET_EXTRA_KEY_ABC", "SECRET_EXTRA_VAL_999"],
        ),
        (
            "missing_next_check",
            "invalid_report_schema:next_check:missing",
            [],
        ),
    ],
)
async def test_invalid_report_schema_reports_sanitized_field_and_hides_input(
    mutator_name: str,
    expected_reason: str,
    forbidden_tokens: list[str],
    capsys: pytest.CaptureFixture[str],
) -> None:
    draft = _draft_json(
        outcome="caught_up",
        stage="projected",
        field_paths=["ev-1:data.accepted.sequence"],
    )
    if mutator_name == "empty_statement":
        draft["findings"][0]["statement"] = ""
    elif mutator_name == "bad_outcome_value":
        draft["outcome"] = "SECRET_MODEL_OUTCOME_XYZ"
    elif mutator_name == "extra_unknown_key":
        draft["SECRET_EXTRA_KEY_ABC"] = "SECRET_EXTRA_VAL_999"
    elif mutator_name == "missing_next_check":
        del draft["next_check"]

    api_secret = "fixture-provider-token-xyz"
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            200,
            _evidence_payload(
                "CC-SCHEMA-1",
                accepted_seq=2,
                outbox_status="PUBLISHED",
                projected_seq=2,
                same_event=True,
                lag=0,
                occurred_at="2020-01-15T10:00:00Z",
            ),
        ),
    )
    llm = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        api_key=api_secret,
        transport=_make_mock_llm_transport(draft, tracking_id="CC-SCHEMA-1"),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-SCHEMA-1").model_dump(mode="json"),
        )

    assert resp.status_code == 502
    body = resp.json()
    assert body["error_code"] == "INVALID_MODEL_OUTPUT"
    assert expected_reason in body["detail"]
    captured = capsys.readouterr()
    combined = resp.text + "\n" + captured.out + "\n" + captured.err
    assert api_secret not in combined
    assert "Traceback" not in combined
    for token in forbidden_tokens:
        assert token not in combined
    log_entries = [
        json.loads(line) for line in captured.out.splitlines() if line.strip().startswith("{")
    ]
    assert any(
        entry.get("event") == "investigator_report_schema_invalid"
        and entry.get("reason") == expected_reason
        and isinstance(entry.get("issues"), list)
        for entry in log_entries
    )


def test_system_prompt_caught_up_example_is_schema_and_citation_valid() -> None:
    marker = "```json\n"
    start = SYSTEM_PROMPT.index(marker) + len(marker)
    end = SYSTEM_PROMPT.index("\n```", start)
    example_dict = json.loads(SYSTEM_PROMPT[start:end])
    draft = ModelReportDraft.model_validate(example_dict)

    now = datetime(2026, 12, 22, 18, 0, tzinfo=UTC)
    ev = EvidenceRecord(
        ref_id="ev-1",
        target="/api/v1/tracking/CC-OLD-001/evidence",
        status="available",
        http_status=200,
        observed_at=now,
        collected_at=now,
        data=_evidence_payload(
            "CC-OLD-001",
            accepted_seq=2,
            outbox_status="PUBLISHED",
            projected_seq=2,
            same_event=True,
            lag=0,
            occurred_at="2020-01-15T10:00:00Z",
        ),
    )
    outcome, stage, notes = validate_report_draft(draft, [ev])
    assert outcome == "caught_up"
    assert stage == "projected"
    assert notes == [
        "Upstream scanner activity and alert thresholds are not included in this evidence."
    ]


async def test_cc218902_lagging_comparison_overrides_contradictory_model_finding() -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            200,
            _evidence_payload(
                "CC-218902",
                accepted_seq=2,
                outbox_status="PUBLISHED",
                projected_seq=1,
                same_event=False,
                lag=1,
            ),
        ),
    )
    contradictory_draft = _draft_json(
        outcome="published_projection_trailing",
        stage="outbox_published",
        statement="Accepted sequence 2 matches projected sequence 1.",
        field_paths=[
            "ev-1:data.comparison.accepted_sequence",
            "ev-1:data.comparison.projected_sequence",
            "ev-1:data.comparison.projection_caught_up",
        ],
    )
    contradictory_draft["alternative_explanations"][0]["explanation"] = (
        "Consumer may be stalled or slow behind earlier stream entries."
    )
    contradictory_draft["next_check"]["action"] = (
        "Inspect tracking-worker health and logs (read-only)."
    )
    llm = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        transport=_make_mock_llm_transport(contradictory_draft, tracking_id="CC-218902"),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-218902").model_dump(mode="json"),
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "published_projection_trailing"
    assert body["last_observed_stage"] == "outbox_published"
    finding = body["findings"][0]
    assert finding["statement"] == (
        "Accepted sequence 2 is ahead of projected sequence 1 "
        "(lag=1 event, projection_caught_up=false). Outbox status is PUBLISHED."
    )
    assert "matches" not in finding["statement"].lower()
    assert finding["field_paths"] == [
        "ev-1:data.comparison.accepted_sequence",
        "ev-1:data.comparison.projected_sequence",
        "ev-1:data.comparison.projection_lag_events",
        "ev-1:data.comparison.projection_caught_up",
        "ev-1:data.accepted.outbox.status",
    ]
    # Model stays responsible for hypotheses, uncertainty, and the proposed human check.
    assert body["alternative_explanations"][0]["explanation"] == (
        "Consumer may be stalled or slow behind earlier stream entries."
    )
    assert body["next_check"]["action"] == "Inspect tracking-worker health and logs (read-only)."
    assert "stopped worker" in " ".join(body["uncertainty_notes"]).lower()


async def test_genuine_two_of_two_match_reports_matched_sequences() -> None:
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            200,
            _evidence_payload(
                "CC-MATCH-22",
                accepted_seq=2,
                outbox_status="PUBLISHED",
                projected_seq=2,
                same_event=True,
                lag=0,
                occurred_at="2020-01-15T10:00:00Z",
            ),
        ),
    )
    misleading_draft = _draft_json(
        outcome="caught_up",
        stage="projected",
        statement="Accepted sequence 2 is behind projected sequence 2.",
        field_paths=[
            "ev-1:data.comparison.accepted_sequence",
            "ev-1:data.comparison.projected_sequence",
            "ev-1:data.comparison.projection_caught_up",
        ],
    )
    llm = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        transport=_make_mock_llm_transport(misleading_draft, tracking_id="CC-MATCH-22"),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-MATCH-22").model_dump(mode="json"),
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["outcome"] == "caught_up"
    assert body["last_observed_stage"] == "projected"
    finding = body["findings"][0]
    assert finding["statement"] == (
        "Accepted sequence 2 matches projected sequence 2 "
        "(projection_caught_up=true). Outbox status is PUBLISHED."
    )
    assert "ahead" not in finding["statement"].lower()
    assert "behind" not in finding["statement"].lower()


def _extract_prompt_example(header: str) -> dict[str, Any]:
    section_start = SYSTEM_PROMPT.index(header)
    marker = "```json\n"
    start = SYSTEM_PROMPT.index(marker, section_start) + len(marker)
    end = SYSTEM_PROMPT.index("\n```", start)
    return json.loads(SYSTEM_PROMPT[start:end])


def test_system_prompt_not_found_example_is_schema_and_citation_valid() -> None:
    assert "single lookup is sufficient" in SYSTEM_PROMPT
    assert "do NOT repeat the identical lookup" in SYSTEM_PROMPT
    assert '`last_observed_stage: "unknown"`' in SYSTEM_PROMPT
    assert '`last_observed_stage: "none"`' in SYSTEM_PROMPT
    assert '`last_observed_stage: "accepted"`' in SYSTEM_PROMPT

    example_dict = _extract_prompt_example("Example `not_found` (`insufficient_evidence`) report")
    draft = ModelReportDraft.model_validate(example_dict)
    now = datetime(2026, 12, 23, 17, 30, tzinfo=UTC)
    ev = EvidenceRecord(
        ref_id="ev-1",
        target="/api/v1/tracking/CC-MISSING-404/evidence",
        status="not_found",
        http_status=404,
        observed_at=now,
        collected_at=now,
        error_code="NOT_FOUND",
        error_detail="Shipment not found.",
        data=None,
    )
    outcome, stage, notes = validate_report_draft(draft, [ev])
    assert outcome == "insufficient_evidence"
    assert stage == "unknown"
    assert any("not found" in note.lower() for note in notes)
    assert draft.next_check.read_only is True
    assert "read-only" in draft.next_check.action.lower()


async def test_not_found_lookup_http_returns_unknown_stage_uncertainty_and_read_only_check() -> (
    None
):
    captured_urls: list[str] = []
    example_draft = _extract_prompt_example("Example `not_found` (`insufficient_evidence`) report")
    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            404,
            {"detail": "Shipment not found.", "error_code": "NOT_FOUND"},
            captured_urls=captured_urls,
        ),
    )
    llm = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        transport=_make_mock_llm_transport(example_draft, tracking_id="CC-MISSING-404"),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-MISSING-404").model_dump(mode="json"),
        )

    assert resp.status_code == 200
    assert captured_urls == ["http://evidence.local/api/v1/tracking/CC-MISSING-404/evidence"]
    body = resp.json()
    assert body["outcome"] == "insufficient_evidence"
    assert body["last_observed_stage"] == "unknown"
    assert body["evidence"][0]["status"] == "not_found"
    assert body["evidence"][0]["http_status"] == 404
    assert body["evidence"][0]["error_code"] == "NOT_FOUND"
    assert body["evidence"][0]["data"] is None
    assert body["findings"][0]["certainty"] == "uncertain"
    assert body["findings"][0]["field_paths"] == [
        "ev-1:status",
        "ev-1:error_code",
        "ev-1:http_status",
    ]
    assert any("not found" in note.lower() for note in body["uncertainty_notes"])
    assert body["next_check"]["read_only"] is True
    assert body["next_check"]["evidence_refs"] == ["ev-1"]
    assert "tracking id" in body["next_check"]["action"].lower()
    assert len(body["model"]["tool_calls"]) == 1

    # Strict validation still rejects a mismatched stage ("none" instead of "unknown") on 404.
    bad_stage_draft = _draft_json(
        outcome="insufficient_evidence",
        stage="none",
        statement="No record found.",
        certainty="uncertain",
        field_paths=["ev-1:status", "ev-1:http_status", "ev-1:error_code"],
    )
    llm_bad_stage = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        transport=_make_mock_llm_transport(bad_stage_draft, tracking_id="CC-MISSING-404"),
    )
    app_bad = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm_bad_stage)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app_bad), base_url="http://test"
    ) as client:
        r_bad = await client.post(
            "/api/v1/investigations",
            json=_request("CC-MISSING-404").model_dump(mode="json"),
        )
    assert r_bad.status_code == 502
    assert r_bad.json()["error_code"] == "INVALID_MODEL_OUTPUT"
    assert "last_observed_stage_mismatch" in r_bad.json()["detail"]


async def test_repeated_identical_lookups_fail_with_max_tool_rounds_exceeded() -> None:
    captured_urls: list[str] = []
    llm_turns = 0

    async def always_repeat_lookup(_request: httpx.Request) -> httpx.Response:
        nonlocal llm_turns
        llm_turns += 1
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": f"call-{llm_turns}",
                                    "type": "function",
                                    "function": {
                                        "name": "get_tracking_evidence",
                                        "arguments": json.dumps({"tracking_id": "CC-LOOP-001"}),
                                    },
                                }
                            ],
                        }
                    }
                ]
            },
        )

    tool = TrackingEvidenceTool(
        "http://evidence.local",
        transport=_make_mock_evidence_transport(
            200,
            _evidence_payload(
                "CC-LOOP-001",
                accepted_seq=2,
                outbox_status="PUBLISHED",
                projected_seq=2,
                same_event=True,
                lag=0,
            ),
            captured_urls=captured_urls,
        ),
    )
    llm = ChatCompletionsClient(
        provider="nvidia_nemotron",
        base_url="http://nvidia.local/v1",
        model="nemotron-fixture",
        transport=httpx.MockTransport(always_repeat_lookup),
    )
    app = create_app(settings=Settings(), evidence_tool=tool, llm_client=llm)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/investigations",
            json=_request("CC-LOOP-001").model_dump(mode="json"),
        )

    assert resp.status_code == 502
    body = resp.json()
    assert body["error_code"] == "INVALID_MODEL_OUTPUT"
    assert "max_tool_rounds_exceeded" in body["detail"]
    # Existing max_tool_rounds=3 budget stays unchanged.
    assert llm_turns == 3
    assert captured_urls == ["http://evidence.local/api/v1/tracking/CC-LOOP-001/evidence"] * 3
