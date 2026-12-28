# Level 2 Reproducible Live Demo Runbook

Clean-machine runbook using an **isolated Compose project** and alternate localhost ports (`18000`/`18001`/`18002`) so existing development stacks and volumes remain untouched.

> **Security:** Supply `INVESTIGATOR_LLM_BASE_URL`, `INVESTIGATOR_LLM_MODEL`, and `INVESTIGATOR_LLM_API_KEY` (and optional `INVESTIGATOR_FALLBACK_LLM_*`) via process environment or an untracked `.env` file. Never commit API keys or paste secrets into reports.

## 0. Preflight Checks (Docker, Compose v2+, Free Ports)

### PowerShell (Windows)

```powershell
docker info --format '{{.OSType}}'   # Expect: linux
docker compose version               # Expect: Docker Compose version v2+
foreach ($p in 18000, 18001, 18002) {
  $busy = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue
  if ($busy) { throw "Port $p is already in use." }
}
Write-Host "Preflight OK: ports 18000, 18001, 18002 are free."
```

### Bash (Linux / macOS / WSL)

```bash
test "$(docker info --format '{{.OSType}}')" = "linux"
docker compose version
for p in 18000 18001 18002; do
  if command -v ss >/dev/null 2>&1; then
    ss -ltn "sport = :$p" | grep -q ":$p" && { echo "Port $p in use"; exit 1; }
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1 && { echo "Port $p in use"; exit 1; }
  fi
done
echo "Preflight OK: ports 18000, 18001, 18002 are free."
```

## 1. Start Isolated Stack & Verify Readiness

Export outputs to a directory **outside** the repository (e.g. `$OUT_DIR`) before teardown so saved JSON reports survive cleanup.

### PowerShell

```powershell
$env:COMPOSE_PROJECT_NAME = 'cc-l2-demo'
$env:API_PORT = '18000'
$env:SCANNER_PORT = '18001'
$env:INVESTIGATOR_PORT = '18002'
# Optional for live LLM reports (without these, /health/ready and /api/v2/investigations return 503):
# $env:INVESTIGATOR_LLM_BASE_URL = '<https://provider-endpoint/v1>'
# $env:INVESTIGATOR_LLM_MODEL    = '<model-id>'
# $env:INVESTIGATOR_LLM_API_KEY  = '<local-secret>'

$OUT = Join-Path ([System.IO.Path]::GetTempPath()) 'cc-l2-demo-out'
New-Item -ItemType Directory -Force -Path $OUT | Out-Null

docker compose up -d --build --wait
docker compose ps
Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health | ConvertTo-Json -Depth 6
Invoke-RestMethod http://127.0.0.1:18001/health/ready
# Note: /health/ready returns 200 only when INVESTIGATOR_LLM_* is configured (checks config presence + API reachability, never calls the LLM).
try { Invoke-RestMethod http://127.0.0.1:18002/health/ready } catch { Write-Host "investigator /health/ready HTTP $([int]$_.Exception.Response.StatusCode)" }
```

### Bash

```bash
export COMPOSE_PROJECT_NAME='cc-l2-demo'
export API_PORT='18000'
export SCANNER_PORT='18001'
export INVESTIGATOR_PORT='18002'
# Optional for live LLM reports:
# export INVESTIGATOR_LLM_BASE_URL='<https://provider-endpoint/v1>'
# export INVESTIGATOR_LLM_MODEL='<model-id>'
# export INVESTIGATOR_LLM_API_KEY='<local-secret>'

OUT="${TMPDIR:-/tmp}/cc-l2-demo-out"
mkdir -p "$OUT"

docker compose up -d --build --wait
docker compose ps
curl -fsS --max-time 5 http://127.0.0.1:18000/api/v1/pipeline/health
curl -fsS --max-time 5 http://127.0.0.1:18001/health/ready
curl -sS --max-time 5 -w "\nHTTP %{http_code}\n" http://127.0.0.1:18002/health/ready
```

