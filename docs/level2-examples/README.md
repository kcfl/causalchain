# Level 2 Illustrative Schema Fixtures

> **NOT LIVE MODEL OUTPUTS.** All JSON files in this directory are deterministic, hand-authored schema fixtures validated against `InvestigationReportV2.model_validate()` and `validate_v2_report_draft()`. Real sanitized model-backed Level 2 reports belong in [`../level2-submission/`](../level2-submission/).

| File | Scenario | `diagnosis_basis` | `classification` | `approval_package.status` | `tokens_reported` |
| --- | --- | --- | --- | --- | --- |
| `incident_worker_unreachable.json` | Published seq 2, projected seq 1, `worker_probe: unavailable/unreachable` | `observed_probe_failure` | `incident` (`worker_runtime`, `medium` conf.) | `pending_review` | `true` (illustrative) |
| `incident_publication_backlog.json` | `PENDING` outbox, healthy worker, `publisher_probe: unavailable/unreachable` | `observed_probe_failure` | `incident` (`outbox_publication`, `medium` conf.) | `pending_review` | `false` (`null` totals) |
| `false_alarm_caught_up.json` | Seq 2 == seq 2, no pipeline anomaly observed | `no_pipeline_lag_observed` | `false_alarm` (`none`, `medium` conf.) | `withheld` | `true` (illustrative) |
| `insufficient_evidence_not_found.json` | HTTP `404 NOT_FOUND` | `inconclusive` | `inconclusive` (`unknown`, `none` conf.) | `withheld` | `false` (`null` totals) |
