"""Decoding layer (AB bundles -> normalized intermediate data).

P0 implements :mod:`tools.asset_pipeline.decode.ab_reader` (iqigam prefix +
lazy TextAsset index) and :mod:`tools.asset_pipeline.decode.asset_index`
(manifest/assetMap sqlite index).

Planned P1/P2 modules (see PLAN §3.1): prefab_walk, spine_unit, material,
particle, audio.
"""
