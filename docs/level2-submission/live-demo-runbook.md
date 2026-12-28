# Level 2 Reproducible Live Demo Runbook

Use an **isolated Compose project** and alternate localhost ports so development stacks and volumes are untouched. Supply `INVESTIGATOR_LLM_BASE_URL`, `INVESTIGATOR_LLM_MODEL`, and `INVESTIGATOR_LLM_API_KEY` locally (and optional `INVESTIGATOR_FALLBACK_LLM_*`) via environment variables or an untracked `.env` — never commit keys.

## 1. Start Isolated Stack (PowerShell)

```powershell
$env:COMPOSE_PROJECT_NAME = 'cc-l2-demo'
$env:API_PORT = '18000'
$env:SCANNER_PORT = '18001'
$env:INVESTIGATOR_PORT = '18002'
# Set INVESTIGATOR_LLM_BASE_URL, INVESTIGATOR_LLM_MODEL, INVESTIGATOR_LLM_API_KEY in this shell.
docker compose up -d --build --wait
```

Confirm readiness:
- `GET http://127.0.0.1:18000/api/v1/pipeline/health` → `200` (`worker_probe=healthy`, `publisher_probe=healthy`)
- `GET http://127.0.0.1:18002/health/ready` → `200` (`llm_configured=true`, `evidence_api="healthy"`)

## 2. Case A — Caught Up (`false_alarm` when no anomaly exists)

```powershell
Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments `
  -Headers @{ 'Idempotency-Key' = 'demo-create-1' } -ContentType 'application/json' `
  -Body '{"tracking_id":"CC-L2-DEMO-01","origin_facility":"DEL","destination_facility":"MAA"}'
```

Wait until `GET http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence` shows `projection_caught_up: true`, then call `POST http://127.0.0.1:18002/api/v2/investigations` with a neutral `STALE_TRACKING` alert. Save the sanitized output as `false_alarm.json`.

## 3. Case B — Worker Probe Failure (`observed_probe_failure`)

Keep the alert **neutral** (do not hint in `summary` that the worker was stopped):

```powershell
docker compose stop tracking-worker
Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events `
  -Headers @{ 'Idempotency-Key' = 'demo-ev-2' } -ContentType 'application/json' `
  -Body ('{"event_type":"PICKED_UP","facility_id":"DEL","occurred_at":"' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') + '"}')
```

Wait until `comparison.accepted_sequence == 2`, `outbox.status == "PUBLISHED"`, and `pipeline/health` reports `worker_probe.status == "unavailable"` (`error: "timeout"` or `"unreachable"`). Call `POST /api/v2/investigations`. Verify `diagnosis_basis == "observed_probe_failure"`, `confidence != "high"`, no positive stopped-worker assertion, and `approval_package.execution_allowed == false`. Then restore:

```powershell
docker compose start tracking-worker
```

## 4. Case C — Publisher Backlog with Healthy Worker

```powershell
docker compose stop outbox-publisher
Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events `
  -Headers @{ 'Idempotency-Key' = 'demo-ev-3' } -ContentType 'application/json' `
  -Body ('{"event_type":"IN_TRANSIT","facility_id":"BLR","occurred_at":"' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') + '"}')
```

Wait until `outbox.pending_count >= 1`, `publisher_probe.status == "unavailable"`, and `worker_probe.status == "healthy"`. Call `POST /api/v2/investigations`. Verify `failure_domain == "outbox_publication"`, no stopped-publisher claim, and recommendation does **not** target `tracking-worker`. Restore:

```powershell
docker compose start outbox-publisher
```

## 5. Case D — Unknown Tracking ID (`inconclusive`)

Call `POST http://127.0.0.1:18002/api/v2/investigations` for `CC-L2-DEMO-UNKNOWN-99`. Verify `classification == "inconclusive"`, `severity == "none"`, `confidence == "none"`, `root_cause == null`, `recommendation == null`, and `approval_package.status == "withheld"`.

## 6. Case E (Optional) — Healthy Worker with Projection Lag

To demonstrate hidden-incident resilience without stopping the worker, submit an out-of-order event (e.g., `seq 5` skipping `seq 4`) so the worker's sequence-gap buffer holds projection back while `worker_probe` remains `healthy`. Verify the report avoids `worker_runtime` stoppage and blind worker restarts.

## 7. Teardown (Isolated Project Only)

```powershell
docker compose down -v --remove-orphans
```
