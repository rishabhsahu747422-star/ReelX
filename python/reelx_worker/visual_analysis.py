"""Scene-aware frame sampling, perceptual deduplication, and visual quality metrics (M19.1).

Design guarantees:
- Reuses FFmpeg single-frame seeking + atomic JPEG helpers from `scene_detection.py`.
- Streams/decodes one frame at a time (never loads full video files into RAM).
- Supports `scene_aware` sampling (when cached scene boundaries are supplied) and `interval` fallback.
- Deduplicates redundant consecutive frames using 64-bit dHash Hamming distance + 16x16 luma MAD,
  keeping the sharpest usable frame when two candidates are visually near-identical.
- Computes honest deterministic OpenCV/NumPy metrics (`meanLuma`, `stdLuma`, `sharpnessVar`,
  `motionScore`, `overexposedRatio`, `underexposedRatio`, `isBlackFallback`, `isUsable`).
- Honors rotation metadata (`tags.rotate` / `side_data_list` displaymatrix) for display dimensions
  and aspect ratio reporting.
- Preserves exact integer microsecond source timestamps and honors cancellation immediately.
"""

from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import threading
import time
from typing import Any

from .protocol import JsonlWriter
from .scene_detection import (
    CUVID_DECODER_MAP,
    NEAR_BLACK_MEAN_LUMA,
    NEAR_FLAT_STD_LUMA,
    _compute_keyframe_dims,
    _creation_flags,
    _get_available_decoders,
    _resolve_rational_fps,
    _stop_process,
    _write_jpeg_atomic,
)

VISUAL_ANALYSIS_VERSION = "1.2.0"

DHASH_MAX_HAMMING = 6
MIN_USABLE_SHARPNESS = 12.0
OVEREXPOSED_LUMA = 245
UNDEREXPOSED_LUMA = 15
ACTIVITY_CURVE_W = 64
ACTIVITY_CURVE_H = 36
ACTIVITY_CURVE_MAX_SAMPLES = 600
ACTIVITY_DENSE_LIMIT_US = 300_000_000
ACTIVITY_SPARSE_TARGET = 180
ACTIVITY_CHUNK_SAMPLES = 40  # 20 seconds at 2 Hz
FRAME_DECODE_TIMEOUT_SEC = 25.0
ACTIVITY_DECODE_TIMEOUT_SEC = 45.0


def _gcd(a: int, b: int) -> int:
    x = abs(int(a))
    y = abs(int(b))
    while y:
        x, y = y, x % y
    return x or 1


