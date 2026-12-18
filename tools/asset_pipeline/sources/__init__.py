"""Read-only data sources for the asset pipeline (P0).

Modules:
  resource_root.py  version.json manifest / disk diff / MD5 / APK inspection
  lua_source.py     LuaJIT config tables via lupa.luajit21 + I18N stub
  csv_source.py     11_tables CSV tables (bundle or extracted directory)
  asset_map.py      assetMap.clv TSV streaming reader
  catalog.py        character / skin / controlId / slug / prefab dependency catalog
"""

from .resource_root import ResourceRoot
from .csv_source import TablesCsvSource
from .lua_source import LuaJitSource, LuaTableRepository, I18NResolver
from .catalog import build_catalog, find_skins, pick_primary_skin

__all__ = [
    "ResourceRoot",
    "TablesCsvSource",
    "LuaJitSource",
    "LuaTableRepository",
    "I18NResolver",
    "build_catalog",
    "find_skins",
    "pick_primary_skin",
]
