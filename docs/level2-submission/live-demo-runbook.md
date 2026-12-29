# Level 2 Reproducible Live Demo Runbook

Clean-machine runbook using an **isolated Compose project** and alternate localhost ports (`18000`/`18001`/`18002`) so existing development stacks and volumes remain untouched.

Start in the repository root. Use one shell for steps 0–7 and a second terminal for the optional console. Use a fresh `cc-l2-demo` project. If that project or any of its ports are in use, choose a clean environment before continuing. Bash examples require Python 3 and curl. Case E requires `uv`.

Run A, B and C in order on the same shipment. These letters describe the demo sequence. In the [saved results](./README.md), the healthy case is C1/C2, the worker incident is A, the publisher incident is B1/B2 and the unknown ID is D.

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

The commands save reports outside the repository. With no provider configured, the investigator returns HTTP `503` on readiness. You can still inspect live evidence and run Case E.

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

### Connect the console

In a **second terminal** at the repository root, use Node.js 24+ and npm. Vite reads its own proxy targets at startup. The default targets on ports `8000` and `8002` point outside this demo.

```powershell
cd apps/web
npm ci
$env:CAUSALCHAIN_API_TARGET = 'http://127.0.0.1:18000'
$env:CAUSALCHAIN_INVESTIGATOR_TARGET = 'http://127.0.0.1:18002'
npm run dev
```

```bash
cd apps/web
npm ci
export CAUSALCHAIN_API_TARGET='http://127.0.0.1:18000'
export CAUSALCHAIN_INVESTIGATOR_TARGET='http://127.0.0.1:18002'
npm run dev
```

Open [the console](http://127.0.0.1:5173/console). After Case A, inspect `CC-L2-DEMO-01` and check that accepted and projected sequences both equal 1. Keep Vite running and continue in the first terminal.

### Choose whether to generate reports

Run the helper below once in the **first terminal**. It leaves the alert ID for the API to generate. Only the local filename identifies the scenario.

- **Evidence only** is the default. The helper skips provider calls.
- **API reports** require a configured provider and HTTP `200` on readiness. Set `$DemoMode = 'api'` or `DEMO_MODE=api` after defining the helper.
- **Console review** also needs a provider for new reports. Set `$DemoMode = 'console'` or `DEMO_MODE=console` to pause at each checkpoint. Investigate and export through the UI, then press Enter to continue. Only the operator's script restarts services.

```powershell
$DemoMode = 'evidence'
function Save-DemoInvestigation($Name, $TrackingId = 'CC-L2-DEMO-01') {
  if ($DemoMode -eq 'console') {
    Read-Host "Review $TrackingId in the console and press Enter after export"
    return
  }
  if ($DemoMode -ne 'api') { Write-Host "Skipping $Name report (provider calls disabled)"; return }
  $body = @{
    tracking_id = $TrackingId
    alert = @{
      alert_type = 'STALE_TRACKING'
      summary = 'Tracking status has not progressed as expected for this shipment.'
      source = 'demo-runbook'
      triggered_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    }
  } | ConvertTo-Json -Depth 5
  $report = Invoke-RestMethod -Method Post http://127.0.0.1:18002/api/v2/investigations `
    -ContentType 'application/json' -Body $body -TimeoutSec 70 -ErrorAction Stop
  $report | ConvertTo-Json -Depth 30 | Set-Content "$OUT/$Name.json" -Encoding utf8
}
```

```bash
DEMO_MODE=evidence
save_demo_investigation() {
  local name="$1" id="${2:-CC-L2-DEMO-01}" body
  if [ "$DEMO_MODE" = console ]; then
    read -r -p "Review $id in the console and press Enter after export " </dev/tty
    return
  fi
  if [ "$DEMO_MODE" != api ]; then echo "Skipping $name report (provider calls disabled)"; return 0; fi
  body=$(cat <<JSON
{"tracking_id":"$id","alert":{"alert_type":"STALE_TRACKING","summary":"Tracking status has not progressed as expected for this shipment.","source":"demo-runbook","triggered_at":"$(date -u +%Y-%m-%dT%H:%M:%SZ)"}}
JSON
)
  curl -fsS --max-time 70 -X POST http://127.0.0.1:18002/api/v2/investigations \
    -H 'Content-Type: application/json' -d "$body" -o "$OUT/$name.json"
}

