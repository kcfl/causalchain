# CausalChain Level 2 — Submission Evidence Package

> **Status: Submission structure ready — awaiting Laptop A's live sanitized reports on `69b1817`.**
> Real sanitized JSON reports and matching Markdown exports will be supplied by Laptop A after executing live provider investigations against the reviewed backend revision (`69b1817`).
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

## Pre-Commit Sanitization Checklist

- [ ] Every retained `.json` validates with `InvestigationReportV2.model_validate()` and `validate_v2_report_draft()`.
- [ ] Zero API keys, bearer tokens, DB passwords, internal local paths, or unredacted PII appear anywhere in JSON or Markdown.
- [ ] `usage.tokens_reported` is `true` only when every attempt reported integer `prompt_tokens`, `completion_tokens`, and `total_tokens`; otherwise totals stay `null`.
- [ ] `approval_package.execution_allowed` is `false` and `human_approval_required` is `true` in every file.
- [ ] All failed, timed-out, or rejected provider attempts are recorded in [`traces.md`](./traces.md) and disclosed in [`usage.md`](./usage.md).
- [ ] Matching `.md` exports preserve `evidence_refs`, `field_paths`, `diagnosis_basis`, caveats, and `usage`.
