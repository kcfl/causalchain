# Read-Only Investigation Report Contract (Proposed Schema for Laptop A)

Service: **`services/investigator`** (`127.0.0.1:8002`, strictly read-only, zero database/Redis credentials).

Endpoint: **`POST /api/v1/investigations`**

Companion health endpoints:
- `GET /health/live` (`200` while process is operational)
- `GET /health/ready` (`200` when the evidence API and LLM provider settings are configured and the evidence API is reachable; `503` with sanitized status otherwise)

## Security & Trust Boundary

- **Physical credential isolation**: `services/investigator` receives zero PostgreSQL credentials, zero Redis URLs, no Docker socket, and no shell/system-control tools.
- **Single read-only tool exposed to the model**: `get_tracking_evidence(tracking_id)` — calls the merged `GET /api/v1/tracking/{tracking_id}/evidence` endpoint over HTTP with strict `tracking_id` validation (`^[A-Z0-9][A-Z0-9_-]{2,63}$`).
- **Provider-independent LLM client**: Uses any OpenAI-compatible `/chat/completions` endpoint configured via `INVESTIGATOR_LLM_BASE_URL`, `INVESTIGATOR_LLM_MODEL`, and optional `INVESTIGATOR_LLM_API_KEY` (`SecretStr`). Never commits keys, logs auth headers, or returns raw provider errors.
- **No fabricated diagnoses**: If the configured model is missing or unreachable, the endpoint returns HTTP `503` (`MODEL_UNAVAILABLE`) instead of synthesizing a canned diagnosis.
- **No automatic remediation**: Reports prepare one concrete read-only `next_check` for a human operator.

## Request Schema (`InvestigationRequest`)

