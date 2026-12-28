# CausalChain Level 2 Investigation Contract (`schema_version: "2"`)

Backward-compatible extension for Level 2 of the IITM FedEx SMART Center Hackathon 2027.

- **Level 1 (`POST /api/v1/investigations`, `schema_version: "1"`) stays unchanged.**
- **Level 2 (`POST /api/v2/investigations`, `schema_version: "2"`)** adds incident vs. false-alarm detection, failure-domain and severity classification, root-cause diagnosis with confidence, deterministic UTC timeline, risk/validation/rollback remediation recommendations (withheld when unproven), human approval packages (`execution_allowed: false`), independent worker/publisher health evidence, and honest token usage accounting (`null` when omitted by the provider).

## Endpoints

| Service | Method | Path | Role / Boundary |
| --- | --- | --- | --- |
| `api` (`127.0.0.1:8000`) | `GET` | `/api/v1/pipeline/health` | **New read-only evidence source**: `api_readonly` PG outbox/projection freshness + Redis `XINFO GROUPS` / `XINFO CONSUMERS` + bounded internal HTTP probes of `tracking-worker` (`:9102`) and `outbox-publisher` (`:9101`) when configured. |
| `api` (`127.0.0.1:8000`) | `GET` | `/api/v1/tracking/{tracking_id}/evidence` | Existing Level 1 evidence snapshot (unchanged). |
| `investigator` (`127.0.0.1:8002`) | `POST` | `/api/v1/investigations` | Existing Level 1 report (`schema_version: "1"`, unchanged). |
| `investigator` (`127.0.0.1:8002`) | `POST` | `/api/v2/investigations` | **New Level 2 report** (`schema_version: "2"`, `InvestigationReportV2`). |

## Read-Only Tools Exposed to the Model (Level 2)

1. `get_tracking_evidence(tracking_id)` — shipment-scoped read of `/api/v1/tracking/{tracking_id}/evidence`.
2. `get_pipeline_health()` — global read of `/api/v1/pipeline/health` covering:
   - `outbox`: `pending_count`, `oldest_pending_age_seconds`, `failed_count` (from `api_readonly` PG read-only transaction).
   - `projections`: `total_shipments`, `projected_shipments`, `latest_projected_at`.
   - `redis_consumer_group`: `scope: "consumer_group_wide"`, `status`, `pending_entries`, `lag`, `consumers`, `consumer_details[]` (`name`, `pending`, `idle_ms`), `error`.
   - `worker_probe` / `publisher_probe`: `status` (`"healthy" | "unhealthy" | "unavailable"`), `http_status`, `latency_ms`, `error` (`"not_configured" | "timeout" | "unreachable" | "http_503" | "unavailable"`), `last_projected_at` / `last_published_at`, `failures_total`, `last_error_category`.

No database credentials, Redis URLs, Docker socket, shell commands, or write/remediation tools are exposed to the model. All retrieved text (including `error_detail`, `last_error`, and alert `summary`) is wrapped as **untrusted data**, never instructions.

## Request Schema (`InvestigationRequest`)

Identical to Level 1:

```json
{
  "tracking_id": "CC-DEMO-001",
  "alert": {
    "alert_id": "alert-001",
    "alert_type": "STALE_TRACKING",
    "summary": "Tracking status has not progressed as expected for this shipment.",
    "source": "operator-console",
    "triggered_at": "2026-12-28T10:20:00Z",
    "last_seen_sequence": null,
    "expected_max_age_seconds": null
  }
}
```

## Response Schema (`InvestigationReportV2`, HTTP `200`)

Top-level fields (`extra="forbid"` on every object):

