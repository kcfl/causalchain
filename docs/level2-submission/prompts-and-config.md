# Level 2 Prompts, Tool Specs & Runtime Configuration

Reference for reproducing the audited `services/investigator` Level 2 configuration without exposing credentials.

## Read-Only Evidence Sources (Pre-Collected by Backend)

| Logical Tool Name | Arguments | Backend Endpoint | Credentials Exposed |
| --- | --- | --- | --- |
| `get_tracking_evidence` | `{"tracking_id": "^[A-Z0-9][A-Z0-9_-]{2,63}$"}` (exact match to alert) | `GET /api/v1/tracking/{tracking_id}/evidence` | None |
| `get_pipeline_health` | `{}` (empty) | `GET /api/v1/pipeline/health` | None |

In Level 2 (`5bc708a`), these read-only HTTP sources are executed **deterministically by the backend** before invoking the LLM — they are recorded in `evidence[]` and `usage.tool_calls[]`, and the model receives **no callable tools** (`tools=[]`). Level 1 (`POST /api/v1/investigations`) continues to use single-tool calling for `get_tracking_evidence`.

No SQL, Redis, Docker socket, shell, or write/remediation tools exist anywhere in `services/investigator`.

## System Prompt & Deterministic Enforcement Invariants

Source: `SYSTEM_PROMPT_V2` in `services/investigator/app/investigator_v2.py` and `validate_v2_report_draft()` in `services/investigator/app/schemas_v2.py`.

1. **Untrusted-data isolation:** Alert payloads carry `"alert_is_untrusted_data": true`; every pre-collected evidence record is passed as a `"role": "user"` JSON envelope containing `{"untrusted_evidence": true, "notice": "...", "record": ...}`.
2. **Evidence confidence:**
   - `diagnosis_basis="confirmed_root_cause"` is rejected for current HTTP probe evidence.
   - Positive stopped/crashed/dead worker **or** publisher claims in `root_cause` are rejected regardless of HTTP probe failure (`timeout`, `unreachable`, `http_503`, `not_configured`).
   - `confidence="high"` is rejected on all incidents lacking direct process-exit/log telemetry and on `false_alarm` lacking upstream scanner logs.
   - `error="not_configured"` is distinguished from real probe failures (`observed_probe_failure` rejected, `confidence` capped at `"low"`, restarts withheld).
3. **False-alarm discipline:** `caught_up=true` cannot emit `false_alarm` when `get_pipeline_health` reports any active pipeline anomaly (pending/failed outbox, Redis lag/pending, failed probe, or unprojected shipments).
4. **Recommendation integrity:**
   - Withheld (`null`) on `false_alarm` and `inconclusive`.
   - Restart-like actions require `get_pipeline_health` cited, fail on unconfigured or healthy target probes, fail on domain mismatch (`outbox_publication` vs `worker_runtime`), and reject destructive DB/stream commands or auto-execution language.
   - `validation_checks[].read_only` is locked to `true`; `approval_package.human_approval_required` is locked to `true`; `approval_package.execution_allowed` is locked to `false`.
5. **Deterministic pre-collection & single synthesis call (`5bc708a`):**
   - `ev-1` (`get_tracking_evidence`) runs first. If `status == "available"` (both lagging and `caught_up=true`), `ev-2` (`get_pipeline_health`) runs once in the same bounded collection phase.
   - Unknown/unavailable shipments (`not_found` / `unavailable`) skip `get_pipeline_health`.
   - Evidence is collected **once per investigation** and reused across ordered provider failover (immutable shared snapshot, zero duplicate HTTP requests).
   - Each provider receives **1** synthesis call with `tools=[]` (`tools` and `tool_choice` omitted, `response_format={"type": "json_object"}` and `max_tokens` applied when enabled). Any unexpected tool call returned by the model fails closed (`disallowed_tool` or `tool_call_on_final_turn`).
   - `SYSTEM_PROMPT_V2` (`5,380` chars / `392` words) explicitly requires `>=1` `alternative_hypotheses` (all 5 fields non-empty) on **every** classification (`incident`, `false_alarm`, `inconclusive`), allows `causal_chain: []` for `false_alarm`/`inconclusive`, forbids emitting server-derived keys (`evidence`, `timeline`, `findings`, `approval_package`, `usage`, `safety`, `execution_allowed`), and embeds a schema-validated minimal `inconclusive` example.
   - Sanitized diagnostics log `investigator_v2_evidence_collected`, `investigator_v2_turn_completed`, `investigator_v2_report_schema_invalid` (with `rounds_completed`, `tool_names`, `remaining_seconds`, `duration_ms`), and `llm_output_truncated` (`finish_reason == "length"`).
6. **Deterministic outputs:** `evidence[]`, `timeline[]`, `findings[]`, `approval_package`, `usage`, and `safety` are generated directly by backend code from collected evidence and runtime measurements.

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
