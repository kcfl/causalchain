# Level 2 Prompts, Tool Specs & Runtime Configuration

Reference for reproducing the audited `services/investigator` Level 2 configuration without exposing credentials.

## Read-Only Evidence Sources (Pre-Collected by Backend)

| Logical Tool Name | Arguments | Backend Endpoint | Credentials Exposed |
| --- | --- | --- | --- |
| `get_tracking_evidence` | `{"tracking_id": "^[A-Z0-9][A-Z0-9_-]{2,63}$"}` (exact match to alert) | `GET /api/v1/tracking/{tracking_id}/evidence` | None |
| `get_pipeline_health` | `{}` (empty) | `GET /api/v1/pipeline/health` | None |

In Level 2 (`9141e7c`), these read-only HTTP sources are executed **deterministically by the backend** before invoking the LLM — they are recorded in `evidence[]` and `usage.tool_calls[]`, and the model receives **no callable tools** (`tools=[]`). Level 1 (`POST /api/v1/investigations`) continues to use single-tool calling for `get_tracking_evidence`.

No SQL, Redis, Docker socket, shell, or write/remediation tools exist anywhere in `services/investigator`.

## System Prompt & Deterministic Enforcement Invariants

Source: `SYSTEM_PROMPT_V2` in `services/investigator/app/investigator_v2.py` and `validate_v2_report_draft()` / `build_v2_observed_context()` in `services/investigator/app/schemas_v2.py`.

1. **Untrusted-data isolation:** Alert payloads carry `"alert_is_untrusted_data": true`; every pre-collected evidence record is passed as a `"role": "user"` JSON envelope containing `{"untrusted_evidence": true, "notice": "...", "record": ...}`.
2. **Dynamic server-derived context (`9141e7c`):** Alongside the untrusted evidence records, the backend passes a `server_derived_context` object built strictly from collected telemetry (`build_v2_observed_context()`):
   - `observed_boundary` (factual stage such as `after_outbox_publication_projection_trailing` or `at_outbox_publication_pending`).
   - `excluded_incident_domains` (contradictions enforced by validation, e.g., `outbox=PUBLISHED` excludes `outbox_publication`; `outbox=PENDING` excludes `worker_runtime`, `tracking_projection`, `stream_transport`; healthy `worker_probe` excludes `worker_runtime`).
   - `observed_signals` (exact values already present in `ev-1`/`ev-2`).
   - `valid_field_paths` (only `<ref_id>:<dotted.path>` entries that actually resolve on the collected records; invented paths are still rejected).
   - Intermediate timelines (`timeline[]`) and lag/probe findings (`findings[]`) remain deterministically server-derived.
3. **Evidence confidence & failure-boundary discipline:**
   - `diagnosis_basis="confirmed_root_cause"` is rejected for current HTTP probe evidence.
   - HTTP probe failures (`timeout`, `unreachable`, `http_503`) establish an **observed failure boundary**, not confirmed process exit; positive stopped/crashed/dead worker **or** publisher claims in `root_cause` are rejected regardless of HTTP probe failure or `not_configured`.
   - `confidence="high"` is rejected on all incidents lacking direct process-exit/log telemetry and on `false_alarm` lacking upstream scanner logs.
   - `error="not_configured"` is distinguished from real probe failures (`observed_probe_failure` rejected, `confidence` capped at `"low"`, restarts withheld).
4. **False-alarm discipline:** `caught_up=true` cannot emit `false_alarm` when `get_pipeline_health` reports any active pipeline anomaly (pending/failed outbox, Redis lag/pending, failed probe, or unprojected shipments).
5. **Non-empty incident causal chains & recommendation integrity:**
   - `incident` reports **must** include `>=1` evidence-backed `causal_chain` step with all 5 fields (`step`, `component`, `observation`, `evidence_refs`, `field_paths` — `incident_requires_causal_chain`). `false_alarm` and `inconclusive` may use `causal_chain: []`.
   - `recommendation` is withheld (`null`) on `false_alarm`, `inconclusive`, healthy target probes, or `not_configured` probes.
   - Never force a restart or fabricate certainty to emit a recommendation. Where a failed HTTP probe matches the failing boundary, a conditional, reversible, human-approved action (inspect logs/runtime first; restart only if confirmed faulty) citing `ev-2` is supported.
   - Restart-like actions fail on unconfigured/healthy target probes and domain mismatches (`outbox_publication` vs `worker_runtime`); destructive DB/stream commands and auto-execution language are rejected.
   - `validation_checks[].read_only` is locked to `true`; `approval_package.human_approval_required` is locked to `true`; `approval_package.execution_allowed` is locked to `false`.
