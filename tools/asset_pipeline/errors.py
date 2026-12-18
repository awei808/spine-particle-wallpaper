"""Shared exception types for the asset pipeline."""

from __future__ import annotations


class PipelineError(Exception):
    """Base class for expected, user-facing pipeline failures."""


class DependencyError(PipelineError):
    """A required optional Python dependency is missing or broken."""


class SourceError(PipelineError):
    """A source file / manifest / table could not be read or parsed."""
