# CausalChain Level 2 — Backend Status & Verification Summary

Both Level 2 changes merged into `main` and passed their post-merge checks.

| Change | Merge commit | Post-merge checks |
| --- | --- | --- |
| [Backend #15](https://github.com/kcfl/causalchain/pull/15) | [`9e896f5`](https://github.com/kcfl/causalchain/commit/9e896f5c9e022a92a50274dd4cf51083304e4923) | [CI](https://github.com/kcfl/causalchain/actions/runs/52355713555) |
| [Frontend #14](https://github.com/kcfl/causalchain/pull/14) | [`5f1c6ac`](https://github.com/kcfl/causalchain/commit/5f1c6ac681461fc5a7356358da252dd21fd33e86) | [CI](https://github.com/kcfl/causalchain/actions/runs/52364509736) and [Web](https://github.com/kcfl/causalchain/actions/runs/52364509726) |

This document strictly distinguishes **mocked unit/fixture tests**, **live Docker Compose infrastructure checks**, and **audited live model-backed Level 2 runs** (`c766cea` + `52828fd`). No synthetic LLM outputs or fabricated token counts are recorded.

## Delivered Commits (Runtime Frozen at `c766cea`)

| Commit | Scope |
| --- | --- |
| `deacb45d9a87541f87a86c281307f8012bc9ac39` | Level 2 contract ([`docs/level2-investigation-contract.md`](./level2-investigation-contract.md)), `services/investigator/app/schemas_v2.py`, and 4 validated illustrative fixtures under `docs/level2-examples/` |
| `05cd93e` | Read-only `GET /api/v1/pipeline/health` (`services/api/app/pipeline_health.py`, `config.py`, `main.py`, `tests/test_pipeline_health_unit.py`) and internal-only health probe wiring in `compose.yaml` (`PIPELINE_METRICS_HOST: 0.0.0.0`, no new host ports) |
| `c67e685` | `TrackingInvestigatorV2` (`services/investigator/app/investigator_v2.py`), `get_pipeline_health` tool + untrusted-data isolation, backward-compatible `TokenUsage` parsing in `llm_client.py`, `POST /api/v2/investigations`, CLI `--schema-version 2`, and `tests/test_investigator_v2_unit.py` |
| `19766ed` | Reliability hardening (`diagnosis_basis`, banned stopped-worker/publisher claims, `not_configured` handling, false-alarm anomaly gate, recommendation domain/safety guardrails) and `docs/level2-submission/` templates |
| `69b1817` | Bounded no-tools finalization, deduplication, compacted prompt, and sanitized turn/timeout diagnostics (PR #15 5/5 CI passed) |
| `5bc708a` | Deterministic read-only pre-collection + single `tools=[]` synthesis call, NVIDIA-only `enable_thinking: false`, `response_format: json_object`, `max_tokens=1600`, `min_length=1` prompt audit + validated `inconclusive` example (PR #15 5/5 CI passed) |
| `b0e98d8` | Submission docs synced to single-synthesis flow; `total_tokens > prompt + completion` test (docs/test-only) |
| `9141e7c` | Dynamic `server_derived_context` (`valid_field_paths`, `excluded_incident_domains`), mandatory non-empty `causal_chain` on incidents, conditional `incident` prompt example, and at most 1 bounded repair retry (PR #15 5/5 CI passed) |
| `7b0ce64` | Targeted `false_alarm` repair retry + initial cross-domain validation-check guard (PR #15 5/5 CI passed) |
| `0b0528c` | `_PUB_DRAIN_VALIDATION_RE` requiring pending outbox drainage / publication checks for `outbox_publication` (PR #15 5/5 CI passed) |
| `d5ae7a1` | Shared `classify_v2_evidence_eligibility()`, compact `SYSTEM_PROMPT_V2_WITHHELD`, and classification-aware retry instructions |
| `c766cea` | Dynamic `publication_state` / `publication_fact`, de-contaminated prompt example, `has_contradictory_publication_claim()`, and targeted retry (**runtime frozen**, CI run `52319657331`: 5/5 green) |

All Level 1 endpoints, schemas (`schema_version: "1"`), validation logic, and `docs/submission/` evidence remain preserved without modification.

## 1. Mocked Unit & Fixture Verification (Verified)

| Service | Checks | Result |
| --- | --- | --- |
| `services/api` | `ruff check .`, `ruff format --check .`, `pytest -m "not integration"` | **Pass** — `52 passed, 4 deselected` (`7` new `test_pipeline_health_unit.py` tests + `45` existing) |
| `services/investigator` | `ruff check .`, `ruff format --check .`, `pytest -m "not integration"` | **Pass** — `86 passed in 9.82s` on `c766cea` (`51` existing Level 1 + `35` Level 2 tests, incl. all 4 illustrative fixtures, withheld & full prompt examples, and publication-state contradiction checks) |
| `services/scanner` | `ruff check .`, `pytest -m "not integration"` | **Pass** — `16 passed, 17 deselected` |
| `services/pipeline` | `ruff check .`, `pytest -m "not integration"` | **Pass** — `8 passed, 11 deselected` |
| Compose schema | `docker compose config --quiet` | **Pass** — exit `0` |
| CLI surface | `python -m app.cli --help` | **Pass** — `--schema-version {1,2}` present |

Level 2 reliability hardening (post-`b29e9e6` review) adds and tests:
- `diagnosis.diagnosis_basis` (`observed_probe_failure`, `suspected_component_failure`, `confirmed_root_cause`, `no_pipeline_lag_observed`, `inconclusive`); `confirmed_root_cause` rejected on current HTTP probes.
- Positive stopped/crashed/dead claims rejected for **both worker and publisher** regardless of HTTP probe timeout, DNS/unreachable, HTTP `503`, or `not_configured`.
- `confidence: "high"` rejected on all incidents lacking direct process-exit/log evidence and on `false_alarm` lacking upstream scanner logs; `not_configured` caps component-runtime confidence at `"low"` and blocks restart recommendations.
- False-alarm discipline: `caught_up: true` cannot emit `false_alarm` when `get_pipeline_health` reports any active pipeline anomaly (pending/failed outbox, Redis lag/pending, failed probe, or unprojected shipments).
- Recommendation integrity: restart-like actions require `get_pipeline_health` cited, reject healthy/unconfigured target probes and domain mismatches (`outbox_publication` vs `worker_runtime`), require pending outbox drainage checks on `outbox_publication`, enforce `outbox.status` prose consistency, and reject destructive SQL/Redis or auto-execution phrases.
- Conflicting/incomplete evidence (`projected > accepted`, `accepted == projected` with `caught_up=false`, missing `accepted`/`outbox`) forces `inconclusive` + withheld remediation.

## 2. Live Docker Compose Infrastructure Verification (Verified)

Ran against isolated disposable project `cc-l2-81ebfbe1` (`API_PORT=18000`, `SCANNER_PORT=18001`, `INVESTIGATOR_PORT=18002`, real PostgreSQL 17, Redis 7.4 AOF/`noeviction`, `scanner-migrate`, `scanner`, `outbox-publisher`, `tracking-worker`, `api`, `investigator`; torn down via `docker compose down -v --remove-orphans`). `services/api`, `services/scanner`, `services/pipeline`, and `compose.yaml` remained unchanged after `05cd93e`.

- **Existing API live integration suite:** `uv run --directory services/api --frozen pytest -m integration` → **`4 passed, 52 deselected in 3.53s`**.
- **Investigator unconfigured boundary (Laptop B):** `GET :18002/health/live` → `200`; `GET :18002/health/ready` → `503`; `POST :18002/api/v2/investigations` → `503`.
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

## 3. Audited Live Model-Backed Level 2 Verification (`c766cea` + `52828fd`, Verified)

Executed against an isolated Compose stack with **`nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`** (`disable_thinking=True`, `json_mode=True`, `max_tokens=1600`, fallback disabled, `total_timeout_seconds=60.0`) and audited via [`scripts/audit_level2_evidence.py`](../scripts/audit_level2_evidence.py):

- **Result:** **`6/6 HTTP 200`**, **`6/6 ok: true`** (zero errors, zero warnings, zero notes), zero `llm_output_truncated` warnings in [`investigator_logs_c766cea.txt`](./level2-submission/investigator_logs_c766cea.txt).
- **Aggregate totals:** **`30,951` prompt + `3,851` completion = `34,802` total tokens**, **`8` model calls** (`6` accepted + `2` repaired `validation_check_domain_mismatch`), **`11` read-only tool calls** (`2+2+2+2+2+1`).

| Run | Tracking ID | Classification / Domain / Severity | `diagnosis_basis` / Confidence | Attempts | Tokens | Decision (`local_only`) | Report |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **A** | `CC-L2A-52603` | `incident` / `worker_runtime` / `high` | `observed_probe_failure` / `medium` | `1` | `5,079` | `approved` | [`worker_probe_failure.json`](./level2-submission/worker_probe_failure.json) |
| **B1** | `CC-L2B-85672` | `incident` / `outbox_publication` / `low` | `observed_probe_failure` / `low` | `2` *(1 repair)* | `10,592` | `revision_requested` | [`publisher_backlog_run1.json`](./level2-submission/publisher_backlog_run1.json) |
| **B2** | `CC-L2B-85672` | `incident` / `outbox_publication` / `high` | `observed_probe_failure` / `medium` | `2` *(1 repair)* | `10,604` | `rejected` | [`publisher_backlog_run2.json`](./level2-submission/publisher_backlog_run2.json) |
| **C1** | `CC-L2A-48345` | `false_alarm` / `none` / `none` | `no_pipeline_lag_observed` / `medium` | `1` | `3,423` | `pending` (withheld) | [`recovered_run1.json`](./level2-submission/recovered_run1.json) |
| **C2** | `CC-L2A-48345` | `false_alarm` / `none` / `none` | `no_pipeline_lag_observed` / `medium` | `1` | `3,387` | `pending` (withheld) | [`recovered_run2.json`](./level2-submission/recovered_run2.json) |
| **D** | `CC-L2D-MISS-5572` | `inconclusive` / `unknown` / `none` | `inconclusive` / `none` | `1` | `1,717` | `pending` (withheld) | [`insufficient_evidence.json`](./level2-submission/insufficient_evidence.json) |

Full per-attempt breakdowns, exact UUIDs, timestamps, observations (`B1`/`B2` repair retries & severity variability, `C1` generic `withheld_reason`, `B1` accurate `"not yet published"` prose), and pre-`c766cea` historical failures (`b29e9e6` → `0b0528c`) are preserved in [`docs/level2-submission/traces.md`](./level2-submission/traces.md) and [`docs/level2-submission/usage.md`](./level2-submission/usage.md).

## 4. Remaining Limitations (Honest Disclosure)

- **Docker DNS on stopped containers:** Stopping a container removes its DNS name from the Compose network, producing `unavailable / timeout` (or `unreachable`). Neither independently proves process exit without container runtime logs.
- **`max_tokens=1600` on Gemini thinking models:** Gemini counts reasoning tokens + visible JSON against `max_tokens`; monitor `llm_output_truncated` (`INVESTIGATOR_LLM_MAX_TOKENS` configurable up to `8192`).
- **Observed LLM variance & phrasing:** `B1` (`low`/`low`) and `B2` (`high`/`medium`) differed on severity/confidence for the same publisher backlog; `C1` emitted a generic `withheld_reason` (`"Insufficient evidence for remediation."`). Both underscore why human review remains mandatory.
- **Runbook Case E:** Scanner auto-assigns contiguous sequences, so out-of-order sequence-gap lag with a healthy worker is verified via pipeline integration tests (not scanner HTTP input).
- **No LLM key on Laptop B:** All live model-backed Level 2 runs were executed in Laptop A's isolated environment and audited on Laptop B from the sanitized evidence archive.
- **Local-only review decisions & roadmap:** Operator review decisions in PR #14 (`52828fd`) are explicitly `local_only`. Multi-operator persisted approvals, container-log/schema/config evidence adapters, and continuous fault/traffic generation remain out of scope for Level 2.
- **Unrecorded metadata:** Provider billed cost, model snapshot revisions, and development-assistant token totals are unrecorded.
