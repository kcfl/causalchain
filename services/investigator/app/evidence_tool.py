"""Single narrowly scoped read-only tool backed by GET /api/v1/tracking/{id}/evidence."""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime
from typing import Any

import httpx

from app.schemas import ALLOWED_TOOL_NAME, EvidenceRecord, validate_tracking_id
from app.schemas_v2 import PIPELINE_HEALTH_TOOL_NAME, EvidenceRecordV2

logger = logging.getLogger("causalchain.investigator.evidence_tool")

_REQUIRED_EVIDENCE_KEYS = frozenset(
    {
        "tracking_id",
        "shipment_id",
        "observed_at",
        "accepted",
        "projection",
        "comparison",
        "redis_consumer_group",
    }
)


def _parse_utc_iso(value: object) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = value.replace("Z", "+00:00") if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(UTC)


def _validate_evidence_payload(payload: object, expected_tracking_id: str) -> datetime | None:
    if not isinstance(payload, dict):
        return None
    if not _REQUIRED_EVIDENCE_KEYS.issubset(payload.keys()):
        return None
    if payload.get("tracking_id") != expected_tracking_id:
        return None
    observed = _parse_utc_iso(payload.get("observed_at"))
    if observed is None:
        return None
    if not isinstance(payload.get("comparison"), dict):
        return None
    accepted = payload["accepted"]
    if accepted is not None:
        if not isinstance(accepted, dict):
            return None
        outbox = accepted.get("outbox")
        if outbox is not None and (
            not isinstance(outbox, dict)
            or outbox.get("status") not in ("PENDING", "PUBLISHED", "FAILED")
        ):
            return None
    if payload["projection"] is not None and not isinstance(payload["projection"], dict):
        return None
    redis_group = payload.get("redis_consumer_group")
    if not isinstance(redis_group, dict):
        return None
    if redis_group.get("scope") != "consumer_group_wide":
        return None
    if redis_group.get("status") not in ("available", "unavailable"):
        return None
    return observed


_REQUIRED_PIPELINE_HEALTH_KEYS = frozenset(
    {
        "observed_at",
        "outbox",
        "projections",
        "redis_consumer_group",
        "worker_probe",
        "publisher_probe",
    }
)
_PROBE_STATUSES = ("healthy", "unhealthy", "unavailable")


def _validate_pipeline_health_payload(payload: object) -> datetime | None:
    if not isinstance(payload, dict):
        return None
    if not _REQUIRED_PIPELINE_HEALTH_KEYS.issubset(payload.keys()):
        return None
    observed = _parse_utc_iso(payload.get("observed_at"))
    if observed is None:
        return None
    for key, counts in (
        ("outbox", ("pending_count", "failed_count")),
        ("projections", ("total_shipments", "projected_shipments")),
    ):
        section = payload.get(key)
        if not isinstance(section, dict) or any(
            type(section.get(name)) is not int or section[name] < 0 for name in counts
        ):
            return None
    redis_group = payload.get("redis_consumer_group")
    if not isinstance(redis_group, dict):
        return None
    if redis_group.get("scope") != "consumer_group_wide":
        return None
    if redis_group.get("status") not in ("available", "unavailable"):
        return None
    for key in ("worker_probe", "publisher_probe"):
        probe = payload.get(key)
        if not isinstance(probe, dict) or probe.get("status") not in _PROBE_STATUSES:
            return None
    return observed


def _upstream_error_code(response: httpx.Response) -> str:
    # Keep only documented API codes. Upstream detail text must never enter a model request.
    try:
        body = response.json()
    except ValueError:
        body = None
    code = body.get("error_code") if isinstance(body, dict) else None
    if response.status_code == 503 and code in ("DATABASE_UNAVAILABLE", "DATABASE_TIMEOUT"):
        return code
    if response.status_code == 422 and code == "INVALID_INPUT":
        return code
    return f"HTTP_{response.status_code}"


