# CausalChain Level 2 — Backend Status & Verification Summary

Branch: `feat/level2-investigator` (base: Level 1 `main` @ `cd121ed123b87aa26f2934903a0fc3abea9e8711`)

This document strictly distinguishes **mocked unit/fixture tests**, **live Docker Compose infrastructure checks**, and **blocked live model-backed Level 2 runs**. No synthetic LLM outputs or fabricated token counts are recorded.

## Delivered Commits

| Commit | Scope |
| --- | --- |
| `deacb45d9a87541f87a86c281307f8012bc9ac39` | Level 2 contract ([`docs/level2-investigation-contract.md`](./level2-investigation-contract.md)), `services/investigator/app/schemas_v2.py`, and 4 validated illustrative fixtures under `docs/level2-examples/` |
| `05cd93e` | Read-only `GET /api/v1/pipeline/health` (`services/api/app/pipeline_health.py`, `config.py`, `main.py`, `tests/test_pipeline_health_unit.py`) and internal-only health probe wiring in `compose.yaml` (`PIPELINE_METRICS_HOST: 0.0.0.0`, no new host ports) |
| `c67e685` | `TrackingInvestigatorV2` (`services/investigator/app/investigator_v2.py`), `get_pipeline_health` tool + untrusted-data isolation, backward-compatible `TokenUsage` parsing in `llm_client.py`, `POST /api/v2/investigations`, CLI `--schema-version 2`, and `tests/test_investigator_v2_unit.py` |
| `19766ed` | Reliability hardening (`diagnosis_basis`, banned stopped-worker/publisher claims, `not_configured` handling, false-alarm anomaly gate, recommendation domain/safety guardrails) and `docs/level2-submission/` templates |
| `69b1817` | Bounded no-tools finalization, deduplication, compacted prompt, and sanitized turn/timeout diagnostics (PR #15 5/5 CI passed) |
| `5bc708a` | Deterministic read-only pre-collection + single `tools=[]` synthesis call, NVIDIA-only `enable_thinking: false`, `response_format: json_object`, `max_tokens=1600`, `min_length=1` prompt audit + validated `inconclusive` example (PR #15 5/5 CI passed) |
| `b0e98d8` | Submission docs synced to single-synthesis flow; `total_tokens > prompt + completion` test (docs/test-only) |
| `9141e7c` | Dynamic `server_derived_context` (`valid_field_paths`, `excluded_incident_domains`), mandatory non-empty `causal_chain` on incidents, conditional `incident` prompt example, and at most 1 bounded repair retry (PR #15 5/5 CI passed; runtime frozen for live verification) |

All Level 1 endpoints, schemas (`schema_version: "1"`), validation logic, and `docs/submission/` evidence remain preserved without modification.

## 1. Mocked Unit & Fixture Verification (Verified)

| Service | Checks | Result |
| --- | --- | --- |
| `services/api` | `ruff check .`, `ruff format --check .`, `pytest -m "not integration"` | **Pass** — `52 passed, 4 deselected` (`7` new `test_pipeline_health_unit.py` tests + `45` existing) |
| `services/investigator` | `ruff check .`, `ruff format --check .`, `pytest -m "not integration"` | **Pass** — `82 passed in 7.48s` on `9141e7c` (`51` existing Level 1 + `31` Level 2 tests, incl. all 4 illustrative fixtures and both prompt examples) |
| `services/scanner` | `ruff check .`, `pytest -m "not integration"` | **Pass** — `16 passed, 17 deselected` |
| `services/pipeline` | `ruff check .`, `pytest -m "not integration"` | **Pass** — `8 passed, 11 deselected` |
| Compose schema | `docker compose config --quiet` | **Pass** — exit `0` |
| CLI surface | `python -m app.cli --help` | **Pass** — `--schema-version {1,2}` present |

Level 2 reliability hardening (post-`b29e9e6` review) adds and tests:
- `diagnosis.diagnosis_basis` (`observed_probe_failure`, `suspected_component_failure`, `confirmed_root_cause`, `no_pipeline_lag_observed`, `inconclusive`); `confirmed_root_cause` rejected on current HTTP probes.
- Positive stopped/crashed/dead claims rejected for **both worker and publisher** regardless of HTTP probe timeout, DNS/unreachable, HTTP `503`, or `not_configured`.
- `confidence: "high"` rejected on all incidents lacking direct process-exit/log evidence and on `false_alarm` lacking upstream scanner logs; `not_configured` caps component-runtime confidence at `"low"` and blocks restart recommendations.
- False-alarm discipline: `caught_up: true` cannot emit `false_alarm` when `get_pipeline_health` reports any active pipeline anomaly (pending/failed outbox, Redis lag/pending, failed probe, or unprojected shipments).
- Recommendation integrity: restart-like actions require `get_pipeline_health` cited, reject healthy/unconfigured target probes and domain mismatches (`outbox_publication` vs `worker_runtime`), and reject destructive SQL/Redis or auto-execution phrases.
- Conflicting/incomplete evidence (`projected > accepted`, `accepted == projected` with `caught_up=false`, missing `accepted`/`outbox`) forces `inconclusive` + withheld remediation.
- Submission templates prepared under [`docs/level2-submission/`](./level2-submission/) (zero live Level 2 reports committed; illustrative fixtures explicitly labelled under [`docs/level2-examples/README.md`](./level2-examples/README.md)).

Level 2 fixture coverage includes:
- Incident with `worker_probe: unavailable` (diagnosis allowed, `medium` confidence, full recommendation with risk/mitigation/validation/rollback, `approval_package.status: "pending_review"`, `execution_allowed: false`, deterministic UTC timeline, exact lag finding, full token sum across 3 turns).
- Outbox publication backlog (`outbox.status: "PENDING"`, `publisher_probe: unavailable`, null token usage preserved with `tokens_reported: false`).
- Rejection of unsupported stopped-worker `root_cause` when `worker_probe` is `healthy` (`502 unsupported_worker_root_cause`) and rejection of overconfident `high` confidence without direct unhealthy probe evidence (`502 overconfident_diagnosis_without_worker_evidence`).
- `false_alarm` (`caught_up`) and `inconclusive` (`404 not_found`) enforcing `root_cause: null`, `recommendation: null`, `approval_package.status: "withheld"` (and rejecting non-null recommendation on `false_alarm`).
- Invalid `causal_chain` `field_paths` rejected (`nonexistent_field_path`).
- Prompt injection in `facility_id` / alert `summary` isolated inside untrusted-data JSON envelopes; disallowed `run_sql` tool rejected (`disallowed_tool`); injected `execution_allowed: true` extra field rejected (`invalid_report_schema:extra_field`).
- Ordered failover (`429` + hanging primary timeout) preserving `null` totals (`tokens_reported: false`) whenever any attempt omits token usage; single hanging provider raises `InvestigationTimeoutError` (`504`).
- `ChatCompletionsClient` token parsing rejecting `bool`, negative, and string values safely.
- `GET /api/v1/pipeline/health` covering healthy probes, `ConnectionRefusedError` (`unreachable`), `urllib.error.URLError(TimeoutError)` (`timeout`), HTTP `503` (`unhealthy`), unset URLs (`not_configured`), Redis `no such key` (`group_not_found`), best-effort `XINFO CONSUMERS` fallback, and sanitized PostgreSQL `503` responses.
- `POST /api/v2/investigations` OpenAPI contract documenting `200`, `422`, `502`, `503`, `504` alongside preserved `/api/v1/investigations`.

## 2. Live Docker Compose Infrastructure Verification (Verified)

Ran against isolated disposable project `cc-l2-81ebfbe1` (`API_PORT=18000`, `SCANNER_PORT=18001`, `INVESTIGATOR_PORT=18002`, real PostgreSQL 17, Redis 7.4 AOF/`noeviction`, `scanner-migrate`, `scanner`, `outbox-publisher`, `tracking-worker`, `api`, `investigator`; torn down via `docker compose down -v --remove-orphans`). Note: `services/api`, `services/scanner`, `services/pipeline`, and `compose.yaml` were unchanged by the post-`b29e9e6` reliability pass.

- **Existing API live integration suite:** `uv run --directory services/api --frozen pytest -m integration` → **`4 passed, 52 deselected in 3.53s`**.
- **Investigator unconfigured boundary:** `GET :18002/health/live` → `200`; `GET :18002/health/ready` → `503`; `POST :18002/api/v2/investigations` → `503` (no LLM key configured on Laptop B).
- **Unknown tracking ID (`CC-L2-MISSING-99`):** `GET /api/v1/tracking/CC-L2-MISSING-99/evidence` → `404`.

Real observed pipeline-health transitions for shipment **`CC-L2-LIVE-01`** (`shipment_id: 5ee9163a-d395-4dbb-b342-67ca5350cc41`):

| Scenario | Observed UTC | `comparison` (`accepted`/`projected`/`caught_up`) | `outbox` | Redis Group (`lag` / `pending`) | `worker_probe` | `publisher_probe` |
| --- | --- | --- | --- | --- | --- | --- |
| Baseline healthy | `2026-12-28T10:38:53.510Z` | `0` shipments | `pending=0`, `failed=0` | `0` / `0` (`worker-cc4947791c69-1`, `idle=567ms`) | `healthy` (`200`, `43.38ms`) | `healthy` (`200`, `23.78ms`) |
| Caught up (`seq 1`) | `2026-12-28T10:38:54.466Z` | `1` / `1` / `true` | `PUBLISHED` | `0` / `0` | — | — |
| Worker stopped (`seq 2` appended) | `2026-12-28T10:38:59.223Z` | `2` / `1` / `false` (`lag=1`) | `PUBLISHED` (`pending=0`) | `1` / `0` (`idle=2305ms`) | `unavailable` (`timeout`) | `healthy` (`200`, `22.76ms`) |
| Worker recovered (`seq 2`) | `2026-12-28T10:39:02.947Z` | `2` / `2` / `true` | `PUBLISHED` (`pending=0`) | `0` / `0` (`idle=617ms`) | `healthy` (`200`, `28.79ms`) | `healthy` (`200`, `24.79ms`) |
| Publisher stopped (`seq 3` appended) | `2026-12-28T10:39:06.565Z` | `3` / `2` / `false` (`lag=1`) | `PENDING` (`pending=1`, `oldest=0.169s`) | `0` / `0` (`idle=777ms`) | `healthy` (`200`, `15.66ms`) | `unavailable` (`timeout`) |
| Publisher recovered (`seq 3`) | `2026-12-28T10:39:10.897Z` | `3` / `3` / `true` | `PUBLISHED` (`pending=0`) | `0` / `0` (`idle=483ms`) | `healthy` (`200`, `22.46ms`) | `healthy` (`200`, `19.86ms`) |

Notes:
- When a container is stopped in Docker Compose, its DNS name stops resolving inside the internal bridge network; the bounded HTTP probe accurately reports `status: "unavailable", error: "timeout"` (no silent fallback or false `healthy`).
- `api_readonly` DB grants (`ADR-008`) required **zero** migrations and **zero** new permissions to serve `GET /api/v1/pipeline/health`.

## 3. Blocked / Pending (Honest Limitations)

- **Live model-backed Level 2 (`POST /api/v2/investigations`) runs:** **Blocked on Laptop B** because no LLM provider environment variables (`INVESTIGATOR_LLM_BASE_URL`, `INVESTIGATOR_LLM_MODEL`, `INVESTIGATOR_LLM_API_KEY`, or fallback equivalents) or `.env` file are configured locally.
- **Live Level 2 LLM token counts:** **Unrecorded** (no live Level 2 model-backed runs executed on Laptop B). When a provider is configured and returns `usage` across every attempt, `UsageMetadataV2` records exact integer totals and `tokens_reported: true`; otherwise totals stay `null` and `tokens_reported: false`.
- **Fixture disclaimer:** All 4 JSON files under `docs/level2-examples/` are **illustrative schema fixtures**, not live provider outputs.
- **Level 2 UI (`apps/web/`):** Owned by Laptop A; untouched on this branch.
- **Remaining roadmap items:** Container log inspection, schema/config/dependency evidence adapters, persisted approval records, and continuous fault/traffic generation remain out of scope for this branch.
- **Draft PR creation:** Handled by Laptop A. Compare URL: `https://github.com/kcfl/causalchain/compare/main...feat/level2-investigator?expand=1`.
