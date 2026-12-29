"""Exercise the same audit CLI used for browser exports and raw API reports."""

import json
import subprocess
import sys
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "scripts/audit_level2_evidence.py"
EXAMPLE = ROOT / "docs/level2-submission/worker_probe_failure.json"


def test_audit_checks_browser_export_against_report(tmp_path: Path) -> None:
    package = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    cases = [package, package["report"]]
    for key, value in [
        ("tracking_id", "CC-OTHER"),
        ("review_decision", None),
        ("review_decision.trackingId", None),
        ("review_decision.decidedAt", None),
        ("approval_package.execution_allowed", True),
        ("recommendation.ordered_steps", ["Different plan"]),
        ("usage.total_tokens", 0),
        ("evidence_citations.0.value", "999"),
        ("evidence_citations.1.value", "true"),
        ("safety.approval_records_human_decision_only", False),
        ("report.evidence.0.data.tracking_id", "CC-OTHER"),
        ("review_decision.decision", []),
    ]:
        changed = deepcopy(package)
        fields = key.split(".")
        target = changed
        for field in fields[:-1]:
            target = target[int(field)] if isinstance(target, list) else target[field]
        target[fields[-1]] = value
        cases.append(changed)

    paths = []
    for index, data in enumerate(cases):
        path = tmp_path / f"case-{index}.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        paths.append(path)
    paths.append(tmp_path / "missing.json")
    result = subprocess.run(  # noqa: S603
        [sys.executable, str(SCRIPT), "--no-sibling-md", *paths],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1, result.stderr
    audits = json.loads(result.stdout)
    assert [item["ok"] for item in audits] == [True, True] + [False] * (len(paths) - 2)