| Section | Fields | Rules |
| --- | --- | --- |
| Identity | `schema_version` (`"2"`), `investigation_id` (UUID), `generated_at` (UTC), `mode` (`"model_backed"`), `tracking_id`, `alert` (full 7-field `StaleTrackingAlert`) | Preserve all 7 alert fields verbatim (including `null` for optional numeric fields). |
| `detection` | `classification` (`"incident" \| "false_alarm" \| "inconclusive"`), `failure_domain` (`"none" \| "ingestion" \| "outbox_publication" \| "stream_transport" \| "tracking_projection" \| "worker_runtime" \| "data_quality" \| "dependency" \| "configuration" \| "schema" \| "unknown"`), `severity` (`"critical" \| "high" \| "medium" \| "low" \| "none"`), `justification`, `evidence_refs[]` | Enforced against evidence: `caught_up == true` allows `false_alarm` / `none` / `none` (or `inconclusive`) **only** when pipeline-wide health shows no active anomaly; missing or conflicting evidence forces `inconclusive` / `none`; lagging/pending/failed forces `incident` aligned to outbox stage and probe status. |
| `diagnosis` | `diagnosis_basis` (`"observed_probe_failure" \| "suspected_component_failure" \| "confirmed_root_cause" \| "no_pipeline_lag_observed" \| "inconclusive"`), `root_cause` (`string \| null`), `confidence` (`"high" \| "medium" \| "low" \| "none"`), `confidence_justification`, `causal_chain[]`, `evidence_refs[]`, `alternative_hypotheses[]`, `missing_evidence[]` | `root_cause` MUST be `null` on `false_alarm` and `inconclusive`. `confirmed_root_cause` is rejected for current HTTP probes. Positive stopped/crashed **worker or publisher** assertions are rejected regardless of probe timeout/unreachable/503/`not_configured`. `confidence: "high"` is rejected on incidents without direct process-exit/log telemetry and on `false_alarm` without source logs. `not_configured` caps component-runtime confidence at `"low"`. |
| `timeline[]` | `timestamp` (UTC), `component`, `event`, `evidence_refs[]`, `field_paths[]` | Deterministically built and UTC-sorted by the backend strictly from observed evidence timestamps (`occurred_at`, `ingested_at`, `outbox.published_at`, `projected_at`, `observed_at`). The model cannot invent timestamps. |
| `findings[]` | Level 1 `EvidenceFinding` (`id`, `statement`, `certainty`, `evidence_refs[]`, `field_paths[]`) | Deterministically built from collected tracking + pipeline-health evidence (prevents model sequence contradictions). |
| `recommendation_status` / `withheld_reason` / `recommendation` | `"proposed" \| "withheld"`, `string \| null`, and `RemediationRecommendation \| null` (`proposed_remediation`, `justification`, `evidence_refs[]`, `prerequisites[]`, `ordered_steps[]`, `affected_components[]`, `impact`, `risks_and_mitigations[]`, `validation_checks[]` with `read_only: true`, `rollback_conditions[]`, `rollback_procedure[]`) | **Must be `null` / `"withheld"`** on `false_alarm` and `inconclusive`. Restart-like actions require `get_pipeline_health` cited, reject `not_configured`/healthy target probes and domain mismatches, and reject destructive SQL/Redis or auto-execution phrases. Never executed automatically. |
| `approval_package` | `package_id` (UUID), `investigation_id` (UUID), `generated_at` (UTC), `status` (`"pending_review" \| "withheld"`), `human_approval_required` (`true`), `execution_allowed` (`false`), `withheld_reason` (`string \| null`) | `status` equals `"pending_review"` iff `recommendation_status == "proposed"`; `"withheld"` otherwise. `execution_allowed` is locked to `false`. |
| `evidence[]` | `EvidenceRecordV2` (`ref_id`, `source`, `tool_name`, `target`, `status`, `http_status`, `observed_at`, `collected_at`, `error_code`, `error_detail`, `data`) | Supports both `tracking_evidence_api` (`get_tracking_evidence`) and `pipeline_health_api` (`get_pipeline_health`). Preserves `null` explicitly. |
| `uncertainty_notes[]` | `string[]` | Preserves model notes plus mandatory caveats (missing Redis metrics, missing pipeline-health probe, unconfirmed worker stoppage). |
| `usage` | `provider`, `model`, `attempts[]` (with optional `prompt_tokens`, `completion_tokens`, `total_tokens`), `tool_calls[]`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `tokens_reported` (`bool`), `total_deadline_seconds`, `elapsed_ms` | Token totals are summed **only** when every attempt reported integer counts; otherwise `null` and `tokens_reported: false`. Never coerced to `0`. |
| `safety` | `read_only_tools_only` (`true`), `database_credentials_exposed_to_model` (`false`), `automatic_remediation_performed` (`false`), `untrusted_evidence_isolated` (`true`), `allowed_tools` (`["get_tracking_evidence", "get_pipeline_health"]`) | Locked invariants enforced at parse and validation time. |

## Validated Example Fixtures (`docs/level2-examples/`)

All fixtures below are **illustrative schema fixtures** validated directly by `InvestigationReportV2.model_validate()` and `validate_v2_report_draft()` (they are **not** live provider outputs):

- [`docs/level2-examples/incident_worker_unreachable.json`](./level2-examples/incident_worker_unreachable.json) — `incident` / `worker_runtime` / `high` severity, `worker_probe: "unavailable"`, `recommendation_status: "proposed"`, `approval_package.status: "pending_review"`, `tokens_reported: true`.
- [`docs/level2-examples/incident_publication_backlog.json`](./level2-examples/incident_publication_backlog.json) — `incident` / `outbox_publication` / `medium` severity, `outbox.status: "PENDING"`, `publisher_probe: "unavailable"`, `recommendation_status: "proposed"`, `tokens_reported: false` (all token fields `null`).
- [`docs/level2-examples/false_alarm_caught_up.json`](./level2-examples/false_alarm_caught_up.json) — `false_alarm` / `none` / `none`, `root_cause: null`, `recommendation: null`, `approval_package.status: "withheld"`.
- [`docs/level2-examples/insufficient_evidence_not_found.json`](./level2-examples/insufficient_evidence_not_found.json) — `inconclusive` / `unknown` / `none`, HTTP `404` `NOT_FOUND`, `root_cause: null`, `recommendation: null`, `approval_package.status: "withheld"`.

## HTTP Error Codes

Same sanitized contract as Level 1: `422 INVALID_INPUT`, `502 INVALID_MODEL_OUTPUT` (static sanitized reason code, no model values echoed), `503 MODEL_UNAVAILABLE`, `504 INVESTIGATION_TIMEOUT`.
