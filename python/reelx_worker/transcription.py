"""Local faster-whisper speech transcription & user-controlled model management (M11).

Design guarantees:
- Zero automatic model downloads on startup.
- Explicit streaming download with real byte progress, cancellation, and file validation.
- Chunked FFmpeg WAV extraction (10 min chunks, 4s overlap) keeps RAM bounded on long recordings.
- Exact source microsecond timestamps preserved across chunk offsets.
- Transparent CUDA detection & explicit CPU fallback messaging (never silent).
- Releases WhisperModel and temporary WAV files cleanly in finally blocks.
"""

from __future__ import annotations

import ctypes
import gc
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from typing import Any

from .protocol import JsonlWriter

TRANSCRIPTION_VERSION = "1.0.0"

WHISPER_REPOS: dict[str, str] = {
    "tiny": "Systran/faster-whisper-tiny",
    "base": "Systran/faster-whisper-base",
    "small": "Systran/faster-whisper-small",
    "medium": "Systran/faster-whisper-medium",
}

REQUIRED_MODEL_FILES = ("config.json", "model.bin", "tokenizer.json")
VOCAB_CANDIDATE_FILES = ("vocabulary.txt", "vocabulary.json")

CHUNK_DURATION_SEC = 600.0  # 10 minutes per extracted WAV chunk
CHUNK_OVERLAP_SEC = 4.0     # 4s overlap to preserve words straddling chunk borders

_CUDA_POISONED = False
_DLL_DIRS_REGISTERED = False


def _register_nvidia_pip_dll_dirs() -> None:
    """Adds pip-installed nvidia/*/bin directories on Windows if present (no-op otherwise)."""
    global _DLL_DIRS_REGISTERED
    if _DLL_DIRS_REGISTERED or sys.platform != "win32" or not hasattr(os, "add_dll_directory"):
        return
    _DLL_DIRS_REGISTERED = True
    try:
        import site

        roots: list[str] = []
        try:
            roots.extend(site.getsitepackages())
        except Exception:
            pass
        try:
            user_site = site.getusersitepackages()
            if isinstance(user_site, str):
                roots.append(user_site)
        except Exception:
            pass
        for root in roots:
            nvidia_dir = os.path.join(root, "nvidia")
            if not os.path.isdir(nvidia_dir):
                continue
            for entry in os.listdir(nvidia_dir):
                bin_dir = os.path.join(nvidia_dir, entry, "bin")
                if os.path.isdir(bin_dir):
                    try:
                        os.add_dll_directory(bin_dir)
                    except OSError:
                        pass
    except Exception:
        pass


def probe_cuda_runtime() -> tuple[bool, str | None]:
    """Checks whether CUDA 12 runtime DLLs required by CTranslate2 can actually be loaded.

    Prevents initializing CTranslate2 on CUDA when only the GPU driver is present without
    cuBLAS (which otherwise throws RuntimeError: cublas64_12.dll missing on transcribe and
    can poison CTranslate2's loader state so subsequent CUDA retries deadlock in-process).
    """
    if _CUDA_POISONED:
        return False, "CUDA runtime failed earlier in this worker session; using CPU fallback."

    _register_nvidia_pip_dll_dirs()

    libs: tuple[str, ...]
    if sys.platform == "win32":
        libs = ("cublas64_12.dll", "cublasLt64_12.dll")
    elif sys.platform.startswith("linux"):
        libs = ("libcublas.so.12",)
    else:
        return False, "CUDA is not supported on this platform."

    for lib_name in libs:
        try:
            ctypes.CDLL(lib_name)
        except OSError:
            return (
                False,
                f"CUDA runtime library '{lib_name}' is not installed or cannot be loaded.",
            )
    return True, None


def _is_cuda_runtime_error(message: str) -> bool:
    low = message.lower()
    return any(
        token in low
        for token in (
            "cuda",
            "cublas",
            "cudnn",
            "nvcuda",
            "libcudart",
            "out of memory",
            "cannot be loaded",
        )
    )


