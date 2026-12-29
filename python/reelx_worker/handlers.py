"""Explicitly registered operation handlers for the ReelX analysis worker."""

from __future__ import annotations

import hashlib
import os
import platform
import threading
import time
from typing import Any

from . import PROTOCOL_VERSION, WORKER_VERSION
from .capabilities import get_capabilities
from .protocol import JsonlWriter
from .audio_intelligence import run_audio_analysis
from .scene_detection import run_scene_detection
from .transcription import download_whisper_model, run_transcription
from .visual_analysis import run_visual_analysis

UNIMPLEMENTED_ANALYZERS = {
    "silence_detection",
    "keyframe_extraction",
}

MIN_CHUNK_BYTES = 64 * 1024
MAX_CHUNK_BYTES = 4 * 1024 * 1024
DEFAULT_CHUNK_BYTES = 512 * 1024


class JobCancelledError(Exception):
    """Raised when the host cancels an active worker job."""


def handle_handshake(args: dict[str, Any]) -> dict[str, Any]:
    expected = args.get("expectedProtocolVersion")
    if expected != PROTOCOL_VERSION:
        raise ValueError(
            f"Protocol version mismatch: worker={PROTOCOL_VERSION}, host={expected}"
        )
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "workerVersion": WORKER_VERSION,
        "pythonVersion": platform.python_version(),
        "ok": True,
    }


def handle_health(start_time: float, active_count: int) -> dict[str, Any]:
    return {
        "alive": True,
        "protocolVersion": PROTOCOL_VERSION,
        "workerVersion": WORKER_VERSION,
        "pythonVersion": platform.python_version(),
        "uptimeSeconds": round(max(0.0, time.monotonic() - start_time), 3),
        "activeJobs": active_count,
    }


def _run_diagnostics_probe(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Streams a local media file in bounded chunks with real progress and cancellation."""
    file_path = args.get("filePath")
    media_type = args.get("mediaType")
    duration_us = args.get("durationUs", 0)
    settings = args.get("settings") if isinstance(args.get("settings"), dict) else {}

    if not isinstance(file_path, str) or not file_path.strip() or "\x00" in file_path:
        raise ValueError("Invalid media file path.")
    if media_type not in ("video", "audio", "image"):
        raise ValueError(f"Unsupported mediaType: {media_type}")
    if not isinstance(duration_us, int) or duration_us < 0:
        duration_us = 0

    compute_checksum = bool(settings.get("computeChecksum", True))
    raw_chunk_size = settings.get("chunkSizeBytes", DEFAULT_CHUNK_BYTES)
    if not isinstance(raw_chunk_size, int):
        raw_chunk_size = DEFAULT_CHUNK_BYTES
    chunk_size = max(MIN_CHUNK_BYTES, min(MAX_CHUNK_BYTES, raw_chunk_size))

    if not os.path.isfile(file_path):
        raise FileNotFoundError("Media file does not exist or is not a regular file.")

    file_size = os.path.getsize(file_path)
    started = time.monotonic()
    hasher = hashlib.sha256() if compute_checksum else None
    bytes_read = 0
    chunk_count = 0

    writer.progress(
        request_id,
        stage="preparing",
        percent=0.0,
        message="Opened media file for streaming check.",
        processed_units=0,
        total_units=file_size,
    )

    with open(file_path, "rb") as handle:
        while True:
            if cancel_event.is_set():
                raise JobCancelledError("Analysis job was cancelled.")

            chunk = handle.read(chunk_size)
            if not chunk:
                break

            if hasher is not None:
                hasher.update(chunk)
            bytes_read += len(chunk)
            chunk_count += 1

            pct = 100.0 if file_size == 0 else (bytes_read / file_size) * 100.0
            writer.progress(
                request_id,
                stage="processing",
                percent=pct,
                message=f"Streaming check ({bytes_read}/{file_size} bytes)",
                processed_units=bytes_read,
                total_units=file_size,
            )

    if cancel_event.is_set():
        raise JobCancelledError("Analysis job was cancelled.")

    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
    return {
        "analyzerId": "reelx.diagnostics_probe",
        "analyzerVersion": WORKER_VERSION,
        "fileSizeBytes": file_size,
        "bytesRead": bytes_read,
        "chunkCount": chunk_count,
        "sha256": hasher.hexdigest() if hasher is not None else None,
        "mediaType": media_type,
        "durationUs": duration_us,
        "elapsedMs": elapsed_ms,
        "pythonVersion": platform.python_version(),
    }


def dispatch_operation(
    request_id: str,
    op: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
    start_time: float,
    active_count: int,
) -> tuple[bool, Any]:
    """Executes an explicitly registered operation. Returns (ok, result_or_error_tuple)."""
    if op == "handshake":
        return True, handle_handshake(args)

    if op == "health":
        return True, handle_health(start_time, active_count)

    if op == "capabilities":
        return True, get_capabilities()

    if op == "download_model":
        data = download_whisper_model(request_id, args, writer, cancel_event)
        return True, data

    if op == "run_job":
        analysis_type = args.get("analysisType")
        if analysis_type == "diagnostics_probe":
            data = _run_diagnostics_probe(request_id, args, writer, cancel_event)
            return True, data
        if analysis_type == "scene_detection":
            data = run_scene_detection(request_id, args, writer, cancel_event)
            return True, data
        if analysis_type == "transcription":
            data = run_transcription(request_id, args, writer, cancel_event)
            return True, data
        if analysis_type == "audio_analysis":
            data = run_audio_analysis(request_id, args, writer, cancel_event)
            return True, data
        if analysis_type == "visual_analysis":
            data = run_visual_analysis(request_id, args, writer, cancel_event)
            return True, data
        if analysis_type in UNIMPLEMENTED_ANALYZERS:
            return False, (
                "NOT_IMPLEMENTED",
                f"Standalone analyzer '{analysis_type}' is not runnable directly (silence detection is in 'audio_analysis', scene keyframes are in 'scene_detection', visual analysis is planned).",
                False,
            )
        return False, (
            "UNKNOWN_ANALYZER",
            f"Unsupported analysis type: {analysis_type}",
            False,
        )

    return False, (
        "UNKNOWN_OPERATION",
        f"Operation '{op}' is not registered.",
        False,
    )