## 2. Case A — Caught Up (`false_alarm` when no pipeline anomaly exists)

### Exact Request Bodies

- **Create shipment** (`POST /api/v1/shipments`, header `Idempotency-Key: demo-create-1`):
  ```json
  { "tracking_id": "CC-L2-DEMO-01", "origin_facility": "DEL", "destination_facility": "MAA" }
  ```
- **Neutral investigation alert** (`POST /api/v2/investigations` — contains no hint about container state):
  ```json
  {
    "tracking_id": "CC-L2-DEMO-01",
    "alert": {
      "alert_id": "alert-demo-caught-up",
      "alert_type": "STALE_TRACKING",
      "summary": "Tracking status has not progressed as expected for this shipment.",
      "source": "demo-runbook",
      "triggered_at": "2026-12-28T12:00:00Z"
    }
  }
  ```

### PowerShell

```powershell
Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments `
  -Headers @{ 'Idempotency-Key' = 'demo-create-1' } -ContentType 'application/json' `
  -Body '{"tracking_id":"CC-L2-DEMO-01","origin_facility":"DEL","destination_facility":"MAA"}'

$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  if ($ev.comparison.projection_caught_up -eq $true -and $ev.comparison.accepted_sequence -eq 1) { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if (-not ($ev.comparison.projection_caught_up -eq $true)) { throw "Timed out waiting for seq 1 catch-up" }

$now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
$body = @{ tracking_id = 'CC-L2-DEMO-01'; alert = @{ alert_id = 'alert-demo-caught-up'; alert_type = 'STALE_TRACKING'; summary = 'Tracking status has not progressed as expected for this shipment.'; source = 'demo-runbook'; triggered_at = $now } } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post http://127.0.0.1:18002/api/v2/investigations -ContentType 'application/json' -Body $body -TimeoutSec 70 | ConvertTo-Json -Depth 12 | Set-Content "$OUT/false_alarm.json"
```

### Bash

```bash
curl -fsS --max-time 5 -X POST http://127.0.0.1:18001/api/v1/shipments \
  -H 'Idempotency-Key: demo-create-1' -H 'Content-Type: application/json' \
  -d '{"tracking_id":"CC-L2-DEMO-01","origin_facility":"DEL","destination_facility":"MAA"}'

end=$((SECONDS + 30))
while [ "$SECONDS" -lt "$end" ]; do
  ok="$(curl -fsS --max-time 5 http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print("ok" if d["comparison"]["projection_caught_up"] and d["comparison"]["accepted_sequence"]==1 else "")')"
  [ "$ok" = "ok" ] && break
  sleep 0.5
done
[ "$ok" = "ok" ] || { echo "Timed out waiting for seq 1 catch-up"; exit 1; }

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -fsS --max-time 70 -X POST http://127.0.0.1:18002/api/v2/investigations \
  -H 'Content-Type: application/json' \
  -d "{\"tracking_id\":\"CC-L2-DEMO-01\",\"alert\":{\"alert_id\":\"alert-demo-caught-up\",\"alert_type\":\"STALE_TRACKING\",\"summary\":\"Tracking status has not progressed as expected for this shipment.\",\"source\":\"demo-runbook\",\"triggered_at\":\"$NOW\"}}" \
  > "$OUT/false_alarm.json"
```

Expect: `detection.classification == "false_alarm"` (only when no active pipeline anomaly exists), `diagnosis.diagnosis_basis == "no_pipeline_lag_observed"`, `diagnosis.confidence != "high"`, `recommendation == null`, `approval_package.status == "withheld"`.

## 3. Case B — Worker Probe Failure (`observed_probe_failure`) & Recovery

### PowerShell

