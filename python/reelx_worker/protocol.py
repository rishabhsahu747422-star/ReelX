"""Thread-safe JSON Lines (JSONL) protocol v1 helpers for stdout/stdin."""

from __future__ import annotations

import json
import sys
import threading
from typing import Any

from . import PROTOCOL_VERSION


class JsonlWriter:
    """Serializes structured JSONL messages atomically to stdout."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stream = sys.stdout

    def send(self, payload: dict[str, Any]) -> None:
        message = {"v": PROTOCOL_VERSION, **payload}
        line = json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._lock:
            self._stream.write(line)
            self._stream.flush()

    def log(self, level: str, scope: str, message: str) -> None:
        safe_level = level if level in ("info", "warn", "error") else "info"
        self.send(
            {
                "type": "log",
                "level": safe_level,
                "scope": scope,
                "message": message,
            }
        )

    def progress(
        self,
        request_id: str,
        stage: str,
        percent: float,
        message: str | None = None,
        processed_units: int | None = None,
        total_units: int | None = None,
        current_time_us: int | None = None,
        keyframes_extracted: int | None = None,
    ) -> None:
        clamped = max(0.0, min(100.0, round(percent, 2)))
        payload: dict[str, Any] = {
            "type": "progress",
            "id": request_id,
            "stage": stage,
            "percent": clamped,
        }
        if message is not None:
            payload["message"] = message
        if processed_units is not None:
            payload["processedUnits"] = processed_units
        if total_units is not None:
            payload["totalUnits"] = total_units
        if current_time_us is not None:
            payload["currentTimeUs"] = current_time_us
        if keyframes_extracted is not None:
            payload["keyframesExtracted"] = keyframes_extracted
        self.send(payload)

    def result(self, request_id: str, data: Any) -> None:
        self.send({"type": "result", "id": request_id, "data": data})

    def error(
        self,
        request_id: str,
        code: str,
        message: str,
        retryable: bool = False,
    ) -> None:
        self.send(
            {
                "type": "error",
                "id": request_id,
                "code": code,
                "message": message,
                "retryable": retryable,
            }
        )
