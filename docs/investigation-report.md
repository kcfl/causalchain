# Read-Only Investigation Report Contract (Proposed Schema for Laptop A)

Service: **`services/investigator`** (`127.0.0.1:8002`, strictly read-only, zero database/Redis credentials).

Endpoint: **`POST /api/v1/investigations`**

Companion health endpoints:
- `GET /health/live` (`200` while process is operational)
- `GET /health/ready` (`200` when the evidence API and LLM provider settings are configured and the evidence API is reachable; `503` with sanitized status otherwise)

## Security & Trust Boundary

- **Physical credential isolation**: `services/investigator` receives zero PostgreSQL credentials, zero Redis URLs, no Docker socket, and no shell/system-control tools.
- **Single read-only tool exposed to the model**: `get_tracking_evidence(tracking_id)` — calls the merged `GET /api/v1/tracking/{tracking_id}/evidence` endpoint over HTTP with strict `tracking_id` validation (`^[A-Z0-9][A-Z0-9_-]{2,63}$`).
- **Provider-independent LLM chain (Gemini first, NVIDIA Nemotron fallback)**: Uses OpenAI-compatible `/chat/completions` endpoints configured via `INVESTIGATOR_LLM_*` (primary, default provider `gemini`) and optional `INVESTIGATOR_FALLBACK_LLM_*` (fallback, default provider `nvidia_nemotron`). If the primary fails with a provider availability error (e.g., `http_429`, `timeout`, `unreachable`, `http_5xx`), the workflow fails over to the fallback **only within the remaining total deadline**, records every attempt in `model.attempts`, and records the accepted provider/model in `model.provider` and `model.model`. Never commits keys, logs auth headers, or returns raw provider errors.
- **Coordinated deadline budget (60s backend vs 70s browser)**: A single monotonic `INVESTIGATOR_TOTAL_TIMEOUT_SECONDS` (default **`60.0`**) bounds the entire investigation — tool calls, follow-up model turns, and provider failover combined. When a fallback provider is configured, the primary attempt is bounded to `min(INVESTIGATOR_PRIMARY_TIMEOUT_SECONDS, remaining / 2)` (default **`20.0 s`**) so at least `40 s` remain for the fallback's tool call and report turn. Every LLM call and evidence call is capped by its active remaining budget, and overall expiry returns sanitized HTTP `504 INVESTIGATION_TIMEOUT`. Laptop A should keep its browser/request timeout at **`70 s`** (`10 s` margin above the backend hard stop) so the browser always receives either the report or a clear terminal error within its timeout.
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
    "provider": "gemini",
    "model": "example-model",
    "tool_calls": [
      {
        "tool_name": "get_tracking_evidence",
        "arguments": { "tracking_id": "CC-DEMO-001" },
        "evidence_ref": "ev-1",
        "status": "available",
        "duration_ms": 18.4
      }
    ],
    "attempts": [
      {
        "provider": "gemini",
        "model": "example-model",
        "status": "accepted",
        "error_code": null,
        "duration_ms": 1240.5
      }
    ],
    "total_deadline_seconds": 60.0,
    "elapsed_ms": 1260.2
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
        "ev-1:data.accepted.sequence",
        "ev-1:data.accepted.outbox.status",
        "ev-1:data.projection.sequence",
        "ev-1:data.comparison.projection_caught_up"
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
3. Every `observed` finding includes at least one qualified `field_paths` entry in `<ref_id>:<dotted.path>` format (e.g. `ev-1:status`, `ev-1:error_code`, `ev-1:data.accepted.outbox.status`, `ev-1:data.projection`) where `<ref_id>` is listed in that finding's `evidence_refs` and `<dotted.path>` resolves in that `EvidenceRecord` (recorded `null` values are allowed; empty, unqualified, nonexistent, or uncited-record paths are rejected).
4. `outcome` and `last_observed_stage` match the collected evidence record (the model cannot misclassify a lagging scan as caught up, a caught-up old scan as lagging, or an unavailable API as a confirmed diagnosis).
5. `next_check.read_only` is `true`, and `safety` asserts the enforced boundary.

## HTTP Error Codes

| Status | `error_code` | Meaning |
| --- | --- | --- |
| `422` | `INVALID_INPUT` | Malformed request or invalid `tracking_id` |
| `502` | `INVALID_MODEL_OUTPUT` | Model response failed tool, schema, citation, or evidence-consistency validation (includes sanitized static reason code) |
| `503` | `MODEL_UNAVAILABLE` | All configured LLM providers unavailable or unconfigured |
| `504` | `INVESTIGATION_TIMEOUT` | Total investigation deadline (default `60s`, inside the coordinated `70s` browser timeout) expired before producing a validated report |

*(Note: an upstream `404`, `503`, timeout, unreachable error, or malformed `200` from the evidence API itself is captured as an `EvidenceRecord` with `status: "not_found"` or `"unavailable"` — e.g. `INVALID_RESPONSE` — so the investigation returns HTTP `200` with `outcome: "insufficient_evidence"` and preserved uncertainty.)*

## Review Package Handoff Contract

The operator console's **Review package** panel and local **Markdown export** share one builder (`buildReviewPackage` in `apps/web/src/features/console/reviewPackage.ts`) sourced strictly from the validated `InvestigationReport` already on screen. Opening or exporting makes zero additional network or model calls.

- **Prominent sections:** shipment identification (`tracking_id`, `shipment_id` UUID when available, `investigation_id`, `outcome`, `last_observed_stage`), UTC observation times (alert triggered, report generated, per-record `observed_at` and `collected_at`), **Findings** with resolved citations, **Cited Evidence** (preserving `null` counts), **Unresolved Explanations & Uncertainty**, and **Next Read-Only Check (Verification Step)** explicitly separated from **Remediation Proposal** (`None`).
- **Compact details section & Markdown `## Alert & Model Provenance`:**
  - Full validated `alert`: `alert_id`, `alert_type`, `source`, `summary`, `triggered_at`, `last_seen_sequence`, `expected_max_age_seconds` (explicit `null` preserved when unset; numeric `0` preserved when recorded).
  - Accepted `model.provider` / `model.model`.
  - Validated `model.tool_calls[]` (`tool_name`, `arguments`, `evidence_ref`, `status`, `duration_ms` with `0` rendered as `0 ms`).
  - Optional provenance **only when present** in the displayed report (older reports omitting these fields still export cleanly without fabricated defaults):
    - `model.total_deadline_seconds`
    - `model.elapsed_ms` (recorded `0` renders as `0 ms`)
    - `model.attempts[]` (`provider`, `model`, `status`, explicit `error_code` including `error_code=null`, and `duration_ms` with `0` preserved)
- **Cross-shipment binding:** Rejects reports or exports whose evidence `data.tracking_id` disagrees with `report.tracking_id` or whose available records carry conflicting `shipment_id` UUIDs. After a failed investigation for shipment `B` while viewing shipment `A`, any retained report and export remain explicitly labeled and exported under shipment `A` only.
