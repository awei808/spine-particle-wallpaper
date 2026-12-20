"""Batch asset-pipeline tooling: game resources -> Wallpaper Engine projects.

P0 implements the read-only source layer (resource manifest, CSV tables,
LuaJIT config tables, skin catalog). P1 implements the S9 end-to-end slice:
AB decode, scene model, WE projection, validation and batch state.
See ``tools/asset_pipeline/README.md`` and
``docs/design/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md``.
"""

__version__ = "0.2.0"
PIPELINE_VERSION = "p1.0"
