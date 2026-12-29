"""Non-invasive hardware and optional dependency detection (no model downloads)."""

from __future__ import annotations

import importlib.util
import os
import platform
import sys
from typing import Any

from . import PROTOCOL_VERSION

REGISTERED_OPERATIONS = ("handshake", "health", "capabilities", "run_job", "download_model")
IMPLEMENTED_ANALYZERS = (
    "diagnostics_probe",
    "scene_detection",
    "transcription",
    "audio_analysis",
    "visual_analysis",
)


def _has_module(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except (ImportError, ValueError):
        return False


def get_device_info(probe_cuda: bool = False) -> dict[str, Any]:
    cuda_device_count = 0
    cuda_compute_types: list[str] = []
    cpu_compute_types: list[str] = ["float32", "int8"]
    if probe_cuda and _has_module("ctranslate2"):
        try:
            import ctranslate2  # type: ignore[import-not-found]

            count = ctranslate2.get_cuda_device_count()
            if isinstance(count, int) and count > 0:
                cuda_device_count = count
                try:
                    cuda_compute_types = sorted(ctranslate2.get_supported_compute_types("cuda"))
                except Exception:
                    cuda_compute_types = []
            try:
                cpu_compute_types = sorted(ctranslate2.get_supported_compute_types("cpu"))
            except Exception:
                pass
        except Exception:
            cuda_device_count = 0

    cuda_runtime_ok = False
    if cuda_device_count > 0:
        try:
            from .transcription import probe_cuda_runtime

            cuda_runtime_ok, _ = probe_cuda_runtime()
        except Exception:
            cuda_runtime_ok = False

    cuda_available = cuda_device_count > 0 and cuda_runtime_ok
    return {
        "platform": sys.platform,
        "arch": platform.machine() or "unknown",
        "cpuCount": os.cpu_count() or 1,
        "cudaAvailable": cuda_available,
        "cudaDeviceCount": cuda_device_count,
        "cudaComputeTypes": cuda_compute_types,
        "cpuComputeTypes": cpu_compute_types,
        # Default to CPU so systems without CUDA/cuDNN remain reliable by default.
        "defaultDevice": "cpu",
    }


def get_capabilities() -> dict[str, Any]:
    return {
        "pythonVersion": platform.python_version(),
        "protocolVersion": PROTOCOL_VERSION,
        "deviceInfo": get_device_info(probe_cuda=True),
        "packages": {
            "opencv": _has_module("cv2"),
            "scenedetect": _has_module("scenedetect"),
            "fasterWhisper": _has_module("faster_whisper"),
            "ctranslate2": _has_module("ctranslate2"),
            "numpy": _has_module("numpy"),
            "av": _has_module("av"),
            "onnxruntime": _has_module("onnxruntime"),
            "torch": _has_module("torch"),
        },
        "registeredOperations": list(REGISTERED_OPERATIONS),
        "implementedAnalyzers": list(IMPLEMENTED_ANALYZERS),
    }