```powershell
docker compose stop tracking-worker
$t2 = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events `
  -Headers @{ 'Idempotency-Key' = 'demo-ev-2' } -ContentType 'application/json' `
  -Body ('{"event_type":"PICKED_UP","facility_id":"DEL","occurred_at":"' + $t2 + '"}')

$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
  if ($ev.comparison.accepted_sequence -eq 2 -and $ev.accepted.outbox.status -eq 'PUBLISHED' -and $ph.worker_probe.status -eq 'unavailable' -and $ph.publisher_probe.status -eq 'healthy') { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if ($ph.worker_probe.status -ne 'unavailable') { throw "Timed out waiting for worker_probe unavailable" }

# Optional (requires LLM configured):
$body = @{ tracking_id = 'CC-L2-DEMO-01'; alert = @{ alert_id = 'alert-demo-worker'; alert_type = 'STALE_TRACKING'; summary = 'Tracking status has not progressed as expected for this shipment.'; source = 'demo-runbook'; triggered_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') } } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post http://127.0.0.1:18002/api/v2/investigations -ContentType 'application/json' -Body $body -TimeoutSec 70 | ConvertTo-Json -Depth 12 | Set-Content "$OUT/worker_probe_failure.json"

# Recovery:
docker compose start tracking-worker
$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
  if ($ev.comparison.accepted_sequence -eq 2 -and $ev.comparison.projection_caught_up -eq $true -and $ph.worker_probe.status -eq 'healthy') { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
```

### Bash

```bash
docker compose stop tracking-worker
T2="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -fsS --max-time 5 -X POST http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events \
  -H 'Idempotency-Key: demo-ev-2' -H 'Content-Type: application/json' \
  -d "{\"event_type\":\"PICKED_UP\",\"facility_id\":\"DEL\",\"occurred_at\":\"$T2\"}"

end=$((SECONDS + 30))
while [ "$SECONDS" -lt "$end" ]; do
  ok="$(python3 - <<'PY'
import json, urllib.request
ev = json.load(urllib.request.urlopen('http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence', timeout=5))
ph = json.load(urllib.request.urlopen('http://127.0.0.1:18000/api/v1/pipeline/health', timeout=5))
print('ok' if ev['comparison']['accepted_sequence']==2 and ev['accepted']['outbox']['status']=='PUBLISHED' and ph['worker_probe']['status']=='unavailable' and ph['publisher_probe']['status']=='healthy' else '')
PY
)"
  [ "$ok" = "ok" ] && break
  sleep 0.5
done
[ "$ok" = "ok" ] || { echo "Timed out waiting for worker_probe unavailable"; exit 1; }

# Restore after capturing evidence/report:
docker compose start tracking-worker
```

Expect: `worker_probe.status == "unavailable"` (`error: "timeout"` in Docker Compose because the stopped container DNS name is removed), `publisher_probe.status == "healthy"`, `redis_consumer_group.lag >= 1`. In the LLM report: `diagnosis.diagnosis_basis == "observed_probe_failure"`, `confidence != "high"`, no positive stopped-worker assertion, `approval_package.execution_allowed == false`.

## 4. Case C — Publisher Backlog with Healthy Worker & Recovery

### PowerShell

```powershell
docker compose stop outbox-publisher
$t3 = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events `
  -Headers @{ 'Idempotency-Key' = 'demo-ev-3' } -ContentType 'application/json' `
  -Body ('{"event_type":"IN_TRANSIT","facility_id":"BLR","occurred_at":"' + $t3 + '"}')

$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
  if ($ev.comparison.accepted_sequence -eq 3 -and $ev.accepted.outbox.status -eq 'PENDING' -and $ph.outbox.pending_count -ge 1 -and $ph.publisher_probe.status -eq 'unavailable' -and $ph.worker_probe.status -eq 'healthy') { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if ($ph.publisher_probe.status -ne 'unavailable') { throw "Timed out waiting for publisher_probe unavailable" }

# Recovery:
docker compose start outbox-publisher
$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
  if ($ev.comparison.accepted_sequence -eq 3 -and $ev.comparison.projection_caught_up -eq $true -and $ph.outbox.pending_count -eq 0 -and $ph.publisher_probe.status -eq 'healthy') { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
```