```json
{
  "tracking_id": "CC-DEMO-001",
  "alert": {
    "alert_id": "alert-stale-001",
    "alert_type": "STALE_TRACKING",
    "summary": "Customer tracking has not advanced past sequence 2 for 15 minutes.",
    "source": "tracking-monitor",
    "triggered_at": "2026-12-22T00:50:00Z",
    "last_seen_sequence": 2,
    "expected_max_age_seconds": 900
  }
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `tracking_id` | `string` | Trimmed, must match `^[A-Z0-9][A-Z0-9_-]{2,63}$` (`422 INVALID_INPUT` otherwise) |
| `alert.alert_id` | `string` (optional) | 1–128 chars; defaults to a generated UUID string if omitted |
| `alert.alert_type` | `"STALE_TRACKING"` | Literal alert type for this workflow |
| `alert.summary` | `string` | 1–500 chars describing the alert condition |
| `alert.source` | `string` (optional) | 1–128 chars; defaults to `"manual"` |
| `alert.triggered_at` | UTC ISO `datetime` | Must be timezone-aware |
| `alert.last_seen_sequence` | `int \| null` | Optional `>= 1` |
| `alert.expected_max_age_seconds` | `int \| null` | Optional `>= 1` |

## Response Schema (`InvestigationReport`, HTTP `200`)

```json
{
  "schema_version": "1",
  "investigation_id": "UUID",
  "generated_at": "2026-12-22T00:50:05.123456Z",
  "mode": "model_backed",
  "model": {
    "provider": "openai_compatible",
    "model": "example-model",
    "tool_calls": [
      {
        "tool_name": "get_tracking_evidence",
        "arguments": { "tracking_id": "CC-DEMO-001" },
        "evidence_ref": "ev-1",
        "status": "available",
        "duration_ms": 18.4
      }
    ]
  },
  "tracking_id": "CC-DEMO-001",
  "alert": {
    "alert_id": "alert-stale-001",
    "alert_type": "STALE_TRACKING",
    "summary": "Customer tracking has not advanced past sequence 2 for 15 minutes.",
    "source": "tracking-monitor",
    "triggered_at": "2026-12-22T00:50:00Z",
    "last_seen_sequence": 2,
    "expected_max_age_seconds": 900
  },
  "outcome": "published_projection_trailing",
  "last_observed_stage": "outbox_published",
  "evidence": [
    {
      "ref_id": "ev-1",
      "source": "tracking_evidence_api",
      "tool_name": "get_tracking_evidence",
      "target": "/api/v1/tracking/CC-DEMO-001/evidence",
      "status": "available",
      "http_status": 200,
      "observed_at": "2026-12-22T00:50:04.900000Z",
      "collected_at": "2026-12-22T00:50:04.918000Z",
      "error_code": null,
      "error_detail": null,
      "data": { "...TrackingEvidenceResponse from GET /api/v1/tracking/{tracking_id}/evidence..." }
    }
  ],
  "findings": [
    {
      "id": "f-1",
      "statement": "Scan 3 was accepted and its outbox record is PUBLISHED, while tracking projection remains at scan 2.",
      "certainty": "observed",
      "evidence_refs": ["ev-1"],
      "field_paths": [
        "accepted.sequence",
        "accepted.outbox.status",
        "projection.sequence",
        "comparison.projection_caught_up"
      ]
    }
  ],
  "alternative_explanations": [
    {
      "id": "alt-1",
      "explanation": "The tracking projection worker may be stopped, stalled, or unable to read/commit stream entries.",
      "why_not_proven": "The evidence endpoint does not report direct worker liveness; Redis consumer-group counts are group-wide.",
      "evidence_refs": ["ev-1"],
      "required_evidence": "Direct tracking-worker health status, logs, and consumer lag progression."
    }
  ],
  "uncertainty_notes": [
    "No direct tracking-worker liveness observation is included in the collected evidence; naming a stopped worker as the confirmed cause requires additional evidence."
  ],
  "next_check": {
    "action": "Inspect tracking-worker health, recent error logs, and consumer-group progress for causalchain:shipments:v1.",
    "rationale": "Progress is last observed at outbox publication for scan 3 while projection remains at scan 2.",
    "evidence_refs": ["ev-1"],
    "read_only": true
  },
  "safety": {
    "read_only_tools_only": true,
    "database_credentials_exposed_to_model": false,
    "automatic_remediation_performed": false,
    "allowed_tools": ["get_tracking_evidence"]
  }
}
```

## Outcomes & Evidence Mapping

| `outcome` | Condition on collected evidence | `last_observed_stage` |
| --- | --- | --- |
| `awaiting_publication` | `accepted != null`, `accepted.outbox.status == "PENDING"`, `comparison.projection_caught_up == false` | `outbox_pending` |
| `publication_failed` | `accepted != null`, `accepted.outbox.status == "FAILED"`, `comparison.projection_caught_up == false` | `outbox_failed` |
| `published_projection_trailing` | `accepted != null`, `accepted.outbox.status == "PUBLISHED"`, `comparison.projection_caught_up == false` | `outbox_published` |
| `caught_up` | `comparison.projection_caught_up == true` (both `sequence` and `event_id` match) | `projected` |
| `insufficient_evidence` | Evidence API unavailable/`404`, `accepted == null`, or `accepted.outbox == null` while not caught up | `unknown` / `none` / `accepted` |

Note on `published_projection_trailing`:
- A published scan plus a trailing projection proves only where progress was **last observed** (accepted & published, projection behind).
- Direct worker liveness is **not** part of `GET /api/v1/tracking/{tracking_id}/evidence`; even `redis_consumer_group.consumers == 0` is a group-wide Redis reading. A stopped worker is therefore listed under `alternative_explanations` until additional evidence confirms it.

Note on partial unavailability:
- When `redis_consumer_group.status == "unavailable"`, PostgreSQL-backed outcomes (`awaiting_publication`, `published_projection_trailing`, `caught_up`) remain usable, while `uncertainty_notes` records the missing Redis group-wide metrics without coercing `null` to `0`.

## Traceability & Validation Guarantees

Before returning HTTP `200`, the service programmatically enforces:
1. At least one real `get_tracking_evidence` call ran during the investigation.
2. Every `evidence_refs` ID in `findings`, `alternative_explanations`, and `next_check` matches a `ref_id` present in `evidence` from that same run (hallucinated citations are rejected).
3. `outcome` and `last_observed_stage` match the collected evidence record (the model cannot misclassify a lagging scan as caught up, a caught-up old scan as lagging, or an unavailable API as a confirmed diagnosis).
4. `next_check.read_only` is `true`, and `safety` asserts the enforced boundary.

## HTTP Error Codes

| Status | `error_code` | Meaning |
| --- | --- | --- |
| `422` | `INVALID_INPUT` | Malformed request or invalid `tracking_id` |
| `502` | `INVALID_MODEL_OUTPUT` | Model response failed schema, citation, or evidence-consistency validation |
| `503` | `MODEL_UNAVAILABLE` | LLM endpoint not configured, timed out, or unreachable |
| `503` | `EVIDENCE_INVALID` | Evidence response violated the expected contract (sanitized) |

*(Note: an upstream `404` or `503` from the evidence API itself is captured as an `EvidenceRecord` with `status: "not_found"` or `"unavailable"` so the investigation returns HTTP `200` with `outcome: "insufficient_evidence"` and preserved uncertainty.)*
