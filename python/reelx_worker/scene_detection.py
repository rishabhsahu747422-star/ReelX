"""Real scene detection (PySceneDetect) and representative keyframe extraction (OpenCV).

Design guarantees:
- Streams video frame-by-frame (never loads full video into RAM).
- Uses rational FPS conversion to integer microseconds.
- Supports ContentDetector, AdaptiveDetector, and ThresholdDetector (fade-to-black).
- Smart representative keyframe selection avoids black/blank frames when better frames exist.
- Reports real frame/keyframe progress and honors cancellation cleanly with temp-file cleanup.
"""

from __future__ import annotations

import os
import shutil
import threading
import time
from fractions import Fraction
from typing import Any

from .protocol import JsonlWriter

SCENE_DETECTOR_VERSION = "1.0.0"
KEYFRAME_EXTRACTOR_VERSION = "1.0.0"

NEAR_BLACK_MEAN_LUMA = 18.0
NEAR_FLAT_STD_LUMA = 8.0
CANDIDATE_RATIOS = (0.20, 0.35, 0.50, 0.65, 0.80)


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


def _choose_and_extract_keyframe(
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
    """Samples up to 5 candidate timestamps inside [start_us, end_us) and saves the best JPEG.

    Returns (timestamp_us, width, height, is_black_fallback) or None if decoding failed.
    """
    duration_us = max(1, end_us - start_us)
    # Keep timestamps strictly inside [start_us, end_us) even for tiny clips.
    max_ts_us = max(start_us, end_us - 1_000)

    candidates: list[int] = []
    seen: set[int] = set()
    for ratio in CANDIDATE_RATIOS:
        ts = min(max_ts_us, max(start_us, start_us + int(round(duration_us * ratio))))
        if ts not in seen:
            seen.add(ts)
            candidates.append(ts)
    if not candidates:
        candidates = [start_us]

    best_score = -1.0
    best_frame: Any = None
    best_ts_us = candidates[0]
    best_is_black = True

    for ts_us in candidates:
        if cancel_event.is_set():
            return None

        cap.set(cv2_mod.CAP_PROP_POS_MSEC, ts_us / 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None or frame.size == 0:
            continue

        # Resize down first for fast scoring and bounded memory usage.
        h, w = frame.shape[:2]
        if w > max_width and w > 0:
            scale = max_width / float(w)
            new_w = max(2, int(round(w * scale)))
            new_h = max(2, int(round(h * scale)))
            resized = cv2_mod.resize(frame, (new_w, new_h), interpolation=cv2_mod.INTER_AREA)
        else:
            resized = frame

        gray = cv2_mod.cvtColor(resized, cv2_mod.COLOR_BGR2GRAY)
        mean_luma = float(np_mod.mean(gray))
        std_luma = float(np_mod.std(gray))
        is_black = mean_luma < NEAR_BLACK_MEAN_LUMA or std_luma < NEAR_FLAT_STD_LUMA

        # Sharpness via Laplacian variance + gentle midpoint bonus.
        sharpness = float(cv2_mod.Laplacian(gray, cv2_mod.CV_64F).var())
        rel_pos = (ts_us - start_us) / float(duration_us)
        midpoint_bonus = 1.0 - abs(rel_pos - 0.5) * 0.3

        # Strongly prefer any non-black frame over black/flat candidates.
        score = (1_000_000.0 if not is_black else 0.0) + (sharpness * midpoint_bonus) + std_luma
        if best_frame is None or score > best_score:
            best_score = score
            best_frame = resized
            best_ts_us = ts_us
            best_is_black = is_black

        # Early exit when the midpoint candidate is already crisp and clearly non-black.
        if not is_black and abs(rel_pos - 0.5) < 0.05 and sharpness > 120.0:
            break

    if best_frame is None:
        return None

    out_h, out_w = best_frame.shape[:2]
    tmp_path = f"{output_path}.{os.getpid()}.tmp.jpg"
    try:
        written = cv2_mod.imwrite(
            tmp_path,
            best_frame,
            [int(cv2_mod.IMWRITE_JPEG_QUALITY), int(jpeg_quality)],
        )
        if not written or not os.path.isfile(tmp_path) or os.path.getsize(tmp_path) == 0:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            return None
        os.replace(tmp_path, output_path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        return None

    return best_ts_us, int(out_w), int(out_h), best_is_black


def run_scene_detection(
    request_id: str,
    args: dict[str, Any],
    writer: JsonlWriter,
    cancel_event: threading.Event,
) -> dict[str, Any]:
    """Executes real PySceneDetect scene detection and OpenCV keyframe extraction."""
    from .handlers import JobCancelledError

    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
        from scenedetect import (  # type: ignore[import-not-found]
            AdaptiveDetector,
            ContentDetector,
            SceneManager,
            ThresholdDetector,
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
        message="Opening video stream for scene detection…",
        processed_units=0,
        total_units=0,
    )

    video = open_video(file_path)
    detected_fps = float(video.frame_rate or 0.0)
    fps_num, fps_den = _resolve_rational_fps(args, detected_fps)
    effective_fps = fps_num / float(fps_den)

    total_frames = int(video.duration.get_frames()) if video.duration is not None else 0
    stream_duration_us = _to_int_us(video.duration.get_seconds()) if video.duration is not None else 0
    source_duration_us = int(duration_us_arg) if isinstance(duration_us_arg, int) and duration_us_arg > 0 else stream_duration_us
    if stream_duration_us > 0 and source_duration_us > 0:
        # Clamp strictly to the safer shorter duration if rounding differs slightly.
        source_duration_us = min(source_duration_us, max(stream_duration_us, source_duration_us))

    min_scene_frames = max(1, int(round((min_scene_duration_ms / 1000.0) * effective_fps)))

    scene_manager = SceneManager()
    if downscale > 0:
        scene_manager.downscale = downscale
        scene_manager.auto_downscale = False
    else:
        scene_manager.auto_downscale = True

    if algorithm == "adaptive":
        scene_manager.add_detector(
            AdaptiveDetector(
                adaptive_threshold=adaptive_threshold,
                min_scene_len=min_scene_frames,
            )
        )
    elif algorithm == "threshold":
        scene_manager.add_detector(
            ThresholdDetector(
                threshold=fade_threshold,
                min_scene_len=min_scene_frames,
                add_final_scene=True,
            )
        )
    else:
        scene_manager.add_detector(
            ContentDetector(
                threshold=sensitivity,
                min_scene_len=min_scene_frames,
            )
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
        detect_pct = 0.0
        if total_frames > 0:
            detect_pct = min(75.0, (frames_seen / float(total_frames)) * 75.0)
        current_us = _to_int_us(timecode.get_seconds())
        writer.progress(
            request_id,
            stage="detecting",
            percent=detect_pct,
            message=f"Scanning frames ({frames_seen}/{total_frames if total_frames > 0 else '?'})",
            processed_units=frames_seen,
            total_units=total_frames if total_frames > 0 else None,
            current_time_us=current_us,
        )

    try:
        processed_count = scene_manager.detect_scenes(
            video=video,
            frame_skip=frame_skip,
            callback=_on_frame,
        )
    finally:
        # Release OpenCV/PySceneDetect reader handle promptly.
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
    # Build canonical integer-microsecond raw bounds (handles 0-cut videos cleanly!).
    raw_bounds: list[tuple[int, int, int | None, int | None]] = []
    if not raw_scene_list:
        fallback_end_us = source_duration_us if source_duration_us > 0 else _to_int_us(max(processed_count, 1) / effective_fps)
        if fallback_end_us > 0:
            raw_bounds.append((0, fallback_end_us, 0, total_frames if total_frames > 0 else None))
    else:
        for start_tc, end_tc in raw_scene_list:
            s_us = max(0, _to_int_us(start_tc.get_seconds()))
            e_us = max(0, _to_int_us(end_tc.get_seconds()))
            if source_duration_us > 0:
                e_us = min(e_us, source_duration_us)
            if raw_bounds:
                prev_end = raw_bounds[-1][1]
                if s_us < prev_end:
                    s_us = prev_end
            if e_us <= s_us:
                continue
            s_frame = max(0, int(start_tc.get_frames()))
            e_frame = max(s_frame + 1, int(end_tc.get_frames()))
            raw_bounds.append((s_us, e_us, s_frame, e_frame))

    # Optional maxSceneDurationMs splitting.
    final_bounds: list[tuple[int, int, int | None, int | None]] = []
    max_dur_us = (
        int(max_scene_duration_ms) * 1000
        if isinstance(max_scene_duration_ms, int) and max_scene_duration_ms >= 500
        else 0
    )
    for s_us, e_us, s_f, e_f in raw_bounds:
        final_bounds.extend(_split_long_scene(s_us, e_us, s_f, e_f, max_dur_us))

    # Extract representative keyframes into an isolated staging dir and swap cleanly.
    staging_dir: str | None = None
    extracted_count = 0
    scenes_out: list[dict[str, Any]] = []

    if extract_keyframes and isinstance(keyframe_output_dir, str) and final_bounds:
        parent_dir = os.path.dirname(keyframe_output_dir)
        os.makedirs(parent_dir, exist_ok=True)
        staging_dir = f"{keyframe_output_dir}.{os.getpid()}.staging"
        if os.path.exists(staging_dir):
            shutil.rmtree(staging_dir, ignore_errors=True)
        os.makedirs(staging_dir, exist_ok=True)

        cap = cv2.VideoCapture(file_path)
        try:
            total_scenes = len(final_bounds)
            for idx, (s_us, e_us, s_f, e_f) in enumerate(final_bounds):
                if cancel_event.is_set():
                    raise JobCancelledError("Keyframe extraction cancelled.")

                file_name = f"scene_{idx + 1:04d}.jpg"
                out_file = os.path.join(staging_dir, file_name)
                kf = _choose_and_extract_keyframe(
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
                    kf_ts_us, kf_w, kf_h, is_black = kf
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
                            "keyframeWidth": kf_w,
                            "keyframeHeight": kf_h,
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

                pct = 75.0 + ((idx + 1) / float(total_scenes)) * 25.0
                writer.progress(
                    request_id,
                    stage="extracting-keyframes",
                    percent=min(99.9, pct),
                    message=f"Extracted keyframes ({idx + 1}/{total_scenes})",
                    processed_units=idx + 1,
                    total_units=total_scenes,
                    current_time_us=s_us,
                    keyframes_extracted=extracted_count,
                )
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise
        finally:
            cap.release()

        # Replace final cache keyframe directory cleanly after all extractions succeed.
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

    final_duration_us = source_duration_us
    if scenes_out and scenes_out[-1]["endUs"] > final_duration_us:
        final_duration_us = scenes_out[-1]["endUs"]

    elapsed_ms = round((time.monotonic() - started) * 1000.0, 2)
    return {
        "analyzerId": "reelx.scene_detection",
        "analyzerVersion": SCENE_DETECTOR_VERSION,
        "keyframeExtractorVersion": KEYFRAME_EXTRACTOR_VERSION,
        "algorithm": algorithm,
        "sourceDurationUs": final_duration_us,
        "fpsNumerator": fps_num,
        "fpsDenominator": fps_den,
        "totalFramesProcessed": int(max(processed_count, frames_seen)),
        "keyframeDirKey": keyframe_dir_key if (extract_keyframes and isinstance(keyframe_dir_key, str)) else None,
        "elapsedMs": elapsed_ms,
        "scenes": scenes_out,
    }