### Bash

```bash
docker compose stop outbox-publisher
T3="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -fsS --max-time 5 -X POST http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events \
  -H 'Idempotency-Key: demo-ev-3' -H 'Content-Type: application/json' \
  -d "{\"event_type\":\"IN_TRANSIT\",\"facility_id\":\"BLR\",\"occurred_at\":\"$T3\"}"

end=$((SECONDS + 30))
while [ "$SECONDS" -lt "$end" ]; do
  ok="$(python3 - <<'PY'
import json, urllib.request
ev = json.load(urllib.request.urlopen('http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence', timeout=5))
ph = json.load(urllib.request.urlopen('http://127.0.0.1:18000/api/v1/pipeline/health', timeout=5))
print('ok' if ev['comparison']['accepted_sequence']==3 and ev['accepted']['outbox']['status']=='PENDING' and ph['outbox']['pending_count']>=1 and ph['publisher_probe']['status']=='unavailable' and ph['worker_probe']['status']=='healthy' else '')
PY
)"
  [ "$ok" = "ok" ] && break
  sleep 0.5
done
[ "$ok" = "ok" ] || { echo "Timed out waiting for publisher_probe unavailable"; exit 1; }

# Restore after capturing evidence/report:
docker compose start outbox-publisher
```

Expect: `outbox.pending_count >= 1`, `redis_consumer_group.lag == 0`, `publisher_probe.status == "unavailable"`, `worker_probe.status == "healthy"`. In the LLM report: `failure_domain == "outbox_publication"`, no positive stopped-publisher claim, and recommendation does **not** target `tracking-worker`.

## 5. Case D — Unknown Tracking ID (`inconclusive`)

- **Evidence API check:** `GET http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-UNKNOWN-99/evidence` → HTTP `404`.
- **Investigator payload** (`POST http://127.0.0.1:18002/api/v2/investigations`):
  ```json
  {
    "tracking_id": "CC-L2-DEMO-UNKNOWN-99",
    "alert": {
      "alert_id": "alert-demo-unknown",
      "alert_type": "STALE_TRACKING",
      "summary": "Tracking status has not progressed as expected for this shipment.",
      "source": "demo-runbook",
      "triggered_at": "2026-12-28T12:00:00Z"
    }
  }
  ```

Expect: `classification == "inconclusive"`, `diagnosis_basis == "inconclusive"`, `severity == "none"`, `confidence == "none"`, `root_cause == null`, `recommendation == null`, `approval_package.status == "withheld"`.

## 6. Case E — Healthy Worker with Projection Lag (*Pipeline-Test-Only*)

> **Not reproducible via the scanner HTTP API.** `services/scanner` auto-assigns contiguous sequence numbers inside PostgreSQL and rejects/ignores client-supplied sequence numbers.

To exercise sequence-gap buffering with a healthy worker, run the isolated pipeline integration test instead:

```powershell
# PowerShell (set PIPELINE_TEST_COMPOSE_PROJECT and matching API/SCANNER URLs on the isolated stack):
uv run --directory services/pipeline --frozen pytest -m integration -k test_g_out_of_order_and_sequence_gap_never_skips_or_regresses
```

```bash
# Bash:
uv run --directory services/pipeline --frozen pytest -m integration -k test_g_out_of_order_and_sequence_gap_never_skips_or_regresses
```

## 7. Safe Cleanup (Isolated Project Only)

Confirm any exported JSON files live outside the repository (e.g. `$OUT`), inspect active containers, then tear down **only** `cc-l2-demo`:

```powershell
docker compose ps
docker compose down -v --remove-orphans
```

```bash
docker compose ps
docker compose down -v --remove-orphans
```