wait_for_demo_recovery() {
  python3 - "$1" <<'PY'
import json, sys, time, urllib.request
api = "http://127.0.0.1:18000/api/v1"
deadline = time.monotonic() + 30
while time.monotonic() < deadline:
    ev = json.load(urllib.request.urlopen(api + "/tracking/CC-L2-DEMO-01/evidence", timeout=5))
    ph = json.load(urllib.request.urlopen(api + "/pipeline/health", timeout=5))
    seq = ev["comparison"]
    if (seq["accepted_sequence"] == seq["projected_sequence"] == int(sys.argv[1])
            and ph["worker_probe"]["status"] == ph["publisher_probe"]["status"] == "healthy"
            and ph["outbox"]["pending_count"] == 0):
        print("Recovered at sequence", sys.argv[1])
        break
    time.sleep(0.5)
else:
    sys.exit("Timed out waiting for recovery")
PY
}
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
if (-not $ev.comparison.projection_caught_up -or $ev.comparison.accepted_sequence -ne 1) { throw "Timed out waiting for seq 1 catch-up" }
Save-DemoInvestigation false_alarm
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

save_demo_investigation false_alarm
```

Expect: `detection.classification == "false_alarm"` (only when no active pipeline anomaly exists), `diagnosis.diagnosis_basis == "no_pipeline_lag_observed"`, `diagnosis.confidence != "high"`, `recommendation == null`, `approval_package.status == "withheld"`.

## 3. Case B — Worker Probe Failure (`observed_probe_failure`) & Recovery

### PowerShell

```powershell
try {
  docker compose -p cc-l2-demo stop tracking-worker
  $t2 = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events `
    -Headers @{ 'Idempotency-Key' = 'demo-ev-2' } -ContentType 'application/json' `
    -Body ('{"event_type":"PICKED_UP","facility_id":"DEL","occurred_at":"' + $t2 + '"}')

  $deadline = (Get-Date).AddSeconds(30)
  do {
    $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
    $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
    $ready = $ev.comparison.accepted_sequence -eq 2 -and $ev.accepted.outbox.status -eq 'PUBLISHED' -and $ph.worker_probe.status -eq 'unavailable' -and $ph.publisher_probe.status -eq 'healthy'
    if ($ready) { break }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  if (-not $ready) { throw "Timed out waiting for the worker incident" }
  $ev.comparison | ConvertTo-Json
  $ph.worker_probe | ConvertTo-Json
  Save-DemoInvestigation worker_probe_failure
} finally {
  docker compose -p cc-l2-demo start tracking-worker
}

$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
  $recovered = $ev.comparison.accepted_sequence -eq 2 -and $ev.comparison.projection_caught_up -eq $true -and $ph.worker_probe.status -eq 'healthy'
  if ($recovered) { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if (-not $recovered) { throw "Timed out waiting for worker recovery" }
```

### Bash

```bash
(
set -e
trap 'docker compose -p cc-l2-demo start tracking-worker' EXIT
docker compose -p cc-l2-demo stop tracking-worker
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
curl -fsS --max-time 5 http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence
save_demo_investigation worker_probe_failure
docker compose -p cc-l2-demo start tracking-worker
trap - EXIT
wait_for_demo_recovery 2
)
```

Expect: `worker_probe.status == "unavailable"` (`error: "timeout"` in Docker Compose because the stopped container DNS name is removed), `publisher_probe.status == "healthy"`, `redis_consumer_group.lag >= 1`. In the LLM report: `diagnosis.diagnosis_basis == "observed_probe_failure"`, `confidence != "high"`, no positive stopped-worker assertion, `approval_package.execution_allowed == false`.

## 4. Case C — Publisher Backlog with Healthy Worker & Recovery

### PowerShell

```powershell
try {
  docker compose -p cc-l2-demo stop outbox-publisher
  $t3 = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  Invoke-RestMethod -Method Post http://127.0.0.1:18001/api/v1/shipments/CC-L2-DEMO-01/events `
    -Headers @{ 'Idempotency-Key' = 'demo-ev-3' } -ContentType 'application/json' `
    -Body ('{"event_type":"IN_TRANSIT","facility_id":"BLR","occurred_at":"' + $t3 + '"}')

  $deadline = (Get-Date).AddSeconds(30)
  do {
    $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
    $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
    $ready = $ev.comparison.accepted_sequence -eq 3 -and $ev.accepted.outbox.status -eq 'PENDING' -and $ph.outbox.pending_count -ge 1 -and $ph.publisher_probe.status -eq 'unavailable' -and $ph.worker_probe.status -eq 'healthy'
    if ($ready) { break }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  if (-not $ready) { throw "Timed out waiting for the publisher incident" }
  $ev.accepted.outbox | ConvertTo-Json
  $ph.publisher_probe | ConvertTo-Json
  Save-DemoInvestigation publisher_backlog
} finally {
  docker compose -p cc-l2-demo start outbox-publisher
}

$deadline = (Get-Date).AddSeconds(30)
do {
  $ev = Invoke-RestMethod http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence -TimeoutSec 5
  $ph = Invoke-RestMethod http://127.0.0.1:18000/api/v1/pipeline/health -TimeoutSec 5
  $recovered = $ev.comparison.accepted_sequence -eq 3 -and $ev.comparison.projection_caught_up -eq $true -and $ph.outbox.pending_count -eq 0 -and $ph.publisher_probe.status -eq 'healthy'
  if ($recovered) { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if (-not $recovered) { throw "Timed out waiting for publisher recovery" }
```

### Bash

```bash
(
set -e
trap 'docker compose -p cc-l2-demo start outbox-publisher' EXIT
docker compose -p cc-l2-demo stop outbox-publisher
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
curl -fsS --max-time 5 http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-01/evidence
save_demo_investigation publisher_backlog
docker compose -p cc-l2-demo start outbox-publisher
trap - EXIT
wait_for_demo_recovery 3
)
```

Expect: `outbox.pending_count >= 1`, `redis_consumer_group.lag == 0`, `publisher_probe.status == "unavailable"`, `worker_probe.status == "healthy"`. In the LLM report: `failure_domain == "outbox_publication"`, no positive stopped-publisher claim, and recommendation does **not** target `tracking-worker`.

## 5. Case D — Unknown Tracking ID (`inconclusive`)

- **Evidence API check:** `GET http://127.0.0.1:18000/api/v1/tracking/CC-L2-DEMO-UNKNOWN-99/evidence` → HTTP `404`.
- **Investigator payload** (`POST http://127.0.0.1:18002/api/v2/investigations`):
  ```json
  {
    "tracking_id": "CC-L2-DEMO-UNKNOWN-99",
    "alert": {
      "alert_type": "STALE_TRACKING",
      "summary": "Tracking status has not progressed as expected for this shipment.",
      "source": "demo-runbook",
      "triggered_at": "2026-12-28T12:00:00Z"
    }
  }
  ```

Use the same helper for the missing shipment.

```powershell
Save-DemoInvestigation insufficient_evidence CC-L2-DEMO-UNKNOWN-99
```

```bash
save_demo_investigation insufficient_evidence CC-L2-DEMO-UNKNOWN-99
```

Expect: `classification == "inconclusive"`, `diagnosis_basis == "inconclusive"`, `severity == "none"`, `confidence == "none"`, `root_cause == null`, `recommendation == null`, `approval_package.status == "withheld"`.

## 6. Case E — Healthy Worker with Projection Lag (*Pipeline-Test-Only*)

> **Not reproducible via the scanner HTTP API.** `services/scanner` auto-assigns contiguous sequence numbers inside PostgreSQL and rejects/ignores client-supplied sequence numbers.

Run this test only on the isolated project from step 1. It stops the demo publisher and worker, submits events out of order to the projection logic and restarts both services. The test checks that the projection advances through sequences 1, 2 and 3 without skipping a gap or regressing on a duplicate.

```powershell
if ($env:COMPOSE_PROJECT_NAME -ne 'cc-l2-demo') { throw 'Run step 1 in this shell first.' }
$env:PIPELINE_TEST_COMPOSE_PROJECT = $env:COMPOSE_PROJECT_NAME
$env:API_TEST_BASE_URL = 'http://127.0.0.1:18000'
$env:SCANNER_TEST_BASE_URL = 'http://127.0.0.1:18001'
uv run --directory services/pipeline --frozen pytest -rs -m integration tests/test_integration.py::test_g_out_of_order_and_sequence_gap_never_skips_or_regresses
```

```bash
(
  [ "${COMPOSE_PROJECT_NAME:-}" = cc-l2-demo ] || { echo 'Run step 1 in this shell first.'; exit 1; }
  export PIPELINE_TEST_COMPOSE_PROJECT="$COMPOSE_PROJECT_NAME"
  export API_TEST_BASE_URL='http://127.0.0.1:18000'
  export SCANNER_TEST_BASE_URL='http://127.0.0.1:18001'
  uv run --directory services/pipeline --frozen pytest -rs -m integration tests/test_integration.py::test_g_out_of_order_and_sequence_gap_never_skips_or_regresses
)
```

Check for **`1 passed`**. A skipped test can exit with code 0. If pytest prints `1 skipped`, inspect the skip reason and check the three test variables above.

## 7. Safe Cleanup (Isolated Project Only)

Confirm any exported JSON files live outside the repository (e.g. `$OUT`), inspect active containers, then tear down **only** `cc-l2-demo`:

```powershell
docker compose -p cc-l2-demo ps
docker compose -p cc-l2-demo down -v --remove-orphans
```

```bash
docker compose -p cc-l2-demo ps
docker compose -p cc-l2-demo down -v --remove-orphans
```
