# Level 2 Prompts, Tool Specs & Runtime Configuration

Reference for reproducing the audited `services/investigator` Level 2 configuration without exposing credentials.

## Read-Only Tools Exposed to the Model

| Tool Name | Arguments | Backend Endpoint | Credentials Exposed |
| --- | --- | --- | --- |
| `get_tracking_evidence` | `{"tracking_id": "^[A-Z0-9][A-Z0-9_-]{2,63}$"}` (exact match to alert) | `GET /api/v1/tracking/{tracking_id}/evidence` | None |
| `get_pipeline_health` | `{}` (must be empty) | `GET /api/v1/pipeline/health` | None |

No SQL, Redis, Docker socket, shell, or write/remediation tools exist anywhere in `services/investigator`.

## System Prompt & Deterministic Enforcement Invariants

Source: `SYSTEM_PROMPT_V2` in `services/investigator/app/investigator_v2.py` and `validate_v2_report_draft()` in `services/investigator/app/schemas_v2.py`.

1. **Untrusted-data isolation:** Alert payloads carry `"alert_is_untrusted_data": true`; every tool reply is wrapped in `{"untrusted_evidence": true, "notice": "...", "record": ...}`.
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
5. **Bounded two-turn execution & deduplication (`69b1817`):**
   - Known shipments (`tracking` returns `available`, including `caught_up=true`) collect `get_pipeline_health` once in the same phase if not already requested, deduplicate identical calls without repeating upstream HTTP requests, and transition immediately to a finalization turn that **omits `tools` and `tool_choice`**.
   - Unknown/unavailable shipments skip `get_pipeline_health` and proceed straight to the no-tools finalization turn.
   - Any tool call returned on the no-tools finalization turn fails deterministically with `tool_call_on_final_turn`.
   - `SYSTEM_PROMPT_V2` is compacted (`4,576` chars / `419` words) while keeping every schema field, enum, and safety rule intact.
6. **Deterministic outputs:** `timeline[]` and `findings[]` are generated directly by backend code from collected evidence.

## Environment Variables (No Secrets Committed)

| Variable | Default | Purpose |
| --- | --- | --- |
| `INVESTIGATOR_EVIDENCE_API_URL` | `http://api:8000` (Compose) | Read-only investigation API origin |
| `INVESTIGATOR_EVIDENCE_TIMEOUT_SECONDS` | `5.0` | Per-tool HTTP timeout |
| `INVESTIGATOR_TOTAL_TIMEOUT_SECONDS` | `60.0` | Single monotonic deadline across turns & failover |
| `INVESTIGATOR_PRIMARY_TIMEOUT_SECONDS` | `20.0` | Cap for primary provider when fallback is configured |
| `INVESTIGATOR_MAX_TOOL_ROUNDS` | `3` (honored directly by v1 and v2) | Bounded turn limit |
| `INVESTIGATOR_LLM_PROVIDER` | `gemini` | Primary provider label |
| `INVESTIGATOR_LLM_BASE_URL` | `""` | OpenAI-compatible base URL (no embedded creds) |
| `INVESTIGATOR_LLM_MODEL` | `""` | Primary model identifier |
| `INVESTIGATOR_LLM_API_KEY` | `""` | Local-only secret (`SecretStr`); never commit |
| `INVESTIGATOR_FALLBACK_LLM_*` | `nvidia_nemotron` / `""` | Optional ordered failover provider |
| `CAUSALCHAIN_WORKER_HEALTH_URL` | `http://tracking-worker:9102` | Internal Compose probe on `api` |
| `CAUSALCHAIN_PUBLISHER_HEALTH_URL` | `http://outbox-publisher:9101` | Internal Compose probe on `api` |

**Note:** `GET /health/ready` on `investigator` checks only config presence and `api` `/health/live` reachability; it never invokes the LLM.
