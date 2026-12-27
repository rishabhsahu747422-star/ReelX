"""Real FFmpeg silence detection & audio intelligence engine (M12).

Design guarantees:
- Single streaming FFmpeg pass using silencedetect + ebur128 + astats filters.
- Never loads full audio files into RAM.
- Exact integer microsecond interval timestamps preserved relative to source media.
- Honest nullable metrics (never fabricates LUFS, peak, RMS, or clipping values).
- Live progress from FFmpeg -progress pipe:1 and genuine subprocess cancellation.
"""

from __future__ import annotations

import math
import os
import re
import subprocess
import threading
import time
from typing import Any

from .protocol import JsonlWriter

AUDIO_ANALYSIS_VERSION = "1.0.0"

_SILENCE_START_RE = re.compile(
    r"\[(?:Parsed_silencedetect_\d+|silencedetect@(reelx_sil|reelx_low))\s+@[^\]]+\]\s*silence_start:\s*([-+]?\d+(?:\.\d+)?)"
)
_SILENCE_END_RE = re.compile(
    r"\[(?:Parsed_silencedetect_\d+|silencedetect@(reelx_sil|reelx_low))\s+@[^\]]+\]\s*silence_end:\s*([-+]?\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*([-+]?\d+(?:\.\d+)?)"
)
_EBU_I_RE = re.compile(r"^\s*I:\s*([-+]?(?:\d+(?:\.\d+)?|inf))\s*LUFS", re.IGNORECASE)
_EBU_LRA_RE = re.compile(r"^\s*LRA:\s*([-+]?(?:\d+(?:\.\d+)?|inf))\s*LU", re.IGNORECASE)
_EBU_PEAK_RE = re.compile(r"^\s*Peak:\s*([-+]?(?:\d+(?:\.\d+)?|inf))\s*dBFS", re.IGNORECASE)
_ASTATS_PEAK_RE = re.compile(r"Peak level dB:\s*([-+]?(?:\d+(?:\.\d+)?|inf))", re.IGNORECASE)
_ASTATS_RMS_RE = re.compile(r"RMS level dB:\s*([-+]?(?:\d+(?:\.\d+)?|inf))", re.IGNORECASE)
_ASTATS_FLAT_RE = re.compile(r"Flat factor:\s*([-+]?\d+(?:\.\d+)?)", re.IGNORECASE)
_ASTATS_ABS_PEAK_COUNT_RE = re.compile(r"Abs Peak count:\s*([-+]?\d+(?:\.\d+)?)", re.IGNORECASE)
_ASTATS_SAMPLES_RE = re.compile(r"Number of samples:\s*(\d+)", re.IGNORECASE)

CLIPPING_DB_THRESHOLD = -0.05


def _parse_finite_float(raw: str | None) -> float | None:
    if raw is None:
        return None
    text = raw.strip().lower()
    if text in ("-inf", "inf", "+inf", "nan"):
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    if not math.isfinite(val):
        return None
    return round(val, 2)


def _to_int_us(seconds: float) -> int:
    if seconds <= 0.0:
        return 0
    return int(round(seconds * 1_000_000.0))


def _get_ffmpeg_version() -> str | None:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        out = subprocess.check_output(
            ["ffmpeg", "-version"],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            creationflags=creationflags,
            timeout=3,
        )
        first = out.decode("utf-8", errors="replace").splitlines()
        return first[0].strip() if first else None
    except Exception:
        return None


def _finalize_intervals(
    raw_pairs: list[tuple[int, int]],
    source_duration_us: int,
    min_duration_us: int,
    threshold_db: float,
    audio_stream_index: int,
    prefix: str,
) -> list[dict[str, Any]]:
    max_end = source_duration_us + 150_000 if source_duration_us > 0 else 0
    cleaned: list[dict[str, Any]] = []
    prev_end = 0

    for start_us, end_us in sorted(raw_pairs, key=lambda p: (p[0], p[1])):
        s = max(prev_end, max(0, start_us))
        e = end_us
        if max_end > 0:
            e = min(e, max_end)
        dur = e - s
        if dur <= 0 or dur < max(1, min_duration_us - 10_000):
            continue
        idx = len(cleaned)
        cleaned.append(
            {
                "intervalId": f"{prefix}_{idx + 1:04d}",
                "index": idx,
                "startUs": s,
                "endUs": e,
                "durationUs": dur,
                "thresholdDb": threshold_db,
                "audioStreamIndex": audio_stream_index,
            }
        )
        prev_end = e
    return cleaned