def _format_aspect_ratio(width: int, height: int) -> str:
    d = _gcd(width, height)
    w = max(1, width // d)
    h = max(1, height // d)
    if w > 100 or h > 100:
        return f"{width / max(1, height):.2f}:1"
    return f"{w}:{h}"


def _normalize_rotation(raw: Any) -> int:
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(val):
        return 0
    norm = (int(round(val / 90.0)) * 90) % 360
    return norm if norm in (0, 90, 180, 270) else 0


def _probe_video_detailed(ffprobe_bin: str, file_path: str) -> dict[str, Any] | None:
    try:
        out = subprocess.check_output(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,width,height,r_frame_rate,avg_frame_rate,duration,tags,side_data_list",
                "-of",
                "json",
                file_path,
            ],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            creationflags=_creation_flags(),
            timeout=10,
        )
        parsed = json.loads(out.decode("utf-8", errors="replace"))
        streams = parsed.get("streams")
        if not isinstance(streams, list) or not streams:
            return None
        s = streams[0]
        if not isinstance(s, dict):
            return None
        width = int(s.get("width") or 0)
        height = int(s.get("height") or 0)
        if width <= 0 or height <= 0:
            return None

        rotation = 0
        tags = s.get("tags")
        if isinstance(tags, dict) and tags.get("rotate") is not None:
            rotation = _normalize_rotation(tags.get("rotate"))
        if rotation == 0:
            side_data = s.get("side_data_list")
            if isinstance(side_data, list):
                for entry in side_data:
                    if isinstance(entry, dict) and entry.get("rotation") is not None:
                        cand = _normalize_rotation(entry.get("rotation"))
                        if cand != 0:
                            rotation = cand
                            break

        swapped = rotation in (90, 270)
        display_w = height if swapped else width
        display_h = width if swapped else height

        fps_num = 0
        fps_den = 0
        fps_str = str(s.get("avg_frame_rate") or s.get("r_frame_rate") or "")
        if "/" in fps_str:
            n_str, d_str = fps_str.split("/", 1)
            if n_str.isdigit() and d_str.isdigit() and int(n_str) > 0 and int(d_str) > 0:
                fps_num = int(n_str)
                fps_den = int(d_str)

        dur_raw = s.get("duration")
        duration_sec = float(dur_raw) if dur_raw is not None and str(dur_raw) != "N/A" else 0.0

        return {
            "codecName": str(s.get("codec_name") or "").lower(),
            "width": width,
            "height": height,
            "displayWidth": display_w,
            "displayHeight": display_h,
            "rotationDegrees": rotation,
            "aspectRatio": _format_aspect_ratio(display_w, display_h),
            "fpsNum": fps_num,
            "fpsDen": fps_den,
            "durationSec": duration_sec,
        }
    except Exception:
        return None


def _bounded_decode(
    cmd: list[str], cancel_event: threading.Event, timeout_sec: float
) -> bytes | None:
    """Read a bounded FFmpeg output with real deadlines and responsive cancellation.

    Every caller supplies -frames:v; communicate's reader threads work with Windows pipes.
    Unlike a blocking read(), the deadline includes time before the first decoded frame.
    """
    from .handlers import JobCancelledError

    if cancel_event.is_set():
        raise JobCancelledError("Visual frame preparation cancelled.")
    proc: subprocess.Popen[bytes] | None = None
    try:
        proc = subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, shell=False, creationflags=_creation_flags(),
        )
        deadline = time.monotonic() + timeout_sec
        while True:
            if cancel_event.is_set():
                raise JobCancelledError("Visual frame preparation cancelled.")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None
            try:
                data, _ = proc.communicate(timeout=min(0.25, remaining))
                if cancel_event.is_set():
                    raise JobCancelledError("Visual frame preparation cancelled.")
                return data if proc.returncode == 0 else None
            except subprocess.TimeoutExpired:
                continue
    except OSError:
        return None
    finally:
        _stop_process(proc)


def _activity_sampling_plan(duration_us: int) -> tuple[int, int, bool]:
    """Return (sample interval ms, sample count, sparse mode).

    Long sources use local half-second motion pairs at distributed seek positions,
    not a second sequential decode of every source frame.
    """
    sparse = duration_us > ACTIVITY_DENSE_LIMIT_US
    limit = ACTIVITY_SPARSE_TARGET if sparse else ACTIVITY_CURVE_MAX_SAMPLES
    # Keep the shared curve contract (at most 600 points, interval <= 60s).
    limit = min(ACTIVITY_CURVE_MAX_SAMPLES, max(limit, math.ceil(duration_us / 60_000_000)))
    interval_ms = max(500, math.ceil(duration_us / (limit * 1000)))
    count = min(limit, max(1, math.ceil(duration_us / (interval_ms * 1000))))
    return interval_ms, count, sparse


