"""Real scene detection (PySceneDetect) and representative keyframe extraction.

Design guarantees:
- Streams video frame-by-frame (never loads full video into RAM).
- Uses an evidence-based FFmpeg decode cascade feeding PySceneDetect's exact detectors:
    1. Hardware CUVID decoder with GPU-side downscale (-resize WxH) when supported
       (e.g. av1_cuvid on NVIDIA GPUs: ~12x faster than OpenCV on 4K AV1).
    2. Fast FFmpeg software decoder (libdav1d for AV1, auto-threaded otherwise)
       with area downscale (~5.9x faster than OpenCV on CPU-only AV1).
    3. OpenCV open_video fallback if FFmpeg is unavailable or fails.
- Preserves exact user-selected settings (algorithm, sensitivity, frameSkip, downscale,
  minSceneDurationMs, maxSceneDurationMs) without silent quality degradation.
- Uses rational FPS conversion to integer microseconds.
- Smart representative keyframe selection avoids black/blank frames when better frames exist:
    * Balanced single-pass FFmpeg `-/vf select=...` extraction for larger scene counts
      (avoids slow AV1 random seeks and FFmpeg eval.c recursion limits).
    * Fast FFmpeg `-ss` input seeking for small scene counts (with OpenCV fallback).
- Records structured per-stage timings (probe, detect, boundary, keyframe, serialize).
- Reports real frame/keyframe progress and honors cancellation with zero orphan subprocesses.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from fractions import Fraction
from typing import Any

from .protocol import JsonlWriter

SCENE_DETECTOR_VERSION = "1.0.1"
KEYFRAME_EXTRACTOR_VERSION = "1.0.1"

NEAR_BLACK_MEAN_LUMA = 18.0
NEAR_FLAT_STD_LUMA = 8.0
CANDIDATE_RATIOS = (0.20, 0.35, 0.50, 0.65, 0.80)
SINGLE_PASS_KEYFRAME_THRESHOLD = 12
CUVID_DECODER_MAP = {
    "av1": "av1_cuvid",
    "h264": "h264_cuvid",
    "hevc": "hevc_cuvid",
    "vp9": "vp9_cuvid",
}

_DECODER_CACHE_LOCK = threading.Lock()
_DECODER_CACHE: dict[str, set[str]] = {}


def _creation_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _to_int_us(seconds: float) -> int:
    if seconds <= 0.0:
        return 0
    return int(round(seconds * 1_000_000.0))


def _resolve_rational_fps(
    args: dict[str, Any], detected_fps: float
) -> tuple[int, int]:
    num = args.get("fpsNumerator")
    den = args.get("fpsDenominator")
    if isinstance(num, int) and isinstance(den, int) and num > 0 and den > 0:
        return num, den

    fps_val = detected_fps if detected_fps and detected_fps > 0 else 30.0
    frac = Fraction(float(fps_val)).limit_denominator(100_000)
    if frac.numerator <= 0 or frac.denominator <= 0:
        return 30, 1
    return frac.numerator, frac.denominator


def _balanced_sum(terms: list[str]) -> str:
    """Builds a balanced binary addition tree so FFmpeg eval.c never hits recursion limits."""
    if not terms:
        return "0"
    if len(terms) == 1:
        return terms[0]
    mid = len(terms) // 2
    return f"({_balanced_sum(terms[:mid])}+{_balanced_sum(terms[mid:])})"


def _stop_process(proc: subprocess.Popen[bytes] | None) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass
    except OSError:
        pass
    for stream in (proc.stdout, proc.stderr):
        if stream is not None:
            try:
                stream.close()
            except OSError:
                pass


def _read_exact(stream: Any, size: int) -> bytes:
    """Reads up to `size` bytes from a binary pipe (handles partial pipe reads)."""
    if size <= 0:
        return b""
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    if not chunks:
        return b""
    if len(chunks) == 1:
        return chunks[0]
    return b"".join(chunks)


def _get_available_decoders(ffmpeg_bin: str) -> set[str]:
    with _DECODER_CACHE_LOCK:
        cached = _DECODER_CACHE.get(ffmpeg_bin)
        if cached is not None:
            return cached

    found: set[str] = set()
    try:
        out = subprocess.check_output(
            [ffmpeg_bin, "-hide_banner", "-decoders"],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            creationflags=_creation_flags(),
            timeout=5,
        )
        for line in out.decode("utf-8", errors="replace").splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0].startswith("V"):
                found.add(parts[1])
    except Exception:
        return set()

    with _DECODER_CACHE_LOCK:
        _DECODER_CACHE[ffmpeg_bin] = found
    return found


def _probe_video_stream(ffprobe_bin: str, file_path: str) -> dict[str, Any] | None:
    try:
        out = subprocess.check_output(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,width,height,r_frame_rate,avg_frame_rate,duration,nb_frames",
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
        nb_frames_raw = s.get("nb_frames")
        nb_frames = int(nb_frames_raw) if str(nb_frames_raw or "").isdigit() else 0
        dur_raw = s.get("duration")
        duration_sec = float(dur_raw) if dur_raw is not None and str(dur_raw) != "N/A" else 0.0
        fps_num = 0
        fps_den = 0
        fps_str = str(s.get("avg_frame_rate") or s.get("r_frame_rate") or "")
        if "/" in fps_str:
            n_str, d_str = fps_str.split("/", 1)
            if n_str.isdigit() and d_str.isdigit() and int(n_str) > 0 and int(d_str) > 0:
                fps_num = int(n_str)
                fps_den = int(d_str)
        return {
            "codecName": str(s.get("codec_name") or "").lower(),
            "width": width,
            "height": height,
            "nbFrames": nb_frames,
            "durationSec": duration_sec,
            "fpsNum": fps_num,
            "fpsDen": fps_den,
        }
    except Exception:
        return None


def _compute_target_dims(width: int, height: int, downscale: int) -> tuple[int, int, float]:
    from scenedetect.scene_manager import compute_downscale_factor  # type: ignore[import-not-found]

    factor = float(downscale) if downscale > 0 else float(compute_downscale_factor(width))
    if factor <= 1.0:
        w = max(2, width - (width % 2))
        h = max(2, height - (height % 2))
        return w, h, 1.0
    tw = max(64, int(round(width / factor)))
    th = max(64, int(round(height / factor)))
    # Preserve aspect ratio safely without exceeding source dimensions.
    tw = min(width, tw - (tw % 2))
    th = min(height, th - (th % 2))
    return max(2, tw), max(2, th), factor


def _compute_keyframe_dims(width: int, height: int, max_width: int) -> tuple[int, int]:
    if width <= max_width or width <= 0:
        w = max(2, width - (width % 2))
        h = max(2, height - (height % 2))
        return w, h
    scale = max_width / float(width)
    tw = max(2, int(round(width * scale)))
    th = max(2, int(round(height * scale)))
    return max(2, tw - (tw % 2)), max(2, th - (th % 2))


def _build_decode_candidates(
    ffmpeg_bin: str,
    decoders: set[str],
    codec_name: str,
    file_path: str,
    target_w: int,
    target_h: int,
) -> list[tuple[str, list[str]]]:
    candidates: list[tuple[str, list[str]]] = []

    cuvid = CUVID_DECODER_MAP.get(codec_name)
    if cuvid and cuvid in decoders and target_w >= 64 and target_h >= 64:
        candidates.append(
            (
                f"ffmpeg:{cuvid}",
                [
                    ffmpeg_bin,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-c:v",
                    cuvid,
                    "-resize",
                    f"{target_w}x{target_h}",
                    "-i",
                    file_path,
                    "-an",
                    "-sn",
                    "-dn",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "bgr24",
                    "pipe:1",
                ],
            )
        )

    if codec_name == "av1" and "libdav1d" in decoders:
        candidates.append(
            (
                "ffmpeg:libdav1d",
                [
                    ffmpeg_bin,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-c:v",
                    "libdav1d",
                    "-threads",
                    "0",
                    "-i",
                    file_path,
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
                ],
            )
        )

    candidates.append(
        (
            "ffmpeg:sw",
            [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-threads",
                "0",
                "-i",
                file_path,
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
            ],
        )
    )
    return candidates


def _make_detector(
    algorithm: str,
    sensitivity: float,
    adaptive_threshold: float,
    fade_threshold: float,
    min_scene_frames: int,
) -> Any:
    from scenedetect import (  # type: ignore[import-not-found]
        AdaptiveDetector,
        ContentDetector,
        ThresholdDetector,
    )

    if algorithm == "adaptive":
        return AdaptiveDetector(
            adaptive_threshold=adaptive_threshold,
            min_scene_len=min_scene_frames,
        )
    if algorithm == "threshold":
        return ThresholdDetector(
            threshold=fade_threshold,
            min_scene_len=min_scene_frames,
            add_final_scene=True,
        )
    return ContentDetector(
        threshold=sensitivity,
        min_scene_len=min_scene_frames,
    )


def _split_long_scene(
    start_us: int,
    end_us: int,
    start_frame: int | None,
    end_frame: int | None,
    max_duration_us: int,
) -> list[tuple[int, int, int | None, int | None]]:
    duration = end_us - start_us
    if max_duration_us <= 0 or duration <= max_duration_us:
        return [(start_us, end_us, start_frame, end_frame)]

    chunks = (duration + max_duration_us - 1) // max_duration_us
    out: list[tuple[int, int, int | None, int | None]] = []
    for i in range(chunks):
        c_start = start_us + (duration * i) // chunks
        c_end = start_us + (duration * (i + 1)) // chunks
        if c_end <= c_start:
            continue
        f_start: int | None = None
        f_end: int | None = None
        if start_frame is not None and end_frame is not None and end_frame > start_frame:
            span = end_frame - start_frame
            f_start = start_frame + (span * i) // chunks
            f_end = start_frame + (span * (i + 1)) // chunks
        out.append((c_start, c_end, f_start, f_end))
    return out


def _score_frame(cv2_mod: Any, np_mod: Any, frame: Any, rel_pos: float) -> tuple[float, bool]:
    gray = cv2_mod.cvtColor(frame, cv2_mod.COLOR_BGR2GRAY)
    mean_luma = float(np_mod.mean(gray))
    std_luma = float(np_mod.std(gray))
    is_black = mean_luma < NEAR_BLACK_MEAN_LUMA or std_luma < NEAR_FLAT_STD_LUMA
    sharpness = float(cv2_mod.Laplacian(gray, cv2_mod.CV_64F).var())
    midpoint_bonus = 1.0 - abs(rel_pos - 0.5) * 0.3
    score = (1_000_000.0 if not is_black else 0.0) + (sharpness * midpoint_bonus) + std_luma
    return score, is_black


def _write_jpeg_atomic(cv2_mod: Any, frame: Any, output_path: str, jpeg_quality: int) -> tuple[int, int] | None:
    out_h, out_w = frame.shape[:2]
    tmp_path = f"{output_path}.{os.getpid()}.tmp.jpg"
    try:
        written = cv2_mod.imwrite(
            tmp_path,
            frame,
            [int(cv2_mod.IMWRITE_JPEG_QUALITY), int(jpeg_quality)],
        )
        if not written or not os.path.isfile(tmp_path) or os.path.getsize(tmp_path) == 0:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            return None
        os.replace(tmp_path, output_path)
        return int(out_w), int(out_h)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        return None


def _build_scene_candidates(
    start_us: int,
    end_us: int,
    start_frame: int | None,
    end_frame: int | None,
    fps_num: int,
    fps_den: int,
) -> list[tuple[int, int]]:
    """Returns up to 5 (timestamp_us, frame_num) candidates strictly inside [start_us, end_us)."""
    duration_us = max(1, end_us - start_us)
    max_ts_us = max(start_us, end_us - 1_000)
    fps = fps_num / float(fps_den)

    # Order midpoint first so fast-seek early exit hits the best representative candidate immediately.
    ordered_ratios = (0.50, 0.35, 0.65, 0.20, 0.80)
    out: list[tuple[int, int]] = []
    seen_ts: set[int] = set()
    for ratio in ordered_ratios:
        ts = min(max_ts_us, max(start_us, start_us + int(round(duration_us * ratio))))
        if ts in seen_ts:
            continue
        seen_ts.add(ts)
        fnum = int(round((ts / 1_000_000.0) * fps))
        if start_frame is not None and end_frame is not None and end_frame > start_frame:
            fnum = max(start_frame, min(end_frame - 1, fnum))
        out.append((ts, max(0, fnum)))
    if not out:
        fnum = start_frame if start_frame is not None else int(round((start_us / 1_000_000.0) * fps))
        out.append((start_us, max(0, fnum)))
    return out


def _extract_single_keyframe_ffmpeg_seek(
    cv2_mod: Any,
    np_mod: Any,
    ffmpeg_bin: str,
    decoders: set[str],
    codec_name: str,
    file_path: str,
    start_us: int,
    end_us: int,
    output_path: str,
    kf_w: int,
    kf_h: int,
    jpeg_quality: int,
    cancel_event: threading.Event,
) -> tuple[int, int, int, bool] | None:
    """Fast input-seeking (-ss before -i) with early exit on crisp non-black midpoint frame."""
    candidates = _build_scene_candidates(start_us, end_us, None, None, 30, 1)
    duration_us = max(1, end_us - start_us)
    frame_bytes = kf_w * kf_h * 3

    decode_prefix: list[str]
    scale_args: list[str]
    cuvid = CUVID_DECODER_MAP.get(codec_name)
    if codec_name == "av1" and "libdav1d" in decoders:
        # Measured faster startup than cuvid for isolated single-frame seeks (0.62s vs 0.69s).
        decode_prefix = ["-c:v", "libdav1d", "-threads", "0"]
        scale_args = ["-vf", f"scale={kf_w}:{kf_h}:flags=area"]
    elif cuvid and cuvid in decoders and kf_w >= 64 and kf_h >= 64:
        decode_prefix = ["-c:v", cuvid, "-resize", f"{kf_w}x{kf_h}"]
        scale_args = []
    else:
        decode_prefix = []
        scale_args = ["-vf", f"scale={kf_w}:{kf_h}:flags=area"]

    best_score = -1.0
    best_frame: Any = None
    best_ts_us = candidates[0][0]
    best_is_black = True

    for ts_us, _ in candidates:
        if cancel_event.is_set():
            return None
        buf = b""
        # A decoder listed by FFmpeg is not proof its hardware runtime exists.
        # Retry the same timestamp in software, and keep software for subsequent
        # timestamps if the preferred decoder cannot produce a complete frame.
        while True:
            cmd = [
                ffmpeg_bin,
                "-hide_banner", "-loglevel", "error",
                "-ss", f"{ts_us / 1_000_000.0:.3f}",
                *decode_prefix, "-i", file_path,
                "-frames:v", "1",
                *scale_args,
                "-an", "-sn", "-dn",
                "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1",
            ]
            proc: subprocess.Popen[bytes] | None = None
            try:
                proc = subprocess.Popen(
                    cmd,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    shell=False,
                    creationflags=_creation_flags(),
                )
                # Exactly one raw frame is expected. communicate has a real
                # timeout, whereas reading the pipe first could hang forever.
                data, _ = proc.communicate(timeout=8.0)
                if proc.returncode == 0 and len(data) >= frame_bytes:
                    buf = data[:frame_bytes]
            except (OSError, subprocess.TimeoutExpired):
                buf = b""
            finally:
                _stop_process(proc)
            if len(buf) == frame_bytes or not decode_prefix or cancel_event.is_set():
                break
            decode_prefix = []
            scale_args = ["-vf", f"scale={kf_w}:{kf_h}:flags=area"]
        if cancel_event.is_set():
            return None

        if len(buf) < frame_bytes:
            continue

        frame = np_mod.frombuffer(buf, dtype=np_mod.uint8).reshape((kf_h, kf_w, 3)).copy()
        rel_pos = (ts_us - start_us) / float(duration_us)
        score, is_black = _score_frame(cv2_mod, np_mod, frame, rel_pos)
        if best_frame is None or score > best_score:
            best_score = score
            best_frame = frame
            best_ts_us = ts_us
            best_is_black = is_black
        if not is_black and abs(rel_pos - 0.5) < 0.05 and score > 1_000_120.0:
            break

    if best_frame is None:
        return None
    dims = _write_jpeg_atomic(cv2_mod, best_frame, output_path, jpeg_quality)
    if dims is None:
        return None
    return best_ts_us, dims[0], dims[1], best_is_black


def _extract_keyframes_single_pass(
    cv2_mod: Any,
    np_mod: Any,
    ffmpeg_bin: str,
    decoders: set[str],
    codec_name: str,
    file_path: str,
    final_bounds: list[tuple[int, int, int | None, int | None]],
    fps_num: int,
    fps_den: int,
    kf_w: int,
    kf_h: int,
    staging_dir: str,
    jpeg_quality: int,
    request_id: str,
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> tuple[dict[int, tuple[int, int, int, bool]], str] | None:
    """Single sequential FFmpeg pass using a balanced binary `select` filter script."""
    from .handlers import JobCancelledError

    # Map each unique candidate frame number -> list of (scene_idx, ts_us)
    frame_to_targets: dict[int, list[tuple[int, int]]] = {}
    scene_expected_counts: dict[int, int] = {}

    for idx, (s_us, e_us, s_f, e_f) in enumerate(final_bounds):
        cands = _build_scene_candidates(s_us, e_us, s_f, e_f, fps_num, fps_den)
        unique_frames_for_scene: set[int] = set()
        for ts_us, fnum in cands:
            if fnum in unique_frames_for_scene:
                continue
            unique_frames_for_scene.add(fnum)
            frame_to_targets.setdefault(fnum, []).append((idx, ts_us))
        scene_expected_counts[idx] = len(unique_frames_for_scene)

    sorted_frames = sorted(frame_to_targets.keys())
    if not sorted_frames:
        return {}, "ffmpeg-select"

    terms = [f"eq(n\\,{fn})" for fn in sorted_frames]
    expr = _balanced_sum(terms)

    cuvid = CUVID_DECODER_MAP.get(codec_name)
    pass_candidates: list[tuple[str, list[str], str]] = []
    if cuvid and cuvid in decoders and kf_w >= 64 and kf_h >= 64:
        pass_candidates.append(
            (
                f"ffmpeg-select:{cuvid}",
                ["-c:v", cuvid, "-resize", f"{kf_w}x{kf_h}"],
                f"select='{expr}'",
            )
        )
    if codec_name == "av1" and "libdav1d" in decoders:
        pass_candidates.append(
            (
                "ffmpeg-select:libdav1d",
                ["-c:v", "libdav1d", "-threads", "0"],
                f"select='{expr}',scale={kf_w}:{kf_h}:flags=area",
            )
        )
    pass_candidates.append(
        (
            "ffmpeg-select:sw",
            ["-threads", "0"],
            f"select='{expr}',scale={kf_w}:{kf_h}:flags=area",
        )
    )

    frame_bytes = kf_w * kf_h * 3
    total_scenes = len(final_bounds)

    for backend_label, decode_args, filter_text in pass_candidates:
        if cancel_event.is_set():
            raise JobCancelledError("Keyframe extraction cancelled.")

        script_path: str | None = None
        proc: subprocess.Popen[bytes] | None = None
        err_thread: threading.Thread | None = None
        try:
            fd, script_path = tempfile.mkstemp(prefix="reelx_kf_", suffix=".txt")
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(filter_text)

            cmd = [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                *decode_args,
                "-i",
                file_path,
                "-/vf",
                script_path,
                "-fps_mode",
                "passthrough",
                "-frames:v",
                str(len(sorted_frames)),
                "-an",
                "-sn",
                "-dn",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "bgr24",
                "pipe:1",
            ]
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                shell=False,
                creationflags=_creation_flags(),
                bufsize=max(frame_bytes * 4, 1024 * 1024),
            )
            err_chunks: list[bytes] = []

            def _drain() -> None:
                if proc and proc.stderr:
                    err_chunks.append(proc.stderr.read())

            err_thread = threading.Thread(target=_drain, daemon=True)
            err_thread.start()

            best_per_scene: dict[int, tuple[float, Any, int, bool]] = {}
            received_per_scene: dict[int, int] = {}
            written_results: dict[int, tuple[int, int, int, bool]] = {}
            last_emit = 0.0
            got_count = 0

            for fn in sorted_frames:
                if cancel_event.is_set():
                    _stop_process(proc)
                    raise JobCancelledError("Keyframe extraction cancelled.")
                buf = _read_exact(proc.stdout, frame_bytes)
                if len(buf) < frame_bytes:
                    break
                got_count += 1
                frame = np_mod.frombuffer(buf, dtype=np_mod.uint8).reshape((kf_h, kf_w, 3)).copy()

                for scene_idx, ts_us in frame_to_targets[fn]:
                    s_us, e_us, _, _ = final_bounds[scene_idx]
                    rel_pos = (ts_us - s_us) / float(max(1, e_us - s_us))
                    score, is_black = _score_frame(cv2_mod, np_mod, frame, rel_pos)
                    prev = best_per_scene.get(scene_idx)
                    if prev is None or score > prev[0]:
                        best_per_scene[scene_idx] = (score, frame, ts_us, is_black)

                    cnt = received_per_scene.get(scene_idx, 0) + 1
                    received_per_scene[scene_idx] = cnt
                    if cnt >= scene_expected_counts[scene_idx]:
                        # All candidates for this scene evaluated — persist JPEG and release RAM immediately.
                        _, b_frame, b_ts, b_black = best_per_scene.pop(scene_idx)
                        out_file = os.path.join(staging_dir, f"scene_{scene_idx + 1:04d}.jpg")
                        dims = _write_jpeg_atomic(cv2_mod, b_frame, out_file, jpeg_quality)
                        if dims is not None:
                            written_results[scene_idx] = (b_ts, dims[0], dims[1], b_black)

                now = time.monotonic()
                if now - last_emit >= 0.15 or got_count == len(sorted_frames):
                    last_emit = now
                    pct = 75.0 + (got_count / float(len(sorted_frames))) * 24.5
                    writer.progress(
                        request_id,
                        stage="extracting-keyframes",
                        percent=min(99.5, pct),
                        message=f"Extracting keyframes ({len(written_results)}/{total_scenes} scenes, {backend_label})",
                        processed_units=len(written_results),
                        total_units=total_scenes,
                        keyframes_extracted=len(written_results),
                    )

            # Flush any scenes that got at least 1 candidate even if EOF arrived early.
            for scene_idx, (_, b_frame, b_ts, b_black) in list(best_per_scene.items()):
                out_file = os.path.join(staging_dir, f"scene_{scene_idx + 1:04d}.jpg")
                dims = _write_jpeg_atomic(cv2_mod, b_frame, out_file, jpeg_quality)
                if dims is not None:
                    written_results[scene_idx] = (b_ts, dims[0], dims[1], b_black)

            if cancel_event.is_set():
                raise JobCancelledError("Keyframe extraction cancelled.")

            proc.wait(timeout=5.0)
            if err_thread:
                err_thread.join(timeout=1.0)

            if got_count > 0:
                return written_results, backend_label
        except JobCancelledError:
            raise
        except Exception:
            continue
        finally:
            _stop_process(proc)
            if err_thread:
                err_thread.join(timeout=0.5)
            if script_path and os.path.exists(script_path):
                try:
                    os.unlink(script_path)
                except OSError:
                    pass

    return None


def _choose_and_extract_keyframe_opencv(
    cv2_mod: Any,
    np_mod: Any,
    cap: Any,
    start_us: int,
    end_us: int,
    output_path: str,
    max_width: int,
    jpeg_quality: int,
    cancel_event: threading.Event,
) -> tuple[int, int, int, bool] | None:
    """Fallback OpenCV random-seek keyframe selector when FFmpeg is unavailable."""
    candidates = _build_scene_candidates(start_us, end_us, None, None, 30, 1)
    duration_us = max(1, end_us - start_us)

    best_score = -1.0
    best_frame: Any = None
    best_ts_us = candidates[0][0]
    best_is_black = True

    for ts_us, _ in candidates:
        if cancel_event.is_set():
            return None
        cap.set(cv2_mod.CAP_PROP_POS_MSEC, ts_us / 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None or frame.size == 0:
            continue
        h, w = frame.shape[:2]
        if w > max_width and w > 0:
            scale = max_width / float(w)
            resized = cv2_mod.resize(
                frame,
                (max(2, int(round(w * scale))), max(2, int(round(h * scale)))),
                interpolation=cv2_mod.INTER_AREA,
            )
        else:
            resized = frame
        rel_pos = (ts_us - start_us) / float(duration_us)
        score, is_black = _score_frame(cv2_mod, np_mod, resized, rel_pos)
        if best_frame is None or score > best_score:
            best_score = score
            best_frame = resized
            best_ts_us = ts_us
            best_is_black = is_black
        if not is_black and abs(rel_pos - 0.5) < 0.05 and score > 1_000_120.0:
            break

    if best_frame is None:
        return None
    dims = _write_jpeg_atomic(cv2_mod, best_frame, output_path, jpeg_quality)
    if dims is None:
        return None
    return best_ts_us, dims[0], dims[1], best_is_black


def _detect_with_ffmpeg(
    *,
    np_mod: Any,
    ffmpeg_bin: str,
    decoders: set[str],
    probe: dict[str, Any],
    file_path: str,
    fps_num: int,
    fps_den: int,
    total_frames: int,
    algorithm: str,
    sensitivity: float,
    adaptive_threshold: float,
    fade_threshold: float,
    min_scene_frames: int,
    frame_skip: int,
    downscale: int,
    request_id: str,
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> tuple[list[tuple[int, int, int | None, int | None]], int, str] | None:
    """Streams downscaled BGR24 frames from FFmpeg into PySceneDetect's exact detectors."""
    from scenedetect import FrameTimecode  # type: ignore[import-not-found]
    from .handlers import JobCancelledError

    target_w, target_h, _ = _compute_target_dims(probe["width"], probe["height"], downscale)
    frame_bytes = target_w * target_h * 3
    fps_val = fps_num / float(fps_den)
    candidates = _build_decode_candidates(
        ffmpeg_bin, decoders, probe["codecName"], file_path, target_w, target_h
    )

    for backend_label, cmd in candidates:
        if cancel_event.is_set():
            raise JobCancelledError("Scene detection cancelled.")

        proc: subprocess.Popen[bytes] | None = None
        err_thread: threading.Thread | None = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                shell=False,
                creationflags=_creation_flags(),
                bufsize=max(frame_bytes * 16, 1024 * 1024),
            )
            err_chunks: list[bytes] = []

            def _drain() -> None:
                if proc and proc.stderr:
                    err_chunks.append(proc.stderr.read())

            err_thread = threading.Thread(target=_drain, daemon=True)
            err_thread.start()

            first_buf = _read_exact(proc.stdout, frame_bytes)
            if len(first_buf) < frame_bytes:
                # Decoder failed to produce a frame (e.g. unsupported GPU/profile) — try next backend.
                _stop_process(proc)
                if err_thread:
                    err_thread.join(timeout=1.0)
                continue

            detector = _make_detector(
                algorithm, sensitivity, adaptive_threshold, fade_threshold, min_scene_frames
            )
            cut_frames: list[int] = []
            frame_idx = 0
            frames_analyzed = 0
            start_detect = time.monotonic()
            last_progress_emit = 0.0
            skip_stride = frame_skip + 1

            def _handle_frame(raw_buf: bytes, idx: int) -> None:
                nonlocal frames_analyzed, last_progress_emit
                if skip_stride == 1 or (idx % skip_stride) == 0:
                    frame = np_mod.frombuffer(raw_buf, dtype=np_mod.uint8).reshape(
                        (target_h, target_w, 3)
                    )
                    tc = FrameTimecode(idx, fps=fps_val)
                    res = detector.process_frame(tc, frame)
                    if res:
                        for cut_tc in res:
                            cut_frames.append(int(cut_tc.frame_num))
                    frames_analyzed += 1

                now = time.monotonic()
                if now - last_progress_emit >= 0.15 or (total_frames > 0 and idx + 1 >= total_frames):
                    last_progress_emit = now
                    processed = idx + 1
                    pct = (
                        min(75.0, (processed / float(total_frames)) * 75.0)
                        if total_frames > 0
                        else 0.0
                    )
                    elapsed_s = max(0.001, now - start_detect)
                    cur_fps = processed / elapsed_s
                    current_us = _to_int_us(processed / fps_val)
                    writer.progress(
                        request_id,
                        stage="detecting",
                        percent=pct,
                        message=(
                            f"Scanning frames ({processed}/{total_frames if total_frames > 0 else '?'}) "
                            f"· {cur_fps:.0f} fps [{backend_label}]"
                        ),
                        processed_units=processed,
                        total_units=total_frames if total_frames > 0 else None,
                        current_time_us=current_us,
                    )

            _handle_frame(first_buf, 0)
            frame_idx = 1

            while True:
                if cancel_event.is_set():
                    _stop_process(proc)
                    raise JobCancelledError("Scene detection cancelled.")
                buf = _read_exact(proc.stdout, frame_bytes)
                if len(buf) < frame_bytes:
                    break
                _handle_frame(buf, frame_idx)
                frame_idx += 1

            rc = proc.wait(timeout=5.0)
            if err_thread:
                err_thread.join(timeout=1.0)
            if rc != 0:
                # Stream aborted unexpectedly mid-decode; fail over to next backend.
                continue

            post_res = detector.post_process(FrameTimecode(frame_idx, fps=fps_val))
            if post_res:
                for cut_tc in post_res:
                    cut_frames.append(int(cut_tc.frame_num))

            # Build ordered scene list matching PySceneDetect start_in_scene=True semantics.
            unique_cuts = sorted(c for c in set(cut_frames) if 0 < c < frame_idx)
            bounds: list[tuple[int, int, int | None, int | None]] = []
            prev_f = 0
            for cut_f in unique_cuts:
                s_us = _to_int_us(prev_f / fps_val)
                e_us = _to_int_us(cut_f / fps_val)
                if e_us > s_us:
                    bounds.append((s_us, e_us, prev_f, cut_f))
                    prev_f = cut_f
            if frame_idx > prev_f:
                bounds.append((_to_int_us(prev_f / fps_val), _to_int_us(frame_idx / fps_val), prev_f, frame_idx))

            return bounds, frame_idx, backend_label
        except JobCancelledError:
            raise
        except Exception:
            continue
        finally:
            _stop_process(proc)
            if err_thread:
                err_thread.join(timeout=0.5)

    return None