def run_audio_analysis(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Runs real FFmpeg silence detection, optional low-volume scan, and loudness/peak/RMS analysis."""
    from .handlers import JobCancelledError

    file_path = args.get("filePath")
    duration_us = int(args.get("durationUs", 0) or 0)
    settings = args.get("settings") if isinstance(args.get("settings"), dict) else {}

    if not isinstance(file_path, str) or not file_path.strip() or "\x00" in file_path:
        raise ValueError("Invalid media file path.")
    if not os.path.isfile(file_path):
        raise FileNotFoundError("Source media file does not exist.")

    audio_stream_index = max(0, int(settings.get("audioStreamIndex", 0)))
    noise_db = float(settings.get("noiseThresholdDb", -35.0))
    min_silence_ms = max(50, int(settings.get("minSilenceDurationMs", 500)))
    detect_low_vol = bool(settings.get("detectLowVolume", True))
    low_vol_db = float(settings.get("lowVolumeThresholdDb", -25.0))
    min_low_vol_ms = max(200, int(settings.get("minLowVolumeDurationMs", 2000)))

    min_silence_sec = min_silence_ms / 1000.0
    min_low_vol_sec = min_low_vol_ms / 1000.0

    filter_parts = [f"silencedetect@reelx_sil=noise={noise_db}dB:d={min_silence_sec:.3f}"]
    if detect_low_vol:
        filter_parts.append(f"silencedetect@reelx_low=noise={low_vol_db}dB:d={min_low_vol_sec:.3f}")
    filter_parts.append("ebur128=peak=true")
    filter_parts.append("astats=metadata=0:reset=0:measure_perchannel=none")
    filter_chain = ",".join(filter_parts)

    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-nostats",
        "-i",
        file_path,
        "-map",
        f"0:a:{audio_stream_index}",
        "-vn",
        "-af",
        filter_chain,
        "-progress",
        "pipe:1",
        "-f",
        "null",
        "-",
    ]

    started = time.monotonic()
    writer.progress(
        request_id,
        stage="analyzing-audio",
        percent=0.0,
        message=f"Running FFmpeg audio analysis (stream #{audio_stream_index})…",
        current_time_us=0,
    )

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
        creationflags=creationflags,
    )

    # Shared parser state populated cleanly by dedicated reader threads to prevent pipe deadlocks.
    sd_events: dict[str, list[tuple[int, int]]] = {"reelx_sil": [], "reelx_low": []}
    sd_open: dict[str, int] = {}
    in_summary = False

    integrated_lufs: float | None = None
    loudness_range_lu: float | None = None
    true_peak_db: float | None = None
    sample_peak_db: float | None = None
    rms_level_db: float | None = None
    flat_factor: float | None = None
    abs_peak_count: float | None = None
    sample_count: int | None = None
    stderr_tail: list[str] = []

    def _read_stderr() -> None:
        nonlocal in_summary, integrated_lufs, loudness_range_lu, true_peak_db
        nonlocal sample_peak_db, rms_level_db, flat_factor, abs_peak_count, sample_count
        if not proc.stderr:
            return
        for raw_line in proc.stderr:
            line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
            if len(stderr_tail) > 40:
                stderr_tail.pop(0)
            stderr_tail.append(line)

            m_start = _SILENCE_START_RE.search(line)
            if m_start:
                label = m_start.group(1) or "reelx_sil"
                sd_open[label] = _to_int_us(float(m_start.group(2)))
                continue

            m_end = _SILENCE_END_RE.search(line)
            if m_end:
                label = m_end.group(1) or "reelx_sil"
                end_us = _to_int_us(float(m_end.group(2)))
                dur_us = _to_int_us(float(m_end.group(3)))
                start_us = sd_open.pop(label, max(0, end_us - dur_us))
                sd_events.setdefault(label, []).append((start_us, end_us))
                continue

            if "Summary:" in line:
                in_summary = True
                continue

            if in_summary:
                m_i = _EBU_I_RE.match(line)
                if m_i:
                    integrated_lufs = _parse_finite_float(m_i.group(1))
                    continue
                m_lra = _EBU_LRA_RE.match(line)
                if m_lra:
                    loudness_range_lu = _parse_finite_float(m_lra.group(1))
                    continue
                m_tp = _EBU_PEAK_RE.match(line)
                if m_tp:
                    true_peak_db = _parse_finite_float(m_tp.group(1))
                    continue

            m_peak = _ASTATS_PEAK_RE.search(line)
            if m_peak:
                sample_peak_db = _parse_finite_float(m_peak.group(1))
                continue
            m_rms = _ASTATS_RMS_RE.search(line)
            if m_rms:
                rms_level_db = _parse_finite_float(m_rms.group(1))
                continue
            m_flat = _ASTATS_FLAT_RE.search(line)
            if m_flat:
                flat_factor = _parse_finite_float(m_flat.group(1))
                continue
            m_pc = _ASTATS_ABS_PEAK_COUNT_RE.search(line)
            if m_pc:
                abs_peak_count = _parse_finite_float(m_pc.group(1))
                continue
            m_sc = _ASTATS_SAMPLES_RE.search(line)
            if m_sc:
                sample_count = int(m_sc.group(1))

    def _read_stdout_progress() -> None:
        if not proc.stdout:
            return
        last_emit = 0.0
        for raw_line in proc.stdout:
            if cancel_event.is_set():
                return
            line = raw_line.decode("utf-8", errors="replace").strip()
            if line.startswith("out_time_us="):
                raw_val = line.split("=", 1)[1].strip()
                if raw_val.isdigit():
                    out_us = int(raw_val)
                    now = time.monotonic()
                    if duration_us > 0 and now - last_emit >= 0.12:
                        last_emit = now
                        pct = min(99.0, (out_us / float(duration_us)) * 100.0)
                        writer.progress(
                            request_id,
                            stage="analyzing-audio",
                            percent=pct,
                            message=f"Scanning audio ({out_us // 1_000_000}s / {duration_us // 1_000_000}s)",
                            current_time_us=out_us,
                            processed_units=out_us,
                            total_units=duration_us,
                        )

    t_err = threading.Thread(target=_read_stderr, daemon=True)
    t_out = threading.Thread(target=_read_stdout_progress, daemon=True)
    t_err.start()
    t_out.start()

    try:
        while proc.poll() is None:
            if cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=1.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                raise JobCancelledError("Audio analysis cancelled.")
            time.sleep(0.05)

        t_err.join(timeout=3.0)
        t_out.join(timeout=3.0)

        if proc.returncode != 0:
            err_summary = " | ".join(stderr_tail[-4:]) or f"FFmpeg exited with code {proc.returncode}."
            if "matches no streams" in err_summary or "does not contain any stream" in err_summary:
                raise ValueError(f"Audio stream #{audio_stream_index} was not found in the source file.")
            raise RuntimeError(err_summary)
    finally:
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()

    # Close any trailing silence open at EOF cleanly at duration_us.
    for label, open_start_us in list(sd_open.items()):
        if duration_us > open_start_us:
            sd_events.setdefault(label, []).append((open_start_us, duration_us))

    silence_intervals = _finalize_intervals(
        sd_events.get("reelx_sil", []),
        source_duration_us=duration_us,
        min_duration_us=min_silence_ms * 1000,
        threshold_db=noise_db,
        audio_stream_index=audio_stream_index,
        prefix="sil",
    )

    low_volume_intervals = (
        _finalize_intervals(
            sd_events.get("reelx_low", []),
            source_duration_us=duration_us,
            min_duration_us=min_low_vol_ms * 1000,
            threshold_db=low_vol_db,
            audio_stream_index=audio_stream_index,
            prefix="low",
        )
        if detect_low_vol
        else []
    )

    total_silence_us = sum(iv["durationUs"] for iv in silence_intervals)
    crest_factor_db: float | None = None
    if sample_peak_db is not None and rms_level_db is not None:
        crest_factor_db = round(sample_peak_db - rms_level_db, 2)

    clipping_detected = (
        (sample_peak_db is not None and sample_peak_db >= CLIPPING_DB_THRESHOLD)
        or (true_peak_db is not None and true_peak_db >= CLIPPING_DB_THRESHOLD)
    )
    clipped_sample_count: int | None = None
    if sample_peak_db is not None:
        if sample_peak_db >= CLIPPING_DB_THRESHOLD and abs_peak_count is not None:
            clipped_sample_count = int(round(abs_peak_count))
        else:
            clipped_sample_count = 0

    notes: list[str] = []
    if integrated_lufs is None or rms_level_db is None:
        notes.append("Source audio is silent or too short for some loudness/RMS metrics.")
    if clipping_detected:
        notes.append("Digital or inter-sample clipping detected (peak >= -0.05 dBFS).")
    if not silence_intervals:
        notes.append("No silence intervals matched the configured threshold and minimum duration.")

    # Optional audio metadata injected cleanly by AnalysisJobQueue if passed.
    sample_rate = args.get("audioSampleRate")
    channels = args.get("audioChannels")
    codec_name = args.get("audioCodecName")

    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
    return {
        "analyzerId": "reelx.audio_analysis",
        "analyzerVersion": AUDIO_ANALYSIS_VERSION,
        "ffmpegVersion": _get_ffmpeg_version(),
        "audioStreamIndex": audio_stream_index,
        "durationUs": duration_us,
        "sampleRate": int(sample_rate) if isinstance(sample_rate, int) and sample_rate > 0 else None,
        "channels": int(channels) if isinstance(channels, int) and channels > 0 else None,
        "codecName": str(codec_name) if isinstance(codec_name, str) and codec_name else None,
        "noiseThresholdDb": noise_db,
        "minSilenceDurationMs": min_silence_ms,
        "lowVolumeThresholdDb": low_vol_db if detect_low_vol else None,
        "minLowVolumeDurationMs": min_low_vol_ms if detect_low_vol else None,
        "metrics": {
            "integratedLufs": integrated_lufs,
            "loudnessRangeLu": loudness_range_lu,
            "truePeakDb": true_peak_db,
            "samplePeakDb": sample_peak_db,
            "rmsLevelDb": rms_level_db,
            "crestFactorDb": crest_factor_db,
            "flatFactor": flat_factor,
            "sampleCount": sample_count,
            "clippingDetected": clipping_detected,
            "clippedSampleCount": clipped_sample_count,
        },
        "silenceIntervals": silence_intervals,
        "lowVolumeIntervals": low_volume_intervals,
        "totalSilenceDurationUs": total_silence_us,
        "elapsedMs": elapsed_ms,
        "notes": notes,
    }