class TrackingEvidenceTool:
    """Strictly read-only HTTP client for the merged tracking evidence endpoint."""

    def __init__(
        self,
        base_url: str,
        *,
        timeout_seconds: float = 5.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout_seconds
        self._transport = transport

    async def check_reachable(self) -> bool:
        url = f"{self._base_url}/health/live"
        try:
            async with httpx.AsyncClient(
                timeout=self._timeout,
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                resp = await client.get(url)
            return resp.status_code == 200
        except httpx.HTTPError:
            return False

    async def fetch(
        self,
        tracking_id: str,
        *,
        ref_id: str,
        timeout_override: float | None = None,
    ) -> tuple[EvidenceRecord, float]:
        cleaned = validate_tracking_id(tracking_id)
        target = f"/api/v1/tracking/{cleaned}/evidence"
        url = f"{self._base_url}{target}"
        started = time.monotonic()
        effective_timeout = (
            min(self._timeout, timeout_override) if timeout_override is not None else self._timeout
        )

        try:
            async with httpx.AsyncClient(
                timeout=effective_timeout,
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                response = await client.get(url, headers={"Accept": "application/json"})
        except httpx.TimeoutException:
            now = datetime.now(UTC)
            duration_ms = round((time.monotonic() - started) * 1000, 2)
            logger.warning(
                "evidence_tool_timeout",
                extra={"tracking_id": cleaned, "ref_id": ref_id, "duration_ms": duration_ms},
            )
            return (
                EvidenceRecord(
                    ref_id=ref_id,
                    tool_name=ALLOWED_TOOL_NAME,
                    target=target,
                    status="unavailable",
                    http_status=None,
                    observed_at=now,
                    collected_at=now,
                    error_code="UPSTREAM_TIMEOUT",
                    error_detail="Timed out calling the tracking evidence API.",
                    data=None,
                ),
                duration_ms,
            )
        except httpx.HTTPError:
            now = datetime.now(UTC)
            duration_ms = round((time.monotonic() - started) * 1000, 2)
            logger.warning(
                "evidence_tool_unreachable",
                extra={"tracking_id": cleaned, "ref_id": ref_id, "duration_ms": duration_ms},
            )
            return (
                EvidenceRecord(
                    ref_id=ref_id,
                    tool_name=ALLOWED_TOOL_NAME,
                    target=target,
                    status="unavailable",
                    http_status=None,
                    observed_at=now,
                    collected_at=now,
                    error_code="UPSTREAM_UNREACHABLE",
                    error_detail="Could not reach the tracking evidence API.",
                    data=None,
                ),
                duration_ms,
            )

        collected_at = datetime.now(UTC)
        duration_ms = round((time.monotonic() - started) * 1000, 2)

        if response.status_code == 200:
            try:
                payload: Any = response.json()
            except ValueError:
                payload = None
            observed_at = _validate_evidence_payload(payload, cleaned)
            if observed_at is None:
                logger.warning(
                    "evidence_tool_invalid_response",
                    extra={"tracking_id": cleaned, "ref_id": ref_id, "http_status": 200},
                )
                return (
                    EvidenceRecord(
                        ref_id=ref_id,
                        tool_name=ALLOWED_TOOL_NAME,
                        target=target,
                        status="unavailable",
                        http_status=200,
                        observed_at=collected_at,
                        collected_at=collected_at,
                        error_code="INVALID_RESPONSE",
                        error_detail="Evidence API response did not match the expected schema.",
                        data=None,
                    ),
                    duration_ms,
                )
            return (
                EvidenceRecord(
                    ref_id=ref_id,
                    tool_name=ALLOWED_TOOL_NAME,
                    target=target,
                    status="available",
                    http_status=200,
                    observed_at=observed_at,
                    collected_at=collected_at,
                    error_code=None,
                    error_detail=None,
                    data=payload,
                ),
                duration_ms,
            )

        if response.status_code == 404:
            return (
                EvidenceRecord(
                    ref_id=ref_id,
                    tool_name=ALLOWED_TOOL_NAME,
                    target=target,
                    status="not_found",
                    http_status=404,
                    observed_at=collected_at,
                    collected_at=collected_at,
                    error_code="NOT_FOUND",
                    error_detail="Shipment not found.",
                    data=None,
                ),
                duration_ms,
            )

        return (
            EvidenceRecord(
                ref_id=ref_id,
                tool_name=ALLOWED_TOOL_NAME,
                target=target,
                status="unavailable",
                http_status=response.status_code,
                observed_at=collected_at,
                collected_at=collected_at,
                error_code=_upstream_error_code(response),
                error_detail="Tracking evidence is temporarily unavailable.",
                data=None,
            ),
            duration_ms,
        )

    async def fetch_pipeline_health(
        self,
        *,
        ref_id: str,
        timeout_override: float | None = None,
    ) -> tuple[EvidenceRecordV2, float]:
        target = "/api/v1/pipeline/health"
        url = f"{self._base_url}{target}"
        started = time.monotonic()
        effective_timeout = (
            min(self._timeout, timeout_override) if timeout_override is not None else self._timeout
        )

        try:
            async with httpx.AsyncClient(
                timeout=effective_timeout,
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                response = await client.get(url, headers={"Accept": "application/json"})
        except httpx.TimeoutException:
            now = datetime.now(UTC)
            duration_ms = round((time.monotonic() - started) * 1000, 2)
            logger.warning(
                "pipeline_health_tool_timeout",
                extra={"ref_id": ref_id, "duration_ms": duration_ms},
            )
            return (
                EvidenceRecordV2(
                    ref_id=ref_id,
                    source="pipeline_health_api",
                    tool_name=PIPELINE_HEALTH_TOOL_NAME,
                    target=target,
                    status="unavailable",
                    http_status=None,
                    observed_at=now,
                    collected_at=now,
                    error_code="UPSTREAM_TIMEOUT",
                    error_detail="Timed out calling the pipeline health API.",
                    data=None,
                ),
                duration_ms,
            )
        except httpx.HTTPError:
            now = datetime.now(UTC)
            duration_ms = round((time.monotonic() - started) * 1000, 2)
            logger.warning(
                "pipeline_health_tool_unreachable",
                extra={"ref_id": ref_id, "duration_ms": duration_ms},
            )
            return (
                EvidenceRecordV2(
                    ref_id=ref_id,
                    source="pipeline_health_api",
                    tool_name=PIPELINE_HEALTH_TOOL_NAME,
                    target=target,
                    status="unavailable",
                    http_status=None,
                    observed_at=now,
                    collected_at=now,
                    error_code="UPSTREAM_UNREACHABLE",
                    error_detail="Could not reach the pipeline health API.",
                    data=None,
                ),
                duration_ms,
            )

        collected_at = datetime.now(UTC)
        duration_ms = round((time.monotonic() - started) * 1000, 2)

        if response.status_code == 200:
            try:
                payload: Any = response.json()
            except ValueError:
                payload = None
            observed_at = _validate_pipeline_health_payload(payload)
            if observed_at is None:
                logger.warning(
                    "pipeline_health_tool_invalid_response",
                    extra={"ref_id": ref_id, "http_status": 200},
                )
                return (
                    EvidenceRecordV2(
                        ref_id=ref_id,
                        source="pipeline_health_api",
                        tool_name=PIPELINE_HEALTH_TOOL_NAME,
                        target=target,
                        status="unavailable",
                        http_status=200,
                        observed_at=collected_at,
                        collected_at=collected_at,
                        error_code="INVALID_RESPONSE",
                        error_detail="Pipeline health response did not match the expected schema.",
                        data=None,
                    ),
                    duration_ms,
                )
            return (
                EvidenceRecordV2(
                    ref_id=ref_id,
                    source="pipeline_health_api",
                    tool_name=PIPELINE_HEALTH_TOOL_NAME,
                    target=target,
                    status="available",
                    http_status=200,
                    observed_at=observed_at,
                    collected_at=collected_at,
                    error_code=None,
                    error_detail=None,
                    data=payload,
                ),
                duration_ms,
            )

        return (
            EvidenceRecordV2(
                ref_id=ref_id,
                source="pipeline_health_api",
                tool_name=PIPELINE_HEALTH_TOOL_NAME,
                target=target,
                status="unavailable",
                http_status=response.status_code,
                observed_at=collected_at,
                collected_at=collected_at,
                error_code=_upstream_error_code(response),
                error_detail="Pipeline health evidence is temporarily unavailable.",
                data=None,
            ),
            duration_ms,
        )
