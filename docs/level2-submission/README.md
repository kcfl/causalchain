# CausalChain Level 2 — Submission Evidence Package

> **Status: Submission structure ready — awaiting Laptop A's live sanitized reports on `5bc708a` (PR #15, 5/5 CI passed).**
> Real sanitized JSON reports and matching Markdown exports will be supplied by Laptop A after executing live provider investigations against the reviewed backend revision (`5bc708a`).
>
> **Do not copy illustrative fixtures from [`../level2-examples/`](../level2-examples/) into this directory as live results.**

Level 1 audited evidence remains untouched under [`../submission/`](../submission/).

## Planned Live Artifacts (Populate from Real Runs Only)

| Scenario | Tracking ID (example) | Expected Outcome | Files |
| --- | --- | --- | --- |
| Worker probe failure | `CC-L2-LIVE-WORKER-01` | `incident` / `worker_runtime` / `observed_probe_failure` / `pending_review` (process stoppage unconfirmed) | `worker_probe_failure.json` · `worker_probe_failure.md` |
| Publisher backlog | `CC-L2-LIVE-PUB-01` | `incident` / `outbox_publication` / `observed_probe_failure` / `pending_review` | `publisher_backlog.json` · `publisher_backlog.md` |
| Healthy worker lag | `CC-L2-LIVE-HLAG-01` | `incident` / `tracking_projection` / `suspected_component_failure` / no blind worker restart | `healthy_worker_lag.json` · `healthy_worker_lag.md` |
| Caught up (no anomaly) | `CC-L2-LIVE-OK-01` | `false_alarm` / `none` / `no_pipeline_lag_observed` / `withheld` | `false_alarm.json` · `false_alarm.md` |
| Unknown tracking ID | `CC-L2-LIVE-UNKNOWN-01` | `inconclusive` / `unknown` / `inconclusive` / `withheld` | `insufficient_evidence.json` · `insufficient_evidence.md` |

## Companion Files in This Directory

- [`traces.md`](./traces.md) — Structured investigation trace template (including failed/retried attempts).
- [`usage.md`](./usage.md) — Honest model, tool, and token usage declaration.
- [`prompts-and-config.md`](./prompts-and-config.md) — Prompt invariants, tool specs, environment variables, and safety boundaries.
- [`live-demo-runbook.md`](./live-demo-runbook.md) — Reproducible isolated Docker Compose runbook (PowerShell + Bash).
- [`demo-script.md`](./demo-script.md) — Concise 3–5 minute judge walkthrough script.

## Live Report Ingestion Workflow (Once Laptop A Delivers Reports)

1. Place each sanitized `.json` report and its matching `.md` console export under `docs/level2-submission/` using the filenames in the table above (record any skipped/pipeline-only case honestly, e.g., Case E).
2. Validate every retained JSON file strictly from `services/investigator`:
   ```powershell
   .\.venv\Scripts\python.exe -c "import json, pathlib; from app.schemas_v2 import InvestigationReportV2, ModelReportDraftV2, validate_v2_report_draft; [validate_v2_report_draft(ModelReportDraftV2(detection=(r:=InvestigationReportV2.model_validate(json.loads(p.read_text(encoding='utf-8')))).detection, diagnosis=r.diagnosis, recommendation=r.recommendation, withheld_reason=r.withheld_reason, uncertainty_notes=r.uncertainty_notes), r.evidence) for p in sorted(pathlib.Path('../../docs/level2-submission').glob('*.json'))]"
   ```
3. Populate [`traces.md`](./traces.md) verbatim (including all earlier failed/rejected `502`/`503`/`504` runs such as `69b1817` and any Gemini/Nemotron retries) and update aggregate totals in [`usage.md`](./usage.md) (keep fields `null`/unrecorded if any retained attempt omitted counts; report `total_tokens > prompt_tokens + completion_tokens` verbatim when thinking tokens are included).
4. Replace Section 7 placeholders in the three-page design document source, render `docs/level2-design.pdf`, verify 3 pages visually, and run secret/path scans before committing.

## Pre-Commit Sanitization Checklist

- [ ] Every retained `.json` validates with `InvestigationReportV2.model_validate()` and `validate_v2_report_draft()`.
- [ ] Zero API keys, bearer tokens, DB passwords, internal local paths, or unredacted PII appear anywhere in JSON or Markdown.
- [ ] `usage.tokens_reported` is `true` only when every attempt reported integer `prompt_tokens`, `completion_tokens`, and `total_tokens`; otherwise totals stay `null`.
- [ ] `approval_package.execution_allowed` is `false` and `human_approval_required` is `true` in every file.
- [ ] All failed, timed-out, or rejected provider attempts are recorded in [`traces.md`](./traces.md) and disclosed in [`usage.md`](./usage.md).
- [ ] Matching `.md` exports preserve `evidence_refs`, `field_paths`, `diagnosis_basis`, caveats, and `usage`.
