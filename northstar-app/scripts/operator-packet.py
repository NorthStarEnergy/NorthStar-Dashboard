"""Run the nightly collection independently of the morning report queue."""
import argparse
import json
import os
from datetime import datetime
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from northstar_operator_packet import build
from northstar_report_sources import collect
from northstar_report_workbook import inspect_template


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    cfg = json.loads(args.config.read_text(encoding="utf-8-sig"))
    day = datetime.now(ZoneInfo("America/Toronto")).date().isoformat()
    args.output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output) as tmp:
        directory = Path(tmp)
        spec = directory / "targets.json"
        spec.write_text(json.dumps(dict(targets=inspect_template(cfg["template"]), output=tmp)), encoding="utf-8")
        env = dict(os.environ, NORTHSTAR_BROWSER_CHANNEL=cfg.get("browserChannel", "msedge"))
        if cfg.get("playwrightModule"):
            env["NORTHSTAR_PLAYWRIGHT_MODULE"] = cfg["playwrightModule"]
        subprocess.run([cfg.get("node", "node"), ROOT / "scripts/capture-daily-report.cjs", spec],
                       check=True, env=env, timeout=900)
        captures = json.loads((directory / "captures.json").read_text(encoding="utf-8"))
        inputs = collect(day)
        path = args.output / f"NorthStar-operator-{day}.xlsx"
        build(path, directory, inputs, captures)
        print(path)


if __name__ == "__main__":
    main()