6. **Single-synthesis default & bounded 1-retry correction (`9141e7c`):**
   - `ev-1` (`get_tracking_evidence`) runs first. If `status == "available"` (both lagging and `caught_up=true`), `ev-2` (`get_pipeline_health`) runs once in the same bounded collection phase; unknown/unavailable shipments skip `get_pipeline_health`.
   - Evidence is collected **once per investigation** and reused across retries and ordered provider failover (immutable shared snapshot, zero duplicate HTTP requests).
   - Normal path: **1** synthesis call with `tools=[]` (`tools` and `tool_choice` omitted, `response_format={"type": "json_object"}` and `max_tokens` applied when enabled).
   - Prompt (`SYSTEM_PROMPT_V2`, `7,582` chars / `555` words) shows a complete 5-field `causal_chain` step template, requires `>=1` `alternative_hypotheses` on **every** classification, forbids server-derived keys (`evidence`, `timeline`, `findings`, `approval_package`, `usage`, `safety`, `execution_allowed`), and embeds schema-validated `incident` (conditional recommendation) and `inconclusive` examples.
   - **At most 1 bounded schema-correction retry** runs on the same provider (only if `>= 1.0s` remains in `attempt_deadline`) for recoverable errors (`invalid_json`, `expected_json_object`, `invalid_report_schema*`, `incident_requires_causal_chain`, `domain_evidence_mismatch_*`, `domain_probe_contradiction_worker_healthy`, and field-citation path errors). Feedback carries only sanitized error codes, allowlisted field names, `valid_field_paths`, and `excluded_incident_domains`.
   - **Every model call** (failed initial synthesis + repair/accepted call) is appended as its own `ModelAttemptRecordV2` in `usage.attempts[]`, accounting for all calls and tokens inside the existing `60s` deadline.
   - Security and epistemic violations (`disallowed_tool`, `tool_call_on_final_turn`, `unsafe_remediation_action`, `unsupported_*_root_cause`, overconfidence, recommendation contradictions) remain **strictly fail-closed with zero retry**.
   - Sanitized diagnostics log `investigator_v2_evidence_collected`, `investigator_v2_turn_completed` (with `is_correction`), `investigator_v2_schema_correction_retry`, `investigator_v2_report_schema_invalid` (with `rounds_completed`, `tool_names`, `remaining_seconds`, `duration_ms`), and `llm_output_truncated` (`finish_reason == "length"`).
7. **Deterministic outputs:** `evidence[]`, `timeline[]`, `findings[]`, `approval_package`, `usage`, and `safety` are generated directly by backend code from collected evidence and runtime measurements.

## Environment Variables (No Secrets Committed)

| Variable | Default | Purpose |
| --- | --- | --- |
| `INVESTIGATOR_EVIDENCE_API_URL` | `http://api:8000` (Compose) | Read-only investigation API origin |
| `INVESTIGATOR_EVIDENCE_TIMEOUT_SECONDS` | `5.0` | Per-tool HTTP timeout |
| `INVESTIGATOR_TOTAL_TIMEOUT_SECONDS` | `60.0` | Single monotonic deadline across evidence collection, synthesis & failover |
| `INVESTIGATOR_PRIMARY_TIMEOUT_SECONDS` | `20.0` | Cap for primary provider when fallback is configured |
| `INVESTIGATOR_MAX_TOOL_ROUNDS` | `3` | Honored by Level 1 multi-turn loop; retained for compatibility (Level 2 uses 1 synthesis call) |
| `INVESTIGATOR_LLM_DISABLE_THINKING` | `true` | Sends `chat_template_kwargs: {"enable_thinking": false}` **only** on NVIDIA endpoints (`provider` starting with `nvidia` or `nvidia.com` in `base_url`); not sent to Gemini |
| `INVESTIGATOR_LLM_JSON_MODE` | `true` | Sends `response_format: {"type": "json_object"}` only when `tools == []` (Level 2 synthesis) |
| `INVESTIGATOR_LLM_MAX_TOKENS` | `1600` (`256..8192`) | Caps synthesis output tokens when `tools == []`; monitor `llm_output_truncated` on Gemini thinking models because `max_tokens` covers thinking + visible output combined |
| `INVESTIGATOR_LLM_PROVIDER` | `gemini` | Primary provider label |
| `INVESTIGATOR_LLM_BASE_URL` | `""` | OpenAI-compatible base URL (no embedded creds) |
| `INVESTIGATOR_LLM_MODEL` | `""` | Primary model identifier |
| `INVESTIGATOR_LLM_API_KEY` | `""` | Local-only secret (`SecretStr`); never commit |
| `INVESTIGATOR_FALLBACK_LLM_*` | `nvidia_nemotron` / `""` | Optional ordered failover provider |
| `CAUSALCHAIN_WORKER_HEALTH_URL` | `http://tracking-worker:9102` | Internal Compose probe on `api` |
| `CAUSALCHAIN_PUBLISHER_HEALTH_URL` | `http://outbox-publisher:9101` | Internal Compose probe on `api` |

**Note:** `GET /health/ready` on `investigator` checks only config presence and `api` `/health/live` reachability; it never invokes the LLM.
