"""Copy a golden ``events.jsonc`` into the local (gitignored) work override area.

Game text must not be committed to git; this helper keeps golden-derived custom
events / manual labels under ``work/golden-events/`` for local generation only.

Usage::

    python tools/asset_pipeline/tests/sync_golden_events.py \
        --golden-events <deployed>/assets/events.jsonc \
        --out work/golden-events/Freesia_S6.jsonc
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from tools.asset_pipeline.adapters.jsonc import load_jsonc
from tools.asset_pipeline.adapters.events_builder import write_events_jsonc


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--golden-events", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--only-custom", action="store_true")
    args = parser.parse_args()
    src = Path(args.golden_events)
    if not src.is_file():
        print(f"[error] golden events not found: {src}", file=sys.stderr)
        return 1
    data = load_jsonc(src)
    events = data.get("events") if isinstance(data, dict) else None
    if not isinstance(events, list):
        print(f"[error] invalid events jsonc: {src}", file=sys.stderr)
        return 1
    if args.only_custom:
        events = [e for e in events if isinstance(e, dict) and str(e.get("id", "")).startswith("custom:")]
    out = Path(args.out)
    write_events_jsonc(out, events)
    print(json.dumps({"out": str(out), "events": len(events), "only_custom": args.only_custom}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