def _extract_activity_curve(
    ffmpeg_bin: str,
    file_path: str,
    source_duration_us: int,
    cancel_event: threading.Event,
    cv2_mod: Any,
    np_mod: Any,
    writer: JsonlWriter,
    request_id: str,
) -> dict[str, Any] | None:
    """Measure short clips at 2 Hz; sample local motion pairs for long footage."""
    if source_duration_us <= 0:
        return None
    interval_ms, count, sparse = _activity_sampling_plan(source_duration_us)
    if interval_ms > 60_000:
        writer.log("warn", "visual-analysis", "Source too long for bounded activity curve; frame samples remain available.")
        return None
    frame_bytes = ACTIVITY_CURVE_W * ACTIVITY_CURVE_H
    step_us = interval_ms * 1000
    timestamps_us: list[int] = []
    motion_scores: list[float] = []
    sharpness_scores: list[float] = []
    mean_lumas: list[float] = []
    prev_gray: Any = None
    failures = 0
    consecutive_failures = 0

    def record(gray: Any, ts_us: int, previous: Any) -> None:
        motion = 0.0 if previous is None else float(np_mod.mean(cv2_mod.absdiff(gray, previous))) / 255.0
        sharp = float(cv2_mod.Laplacian(gray, cv2_mod.CV_64F).var())
        timestamps_us.append(ts_us)
        motion_scores.append(round(max(0.0, min(1.0, motion)), 5))
        sharpness_scores.append(round(max(0.0, sharp), 2))
        mean_lumas.append(round(max(0.0, min(255.0, float(np_mod.mean(gray)))), 2))

    # Sparse pairs measure motion over 0.5 seconds, not across distant scenes.
    # Dense mode decodes at most 20 seconds per invocation to bound stalls.
    stride = 1 if sparse else ACTIVITY_CHUNK_SAMPLES
    mode = "distributed motion samples" if sparse else "motion samples"
    writer.progress(request_id, stage="activity-curve", percent=60.0,
                    message=f"Measuring {mode} (0/{count})", processed_units=0, total_units=count)
    for i in range(0, count, stride):
        if cancel_event.is_set():
            from .handlers import JobCancelledError
            raise JobCancelledError("Visual frame preparation cancelled.")
        ts_us = i * step_us
        seek_us = min(ts_us, max(0, source_duration_us - 1_000_000)) if sparse else ts_us
        requested = 2 if sparse else min(stride, count - i)
        raw = _bounded_decode([
            ffmpeg_bin, "-nostdin", "-v", "error", "-ss", f"{seek_us / 1_000_000:.6f}",
            "-threads", "2", "-i", file_path, "-map", "0:v:0",
            "-vf", f"fps=2,scale={ACTIVITY_CURVE_W}:{ACTIVITY_CURVE_H}:flags=area,format=gray",
            "-frames:v", str(requested), "-an", "-sn", "-dn", "-f", "rawvideo",
            "-pix_fmt", "gray", "pipe:1",
        ], cancel_event, FRAME_DECODE_TIMEOUT_SEC if sparse else ACTIVITY_DECODE_TIMEOUT_SEC)
        frames = len(raw) // frame_bytes if raw else 0
        if frames < (2 if sparse else 1):
            failures += 1
            consecutive_failures += 1
            prev_gray = None
        else:
            consecutive_failures = 0
            assert raw is not None
            for j in range(min(requested, frames)):
                gray = np_mod.frombuffer(raw[j * frame_bytes:(j + 1) * frame_bytes],
                                           dtype=np_mod.uint8).reshape((ACTIVITY_CURVE_H, ACTIVITY_CURVE_W))
                if sparse:
                    if j == 0:
                        prev_gray = gray
                    else:
                        record(gray, min(source_duration_us - 1, seek_us + 500_000), prev_gray)
                else:
                    record(gray, min(source_duration_us - 1, ts_us + j * step_us), prev_gray)
                    prev_gray = gray
            if not sparse and frames < requested:
                prev_gray = None  # don't compare frames across a missing section
        processed = min(count, i + stride)
        writer.progress(request_id, stage="activity-curve",
                        percent=60.0 + 38.0 * processed / count,
                        message=f"Measuring {mode} ({processed}/{count}; {failures} failed batches)",
                        processed_units=processed, total_units=count,
                        current_time_us=min(source_duration_us, seek_us))
        if consecutive_failures >= 3:
            writer.log("warn", "visual-analysis", "Activity sampling unavailable after consecutive decode failures; retaining visual frames.")
            return None

    if failures:
        writer.log("warn", "visual-analysis", f"Skipped {failures} failed activity sampling batches.")
    if not timestamps_us:
        return None
    return {
        "sampleIntervalMs": interval_ms,
        "timestampsUs": timestamps_us,
        "motionScores": motion_scores,
        "sharpnessScores": sharpness_scores,
        "meanLumas": mean_lumas,
    }


def _compute_dhash_and_tiny(cv2_mod: Any, np_mod: Any, gray: Any) -> tuple[str, Any]:
    """Returns (16-hex 64-bit dHash, normalized 16x16 float32 grayscale thumbnail)."""
    small_9x8 = cv2_mod.resize(gray, (9, 8), interpolation=cv2_mod.INTER_AREA)
    diff = small_9x8[:, 1:] > small_9x8[:, :-1]
    bits = diff.flatten().astype(np_mod.uint8)
    val = 0
    for b in bits:
        val = (val << 1) | int(b)
    tiny = cv2_mod.resize(gray, (16, 16), interpolation=cv2_mod.INTER_AREA).astype(np_mod.float32) / 255.0
    return f"{val:016x}", tiny


