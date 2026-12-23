"""AudioClip extraction (Unity samples -> WAV -> OGG via caller-provided ffmpeg)."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from ..errors import DependencyError, PipelineError
from ..sources.asset_map import AssetMapReader
from spine_particle_decoder.asset_refs import read_typetree
from spine_particle_decoder.bundle_store import BundleStore


def build_audio_map(asset_map_path: Path | str) -> dict[str, str]:
    """Map lowercase sound path after ``Assets/06_Sounds/`` -> bundle rel path."""
    out: dict[str, str] = {}
    reader = AssetMapReader(asset_map_path)
    for row in reader.rows():
        if not row.name.lower().endswith((".ogg", ".wav", ".mp3")):
            continue
        low = row.name.replace("\\", "/").lower()
        marker = "assets/06_sounds/"
        if marker in low:
            key = low.split(marker, 1)[1]
            out.setdefault(key, row.bundle.replace("\\", "/"))
    return out


def _find_clip(store: BundleStore, bundle_rel: str, clip_name: str) -> Any:
    be = store.get(bundle_rel)
    target = clip_name.lower()
    for pid, obj in be.objects.items():
        if obj.type.name != "AudioClip":
            continue
        try:
            tt = read_typetree(obj)
            nm = str(tt.get("m_Name") or obj.peek_name() or "")
        except Exception:
            nm = ""
        if nm.lower() == target:
            return obj
    return None


def find_audio_clip(store: BundleStore, audio_map: dict[str, str], file_name: str) -> tuple[str, Any] | None:
    """Locate an AudioClip by game file path (e.g. ``CV/Asuna/X.ogg``)."""
    key = file_name.replace("\\", "/").lower().lstrip("/")
    if key.startswith("assets/06_sounds/"):
        key = key.split("assets/06_sounds/", 1)[1]
    bundle = audio_map.get(key)
    if not bundle:
        # try basename match as a fallback
        base = Path(key).name.lower()
        for k, v in audio_map.items():
            if Path(k).name.lower() == base:
                bundle = v
                break
    if not bundle:
        return None
    clip_name = Path(key).stem
    obj = _find_clip(store, bundle, clip_name)
    if obj is None:
        return None
    return bundle, obj


def read_clip_wav_bytes(clip_obj: Any) -> bytes:
    wav, _duration = read_clip_wav_and_duration(clip_obj)
    return wav


def read_clip_wav_and_duration(clip_obj: Any) -> tuple[bytes, float]:
    """Decode an AudioClip to WAV bytes together with its duration (seconds)."""
    try:
        clip = clip_obj.read()
        samples = clip.samples
    except Exception as exc:
        raise PipelineError(f"failed to decode AudioClip: {exc}") from exc
    if not samples:
        raise PipelineError("AudioClip produced no samples")
    _, wav = next(iter(samples.items()))
    duration = 0.0
    try:
        raw_len = getattr(clip, "m_Length", None)
        if raw_len is not None:
            duration = float(raw_len)
    except Exception:
        duration = 0.0
    return bytes(wav), max(0.0, duration)


def transcode_wav_to_ogg(wav_bytes: bytes, out_path: Path, ffmpeg_exe: str, quality: float = 5.0) -> None:
    if not ffmpeg_exe:
        raise DependencyError("ffmpeg path is required for OGG transcoding (--ffmpeg / SOULTIDE_FFMPEG)")
    ff = Path(ffmpeg_exe)
    if not ff.is_file():
        found = shutil.which(str(ffmpeg_exe))
        if not found:
            raise DependencyError(f"ffmpeg not found: {ffmpeg_exe}")
        ff = Path(found)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_wav = tempfile.mkstemp(prefix="wb_", suffix=".wav", dir=str(out_path.parent))
    os.close(fd)
    try:
        Path(tmp_wav).write_bytes(wav_bytes)
        cmd = [
            str(ff),
            "-y",
            "-loglevel",
            "error",
            "-i",
            tmp_wav,
            "-c:a",
            "libvorbis",
            "-q:a",
            str(quality),
            str(out_path),
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if proc.returncode != 0:
            raise PipelineError(
                f"ffmpeg failed ({proc.returncode}): {proc.stderr.decode('utf-8', 'replace')[:400]}"
            )
    finally:
        try:
            Path(tmp_wav).unlink(missing_ok=True)
        except OSError:
            pass
    if not out_path.is_file() or out_path.stat().st_size <= 0:
        raise PipelineError(f"ffmpeg did not produce {out_path}")


def extract_audio_to_ogg(
    store: BundleStore,
    audio_map: dict[str, str],
    file_name: str,
    out_path: Path,
    ffmpeg_exe: str,
    *,
    quality: float = 5.0,
) -> dict[str, Any]:
    found = find_audio_clip(store, audio_map, file_name)
    if found is None:
        raise PipelineError(f"AudioClip not found for {file_name}")
    bundle, obj = found
    wav = read_clip_wav_bytes(obj)
    transcode_wav_to_ogg(wav, out_path, ffmpeg_exe, quality=quality)
    return {
        "source": file_name,
        "bundle": bundle,
        "out": str(out_path),
        "bytes": out_path.stat().st_size,
    }