def run_scene_detection(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Executes real PySceneDetect scene detection and representative keyframe extraction."""
    from .handlers import JobCancelledError

    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
        from scenedetect import (  # type: ignore[import-not-found]
            SceneManager,
            open_video,
        )
    except ImportError as exc:
        raise RuntimeError(
            f"Scene detection dependency missing ({exc}). Install scenedetect and opencv-python-headless."
        ) from exc

    file_path = args.get("filePath")
    duration_us_arg = args.get("durationUs", 0)
    settings = args.get("settings") if isinstance(args.get("settings"), dict) else {}
    keyframe_output_dir = args.get("keyframeOutputDir")
    keyframe_dir_key = args.get("keyframeDirKey")
    ffmpeg_bin = str(args.get("ffmpegPath") or "ffmpeg")
    ffprobe_bin = str(args.get("ffprobePath") or "ffprobe")

    if not isinstance(file_path, str) or not file_path.strip() or "\x00" in file_path:
        raise ValueError("Invalid video file path.")
    if not os.path.isfile(file_path):
        raise FileNotFoundError("Source video file does not exist or is not a regular file.")

    algorithm = str(settings.get("algorithm", "content"))
    if algorithm not in ("content", "adaptive", "threshold"):
        algorithm = "content"

    sensitivity = float(settings.get("sensitivity", 27.0))
    adaptive_threshold = float(settings.get("adaptiveThreshold", 3.0))
    fade_threshold = float(settings.get("fadeThreshold", 12.0))
    min_scene_duration_ms = int(settings.get("minSceneDurationMs", 500))
    max_scene_duration_ms = settings.get("maxSceneDurationMs")
    frame_skip = max(0, min(10, int(settings.get("frameSkip", 0))))
    downscale = max(0, min(8, int(settings.get("downscale", 0))))
    extract_keyframes = bool(settings.get("extractKeyframes", True))
    keyframe_max_width = max(160, min(1280, int(settings.get("keyframeMaxWidth", 480))))
    keyframe_quality = max(50, min(95, int(settings.get("keyframeQuality", 82))))

    if extract_keyframes and (not isinstance(keyframe_output_dir, str) or not keyframe_output_dir.strip()):
        extract_keyframes = False

    started = time.monotonic()
    writer.progress(
        request_id,
        stage="preparing",
        percent=0.0,
        message="Probing video stream for scene detection…",
        processed_units=0,
        total_units=0,
    )

    t_probe_0 = time.monotonic()
    probe = _probe_video_stream(ffprobe_bin, file_path)
    decoders = _get_available_decoders(ffmpeg_bin) if probe else set()
    probe_ms = round((time.monotonic() - t_probe_0) * 1000.0, 2)

    fps_num, fps_den = _resolve_rational_fps(
        args,
        (probe["fpsNum"] / float(probe["fpsDen"])) if probe and probe["fpsNum"] > 0 and probe["fpsDen"] > 0 else 0.0,
    )
    effective_fps_val = fps_num / float(fps_den)
    total_frames = probe["nbFrames"] if probe and probe["nbFrames"] > 0 else 0
    stream_duration_us = _to_int_us(probe["durationSec"]) if probe and probe["durationSec"] > 0 else 0
    source_duration_us = (
        int(duration_us_arg) if isinstance(duration_us_arg, int) and duration_us_arg > 0 else stream_duration_us
    )
    if total_frames <= 0 and source_duration_us > 0:
        total_frames = int(round((source_duration_us / 1_000_000.0) * effective_fps_val))

    min_scene_frames = max(1, int(round((min_scene_duration_ms / 1000.0) * effective_fps_val)))

    # --- Stage 1: Scene Detection ---
    t_detect_0 = time.monotonic()
    raw_bounds: list[tuple[int, int, int | None, int | None]] = []
    processed_count = 0
    decode_backend = "opencv"

    ff_result = None
    if probe and decoders:
        ff_result = _detect_with_ffmpeg(
            np_mod=np,
            ffmpeg_bin=ffmpeg_bin,
            decoders=decoders,
            probe=probe,
            file_path=file_path,
            fps_num=fps_num,
            fps_den=fps_den,
            total_frames=total_frames,
            algorithm=algorithm,
            sensitivity=sensitivity,
            adaptive_threshold=adaptive_threshold,
            fade_threshold=fade_threshold,
            min_scene_frames=min_scene_frames,
            frame_skip=frame_skip,
            downscale=downscale,
            request_id=request_id,
            writer=writer,
            cancel_event=cancel_event,
        )

    if ff_result is not None:
        raw_bounds, processed_count, decode_backend = ff_result
    else:
        # Fallback: original OpenCV/PySceneDetect open_video path.
        decode_backend = "opencv"
        video = open_video(file_path)
        detected_fps = float(video.frame_rate or 0.0)
        fps_num, fps_den = _resolve_rational_fps(args, detected_fps)
        effective_fps_val = fps_num / float(fps_den)
        total_frames = int(video.duration.get_frames()) if video.duration is not None else total_frames
        cv_stream_dur_us = _to_int_us(video.duration.get_seconds()) if video.duration is not None else 0
        if source_duration_us <= 0:
            source_duration_us = cv_stream_dur_us
        min_scene_frames = max(1, int(round((min_scene_duration_ms / 1000.0) * effective_fps_val)))

        scene_manager = SceneManager()
        if downscale > 0:
            scene_manager.downscale = downscale
            scene_manager.auto_downscale = False
        else:
            scene_manager.auto_downscale = True
        scene_manager.add_detector(
            _make_detector(algorithm, sensitivity, adaptive_threshold, fade_threshold, min_scene_frames)
        )

        last_progress_emit = 0.0
        frames_seen = 0

        def _on_frame(_image: Any, timecode: Any) -> None:
            nonlocal last_progress_emit, frames_seen
            frames_seen = int(timecode.get_frames()) + 1
            if cancel_event.is_set():
                scene_manager.stop()
                return
            now = time.monotonic()
            if now - last_progress_emit < 0.12 and (total_frames <= 0 or frames_seen < total_frames):
                return
            last_progress_emit = now
            detect_pct = min(75.0, (frames_seen / float(total_frames)) * 75.0) if total_frames > 0 else 0.0
            current_us = _to_int_us(timecode.get_seconds())
            writer.progress(
                request_id,
                stage="detecting",
                percent=detect_pct,
                message=f"Scanning frames ({frames_seen}/{total_frames if total_frames > 0 else '?'}) [opencv]",
                processed_units=frames_seen,
                total_units=total_frames if total_frames > 0 else None,
                current_time_us=current_us,
            )

        try:
            processed_count = max(
                int(scene_manager.detect_scenes(video=video, frame_skip=frame_skip, callback=_on_frame)),
                frames_seen,
            )
        finally:
            if hasattr(video, "reset"):
                try:
                    video.reset()
                except Exception:
                    pass
            if hasattr(video, "_cap") and video._cap is not None:
                try:
                    video._cap.release()
                except Exception:
                    pass

        if cancel_event.is_set():
            raise JobCancelledError("Scene detection cancelled.")

        raw_scene_list = scene_manager.get_scene_list(start_in_scene=True)
        for start_tc, end_tc in raw_scene_list:
            s_us = max(0, _to_int_us(start_tc.get_seconds()))
            e_us = max(0, _to_int_us(end_tc.get_seconds()))
            s_frame = max(0, int(start_tc.get_frames()))
            e_frame = max(s_frame + 1, int(end_tc.get_frames()))
            raw_bounds.append((s_us, e_us, s_frame, e_frame))

    detect_ms = round((time.monotonic() - t_detect_0) * 1000.0, 2)
    effective_processing_fps = (
        round(processed_count / (detect_ms / 1000.0), 2) if detect_ms > 0 and processed_count > 0 else 0.0
    )

    if cancel_event.is_set():
        raise JobCancelledError("Scene detection cancelled.")

    # --- Stage 2: Boundary normalization & optional max-duration splitting ---
    t_bound_0 = time.monotonic()
    clean_bounds: list[tuple[int, int, int | None, int | None]] = []
    if not raw_bounds:
        fallback_end_us = (
            source_duration_us
            if source_duration_us > 0
            else _to_int_us(max(processed_count, 1) / effective_fps_val)
        )
        if fallback_end_us > 0:
            clean_bounds.append((0, fallback_end_us, 0, total_frames if total_frames > 0 else None))
    else:
        for s_us, e_us, s_f, e_f in raw_bounds:
            if source_duration_us > 0:
                e_us = min(e_us, source_duration_us)
            if clean_bounds:
                prev_end = clean_bounds[-1][1]
                if s_us < prev_end:
                    s_us = prev_end
            if e_us <= s_us:
                continue
            clean_bounds.append((s_us, e_us, s_f, e_f))

    final_bounds: list[tuple[int, int, int | None, int | None]] = []
    max_dur_us = (
        int(max_scene_duration_ms) * 1000
        if isinstance(max_scene_duration_ms, int) and max_scene_duration_ms >= 500
        else 0
    )
    for s_us, e_us, s_f, e_f in clean_bounds:
        final_bounds.extend(_split_long_scene(s_us, e_us, s_f, e_f, max_dur_us))
    boundary_ms = round((time.monotonic() - t_bound_0) * 1000.0, 2)

    # --- Stage 3: Representative Keyframe Extraction ---
    t_kf_0 = time.monotonic()
    staging_dir: str | None = None
    extracted_count = 0
    keyframe_backend: str | None = None
    scenes_out: list[dict[str, Any]] = []

    if extract_keyframes and isinstance(keyframe_output_dir, str) and final_bounds:
        parent_dir = os.path.dirname(keyframe_output_dir)
        os.makedirs(parent_dir, exist_ok=True)
        staging_dir = f"{keyframe_output_dir}.{os.getpid()}.staging"
        if os.path.exists(staging_dir):
            shutil.rmtree(staging_dir, ignore_errors=True)
        os.makedirs(staging_dir, exist_ok=True)

        total_scenes = len(final_bounds)
        kf_results: dict[int, tuple[int, int, int, bool]] = {}
        try:
            use_ffmpeg_kf = bool(probe and decoders)
            kf_w, kf_h = (
                _compute_keyframe_dims(probe["width"], probe["height"], keyframe_max_width)
                if probe
                else (keyframe_max_width, int(round(keyframe_max_width * 9 / 16)) // 2 * 2)
            )

            if use_ffmpeg_kf and total_scenes >= SINGLE_PASS_KEYFRAME_THRESHOLD and total_frames > 0:
                pass_res = _extract_keyframes_single_pass(
                    cv2_mod=cv2,
                    np_mod=np,
                    ffmpeg_bin=ffmpeg_bin,
                    decoders=decoders,
                    codec_name=probe["codecName"] if probe else "",
                    file_path=file_path,
                    final_bounds=final_bounds,
                    fps_num=fps_num,
                    fps_den=fps_den,
                    kf_w=kf_w,
                    kf_h=kf_h,
                    staging_dir=staging_dir,
                    jpeg_quality=keyframe_quality,
                    request_id=request_id,
                    writer=writer,
                    cancel_event=cancel_event,
                )
                if pass_res is not None:
                    kf_results, keyframe_backend = pass_res

            # Fill any remaining scenes (small videos OR any missed frames from single-pass) via fast -ss.
            missing_indices = [i for i in range(total_scenes) if i not in kf_results]
            if missing_indices and use_ffmpeg_kf:
                if keyframe_backend is None:
                    keyframe_backend = "ffmpeg-seek"
                for done_i, idx in enumerate(missing_indices):
                    if cancel_event.is_set():
                        raise JobCancelledError("Keyframe extraction cancelled.")
                    s_us, e_us, _, _ = final_bounds[idx]
                    out_file = os.path.join(staging_dir, f"scene_{idx + 1:04d}.jpg")
                    kf = _extract_single_keyframe_ffmpeg_seek(
                        cv2_mod=cv2,
                        np_mod=np,
                        ffmpeg_bin=ffmpeg_bin,
                        decoders=decoders,
                        codec_name=probe["codecName"] if probe else "",
                        file_path=file_path,
                        start_us=s_us,
                        end_us=e_us,
                        output_path=out_file,
                        kf_w=kf_w,
                        kf_h=kf_h,
                        jpeg_quality=keyframe_quality,
                        cancel_event=cancel_event,
                    )
                    if cancel_event.is_set():
                        raise JobCancelledError("Keyframe extraction cancelled.")
                    if kf is not None:
                        kf_results[idx] = kf
                    pct = 75.0 + ((len(kf_results)) / float(total_scenes)) * 24.5
                    writer.progress(
                        request_id,
                        stage="extracting-keyframes",
                        percent=min(99.5, pct),
                        message=f"Extracted keyframes ({len(kf_results)}/{total_scenes})",
                        processed_units=done_i + 1,
                        total_units=len(missing_indices),
                        current_time_us=s_us,
                        keyframes_extracted=len(kf_results),
                    )
            missing_indices = [i for i in range(total_scenes) if i not in kf_results]
            if missing_indices:
                # Fall back for actual missing frames, including failed FFmpeg
                # seeks on a host without a working hardware decoder.
                keyframe_backend = f"{keyframe_backend}+opencv-seek" if kf_results and keyframe_backend else "opencv-seek"
                cap = cv2.VideoCapture(file_path)
                try:
                    for idx in missing_indices:
                        if cancel_event.is_set():
                            raise JobCancelledError("Keyframe extraction cancelled.")
                        s_us, e_us, _, _ = final_bounds[idx]
                        out_file = os.path.join(staging_dir, f"scene_{idx + 1:04d}.jpg")
                        kf = _choose_and_extract_keyframe_opencv(
                            cv2_mod=cv2,
                            np_mod=np,
                            cap=cap,
                            start_us=s_us,
                            end_us=e_us,
                            output_path=out_file,
                            max_width=keyframe_max_width,
                            jpeg_quality=keyframe_quality,
                            cancel_event=cancel_event,
                        )
                        if cancel_event.is_set():
                            raise JobCancelledError("Keyframe extraction cancelled.")
                        if kf is not None:
                            kf_results[idx] = kf
                        pct = 75.0 + (len(kf_results) / float(total_scenes)) * 24.5
                        writer.progress(
                            request_id,
                            stage="extracting-keyframes",
                            percent=min(99.5, pct),
                            message=f"Extracted keyframes ({len(kf_results)}/{total_scenes})",
                            processed_units=len(kf_results),
                            total_units=total_scenes,
                            current_time_us=s_us,
                            keyframes_extracted=len(kf_results),
                        )
                finally:
                    cap.release()
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

        for idx, (s_us, e_us, s_f, e_f) in enumerate(final_bounds):
            kf = kf_results.get(idx)
            file_name = f"scene_{idx + 1:04d}.jpg"
            if kf is not None:
                kf_ts_us, kf_w_out, kf_h_out, is_black = kf
                extracted_count += 1
                scenes_out.append(
                    {
                        "sceneId": f"sc_{idx + 1:04d}",
                        "index": idx,
                        "startUs": s_us,
                        "endUs": e_us,
                        "durationUs": e_us - s_us,
                        "startFrame": s_f,
                        "endFrame": e_f,
                        "keyframeTimestampUs": kf_ts_us,
                        "keyframeFileName": file_name,
                        "keyframeWidth": kf_w_out,
                        "keyframeHeight": kf_h_out,
                        "isBlackFallback": is_black,
                    }
                )
            else:
                scenes_out.append(
                    {
                        "sceneId": f"sc_{idx + 1:04d}",
                        "index": idx,
                        "startUs": s_us,
                        "endUs": e_us,
                        "durationUs": e_us - s_us,
                        "startFrame": s_f,
                        "endFrame": e_f,
                        "keyframeTimestampUs": min(e_us - 1, s_us + (e_us - s_us) // 2),
                        "keyframeFileName": None,
                        "keyframeWidth": None,
                        "keyframeHeight": None,
                    }
                )

        # Atomically replace final cache keyframe directory only after all extractions succeed.
        if os.path.exists(keyframe_output_dir):
            shutil.rmtree(keyframe_output_dir, ignore_errors=True)
        os.replace(staging_dir, keyframe_output_dir)
    else:
        for idx, (s_us, e_us, s_f, e_f) in enumerate(final_bounds):
            scenes_out.append(
                {
                    "sceneId": f"sc_{idx + 1:04d}",
                    "index": idx,
                    "startUs": s_us,
                    "endUs": e_us,
                    "durationUs": e_us - s_us,
                    "startFrame": s_f,
                    "endFrame": e_f,
                    "keyframeTimestampUs": None,
                    "keyframeFileName": None,
                    "keyframeWidth": None,
                    "keyframeHeight": None,
                }
            )

    keyframe_ms = round((time.monotonic() - t_kf_0) * 1000.0, 2)

    t_ser_0 = time.monotonic()
    final_duration_us = source_duration_us
    if scenes_out and scenes_out[-1]["endUs"] > final_duration_us:
        final_duration_us = scenes_out[-1]["endUs"]

    serialize_ms = round((time.monotonic() - t_ser_0) * 1000.0, 2)
    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)

    writer.log(
        "info",
        "scene-detection",
        (
            f"Completed: backend={decode_backend} kfBackend={keyframe_backend or 'none'} "
            f"frames={processed_count} scenes={len(scenes_out)} keyframes={extracted_count} "
            f"probeMs={probe_ms} detectMs={detect_ms} fps={effective_processing_fps} "
            f"boundaryMs={boundary_ms} keyframeMs={keyframe_ms} totalMs={elapsed_ms}"
        ),
    )

    return {
        "analyzerId": "reelx.scene_detection",
        "analyzerVersion": SCENE_DETECTOR_VERSION,
        "keyframeExtractorVersion": KEYFRAME_EXTRACTOR_VERSION,
        "algorithm": algorithm,
        "sourceDurationUs": final_duration_us,
        "fpsNumerator": fps_num,
        "fpsDenominator": fps_den,
        "totalFramesProcessed": int(processed_count),
        "keyframeDirKey": keyframe_dir_key if (extract_keyframes and isinstance(keyframe_dir_key, str)) else None,
        "elapsedMs": elapsed_ms,
        "decodeBackend": decode_backend,
        "timings": {
            "probeMs": probe_ms,
            "detectMs": detect_ms,
            "boundaryMs": boundary_ms,
            "keyframeMs": keyframe_ms,
            "serializeMs": serialize_ms,
            "effectiveFps": effective_processing_fps,
            "decodeBackend": decode_backend,
            "keyframeBackend": keyframe_backend,
        },
        "scenes": scenes_out,
    }
