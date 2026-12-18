"""Repeatable golden comparison summary for a generated project.

Usage (from repo root)::

    python tools/asset_pipeline/tests/report_golden.py \
        --project build/wallpapers/Asuna_S9 \
        --golden demo/S9_盛夏游乐场/assets

Prints only counts/metrics (no game text) so it is safe to paste in reports.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from tools.asset_pipeline.validate.golden import compare_golden


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    parser.add_argument("--golden", required=True)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    report = compare_golden(args.project, args.golden)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0
    print(f"project: {report['project']}")
    print(f"golden : {report['golden']}")
    print(f"config diffs: {len(report['config']['diffs'])}")
    for kind in ("texture", "spine", "particle"):
        kr = report["meshes"][kind]
        bad = {k: len(v) for k, v in kr["layers"].items() if v}
        print(
            f"meshes[{kind}]: generated={kr['generated_count']} golden={kr['golden_count']} "
            f"missing={len(kr['missing'])} extra={len(kr['extra'])} "
            f"max_pos_err={kr['max_abs_position_error']:.4f} "
            f"max_size_err={kr['max_abs_size_error']:.4f} "
            f"max_scale_err={kr['max_abs_scale_error']:.6f} diff_layers={bad}"
        )
    ev = report["events"]
    print(
        f"events: generated={ev['generated_count']} golden={ev['golden_count']} "
        f"builtin={ev['builtin_generated']}/{ev['builtin_golden']} "
        f"custom={ev['custom_generated']}/{ev['custom_golden']} "
        f"missing={len(ev['missing'])} extra={len(ev['extra'])} field_diffs={len(ev['diffs'])}"
    )
    assets = report["assets"]
    print(
        f"assets: missing_files={len(assets['missing_files'])} "
        f"voice={assets['voice_generated']}/{assets['voice_golden']} "
        f"bgm={assets['bgm_generated']}/{assets['bgm_golden']}"
    )
    pix = assets.get("pixel_checks") or {}
    if pix:
        worst = max(
            (v for v in pix.values() if isinstance(v, dict) and v.get("max_abs") is not None),
            key=lambda v: v["max_abs"],
            default=None,
        )
        if worst:
            names = [k for k, v in pix.items() if v is worst]
            print(f"png pixel checks: {len(pix)} files, worst={names[0]} max_abs={worst['max_abs']}")
    print(f"summary: ok={report['summary']['ok']}")
    for issue in report["summary"]["issues"]:
        print(f"  issue: {issue}")
    return 0 if report["summary"]["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