def _hamming_hex64(a: str, b: str) -> int:
    return (int(a, 16) ^ int(b, 16)).bit_count()


def _measure_frame_metrics(cv2_mod: Any, np_mod: Any, frame: Any) -> dict[str, Any]:
    gray = cv2_mod.cvtColor(frame, cv2_mod.COLOR_BGR2GRAY)
    mean_luma = float(np_mod.mean(gray))
    std_luma = float(np_mod.std(gray))
    sharpness_var = float(cv2_mod.Laplacian(gray, cv2_mod.CV_64F).var())
    total_px = float(max(1, gray.size))
    overexposed = float(np_mod.count_nonzero(gray >= OVEREXPOSED_LUMA)) / total_px
    underexposed = float(np_mod.count_nonzero(gray <= UNDEREXPOSED_LUMA)) / total_px
    is_black = mean_luma < NEAR_BLACK_MEAN_LUMA or std_luma < NEAR_FLAT_STD_LUMA
    is_usable = (not is_black) and (sharpness_var >= MIN_USABLE_SHARPNESS) and (overexposed < 0.85)
    dhash, tiny = _compute_dhash_and_tiny(cv2_mod, np_mod, gray)
    return {
        "dhash": dhash,
        "tiny": tiny,
        "meanLuma": round(max(0.0, min(255.0, mean_luma)), 2),
        "stdLuma": round(max(0.0, std_luma), 2),
        "sharpnessVar": round(max(0.0, sharpness_var), 2),
        "overexposedRatio": round(max(0.0, min(1.0, overexposed)), 4),
        "underexposedRatio": round(max(0.0, min(1.0, underexposed)), 4),
        "isBlackFallback": bool(is_black),
        "isUsable": bool(is_usable),
    }


def _normalize_scene_boundaries(raw_scenes: Any, duration_us: int) -> list[dict[str, Any]]:
    if not isinstance(raw_scenes, list):
        return []
    out: list[dict[str, Any]] = []
    for item in raw_scenes:
        if not isinstance(item, dict):
            continue
        sid = item.get("sceneId")
        s_us = item.get("startUs")
        e_us = item.get("endUs")
        if (
            not isinstance(sid, str)
            or not sid.strip()
            or not isinstance(s_us, int)
            or not isinstance(e_us, int)
            or s_us < 0
            or e_us <= s_us
        ):
            continue
        clamped_end = min(e_us, duration_us) if duration_us > 0 else e_us
        if clamped_end <= s_us:
            continue
        out.append({"sceneId": sid.strip()[:64], "startUs": s_us, "endUs": clamped_end})
    out.sort(key=lambda s: (s["startUs"], s["endUs"]))
    return out


