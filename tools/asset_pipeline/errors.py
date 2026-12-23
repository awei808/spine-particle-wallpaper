"""Shared exception types for the asset pipeline.

Canonical definitions live in the standalone particle runtime submodule
(``spine_particle_decoder.errors``); re-exported here so existing
``tools.asset_pipeline.errors`` imports keep the same exception classes.
"""

from __future__ import annotations

from spine_particle_decoder.errors import DependencyError, PipelineError, SourceError

__all__ = ["PipelineError", "DependencyError", "SourceError"]
