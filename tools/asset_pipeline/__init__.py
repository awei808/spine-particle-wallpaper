"""Batch asset-pipeline tooling: game resources -> Wallpaper Engine projects.

P0 implements the read-only source layer (resource manifest, CSV tables,
LuaJIT config tables, skin catalog). P1 implements the S9 end-to-end slice:
AB decode, scene model, WE projection, validation and batch state.
See ``tools/asset_pipeline/README.md`` and
``docs/design/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md``.
"""

__version__ = "0.2.0"
PIPELINE_VERSION = "p1.4"

# Standalone particle runtime/decoder lives in the git submodule
# `packages/spine-particle-runtime` (Python package `spine_particle_decoder`).
from pathlib import Path as _Path
import sys as _sys

_PARTICLE_SUBMODULE = _Path(__file__).resolve().parents[2] / "packages" / "spine-particle-runtime"
if _PARTICLE_SUBMODULE.is_dir() and str(_PARTICLE_SUBMODULE) not in _sys.path:
    _sys.path.insert(0, str(_PARTICLE_SUBMODULE))