def _build_candidate_timestamps(
    media_type: str,
    strategy: str,
    duration_us: int,
    sample_interval_ms: int,
    max_frames: int,
    min_frame_gap_ms: int,
    scene_boundaries: list[dict[str, Any]],
) -> tuple[list[tuple[int, str | None]], str]:
    """Returns ordered (timestampUs, sceneId) candidate samples bounded safely."""
    if media_type == "image" or duration_us <= 0:
        return [(0, None)], "interval"

    min_gap_us = max(100_000, int(min_frame_gap_ms) * 1000)
    max_ts_us = max(0, duration_us - 50_000)
    # Oversample slightly so perceptual deduplication still leaves rich unique coverage up to max_frames.
    candidate_budget = max_frames if duration_us > ACTIVITY_DENSE_LIMIT_US else min(240, max(max_frames, int(math.ceil(max_frames * 1.5))))

    if strategy == "scene_aware" and scene_boundaries:
        cands: list[tuple[int, str | None]] = []
        n_scenes = len(scene_boundaries)
        if n_scenes >= candidate_budget:
            # Evenly select scenes preserving opening and ending.
            indices: list[int] = []
            if candidate_budget == 1:
                indices = [0]
            else:
                for i in range(candidate_budget):
                    idx = int(round((i * (n_scenes - 1)) / float(candidate_budget - 1)))
                    if not indices or indices[-1] != idx:
                        indices.append(idx)
            for idx in indices:
                sc = scene_boundaries[idx]
                mid = min(max_ts_us, sc["startUs"] + (sc["endUs"] - sc["startUs"]) // 2)
                cands.append((max(0, mid), sc["sceneId"]))
        else:
            # Always take 1 midpoint per scene, then distribute extra samples into longer scenes.
            extras_left = candidate_budget - n_scenes
            durations = [sc["endUs"] - sc["startUs"] for sc in scene_boundaries]
            total_dur = max(1, sum(durations))
            for sc, dur in zip(scene_boundaries, durations):
                per_scene_extra = 0
                if extras_left > 0 and dur >= min_gap_us * 2:
                    share = int(math.floor((dur / float(total_dur)) * extras_left))
                    max_extra_for_dur = max(0, (dur // min_gap_us) - 1)
                    per_scene_extra = min(extras_left, share, max_extra_for_dur)
                    extras_left -= per_scene_extra
                count = 1 + per_scene_extra
                for k in range(count):
                    ratio = (k + 0.5) / float(count)
                    ts = min(max_ts_us, max(sc["startUs"], sc["startUs"] + int(round(dur * ratio))))
                    cands.append((ts, sc["sceneId"]))

        cands.sort(key=lambda item: item[0])
        dedup_time: list[tuple[int, str | None]] = []
        for ts, sid in cands:
            if not dedup_time or (ts - dedup_time[-1][0]) >= min_gap_us:
                dedup_time.append((ts, sid))
        if dedup_time:
            return dedup_time[:candidate_budget], "scene_aware"

    # Interval fallback (uniform spacing respecting sampleIntervalMs and max_frames).
    step_us = max(min_gap_us, int(sample_interval_ms) * 1000)
    natural_count = max(1, int(math.floor(duration_us / float(step_us))) + 1)
    if natural_count > candidate_budget:
        step_us = max(min_gap_us, int(math.ceil(duration_us / float(max(1, candidate_budget)))))

    out: list[tuple[int, str | None]] = []
    ts = min(max_ts_us, step_us // 2) if duration_us > step_us else 0
    while ts <= max_ts_us and len(out) < candidate_budget:
        out.append((max(0, ts), None))
        ts += step_us
    if not out:
        out.append((0, None))
    return out, "interval"


def _decode_frame_at_timestamp(
    np_mod: Any,
    ffmpeg_bin: str,
    decoders: set[str],
    codec_name: str,
    file_path: str,
    media_type: str,
    timestamp_us: int,
    target_w: int,
    target_h: int,
    cancel_event: threading.Event,
) -> tuple[Any | None, str]:
    """Extracts a single auto-rotated RGB/BGR frame at timestamp_us with bounded memory."""
    frame_bytes = target_w * target_h * 3
    if media_type == "image":
        decode_prefix: list[str] = []
        backend = "ffmpeg:image"
        scale_args = ["-vf", f"scale={target_w}:{target_h}:flags=area"]
        ss_args: list[str] = []
    else:
        cuvid = CUVID_DECODER_MAP.get(codec_name)
        ss_args = ["-ss", f"{timestamp_us / 1_000_000.0:.3f}"] if timestamp_us > 0 else []
        if codec_name == "av1" and "libdav1d" in decoders:
            decode_prefix = ["-c:v", "libdav1d", "-threads", "0"]
            scale_args = ["-vf", f"scale={target_w}:{target_h}:flags=area"]
            backend = "ffmpeg:libdav1d"
        elif cuvid and cuvid in decoders and target_w >= 64 and target_h >= 64:
            decode_prefix = ["-c:v", cuvid, "-resize", f"{target_w}x{target_h}"]
            scale_args = []
            backend = f"ffmpeg:{cuvid}"
        else:
            decode_prefix = []
            scale_args = ["-vf", f"scale={target_w}:{target_h}:flags=area"]
            backend = "ffmpeg:sw"

    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        *ss_args,
        *decode_prefix,
        "-i",
        file_path,
        "-frames:v",
        "1",
        *scale_args,
        "-an",
        "-sn",
        "-dn",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "pipe:1",
    ]
    buf = _bounded_decode(cmd, cancel_event, FRAME_DECODE_TIMEOUT_SEC)
    if buf is not None and len(buf) == frame_bytes:
        frame = np_mod.frombuffer(buf, dtype=np_mod.uint8).reshape((target_h, target_w, 3)).copy()
        return frame, backend

    # Fallback: retry software decoder if hardware/libdav1d failed on rotated or unusual frame.
    if backend != "ffmpeg:sw" and media_type != "image":
        cmd_sw = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            *ss_args,
            "-i",
            file_path,
            "-frames:v",
            "1",
            "-vf",
            f"scale={target_w}:{target_h}:flags=area",
            "-an",
            "-sn",
            "-dn",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "pipe:1",
        ]
        buf = _bounded_decode(cmd_sw, cancel_event, FRAME_DECODE_TIMEOUT_SEC)
        if buf is not None and len(buf) == frame_bytes:
            frame = np_mod.frombuffer(buf, dtype=np_mod.uint8).reshape((target_h, target_w, 3)).copy()
            return frame, "ffmpeg:sw"

    return None, backend


def run_visual_analysis(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Prepares deduplicated, timestamped analysis frames and deterministic visual metrics."""
    from .handlers import JobCancelledError

    file_path = args.get("filePath")
    media_type = str(args.get("mediaType") or "video")
    duration_us = int(args.get("durationUs", 0) or 0)
    ffmpeg_bin = str(args.get("ffmpegPath") or "ffmpeg")
    ffprobe_bin = str(args.get("ffprobePath") or "ffprobe")
    keyframe_output_dir = args.get("keyframeOutputDir")
    keyframe_dir_key = args.get("keyframeDirKey")
    raw_scenes = args.get("sceneBoundaries")
    settings = args.get("settings") if isinstance(args.get("settings"), dict) else {}

    if not isinstance(file_path, str) or not file_path.strip() or "\x00" in file_path:
        raise ValueError("Invalid media file path.")
    if not os.path.isfile(file_path):
        raise FileNotFoundError("Source media file does not exist.")
    if media_type not in ("video", "image"):
        raise ValueError(f"Visual frame preparation supports video and image assets only (got '{media_type}').")

    strategy = str(settings.get("strategy", "scene_aware"))
    if strategy not in ("scene_aware", "interval"):
        strategy = "scene_aware"
    sample_interval_ms = max(100, min(60_000, int(settings.get("sampleIntervalMs", 2000))))
    max_frames = max(1, min(120, int(settings.get("maxFrames", 24))))
    analysis_max_width = max(160, min(1024, int(settings.get("analysisMaxWidth", 512))))
    jpeg_quality = max(50, min(95, int(settings.get("jpegQuality", 82))))
    dedupe_threshold = max(0.0, min(0.5, float(settings.get("dedupeThreshold", 0.04))))
    min_frame_gap_ms = max(100, min(30_000, int(settings.get("minFrameGapMs", 500))))
    extract_frames = bool(settings.get("extractFrames", True))

    import cv2  # type: ignore[import-not-found]
    import numpy as np  # type: ignore[import-not-found]

    started = time.monotonic()
    writer.progress(
        request_id,
        stage="probing",
        percent=2.0,
        message="Probing video geometry and rotation metadata…",
    )

    probe = _probe_video_detailed(ffprobe_bin, file_path)
    if probe is None:
        raise RuntimeError("Unable to probe video/image dimensions via FFprobe.")

    codec_name = probe["codecName"]
    display_w = probe["displayWidth"]
    display_h = probe["displayHeight"]
    rotation_deg = probe["rotationDegrees"]
    aspect_ratio = probe["aspectRatio"]
    source_duration_us = max(duration_us, int(round(probe["durationSec"] * 1_000_000.0))) if media_type == "video" else 0
    fps_num, fps_den = _resolve_rational_fps(
        {"fpsNumerator": probe["fpsNum"] or args.get("fpsNumerator"), "fpsDenominator": probe["fpsDen"] or args.get("fpsDenominator")},
        30.0,
    )

    target_w, target_h = _compute_keyframe_dims(display_w, display_h, analysis_max_width)
    decoders = set(_get_available_decoders(ffmpeg_bin))
    scene_boundaries = _normalize_scene_boundaries(raw_scenes, source_duration_us)
    candidates, effective_strategy = _build_candidate_timestamps(
        media_type=media_type,
        strategy=strategy,
        duration_us=source_duration_us,
        sample_interval_ms=sample_interval_ms,
        max_frames=max_frames,
        min_frame_gap_ms=min_frame_gap_ms,
        scene_boundaries=scene_boundaries,
    )

    staging_dir: str | None = None
    if extract_frames and isinstance(keyframe_output_dir, str) and keyframe_output_dir.strip():
        staging_dir = f"{keyframe_output_dir}.staging.{os.getpid()}"
        shutil.rmtree(staging_dir, ignore_errors=True)
        os.makedirs(staging_dir, exist_ok=True)

    accepted: list[dict[str, Any]] = []
    deduped_count = 0
    decode_backend = "ffmpeg:sw"
    prev_tiny: Any = None
    prev_dhash: str | None = None

    try:
        total_cands = len(candidates)
        for idx, (ts_us, scene_id) in enumerate(candidates):
            if cancel_event.is_set():
                raise JobCancelledError("Visual frame preparation cancelled.")

            if len(accepted) >= max_frames:
                break
            writer.progress(
                request_id, stage="sampling-frames",
                percent=5.0 + 54.0 * idx / max(1, total_cands),
                message=f"Sampling frame {idx + 1}/{total_cands} ({len(accepted)} retained)",
                processed_units=idx, total_units=total_cands, current_time_us=ts_us,
            )
            frame, backend = _decode_frame_at_timestamp(
                np_mod=np,
                ffmpeg_bin=ffmpeg_bin,
                decoders=decoders,
                codec_name=codec_name,
                file_path=file_path,
                media_type=media_type,
                timestamp_us=ts_us,
                target_w=target_w,
                target_h=target_h,
                cancel_event=cancel_event,
            )
            decode_backend = backend
            # A listed hardware decoder is not necessarily usable on this machine.
            # If accelerated decoding failed, don't pay its timeout on every subsequent seek.
            cuvid = CUVID_DECODER_MAP.get(codec_name)
            if codec_name == "av1" and "libdav1d" in decoders:
                if backend != "ffmpeg:libdav1d" or frame is None:
                    decoders.discard("libdav1d")
            elif cuvid and cuvid in decoders and (backend != f"ffmpeg:{cuvid}" or frame is None):
                decoders.discard(cuvid)
            if frame is None:
                continue

            metrics = _measure_frame_metrics(cv2, np, frame)
            motion_score: float | None = None
            if prev_tiny is not None:
                mad = float(np.mean(np.abs(metrics["tiny"] - prev_tiny)))
                motion_score = round(max(0.0, min(1.0, mad)), 4)

                # Deduplicate near-identical consecutive frames when threshold > 0.
                if dedupe_threshold > 0.0 and prev_dhash is not None:
                    hdist = _hamming_hex64(metrics["dhash"], prev_dhash)
                    if mad < dedupe_threshold and hdist <= DHASH_MAX_HAMMING:
                        deduped_count += 1
                        # Replace previous accepted frame ONLY if current one is sharper and usable.
                        if (
                            accepted
                            and metrics["isUsable"]
                            and (
                                not accepted[-1]["isUsable"]
                                or metrics["sharpnessVar"] > accepted[-1]["sharpnessVar"] * 1.15
                            )
                        ):
                            old = accepted[-1]
                            if staging_dir and old["fileName"]:
                                old_path = os.path.join(staging_dir, old["fileName"])
                                _write_jpeg_atomic(cv2, frame, old_path, jpeg_quality)
                            old["timestampUs"] = ts_us
                            old["sceneId"] = scene_id
                            old["dhash"] = metrics["dhash"]
                            old["meanLuma"] = metrics["meanLuma"]
                            old["stdLuma"] = metrics["stdLuma"]
                            old["sharpnessVar"] = metrics["sharpnessVar"]
                            old["overexposedRatio"] = metrics["overexposedRatio"]
                            old["underexposedRatio"] = metrics["underexposedRatio"]
                            old["isBlackFallback"] = metrics["isBlackFallback"]
                            old["isUsable"] = metrics["isUsable"]
                            prev_tiny = metrics["tiny"]
                            prev_dhash = metrics["dhash"]
                        continue

            file_name: str | None = None
            out_w = target_w
            out_h = target_h
            if staging_dir is not None:
                fname = f"vf_{len(accepted) + 1:04d}.jpg"
                out_path = os.path.join(staging_dir, fname)
                dims = _write_jpeg_atomic(cv2, frame, out_path, jpeg_quality)
                if dims is not None:
                    file_name = fname
                    out_w, out_h = dims

            accepted.append(
                {
                    "frameId": f"vf_{len(accepted) + 1:04d}",
                    "index": len(accepted),
                    "timestampUs": max(0, int(ts_us)),
                    "sceneId": scene_id,
                    "fileName": file_name,
                    "width": out_w,
                    "height": out_h,
                    "dhash": metrics["dhash"],
                    "meanLuma": metrics["meanLuma"],
                    "stdLuma": metrics["stdLuma"],
                    "sharpnessVar": metrics["sharpnessVar"],
                    "motionScore": motion_score,
                    "overexposedRatio": metrics["overexposedRatio"],
                    "underexposedRatio": metrics["underexposedRatio"],
                    "isBlackFallback": metrics["isBlackFallback"],
                    "isUsable": metrics["isUsable"],
                }
            )
            prev_tiny = metrics["tiny"]
            prev_dhash = metrics["dhash"]

            pct = 5.0 + ((idx + 1) / float(max(1, total_cands))) * 54.0
            writer.progress(
                request_id,
                stage="sampling-frames",
                percent=min(59.0, pct),
                message=f"Prepared frame {len(accepted)}/{max_frames} (deduped {deduped_count})",
                processed_units=idx + 1,
                total_units=total_cands,
                current_time_us=max(0, int(ts_us)),
                keyframes_extracted=sum(1 for f in accepted if f["fileName"] is not None),
            )

        if cancel_event.is_set():
            raise JobCancelledError("Visual frame preparation cancelled.")

        if not accepted:
            raise RuntimeError("No visual frames could be decoded. Check the source codec or FFmpeg installation.")

        activity_curve = _extract_activity_curve(
            ffmpeg_bin=ffmpeg_bin, file_path=file_path, source_duration_us=source_duration_us,
            cancel_event=cancel_event, cv2_mod=cv2, np_mod=np, writer=writer, request_id=request_id,
        )
        if cancel_event.is_set():
            raise JobCancelledError("Visual frame preparation cancelled.")

        frame_dir_key: str | None = None
        if staging_dir is not None and isinstance(keyframe_output_dir, str):
            os.makedirs(os.path.dirname(keyframe_output_dir), exist_ok=True)
            shutil.rmtree(keyframe_output_dir, ignore_errors=True)
            os.replace(staging_dir, keyframe_output_dir)
            staging_dir = None
            if isinstance(keyframe_dir_key, str) and len(keyframe_dir_key) == 64:
                frame_dir_key = keyframe_dir_key

        writer.progress(request_id, stage="finalizing-frames", percent=99.0,
                        message=f"Finalizing {len(accepted)} sampled frames…")

        elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
        return {
            "analyzerId": "reelx.visual_analysis",
            "analyzerVersion": VISUAL_ANALYSIS_VERSION,
            "strategy": effective_strategy,
            "sourceDurationUs": source_duration_us,
            "fpsNumerator": fps_num,
            "fpsDenominator": fps_den,
            "rotationDegrees": rotation_deg,
            "displayWidth": display_w,
            "displayHeight": display_h,
            "aspectRatio": aspect_ratio,
            "frameDirKey": frame_dir_key,
            "candidateCount": len(candidates),
            "dedupedCount": deduped_count,
            "extractedCount": sum(1 for f in accepted if f["fileName"] is not None),
            "decodeBackend": decode_backend,
            "elapsedMs": elapsed_ms,
            "sceneBoundariesUsed": scene_boundaries if effective_strategy == "scene_aware" else [],
            "frames": accepted,
            "activityCurve": activity_curve,
        }
    finally:
        if staging_dir is not None:
            shutil.rmtree(staging_dir, ignore_errors=True)
