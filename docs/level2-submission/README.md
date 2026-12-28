# CausalChain Level 2 — Submission Evidence Package

> **Status: Finalized & audited — `6/6 HTTP 200` on frozen backend runtime `c766cea` (PR #15) + frontend PR #14 `52828fd`.**
> All six sanitized approval packages pass [`scripts/audit_level2_evidence.py`](../../scripts/audit_level2_evidence.py) (`ok: true`, zero errors, zero warnings, zero notes).
> Total retained usage across these six investigations: **`30,951` prompt + `3,851` completion = `34,802` tokens**, **`8` model calls** (`6` accepted + `2` bounded `validation_check_domain_mismatch` repairs), and **`11` read-only tool calls** (`nvidia_nemotron` / `nvidia/nemotron-3.5-lightning-30b-a3b`).

Level 1 audited evidence remains untouched under [`../submission/`](../submission/). Illustrative schema fixtures remain clearly separated under [`../level2-examples/`](../level2-examples/) and are not counted here.

## Retained Audited Live Artifacts (`c766cea` + `52828fd`)

| Run | Scenario | Tracking ID | Outcome | Attempts / Tokens | Decision (`local_only`) | Files |
| --- | --- | --- | --- | --- | --- | --- |
| **A** | Worker probe failure (`outbox=PUBLISHED`) | `CC-L2A-52603` | `incident` / `worker_runtime` / `high` / `observed_probe_failure` (`medium`, stoppage unconfirmed) | `1` / `5,079` | `approved` | [`worker_probe_failure.json`](./worker_probe_failure.json) · [`worker_probe_failure.md`](./worker_probe_failure.md) |
| **B1** | Publisher backlog (`outbox=PENDING`) | `CC-L2B-85672` | `incident` / `outbox_publication` / `low` / `observed_probe_failure` (`low`, drainage check required) | `2` / `10,592` | `revision_requested` | [`publisher_backlog_run1.json`](./publisher_backlog_run1.json) · [`publisher_backlog_run1.md`](./publisher_backlog_run1.md) |
| **B2** | Publisher backlog repeat (`outbox=PENDING`) | `CC-L2B-85672` | `incident` / `outbox_publication` / `high` / `observed_probe_failure` (`medium`, drainage check required) | `2` / `10,604` | `rejected` | [`publisher_backlog_run2.json`](./publisher_backlog_run2.json) · [`publisher_backlog_run2.md`](./publisher_backlog_run2.md) |
| **C1** | Recovered (`caught_up`, `seq 2/2`) | `CC-L2A-48345` | `false_alarm` / `none` / `none` / `no_pipeline_lag_observed` / `withheld` | `1` / `3,423` | `pending` (locked) | [`recovered_run1.json`](./recovered_run1.json) · [`recovered_run1.md`](./recovered_run1.md) |
| **C2** | Recovered repeat (`caught_up`, `seq 2/2`) | `CC-L2A-48345` | `false_alarm` / `none` / `none` / `no_pipeline_lag_observed` / `withheld` | `1` / `3,387` | `pending` (locked) | [`recovered_run2.json`](./recovered_run2.json) · [`recovered_run2.md`](./recovered_run2.md) |
| **D** | Unknown tracking ID (`404 not_found`) | `CC-L2D-MISS-5572` | `inconclusive` / `unknown` / `none` / `inconclusive` / `withheld` | `1` / `1,717` | `pending` (locked) | [`insufficient_evidence.json`](./insufficient_evidence.json) · [`insufficient_evidence.md`](./insufficient_evidence.md) |

- **Sanitized runtime log:** [`investigator_logs_c766cea.txt`](./investigator_logs_c766cea.txt) (72 lines confirming both `validation_check_domain_mismatch` repair retries on `B1`/`B2` and zero `llm_output_truncated` warnings).
- **Hygiene note:** Raw summary/handoff files containing machine-local Windows paths and large UI screenshots from the verification archive were intentionally excluded from this public repository directory; only the sanitized packages, Markdown exports, and sanitized container log are committed.

## Companion Files

- [`../level2-design.pdf`](../level2-design.pdf) — 3-page Level 2 architecture, reliability, safety, and audited live evidence PDF.
- [`../level2-status.md`](../level2-status.md) — Backend unit, live infrastructure, and live model-backed verification summary.
- [`traces.md`](./traces.md) — Complete per-run traces (all 6 `c766cea` runs) plus preserved pre-`c766cea` failure history (`b29e9e6` → `0b0528c`).
- [`usage.md`](./usage.md) — Honest model, tool, and token usage declaration (`30,951 + 3,851 = 34,802`, `8` calls, `11` tool calls).
- [`prompts-and-config.md`](./prompts-and-config.md) — Prompt invariants, tool specs, environment variables, and safety boundaries.
- [`live-demo-runbook.md`](./live-demo-runbook.md) — Reproducible isolated Docker Compose runbook (PowerShell + Bash).
- [`demo-script.md`](./demo-script.md) — Concise 3–5 minute judge walkthrough script.

## Re-Running the Evidence Audit

```powershell
services\investigator\.venv\Scripts\python.exe scripts/audit_level2_evidence.py `
  docs/level2-submission/recovered_run1.json `
  docs/level2-submission/recovered_run2.json `
  docs/level2-submission/publisher_backlog_run1.json `
  docs/level2-submission/publisher_backlog_run2.json `
  docs/level2-submission/worker_probe_failure.json `
  docs/level2-submission/insufficient_evidence.json
```

(On Linux/macOS or via `uv`: `uv run --directory services/investigator --frozen python ../../scripts/audit_level2_evidence.py ../../docs/level2-submission/*.json`.)

Verified result: **exit `0`**, **6/6 `ok: true`**, `errors: []`, `warnings: []`, `notes: []`.

## Completed Sanitization & Audit Checklist

- [x] Every retained `.json` validates with `InvestigationReportV2.model_validate()` and `validate_v2_report_draft()` (`6/6 ok: true`).
- [x] Zero API keys, bearer tokens, DB passwords, internal local paths, or unredacted PII appear anywhere in committed JSON, Markdown, or log files.
- [x] `usage.tokens_reported` is `true` across all 6 reports (`30,951` prompt + `3,851` completion = `34,802` total).
- [x] `approval_package.execution_allowed` is `false` and `human_approval_required` is `true` in every file.
- [x] Both `B1`/`B2` repair retries (`validation_check_domain_mismatch`) and all earlier failed/rejected attempts (`b29e9e6` → `0b0528c`) are preserved in [`traces.md`](./traces.md) and disclosed in [`usage.md`](./usage.md).
- [x] Matching `.md` exports preserve `investigation_id`, `diagnosis_basis`, `execution_allowed=false`, and `decision` with zero extra model calls.
- [x] Notable quality observations documented honestly: `B1` (`low`/`low`) vs `B2` (`high`/`medium`) severity/confidence variance, `C1` generic `withheld_reason`, and `B1` accurate `"not yet published"` prose (avoiding naive regex false positives).
