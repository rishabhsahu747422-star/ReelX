"""Regression tests for bounded visual decoding (PYTHONPATH=python python -m unittest discover -s tests -p test_visual_analysis_worker.py)."""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np
from reelx_worker import visual_analysis as visual
from reelx_worker.handlers import JobCancelledError


class LightweightMetrics:
    """Test double for OpenCV; these tests exercise sampling, not metric accuracy."""
    CV_64F = 0

    @staticmethod
    def absdiff(a, b):
        return np.abs(a.astype(np.int16) - b.astype(np.int16))

    @staticmethod
    def Laplacian(gray, _kind):
        return gray.astype(np.float64)


class VisualSamplingTests(unittest.TestCase):
    def test_48_minute_source_uses_distributed_local_sampling(self):
        duration = (48 * 60 + 17) * 1_000_000
        step, count, sparse = visual._activity_sampling_plan(duration)
        self.assertTrue(sparse)
        self.assertEqual(count, 180)
        self.assertLessEqual(step, 60_000)
        size = visual.ACTIVITY_CURVE_W * visual.ACTIVITY_CURVE_H
        buf = bytes([20]) * size + bytes([50]) * size
        writer = Mock()
        with patch.object(visual, "_bounded_decode", return_value=buf) as decode:
            curve = visual._extract_activity_curve(
                "ffmpeg", "fixture.mp4", duration, threading.Event(),
                LightweightMetrics, np, writer, "test",
            )
        self.assertIsNotNone(curve)
        self.assertEqual(len(curve["timestampsUs"]), count)
        self.assertGreater(curve["timestampsUs"][-1], 0.98 * duration)
        self.assertEqual(curve["timestampsUs"], sorted(set(curve["timestampsUs"])))
        self.assertEqual(curve["motionScores"][10], round(30 / 255, 5))
        self.assertEqual(decode.call_count, count)
        for call in decode.call_args_list:
            cmd = call.args[0]
            self.assertEqual(cmd[cmd.index("-frames:v") + 1], "2")
            self.assertIn("-ss", cmd)
        self.assertEqual(writer.progress.call_count, count + 1)
        self.assertEqual(writer.progress.call_args.kwargs["processed_units"], count)
        self.assertEqual(writer.progress.call_args.kwargs["percent"], 98.0)

    def test_long_visual_candidates_reach_tail_without_truncating_oversampled_list(self):
        duration = (48 * 60 + 17) * 1_000_000
        frames, _ = visual._build_candidate_timestamps("video", "interval", duration, 2000, 24, 500, [])
        self.assertEqual(len(frames), 24)
        self.assertGreater(frames[-1][0], 0.95 * duration)

    def test_optional_activity_stops_after_failed_decodes(self):
        writer = Mock()
        with patch.object(visual, "_bounded_decode", return_value=None) as decode:
            curve = visual._extract_activity_curve(
                "ffmpeg", "fixture.mp4", 2_897_000_000, threading.Event(),
                LightweightMetrics, np, writer, "test",
            )
        self.assertIsNone(curve)
        self.assertEqual(decode.call_count, 3)
        self.assertEqual(writer.progress.call_count, 4)
        writer.log.assert_called()

    def test_blocked_child_has_deadline_and_cancellation(self):
        cmd = [sys.executable, "-c", "import time; time.sleep(30)"]
        t0 = time.monotonic()
        self.assertIsNone(visual._bounded_decode(cmd, threading.Event(), 0.3))
        self.assertLess(time.monotonic() - t0, 5.0)
        cancel = threading.Event()
        timer = threading.Timer(0.2, cancel.set)
        timer.start()
        try:
            with self.assertRaises(JobCancelledError):
                visual._bounded_decode(cmd, cancel, 25.0)
        finally:
            timer.cancel()

    @unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg missing")
    def test_real_short_ffmpeg_decode_and_progress(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp) / "fixture.mp4")
            subprocess.run([
                "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                "testsrc2=size=160x90:rate=10:duration=3",
                "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", path,
            ], check=True, timeout=15)
            writer = Mock()
            curve = visual._extract_activity_curve(
                "ffmpeg", path, 3_000_000, threading.Event(),
                LightweightMetrics, np, writer, "test",
            )
            self.assertIsNotNone(curve)
            self.assertEqual(curve["sampleIntervalMs"], 500)
            self.assertEqual(curve["timestampsUs"], list(range(0, 3_000_000, 500_000)))
            self.assertEqual(writer.progress.call_args.kwargs["processed_units"], 6)
            self.assertTrue(any(m > 0 for m in curve["motionScores"][1:]))


if __name__ == "__main__":
    unittest.main()