def _to_int_us(seconds: float) -> int:
    if seconds <= 0.0:
        return 0
    return int(round(seconds * 1_000_000.0))


def _normalize_token(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]+", "", text.lower())).strip()


def validate_model_directory(model_dir: str) -> tuple[bool, str | None, int]:
    """Validates a local CTranslate2 faster-whisper model directory."""
    if not os.path.isdir(model_dir):
        return False, "Model directory does not exist.", 0

    total_bytes = 0
    for name in REQUIRED_MODEL_FILES:
        file_path = os.path.join(model_dir, name)
        if not os.path.isfile(file_path):
            return False, f"Missing required model file: {name}", 0
        size = os.path.getsize(file_path)
        if size == 0:
            return False, f"Model file is empty: {name}", 0
        total_bytes += size

    has_vocab = False
    for name in VOCAB_CANDIDATE_FILES:
        file_path = os.path.join(model_dir, name)
        if os.path.isfile(file_path) and os.path.getsize(file_path) > 0:
            total_bytes += os.path.getsize(file_path)
            has_vocab = True

    if not has_vocab:
        return False, "Missing vocabulary file (vocabulary.txt or vocabulary.json).", 0

    return True, None, total_bytes


def download_whisper_model(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Explicit user-initiated streaming download of a faster-whisper model from Hugging Face."""
    from .handlers import JobCancelledError

    model_size = str(args.get("modelSize", ""))
    target_dir = args.get("targetDir")
    if model_size not in WHISPER_REPOS:
        raise ValueError(f"Unsupported Whisper model size: {model_size}")
    if not isinstance(target_dir, str) or not target_dir.strip() or "\x00" in target_dir:
        raise ValueError("Invalid targetDir for model download.")

    repo_id = WHISPER_REPOS[model_size]
    staging_dir = f"{target_dir}.downloading"
    os.makedirs(os.path.dirname(target_dir), exist_ok=True)
    if os.path.isdir(staging_dir):
        shutil.rmtree(staging_dir, ignore_errors=True)
    os.makedirs(staging_dir, exist_ok=True)

    # Probe exact vocabulary filename in the repo (faster-whisper models use vocabulary.txt).
    files_to_fetch = list(REQUIRED_MODEL_FILES) + ["vocabulary.txt"]

    try:
        # Step 1: Collect Content-Length headers for honest total byte progress.
        file_sizes: dict[str, int] = {}
        total_expected_bytes = 0
        for name in files_to_fetch:
            if cancel_event.is_set():
                raise JobCancelledError("Model download cancelled.")
            url = f"https://huggingface.co/{repo_id}/resolve/main/{name}"
            req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "ReelX/0.1"})
            try:
                with urllib.request.urlopen(req, timeout=20) as resp:
                    length = resp.headers.get("Content-Length")
                    if length and length.isdigit():
                        sz = int(length)
                        file_sizes[name] = sz
                        total_expected_bytes += sz
            except Exception:
                # Fallback if HEAD doesn't return Content-Length.
                pass

        downloaded_total = 0
        last_emit = 0.0

        for name in files_to_fetch:
            if cancel_event.is_set():
                raise JobCancelledError("Model download cancelled.")

            url = f"https://huggingface.co/{repo_id}/resolve/main/{name}"
            dest = os.path.join(staging_dir, name)
            req = urllib.request.Request(url, headers={"User-Agent": "ReelX/0.1"})

            with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as out:
                if name not in file_sizes:
                    cl = resp.headers.get("Content-Length")
                    if cl and cl.isdigit():
                        file_sizes[name] = int(cl)
                        total_expected_bytes += int(cl)

                while True:
                    if cancel_event.is_set():
                        raise JobCancelledError("Model download cancelled.")
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    downloaded_total += len(chunk)

                    now = time.monotonic()
                    if now - last_emit >= 0.15:
                        last_emit = now
                        pct = (
                            min(99.0, (downloaded_total / float(total_expected_bytes)) * 100.0)
                            if total_expected_bytes > 0
                            else 0.0
                        )
                        writer.progress(
                            request_id,
                            stage="downloading",
                            percent=pct,
                            message=f"Downloading {name} ({downloaded_total // (1024 * 1024)} MB)",
                            processed_units=downloaded_total,
                            total_units=total_expected_bytes if total_expected_bytes > 0 else None,
                        )

        writer.progress(
            request_id,
            stage="validating",
            percent=99.5,
            message="Validating downloaded model files…",
            processed_units=downloaded_total,
            total_units=downloaded_total,
        )

        valid, err_msg, disk_bytes = validate_model_directory(staging_dir)
        if not valid:
            raise RuntimeError(f"Downloaded model validation failed: {err_msg}")

        if os.path.isdir(target_dir):
            shutil.rmtree(target_dir, ignore_errors=True)
        os.replace(staging_dir, target_dir)

        return {
            "modelSize": model_size,
            "repoId": repo_id,
            "localPath": target_dir,
            "diskSizeBytes": disk_bytes,
            "valid": True,
        }
    except Exception:
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise


def _extract_audio_chunk(
    input_path: str,
    audio_stream_index: int,
    start_sec: float,
    duration_sec: float,
    output_wav: str,
    cancel_event: threading.Event,
    ffmpeg_bin: str = "ffmpeg",
) -> None:
    """Extracts a bounded mono 16 kHz PCM WAV chunk via FFmpeg with cancellation."""
    from .handlers import JobCancelledError

    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        f"{start_sec:.3f}",
        "-t",
        f"{duration_sec:.3f}",
        "-i",
        input_path,
        "-map",
        f"0:a:{audio_stream_index}",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        output_wav,
    ]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        shell=False,
        creationflags=creationflags,
    )
    stderr_chunks: list[bytes] = []

    def _drain_stderr() -> None:
        if proc.stderr is not None:
            stderr_chunks.append(proc.stderr.read())

    err_thread = threading.Thread(target=_drain_stderr, daemon=True)
    err_thread.start()
    try:
        while proc.poll() is None:
            if cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=1.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    try:
                        proc.wait(timeout=2.0)
                    except subprocess.TimeoutExpired:
                        pass
                raise JobCancelledError("Transcription cancelled during audio extraction.")
            time.sleep(0.05)

        err_thread.join(timeout=2.0)
        if proc.returncode != 0:
            err_text = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()
            if "does not contain any stream" in err_text or "matches no streams" in err_text:
                raise ValueError(f"Audio stream #{audio_stream_index} was not found in the source file.")
            raise RuntimeError(err_text or f"FFmpeg audio extraction failed (code {proc.returncode}).")
    finally:
        if proc.stderr:
            try:
                proc.stderr.close()
            except OSError:
                pass


def _resolve_device_and_compute(
    requested_device: str,
    requested_compute: str,
) -> tuple[str, str, str | None]:
    """Resolves actual device and compute type cleanly without silent mismatches."""
    import ctranslate2  # type: ignore[import-not-found]

    cuda_count = 0
    try:
        cuda_count = int(ctranslate2.get_cuda_device_count())
    except Exception:
        cuda_count = 0

    cpu_supported = set()
    cuda_supported = set()
    try:
        cpu_supported = set(ctranslate2.get_supported_compute_types("cpu"))
    except Exception:
        cpu_supported = {"int8", "float32"}
    if cuda_count > 0:
        try:
            cuda_supported = set(ctranslate2.get_supported_compute_types("cuda"))
        except Exception:
            cuda_supported = set()

    if requested_device == "cuda":
        if cuda_count <= 0:
            raise RuntimeError("CUDA was explicitly requested, but no compatible CUDA GPU was detected.")
        runtime_ok, runtime_err = probe_cuda_runtime()
        if not runtime_ok:
            raise RuntimeError(
                f"{runtime_err} Install CUDA 12 runtime / nvidia-cublas-cu12 or switch Device to Auto or CPU."
            )
        compute = requested_compute if requested_compute != "auto" else (
            "float16" if "float16" in cuda_supported else "int8_float16" if "int8_float16" in cuda_supported else "int8"
        )
        if cuda_supported and compute not in cuda_supported:
            raise RuntimeError(f"CUDA compute type '{compute}' is not supported on this GPU ({sorted(cuda_supported)}).")
        return "cuda", compute, None

    if requested_device == "cpu":
        compute = requested_compute if requested_compute != "auto" else (
            "int8" if "int8" in cpu_supported else "float32"
        )
        if cpu_supported and compute not in cpu_supported:
            raise RuntimeError(f"CPU compute type '{compute}' is not supported ({sorted(cpu_supported)}).")
        return "cpu", compute, None

    # Auto mode: prefer CUDA ONLY when both device and CUDA 12 runtime DLLs are actually loadable.
    if cuda_count > 0 and cuda_supported:
        runtime_ok, runtime_err = probe_cuda_runtime()
        if runtime_ok:
            compute = (
                requested_compute
                if requested_compute != "auto" and requested_compute in cuda_supported
                else ("int8_float16" if "int8_float16" in cuda_supported else "float16" if "float16" in cuda_supported else "int8")
            )
            return "cuda", compute, None
        compute = (
            requested_compute
            if requested_compute != "auto" and requested_compute in cpu_supported
            else ("int8" if "int8" in cpu_supported else "float32")
        )
        return "cpu", compute, f"{runtime_err} Using CPU {compute} fallback."

    compute = (
        requested_compute
        if requested_compute != "auto" and requested_compute in cpu_supported
        else ("int8" if "int8" in cpu_supported else "float32")
    )
    return "cpu", compute, "CUDA not available; using CPU fallback."


def _merge_chunk_segments(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
    overlap_boundary_us: int,
) -> list[dict[str, Any]]:
    if not existing:
        return list(incoming)
    merged = list(existing)
    for candidate in incoming:
        is_dup = False
        cand_norm = _normalize_token(candidate["text"])
        for prev in merged:
            if prev["endUs"] < overlap_boundary_us - 500_000:
                continue
            overlap_start = max(prev["startUs"], candidate["startUs"])
            overlap_end = min(prev["endUs"], candidate["endUs"])
            if overlap_end > overlap_start and cand_norm and _normalize_token(prev["text"]) == cand_norm:
                is_dup = True
                break
        if not is_dup:
            merged.append(candidate)
    merged.sort(key=lambda s: (s["startUs"], s["endUs"]))
    return merged


def run_transcription(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Runs local faster-whisper transcription across the full media duration in bounded chunks."""
    from .handlers import JobCancelledError

    file_path = args.get("filePath")
    model_path = args.get("modelPath")
    ffmpeg_bin = str(args.get("ffmpegPath") or "ffmpeg")
    duration_us = int(args.get("durationUs", 0) or 0)
    settings = args.get("settings") if isinstance(args.get("settings"), dict) else {}

    if not isinstance(file_path, str) or not file_path.strip() or "\x00" in file_path:
        raise ValueError("Invalid media file path.")
    if not os.path.isfile(file_path):
        raise FileNotFoundError("Source media file does not exist.")

    model_size = str(settings.get("modelSize", "base"))
    if model_size not in WHISPER_REPOS:
        raise ValueError(f"Unsupported model size: {model_size}")
    repo_id = WHISPER_REPOS[model_size]

    if not isinstance(model_path, str) or not os.path.isdir(model_path):
        raise FileNotFoundError(
            f"Whisper model '{model_size}' is not installed locally. Download it from the Transcript tab first."
        )

    valid_model, model_err, _ = validate_model_directory(model_path)
    if not valid_model:
        raise RuntimeError(f"Whisper model '{model_size}' failed validation: {model_err}")

    requested_language = str(settings.get("language", "auto"))
    is_hinglish = requested_language == "hinglish"
    language_arg = None if requested_language in ("auto", "hinglish") else requested_language
    initial_prompt = (
        "This audio mixes Hindi and English (Hinglish). Transcribe naturally using Hindi or Romanized English words as spoken."
        if is_hinglish
        else None
    )
    audio_stream_index = max(0, int(settings.get("audioStreamIndex", 0)))
    requested_device = str(settings.get("device", "auto"))
    requested_compute = str(settings.get("computeType", "auto"))
    word_timestamps = bool(settings.get("wordTimestamps", False))
    vad_filter = bool(settings.get("vadFilter", True))

    import faster_whisper  # type: ignore[import-not-found]
    from faster_whisper import WhisperModel  # type: ignore[import-not-found]

    engine_version = getattr(faster_whisper, "__version__", "unknown")
    started = time.monotonic()

    actual_device, actual_compute, fallback_reason = _resolve_device_and_compute(
        requested_device, requested_compute
    )

    writer.progress(
        request_id,
        stage="loading-model",
        percent=1.0,
        message=f"Loading {model_size} model on {actual_device.upper()} ({actual_compute})…"
        + (f" [{fallback_reason}]" if fallback_reason else ""),
    )

    model: Any = None
    temp_dir = tempfile.mkdtemp(prefix="reelx-asr-")
    try:
        try:
            model = WhisperModel(
                model_path,
                device=actual_device,
                compute_type=actual_compute,
                local_files_only=True,
            )
        except Exception as exc:
            global _CUDA_POISONED
            msg = str(exc)
            is_cuda_err = _is_cuda_runtime_error(msg)
            if requested_device == "auto" and actual_device == "cuda" and is_cuda_err:
                _CUDA_POISONED = True
                # Explicit transparent fallback to CPU when auto-selected CUDA fails.
                fallback_reason = f"CUDA failed ({type(exc).__name__}); switched to CPU int8 fallback."
                actual_device = "cpu"
                actual_compute = "int8"
                writer.progress(
                    request_id,
                    stage="loading-model",
                    percent=2.0,
                    message=fallback_reason,
                )
                model = WhisperModel(
                    model_path,
                    device="cpu",
                    compute_type="int8",
                    local_files_only=True,
                )
            elif is_cuda_err:
                _CUDA_POISONED = True
                raise RuntimeError(f"CUDA_ERROR: {msg}") from exc
            else:
                raise

        if cancel_event.is_set():
            raise JobCancelledError("Transcription cancelled.")

        total_duration_sec = max(0.001, duration_us / 1_000_000.0) if duration_us > 0 else CHUNK_DURATION_SEC
        # Build chunk windows (full duration, zero artificial short-duration cap!).
        chunks: list[tuple[float, float]] = []
        if duration_us <= 0 or total_duration_sec <= CHUNK_DURATION_SEC:
            chunks.append((0.0, total_duration_sec + 5.0))
        else:
            cursor = 0.0
            while cursor < total_duration_sec:
                chunk_len = min(CHUNK_DURATION_SEC + CHUNK_OVERLAP_SEC, (total_duration_sec - cursor) + 0.5)
                chunks.append((cursor, chunk_len))
                if cursor + CHUNK_DURATION_SEC >= total_duration_sec:
                    break
                cursor += CHUNK_DURATION_SEC

        all_segments: list[dict[str, Any]] = []
        detected_language: str | None = language_arg
        language_prob: float | None = 1.0 if language_arg else None
        lang_votes: dict[str, float] = {}
        lang_prob_samples: dict[str, list[float]] = {}
        warning: str | None = None

        for chunk_idx, (chunk_start_sec, chunk_len_sec) in enumerate(chunks):
            if cancel_event.is_set():
                raise JobCancelledError("Transcription cancelled.")

            wav_path = os.path.join(temp_dir, f"chunk_{chunk_idx:04d}.wav")
            writer.progress(
                request_id,
                stage="extracting-audio",
                percent=min(98.0, (chunk_start_sec / total_duration_sec) * 100.0),
                message=f"Extracting audio chunk {chunk_idx + 1}/{len(chunks)} (stream #{audio_stream_index})…",
                current_time_us=_to_int_us(chunk_start_sec),
            )
            _extract_audio_chunk(
                input_path=file_path,
                audio_stream_index=audio_stream_index,
                start_sec=chunk_start_sec,
                duration_sec=chunk_len_sec,
                output_wav=wav_path,
                cancel_event=cancel_event,
                ffmpeg_bin=ffmpeg_bin,
            )

            base_pct = max(1.0, min(98.0, (chunk_start_sec / total_duration_sec) * 100.0))
            writer.progress(
                request_id,
                stage="transcribing",
                percent=base_pct,
                message=(
                    f"Analyzing speech in chunk {chunk_idx + 1}/{len(chunks)} "
                    f"on {actual_device.upper()} ({actual_compute})…"
                ),
                current_time_us=_to_int_us(chunk_start_sec),
            )

            try:
                seg_gen, info = model.transcribe(
                    wav_path,
                    language=language_arg,
                    task="transcribe",
                    word_timestamps=word_timestamps,
                    vad_filter=vad_filter,
                    beam_size=5,
                    **(dict(initial_prompt=initial_prompt) if initial_prompt else {}),
                )
            except Exception as exc:
                msg = str(exc)
                if _is_cuda_runtime_error(msg):
                    _CUDA_POISONED = True
                    if requested_device == "auto" and actual_device == "cuda":
                        fallback_reason = (
                            f"CUDA failed during transcription ({msg}); switched to CPU int8 fallback."
                        )
                        actual_device = "cpu"
                        actual_compute = "int8"
                        writer.progress(
                            request_id,
                            stage="loading-model",
                            percent=base_pct,
                            message=fallback_reason,
                            current_time_us=_to_int_us(chunk_start_sec),
                        )
                        del model
                        gc.collect()
                        model = WhisperModel(
                            model_path,
                            device="cpu",
                            compute_type="int8",
                            local_files_only=True,
                        )
                        seg_gen, info = model.transcribe(
                            wav_path,
                            language=language_arg,
                            task="transcribe",
                            word_timestamps=word_timestamps,
                            vad_filter=vad_filter,
                            beam_size=5,
                            **(dict(initial_prompt=initial_prompt) if initial_prompt else {}),
                        )
                    else:
                        raise RuntimeError(
                            f"CUDA_ERROR: {msg}. Install CUDA 12 runtime / nvidia-cublas-cu12 or switch Device to Auto or CPU."
                        ) from exc
                else:
                    raise

            chunk_lang = language_arg or getattr(info, "language", None)
            chunk_prob = getattr(info, "language_probability", None)
            if language_arg is None and isinstance(chunk_lang, str) and chunk_lang:
                weight = max(1.0, chunk_len_sec)
                lang_votes[chunk_lang] = lang_votes.get(chunk_lang, 0.0) + weight
                if isinstance(chunk_prob, (int, float)):
                    lang_prob_samples.setdefault(chunk_lang, []).append(float(chunk_prob))
                dominant = max(lang_votes.items(), key=lambda kv: kv[1])[0]
                detected_language = "hinglish" if is_hinglish else dominant
                probs = lang_prob_samples.get(dominant, [])
                language_prob = round(sum(probs) / len(probs), 4) if probs else None
            elif is_hinglish:
                detected_language = "hinglish"

            writer.progress(
                request_id,
                stage="transcribing",
                percent=max(base_pct, 1.5),
                message=(
                    f"Transcribing chunk {chunk_idx + 1}/{len(chunks)} "
                    f"(lang={detected_language or 'auto'}, {actual_device.upper()}/{actual_compute})…"
                ),
                current_time_us=_to_int_us(chunk_start_sec),
            )

            chunk_offset_us = _to_int_us(chunk_start_sec)
            chunk_segments: list[dict[str, Any]] = []

            for seg in seg_gen:
                if cancel_event.is_set():
                    raise JobCancelledError("Transcription cancelled.")

                text = (getattr(seg, "text", "") or "").strip()
                if not text:
                    continue

                seg_start_us = chunk_offset_us + _to_int_us(float(seg.start))
                seg_end_us = chunk_offset_us + _to_int_us(float(seg.end))
                if duration_us > 0:
                    seg_end_us = min(seg_end_us, duration_us)
                if seg_end_us <= seg_start_us:
                    seg_end_us = seg_start_us + 1000

                entry: dict[str, Any] = {
                    "segmentId": f"seg_tmp_{len(all_segments) + len(chunk_segments)}",
                    "index": 0,
                    "startUs": seg_start_us,
                    "endUs": seg_end_us,
                    "text": text,
                    "language": "hinglish" if is_hinglish else (chunk_lang or detected_language),
                }

                if word_timestamps and getattr(seg, "words", None):
                    words_out = []
                    for w in seg.words:
                        w_text = (getattr(w, "word", "") or "").strip()
                        if not w_text:
                            continue
                        w_start = chunk_offset_us + _to_int_us(float(w.start))
                        w_end = max(w_start, chunk_offset_us + _to_int_us(float(w.end)))
                        words_out.append({"startUs": w_start, "endUs": w_end, "word": w_text})
                    if words_out:
                        entry["words"] = words_out

                chunk_segments.append(entry)

                abs_pos_sec = chunk_start_sec + float(seg.end)
                pct = min(99.0, max(2.0, (abs_pos_sec / total_duration_sec) * 100.0))
                writer.progress(
                    request_id,
                    stage="transcribing",
                    percent=pct,
                    message=f"Transcribing ({int(abs_pos_sec)}s / {int(total_duration_sec)}s)",
                    current_time_us=_to_int_us(abs_pos_sec),
                )

            all_segments = _merge_chunk_segments(
                all_segments,
                chunk_segments,
                chunk_offset_us,
            )

            # Remove processed chunk WAV immediately to minimize temp disk usage.
            try:
                os.unlink(wav_path)
            except OSError:
                pass

        # Assign stable chronological IDs and indices.
        for idx, seg in enumerate(all_segments):
            seg["segmentId"] = f"seg_{idx + 1:05d}"
            seg["index"] = idx

        if not all_segments:
            warning = "No intelligible speech was detected in the selected audio stream."

        elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
        return {
            "analyzerId": "reelx.transcription",
            "analyzerVersion": TRANSCRIPTION_VERSION,
            "engineVersion": engine_version,
            "modelSize": model_size,
            "modelRepoId": repo_id,
            "requestedLanguage": requested_language,
            "detectedLanguage": detected_language,
            "languageProbability": language_prob,
            "audioStreamIndex": audio_stream_index,
            "requestedDevice": requested_device,
            "actualDevice": actual_device,
            "actualComputeType": actual_compute,
            "fallbackReason": fallback_reason,
            "sourceDurationUs": duration_us,
            "chunkCount": len(chunks),
            "wordTimestamps": word_timestamps,
            "vadFilter": vad_filter,
            "elapsedMs": elapsed_ms,
            "segments": all_segments,
            "warning": warning,
        }
    finally:
        if model is not None:
            del model
        gc.collect()
        shutil.rmtree(temp_dir, ignore_errors=True)
