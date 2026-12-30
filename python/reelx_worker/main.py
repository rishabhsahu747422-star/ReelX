"""Main entrypoint for the ReelX local Python analysis worker (JSONL over stdin/stdout)."""

from __future__ import annotations

import json
import os
import platform
import signal
import sys
import threading
import time
from typing import Any

from . import PROTOCOL_VERSION
from .capabilities import REGISTERED_OPERATIONS, get_device_info
from .handlers import JobCancelledError, dispatch_operation
from .protocol import JsonlWriter


class WorkerRuntime:
    def __init__(self) -> None:
        self.writer = JsonlWriter()
        self.start_time = time.monotonic()
        self._lock = threading.Lock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}
        self._shutting_down = False

    def _active_count(self) -> int:
        with self._lock:
            return len(self._cancel_events)

    def _run_request_thread(self, request_id: str, op: str, args: dict[str, Any]) -> None:
        cancel_event = self._cancel_events[request_id]
        try:
            ok, payload = dispatch_operation(
                request_id=request_id,
                op=op,
                args=args,
                writer=self.writer,
                cancel_event=cancel_event,
                start_time=self.start_time,
                active_count=self._active_count(),
            )
            if ok:
                self.writer.result(request_id, payload)
            else:
                code, message, retryable = payload
                self.writer.error(request_id, code, message, retryable=retryable)
        except JobCancelledError as exc:
            self.writer.error(request_id, "CANCELLED", str(exc), retryable=False)
        except FileNotFoundError as exc:
            self.writer.error(request_id, "FILE_NOT_FOUND", str(exc), retryable=False)
        except PermissionError:
            self.writer.error(
                request_id,
                "PERMISSION_DENIED",
                "Permission denied while reading media file.",
                retryable=False,
            )
        except ValueError as exc:
            self.writer.error(request_id, "INVALID_ARGUMENT", str(exc), retryable=False)
        except RuntimeError as exc:
            detail = " ".join(str(exc).split()).strip()[:240]
            self.writer.log("error", "worker", f"RuntimeError in op '{op}': {detail}")
            self.writer.error(
                request_id,
                "WORKER_ERROR",
                detail or f"Worker failed while running '{op}': RuntimeError",
                retryable=False,
            )
        except Exception as exc:  # noqa: BLE001
            self.writer.log("error", "worker", f"Unhandled error in op '{op}': {type(exc).__name__}")
            self.writer.error(
                request_id,
                "WORKER_ERROR",
                f"Worker failed while running '{op}': {type(exc).__name__}",
                retryable=False,
            )
        finally:
            with self._lock:
                self._cancel_events.pop(request_id, None)
                self._threads.pop(request_id, None)

    def cancel_all(self) -> None:
        with self._lock:
            events = list(self._cancel_events.values())
        for ev in events:
            ev.set()

    def handle_message(self, raw: Any) -> bool:
        """Handles one decoded JSON message. Returns False when worker should exit."""
        if not isinstance(raw, dict):
            self.writer.log("warn", "protocol", "Ignored non-object JSON message.")
            return True

        version = raw.get("v")
        msg_type = raw.get("type")
        req_id = raw.get("id")

        if version != PROTOCOL_VERSION:
            if isinstance(req_id, str) and req_id:
                self.writer.error(
                    req_id,
                    "PROTOCOL_MISMATCH",
                    f"Unsupported protocol version: {version} (expected {PROTOCOL_VERSION})",
                )
            else:
                self.writer.log("warn", "protocol", f"Ignored message with version {version}.")
            return True

        if msg_type == "shutdown":
            self._shutting_down = True
            self.cancel_all()
            if isinstance(req_id, str) and req_id:
                self.writer.result(req_id, {"shuttingDown": True})
            return False

        if msg_type == "cancel":
            target_id = raw.get("targetId")
            found = False
            if isinstance(target_id, str) and target_id:
                with self._lock:
                    event = self._cancel_events.get(target_id)
                    if event is not None:
                        event.set()
                        found = True
            if isinstance(req_id, str) and req_id:
                self.writer.result(req_id, {"targetId": target_id, "cancelled": found})
            return True

        if msg_type != "request":
            self.writer.log("warn", "protocol", f"Ignored unknown message type: {msg_type}")
            return True

        if not isinstance(req_id, str) or not req_id:
            self.writer.log("warn", "protocol", "Ignored request missing id.")
            return True

        op = raw.get("op")
        args = raw.get("args") if isinstance(raw.get("args"), dict) else {}

        if not isinstance(op, str) or op not in REGISTERED_OPERATIONS:
            self.writer.error(
                req_id,
                "UNKNOWN_OPERATION",
                f"Operation '{op}' is not registered.",
            )
            return True

        if self._shutting_down:
            self.writer.error(req_id, "SHUTTING_DOWN", "Worker is shutting down.")
            return True

        # Fast control-plane operations execute inline for immediate responsiveness.
        if op in ("handshake", "health", "capabilities"):
            try:
                ok, payload = dispatch_operation(
                    request_id=req_id,
                    op=op,
                    args=args,
                    writer=self.writer,
                    cancel_event=threading.Event(),
                    start_time=self.start_time,
                    active_count=self._active_count(),
                )
                if ok:
                    self.writer.result(req_id, payload)
                else:
                    code, message, retryable = payload
                    self.writer.error(req_id, code, message, retryable=retryable)
            except ValueError as exc:
                self.writer.error(req_id, "PROTOCOL_MISMATCH" if op == "handshake" else "INVALID_ARGUMENT", str(exc))
            return True

        # Pre-import C-extension modules on the main thread
        # to avoid Windows DLL loader/OpenMP deadlocks inside background worker threads.
        if op == "run_job" and args.get("analysisType") in ("scene_detection", "visual_analysis", "audio_analysis"):
            try:
                if args.get("analysisType") in ("scene_detection", "visual_analysis"):
                    import cv2  # noqa: F401  # type: ignore[import-not-found]
                import numpy  # noqa: F401  # type: ignore[import-not-found]
                if args.get("analysisType") == "scene_detection":
                    import scenedetect  # noqa: F401  # type: ignore[import-not-found]
            except ImportError:
                pass
        elif op == "run_job" and args.get("analysisType") == "transcription":
            try:
                import ctranslate2  # noqa: F401  # type: ignore[import-not-found]
                import faster_whisper  # noqa: F401  # type: ignore[import-not-found]
                import numpy  # noqa: F401  # type: ignore[import-not-found]
            except ImportError:
                pass

        # Data-plane operations run on a dedicated daemon thread with cancellation support.
        cancel_event = threading.Event()
        thread = threading.Thread(
            target=self._run_request_thread,
            args=(req_id, op, args),
            daemon=True,
            name=f"reelx-job-{req_id[:12]}",
        )
        with self._lock:
            if req_id in self._cancel_events:
                self.writer.error(req_id, "DUPLICATE_REQUEST_ID", "Request ID already active.")
                return True
            self._cancel_events[req_id] = cancel_event
            self._threads[req_id] = thread
        thread.start()
        return True

    def serve(self) -> int:
        self.writer.send(
            {
                "type": "ready",
                "protocolVersion": PROTOCOL_VERSION,
                "pythonVersion": platform.python_version(),
                "pid": os.getpid(),
                "operations": list(REGISTERED_OPERATIONS),
                "deviceInfo": get_device_info(),
            }
        )

        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                self.writer.log("warn", "protocol", "Ignored malformed JSON line on stdin.")
                continue

            should_continue = self.handle_message(message)
            if not should_continue:
                break

        # Ensure background jobs observe cancellation on shutdown or stdin EOF.
        self.cancel_all()
        with self._lock:
            threads = list(self._threads.values())
        for thread in threads:
            thread.join(timeout=1.0)
        return 0


def main() -> int:
    # Ensure UTF-8 stdio on Windows regardless of legacy console codepage.
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    runtime = WorkerRuntime()

    def _on_signal(_signum: int, _frame: Any) -> None:
        runtime._shutting_down = True
        runtime.cancel_all()

    for sig_name in ("SIGTERM", "SIGINT"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _on_signal)
            except (OSError, ValueError):
                pass

    return runtime.serve()


if __name__ == "__main__":
    raise SystemExit(main())
