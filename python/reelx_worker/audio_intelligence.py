"""Real FFmpeg silence detection & audio intelligence engine (M12).

Design guarantees:
- Streaming FFmpeg analysis; older builds with unnamed filter logs use separate audio-only threshold passes.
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

AUDIO_ANALYSIS_VERSION = "1.1.1"
RHYTHM_SAMPLE_RATE = 8000
RHYTHM_HOP_SAMPLES = 160  # 20 ms hop (50 Hz envelope)
RHYTHM_MIN_BPM = 60.0
RHYTHM_MAX_BPM = 200.0
RHYTHM_CONFIDENCE_MIN = 0.30
MAX_CURVE_POINTS = 400
MAX_EVENT_TIMESTAMPS = 2000

_SILENCE_START_RE = re.compile(
    r"\[(?:Parsed_silencedetect_\d+|silencedetect|silencedetect@(reelx_sil|reelx_low))\s+@[^\]]+\]\s*silence_start:\s*([-+]?\d+(?:\.\d+)?)"
)
_SILENCE_END_RE = re.compile(
    r"\[(?:Parsed_silencedetect_\d+|silencedetect|silencedetect@(reelx_sil|reelx_low))\s+@[^\]]+\]\s*silence_end:\s*([-+]?\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*([-+]?\d+(?:\.\d+)?)"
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


def _get_ffmpeg_version(ffmpeg_bin: str = "ffmpeg") -> str | None:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        out = subprocess.check_output(
            [ffmpeg_bin, "-version"],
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


def _collect_single_threshold(
    ffmpeg_bin: str,
    file_path: str,
    audio_stream_index: int,
    threshold_db: float,
    minimum_sec: float,
    duration_us: int,
    cancel_event: threading.Event,
) -> list[tuple[int, int]]:
    """Recover exact threshold-specific intervals on FFmpeg versions whose
    silencedetect messages omit the named filter instance. Audio-only, streaming.
    """
    from .handlers import JobCancelledError
    cmd = [
        ffmpeg_bin, "-hide_banner", "-nostats", "-i", file_path,
        "-map", f"0:a:{audio_stream_index}", "-vn",
        "-af", f"silencedetect=noise={threshold_db}dB:d={minimum_sec:.3f}",
        "-f", "null", "-",
    ]
    proc = subprocess.Popen(
        cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE, shell=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    events: list[tuple[int, int]] = []
    open_start: int | None = None
    tail: list[str] = []

    def read_events() -> None:
        nonlocal open_start
        if proc.stderr is None:
            return
        for raw in proc.stderr:
            line = raw.decode("utf-8", errors="replace").strip()
            tail.append(line)
            if len(tail) > 5:
                tail.pop(0)
            start = _SILENCE_START_RE.search(line)
            if start:
                open_start = _to_int_us(float(start.group(2)))
            end = _SILENCE_END_RE.search(line)
            if end:
                end_us = _to_int_us(float(end.group(2)))
                dur_us = _to_int_us(float(end.group(3)))
                events.append((open_start if open_start is not None else max(0, end_us - dur_us), end_us))
                open_start = None

    reader = threading.Thread(target=read_events, daemon=True)
    reader.start()
    try:
        while proc.poll() is None:
            if cancel_event.is_set():
                raise JobCancelledError("Audio threshold analysis cancelled.")
            time.sleep(0.05)
        reader.join(timeout=3.0)
        if reader.is_alive():
            raise RuntimeError("FFmpeg silence event reader did not finish.")
        if proc.returncode != 0:
            raise RuntimeError(" | ".join(tail) or "FFmpeg threshold analysis failed.")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        reader.join(timeout=1.5)
        if proc.stderr:
            proc.stderr.close()

    if open_start is not None and open_start < duration_us:
        events.append((open_start, duration_us))
    return events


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


def _analyze_rhythm_numpy(
    request_id: str,
    file_path: str,
    audio_stream_index: int,
    duration_us: int,
    silence_ratio: float,
    writer: JsonlWriter,
    cancel_event: threading.Event,
    ffmpeg_bin: str = "ffmpeg",
) -> dict[str, Any]:
    """Bounded-memory FFmpeg PCM -> NumPy RMS energy curve, onsets, BPM & beat grid.

    Never imports librosa or torch. Returns honest null BPM / empty beat grid on silence,
    ambient noise, steady tones, or low autocorrelation confidence.
    """
    import numpy as np  # type: ignore[import-not-found]
    from .handlers import JobCancelledError

    writer.progress(
        request_id,
        stage="analyzing-rhythm",
        percent=92.0,
        message="Extracting bounded PCM energy envelope and beat candidates…",
    )

    frame_bytes = RHYTHM_HOP_SAMPLES * 2  # mono s16le
    chunk_frames = 250  # 5 seconds per read chunk
    read_bytes = frame_bytes * chunk_frames

    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        file_path,
        "-map",
        f"0:a:{audio_stream_index}",
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(RHYTHM_SAMPLE_RATE),
        "-f",
        "s16le",
        "pipe:1",
    ]

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        shell=False,
        creationflags=creationflags,
    )

    rms_values: list[float] = []
    # Cap safety buffer to ~4 hours of 50Hz floats (720k floats ~= 2.8 MB)
    max_envelope_frames = 720_000
    leftover = b""
    try:
        while True:
            if cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=1.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                raise JobCancelledError("Audio rhythm analysis cancelled.")
            chunk = proc.stdout.read(read_bytes) if proc.stdout else b""
            if not chunk:
                break
            data = leftover + chunk
            usable = (len(data) // frame_bytes) * frame_bytes
            leftover = data[usable:]
            if usable <= 0:
                continue
            arr = np.frombuffer(data[:usable], dtype=np.int16).astype(np.float32) / 32768.0
            n_frames = usable // frame_bytes
            arr = arr.reshape((n_frames, RHYTHM_HOP_SAMPLES))
            frame_rms = np.sqrt(np.mean(arr * arr, axis=1))
            if len(rms_values) < max_envelope_frames:
                remaining = max_envelope_frames - len(rms_values)
                rms_values.extend(frame_rms[:remaining].tolist())
        proc.wait(timeout=5.0)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass
        if proc.stdout:
            proc.stdout.close()

    if len(rms_values) < 4:
        return {
            "windowMs": 20,
            "rmsEnergyCurve": [],
            "onsetTimestampsUs": [],
            "estimatedBpm": None,
            "bpmConfidence": 0.0,
            "beatTimestampsUs": [],
            "dominantContent": "silence",
        }

    rms = np.asarray(rms_values, dtype=np.float32)
    max_rms = float(np.max(rms))
    mean_rms = float(np.mean(rms))
    std_rms = float(np.std(rms))
    hop_sec = RHYTHM_HOP_SAMPLES / float(RHYTHM_SAMPLE_RATE)
    env_duration_us = int(round(len(rms) * hop_sec * 1_000_000.0))
    effective_dur_us = duration_us if duration_us > 0 else env_duration_us

    # Downsample RMS energy curve to <= MAX_CURVE_POINTS normalized [0..1]
    if max_rms > 1e-6:
        norm_rms = np.clip(rms / max_rms, 0.0, 1.0)
    else:
        norm_rms = np.zeros_like(rms)
    bucket = max(1, int(math.ceil(len(norm_rms) / float(MAX_CURVE_POINTS))))
    trimmed_len = (len(norm_rms) // bucket) * bucket
    if trimmed_len > 0:
        curve = np.mean(norm_rms[:trimmed_len].reshape((-1, bucket)), axis=1).tolist()
    else:
        curve = norm_rms[:MAX_CURVE_POINTS].tolist()
    rms_curve = [round(float(v), 4) for v in curve[:MAX_CURVE_POINTS]]
    curve_window_ms = max(20, int(round(bucket * hop_sec * 1000.0)))

    # Silence gate
    if max_rms < 0.005 or mean_rms < 0.0008 or silence_ratio >= 0.90:
        return {
            "windowMs": curve_window_ms,
            "rmsEnergyCurve": rms_curve,
            "onsetTimestampsUs": [],
            "estimatedBpm": None,
            "bpmConfidence": 0.0,
            "beatTimestampsUs": [],
            "dominantContent": "silence",
        }

    # Positive first-order RMS difference onset envelope
    onset = np.zeros_like(rms)
    onset[1:] = np.maximum(0.0, rms[1:] - rms[:-1])
    pos = onset[onset > 0.002]
    # Percentile-based threshold handles both uniform click tracks (high bimodality)
    # and dynamic real-world music without pushing the threshold above identical peaks.
    onset_thresh = (
        max(0.015, float(np.percentile(pos, 80)) * 0.45)
        if pos.size > 0
        else 1.0
    )
    min_onset_gap = max(1, int(round(0.18 / hop_sec)))  # >=180ms apart

    onset_indices: list[int] = []
    last_idx = -min_onset_gap - 1
    for i in range(1, len(onset) - 1):
        val = float(onset[i])
        if val >= onset_thresh and val >= float(onset[i - 1]) and val >= float(onset[i + 1]):
            if i - last_idx >= min_onset_gap:
                onset_indices.append(i)
                last_idx = i

    onset_timestamps_us = [
        min(effective_dur_us, int(round(idx * hop_sec * 1_000_000.0)))
        for idx in onset_indices[:MAX_EVENT_TIMESTAMPS]
    ]

    # Normalized autocorrelation BPM estimator over [60, 200] BPM
    estimated_bpm: float | None = None
    bpm_confidence = 0.0
    beat_timestamps_us: list[int] = []

    min_lag = max(2, int(round((60.0 / RHYTHM_MAX_BPM) / hop_sec)))
    max_lag = min(len(onset) // 2, int(round((60.0 / RHYTHM_MIN_BPM) / hop_sec)))
    onset_std = float(np.std(onset))

    if len(onset_indices) >= 3 and onset_std > 0.005 and max_lag > min_lag:
        centered = onset - float(np.mean(onset))
        denom = float(np.dot(centered, centered))
        if denom > 1e-8:
            # Compute FFT-based autocorrelation cleanly in O(N log N)
            n = len(centered)
            n_fft = 1 << int(math.ceil(math.log2(max(2, 2 * n))))
            spec = np.fft.rfft(centered, n=n_fft)
            acf = np.fft.irfft(spec * np.conjugate(spec), n=n_fft)[: max_lag + 2]
            acf_norm = acf / denom

            search = acf_norm[min_lag : max_lag + 1]
            best_rel = int(np.argmax(search))
            best_lag = min_lag + best_rel
            best_r = float(search[best_rel])

            # Sub-frame parabolic interpolation around peak lag
            refined_lag = float(best_lag)
            if 0 < best_lag < len(acf_norm) - 1:
                y0 = float(acf_norm[best_lag - 1])
                y1 = float(acf_norm[best_lag])
                y2 = float(acf_norm[best_lag + 1])
                d = (y0 - 2.0 * y1 + y2)
                if abs(d) > 1e-8:
                    delta = max(-0.5, min(0.5, 0.5 * (y0 - y2) / d))
                    refined_lag = max(float(min_lag), min(float(max_lag), best_lag + delta))

            bpm_confidence = round(max(0.0, min(1.0, best_r)), 3)
            if bpm_confidence >= RHYTHM_CONFIDENCE_MIN:
                period_sec = refined_lag * hop_sec
                raw_bpm = 60.0 / max(1e-6, period_sec)
                if 40.0 <= raw_bpm <= 240.0:
                    estimated_bpm = round(raw_bpm, 2)
                    # Choose phase maximizing onset energy alignment
                    period_frames = max(2.0, refined_lag)
                    best_phase = 0
                    best_phase_score = -1.0
                    max_phase = min(len(onset), int(math.ceil(period_frames)))
                    for ph in range(max_phase):
                        idxs = np.round(ph + np.arange(0, int((len(onset) - ph) / period_frames)) * period_frames).astype(np.int64)
                        idxs = idxs[idxs < len(onset)]
                        if idxs.size == 0:
                            continue
                        sc = float(np.sum(onset[idxs]))
                        if sc > best_phase_score:
                            best_phase_score = sc
                            best_phase = ph

                    beat_t = float(best_phase) * hop_sec
                    while beat_t * 1_000_000.0 <= effective_dur_us and len(beat_timestamps_us) < MAX_EVENT_TIMESTAMPS:
                        beat_timestamps_us.append(int(round(beat_t * 1_000_000.0)))
                        beat_t += period_sec

    # Honest dominant audio classification
    modulation_cv = (std_rms / mean_rms) if mean_rms > 1e-6 else 0.0
    if bpm_confidence >= 0.45 and len(beat_timestamps_us) >= 4 and silence_ratio < 0.60:
        dominant_content = "music"
    elif bpm_confidence >= RHYTHM_CONFIDENCE_MIN and silence_ratio < 0.70:
        dominant_content = "mixed"
    elif modulation_cv >= 0.45 and 0.05 <= silence_ratio <= 0.75:
        dominant_content = "speech"
    else:
        dominant_content = "ambient"

    return {
        "windowMs": curve_window_ms,
        "rmsEnergyCurve": rms_curve,
        "onsetTimestampsUs": onset_timestamps_us,
        "estimatedBpm": estimated_bpm,
        "bpmConfidence": bpm_confidence,
        "beatTimestampsUs": beat_timestamps_us,
        "dominantContent": dominant_content,
    }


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
    ffmpeg_bin_raw = args.get("ffmpegPath")
    ffmpeg_bin = str(ffmpeg_bin_raw).strip() if isinstance(ffmpeg_bin_raw, str) and ffmpeg_bin_raw.strip() else "ffmpeg"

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
        ffmpeg_bin,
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
    unnamed_filter_events = False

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
        nonlocal in_summary, integrated_lufs, loudness_range_lu, true_peak_db, unnamed_filter_events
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
                if m_start.group(1) is None and detect_low_vol:
                    unnamed_filter_events = True
                    continue
                label = m_start.group(1) or "reelx_sil"
                sd_open[label] = _to_int_us(float(m_start.group(2)))
                continue

            m_end = _SILENCE_END_RE.search(line)
            if m_end:
                if m_end.group(1) is None and detect_low_vol:
                    unnamed_filter_events = True
                    continue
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

    if unnamed_filter_events:
        # Older FFmpeg releases log both filters as [silencedetect @ ...],
        # so pointer/order inference would silently confuse two thresholds.
        writer.progress(request_id, stage="analyzing-audio", percent=95.0,
                        message="Resolving separate silence and low-volume thresholds…")
        sd_events["reelx_sil"] = _collect_single_threshold(
            ffmpeg_bin, file_path, audio_stream_index, noise_db, min_silence_sec, duration_us, cancel_event
        )
        sd_events["reelx_low"] = _collect_single_threshold(
            ffmpeg_bin, file_path, audio_stream_index, low_vol_db, min_low_vol_sec, duration_us, cancel_event
        )
        sd_open.clear()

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
    analyze_rhythm = bool(settings.get("analyzeRhythm", True))
    rhythm: dict[str, Any] | None = None
    if analyze_rhythm:
        silence_ratio = (total_silence_us / float(duration_us)) if duration_us > 0 else 0.0
        try:
            rhythm = _analyze_rhythm_numpy(
                request_id=request_id,
                file_path=file_path,
                audio_stream_index=audio_stream_index,
                duration_us=duration_us,
                silence_ratio=min(1.0, max(0.0, silence_ratio)),
                writer=writer,
                cancel_event=cancel_event,
                ffmpeg_bin=ffmpeg_bin,
            )
        except JobCancelledError:
            raise
        except Exception as exc:
            notes.append(f"Rhythm analysis skipped: {type(exc).__name__}.")

    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
    result: dict[str, Any] = {
        "analyzerId": "reelx.audio_analysis",
        "analyzerVersion": AUDIO_ANALYSIS_VERSION,
        "ffmpegVersion": _get_ffmpeg_version(ffmpeg_bin),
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
    if rhythm is not None:
        result["rhythm"] = rhythm
    return result
