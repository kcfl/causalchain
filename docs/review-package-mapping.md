# Human Review Package Field Mapping (`InvestigationReport` v1)

Defines how Laptop A's operator console maps the shipped `InvestigationReport` (`schema_version: "1"`, returned by `POST /api/v1/investigations` in `services/investigator/app/schemas.py`) into a read-only human review package.

This mapping uses **only** fields that exist in `InvestigationReport` today. Nothing is fabricated or defaulted when missing.

## Field Mapping Table

| Review Package Section | Source Field(s) in `InvestigationReport` | Display / Handling Rules |
| --- | --- | --- |
| **Package identity & status** | `investigation_id`, `schema_version`, `generated_at`, `tracking_id`, `outcome`, `last_observed_stage` | Show UTC timestamp, exact `tracking_id`, outcome badge (`awaiting_publication`, `publication_failed`, `published_projection_trailing`, `caught_up`, `insufficient_evidence`), and `last_observed_stage`. |
| **Submitted alert** | `alert.alert_id`, `alert.alert_type`, `alert.summary`, `alert.source`, `alert.triggered_at`, `alert.last_seen_sequence`, `alert.expected_max_age_seconds` | Display verbatim so reviewers can verify no hidden setup hints were passed to the investigator. |
| **Observed facts (server-derived)** | `findings[]` (`id`, `statement`, `certainty`, `evidence_refs`, `field_paths`) | Derived deterministically by `build_observed_findings()` from the cited `EvidenceRecord`, never from free-form LLM prose. Render `ev-N:<dotted.path> = <value>` once per entry, preserving `false`, `0`, and `null`. |
| **Evidence records** | `evidence[]` (`ref_id`, `source`, `tool_name`, `target`, `status`, `http_status`, `observed_at`, `collected_at`, `error_code`, `error_detail`, `data`) | Link every `ev-N` chip to `#evidence-record-ev-N`. Keep `observed_at` (evidence API response assembly) distinct from `collected_at` (investigator receipt). Keep `status: "not_found" \| "unavailable"` and `error_code` visible when `data` is `null`. |
| **Hypotheses (model-generated, unproven)** | `alternative_explanations[]` (`id`, `explanation`, `why_not_proven`, `evidence_refs`, `required_evidence`) | Keep clearly visually separated from `findings[]`. With only `get_tracking_evidence` available, causes such as a stopped `tracking-worker` belong here — never in observed facts. |
| **Uncertainty & missing evidence** | `uncertainty_notes[]` plus `findings[id="f-2"]` when `redis_consumer_group.status == "unavailable"` and `evidence[status != "available"]` | Render verbatim. Preserve `null` Redis counts (`pending_entries`, `lag`, `consumers`); never coerce to `0`. State explicitly when direct worker liveness is absent or an upstream source failed. |
| **Recommended next human check** | `next_check.action`, `next_check.rationale`, `next_check.evidence_refs`, `next_check.read_only` | Require `next_check.read_only === true`. Frame strictly as a read-only operator check — never an automated action. |
| **Model & execution provenance** | `mode`, `model.provider`, `model.model`, `model.attempts[]` (`provider`, `model`, `status`, `error_code`, `duration_ms`), `model.tool_calls[]` (`tool_name`, `arguments`, `evidence_ref`, `status`, `duration_ms`), `model.total_deadline_seconds`, `model.elapsed_ms` | Highlight the accepted `model.provider`/`model.model` alongside every prior failed or timed-out attempt (e.g., Gemini `http_429` or `timeout` before fallback acceptance). Show elapsed time against the `60s` total deadline. |
| **Safety boundary** | `safety.read_only_tools_only`, `safety.database_credentials_exposed_to_model`, `safety.automatic_remediation_performed`, `safety.allowed_tools` | Render as read-only invariants (`true`, `false`, `false`, `["get_tracking_evidence"]`). Reject reports violating these values at parse time. |

## Explicit Gaps (Not Present in `schema_version: "1"`)

Do **not** invent placeholder values for these in the UI until a backend contract adds them:
- **Direct worker liveness / container state / worker logs** — not collected by `get_tracking_evidence`.
- **Per-shipment Redis delivery status** — `redis_consumer_group` is strictly `consumer_group_wide`.
- **Persisted review-package ID / human approval decision / audit trail** — reports are currently returned synchronously and not stored in PostgreSQL.
- **Automated remediation / approval execution** — intentionally excluded by `AGENTS.md`.
