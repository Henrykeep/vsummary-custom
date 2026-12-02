import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image, ImageDraw

from backend.core.errors import UserVisibleError
from backend.video_summary.generation.ports import NoVideoFramesError
from backend.video_summary.infrastructure.visual_frame_pool import (
    FRAME_POOL_VERSION,
    LABEL_HEIGHT,
    MODEL_INPUT_JPEG_QUALITY,
    MODEL_INPUT_JPEG_SUBSAMPLING,
    MODEL_INPUT_MAX_EDGE,
    _compose_grid,
    _is_distinct_frame,
    _readable_tile,
    build_or_load_visual_frame_pool,
    prepare_model_input_image,
)


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "test-temp"


class VisualFramePoolTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="visual-pool-")
        self.root = Path(self.directory.name).resolve()
        self.root.relative_to(TEST_ROOT.resolve())
        self.addCleanup(self.directory.cleanup)
        self.video = self.root / "source.mp4"
        self.video.write_bytes(b"offline-test-video")

    def frame(self, name, *, size=(1280, 720), color="white", change=None):
        path = self.root / name
        image = Image.new("RGB", size, color)
        if change:
            change(ImageDraw.Draw(image))
        image.save(path, format="PNG")
        return path

    def processor(self, *, duration=3, failure_at=None, all_fail=False, same=False):
        def extract(_video, timestamp, target):
            if all_fail or timestamp == failure_at:
                raise RuntimeError("offline decode failed")
            target.parent.mkdir(parents=True, exist_ok=True)
            shade = 100 if same else (60 + round(timestamp * 30)) % 240
            Image.new("RGB", (640, 360), (shade, 120, 180)).save(target, quality=95)
        return Mock(probe_duration=Mock(return_value=duration), extract_frame=Mock(side_effect=extract))

    def build(self, processor, *, budget=1):
        return build_or_load_visual_frame_pool(video_path=self.video, output_dir=self.root / "output",
            max_input_images=budget, media_processor=processor)

    def manifest(self):
        return self.root / "output" / "visual_frame_pool" / "grid-v2-1" / "manifest.json"

    def test_720p_detail_is_not_downscaled_or_covered_by_timestamp(self):
        source = self.frame("slide.png", change=lambda draw: draw.rectangle((8, 8, 78, 27), fill="red"))
        target = self.root / "grid.jpg"
        _compose_grid([(12.5, source)], target)
        with Image.open(target) as grid:
            self.assertEqual(grid.size, (3840, (720 + LABEL_HEIGHT) * 3))
            pixel = grid.getpixel((20, 15))
            self.assertGreater(pixel[0], 220)
            self.assertLess(pixel[1], 30)
            self.assertEqual(grid.getpixel((600, 100)), (255, 255, 255))
            self.assertIsNotNone(grid.crop((0, 720, 200, 720 + LABEL_HEIGHT)).getbbox())

    def test_downscale_preserves_aspect_ratio_and_never_upscales(self):
        for dimensions, expected in (((1280, 720), (1280, 720)), ((720, 1280), (720, 1280)),
                ((1920, 1080), (1280, 720)), ((640, 480), (640, 480)), ((320, 180), (320, 180))):
            with self.subTest(dimensions=dimensions):
                tile = _readable_tile(Image.new("RGB", dimensions))
                self.assertEqual(tile.size, expected)

    def test_model_input_derivative_downscales_whole_grid_without_touching_source(self):
        source = self.root / "large-grid.jpg"
        image = Image.new("RGB", (3840, 2244), (230, 225, 210))
        draw = ImageDraw.Draw(image)
        for left, top in ((0, 0), (3740, 0), (0, 2144), (3740, 2144)):
            draw.rectangle((left, top, left + 99, top + 99), fill=(240, 20, 20))
        draw.rectangle((1820, 1022, 2019, 1221), fill=(20, 140, 30))
        image.save(source, quality=95)
        source_bytes = source.read_bytes()
        source_mtime = source.stat().st_mtime_ns

        derivative = prepare_model_input_image(source)
        derivative_mtime = derivative.stat().st_mtime_ns
        rebuilt = prepare_model_input_image(source)

        self.assertEqual(rebuilt, derivative)
        self.assertEqual(derivative.stat().st_mtime_ns, derivative_mtime)
        self.assertEqual(derivative.parent.name, "model-inputs-v1")
        self.assertEqual(source.read_bytes(), source_bytes)
        self.assertEqual(source.stat().st_mtime_ns, source_mtime)
        self.assertEqual((MODEL_INPUT_MAX_EDGE, MODEL_INPUT_JPEG_QUALITY, MODEL_INPUT_JPEG_SUBSAMPLING),
            (2560, 88, 2))
        with Image.open(derivative) as image:
            self.assertEqual(image.format, "JPEG")
            self.assertEqual(image.size, (2560, 1496))
            for point in ((2, 2), (2557, 2), (2, 1493), (2557, 1493)):
                red, green, blue = image.getpixel(point)
                self.assertGreater(red, 180)
                self.assertGreater(red, green * 2)
            image.verify()

    def test_model_input_derivative_never_upscales_small_grid(self):
        source = self.root / "small-grid.jpg"
        Image.new("RGB", (720, 480), "white").save(source, quality=90)
        derivative = prepare_model_input_image(source)
        with Image.open(derivative) as image:
            self.assertEqual(image.size, (720, 480))

    def test_model_input_temp_write_survives_real_attempt_hierarchy_path_length(self):
        grids = (self.root / "attempts" / "01M8TVXKT2ME2PQTX11E5AAKVG"
            / "TdLD32KEXj6SS2Xlk9u7vA48v5VGk0R9dFRgVjY9GQ0" / "jobs"
            / "01M7N9SDTT0WWZ3G0ZVSBN0HME" / "visual_frame_pool" / "grid-v2-20" / "grids")
        grids.mkdir(parents=True)
        source = grids / "grid-01.jpg"
        image = Image.new("RGB", (3840, 2244), (230, 225, 210))
        ImageDraw.Draw(image).rectangle((0, 0, 99, 99), fill=(240, 20, 20))
        image.save(source, quality=95)
        source_bytes = source.read_bytes()
        source_mtime = source.stat().st_mtime_ns

        cache_dir = grids / "model-inputs-v1"
        cache_dir.mkdir()
        old_temporary = cache_dir / f".grid-01-{'a' * 20}-{'b' * 32}.tmp.jpg"
        if os.name == "nt":
            self.assertGreaterEqual(len(str(old_temporary)), 260)

        temporary_paths = []
        real_save = Image.Image.save

        def save_and_assert_parent(image, fp, *args, **kwargs):
            temporary_path = Path(fp)
            self.assertTrue(temporary_path.parent.is_dir(), "temporary parent must exist before save")
            self.assertEqual(temporary_path.parent, cache_dir)
            temporary_paths.append(temporary_path)
            return real_save(image, fp, *args, **kwargs)

        with patch.object(Image.Image, "save", new=save_and_assert_parent):
            derivative = prepare_model_input_image(source)

        self.assertEqual(len(temporary_paths), 1)
        self.assertTrue(temporary_paths[0].parent.is_dir())
        self.assertLess(len(str(temporary_paths[0])), 260)
        self.assertEqual(derivative.parent, cache_dir)
        self.assertTrue(derivative.is_file())
        self.assertEqual(list(cache_dir.glob("*.tmp.jpg")), [])
        self.assertEqual(source.read_bytes(), source_bytes)
        self.assertEqual(source.stat().st_mtime_ns, source_mtime)
        with Image.open(derivative) as saved:
            self.assertEqual(saved.format, "JPEG")
            self.assertEqual(saved.size, (2560, 1496))
            saved.verify()

    def test_model_input_cache_refuses_the_system_drive(self):
        source = Path("C:/never-create-model-input-cache.jpg")
        with patch("pathlib.Path.is_file", return_value=True), \
                self.assertRaisesRegex(ValueError, "系统盘"):
            prepare_model_input_image(source)

    def test_grid_letterboxes_mixed_dimensions_without_stretching(self):
        first = self.frame("wide.png", size=(640, 360), color="red")
        second = self.frame("square.png", size=(360, 360), color="blue")
        target = self.root / "mixed.jpg"
        _compose_grid([(0, first), (1, second)], target)
        with Image.open(target) as grid:
            self.assertLess(max(grid.getpixel((640 + 20, 100))), 10)
            self.assertGreater(grid.getpixel((640 + 200, 100))[2], 230)
            self.assertLess(max(grid.getpixel((640 + 620, 100))), 10)

    def test_one_character_or_code_symbol_change_is_not_discarded(self):
        before = self.frame("before.png")
        after = self.frame("after.png", change=lambda draw: draw.line((610, 352, 614, 352), fill="black"))
        self.assertFalse(_is_distinct_frame(before, before))
        self.assertTrue(_is_distinct_frame(after, before))

    def test_color_only_highlight_is_preserved_and_minor_uniform_noise_is_ignored(self):
        before = self.frame("before.png", color=(100, 100, 100))
        noise = self.frame("noise.png", color=(101, 101, 101))
        highlight = self.frame("highlight.png", color=(100, 100, 100),
            change=lambda draw: draw.rectangle((400, 300, 403, 303), fill=(130, 85, 100)))
        self.assertFalse(_is_distinct_frame(noise, before))
        self.assertTrue(_is_distinct_frame(highlight, before))

    def test_budget_mapping_and_duplicate_coverage_survive_cache_roundtrip(self):
        processor = self.processor(same=True)
        pool = self.build(processor)
        self.assertEqual(len(pool.image_paths), 1)
        self.assertEqual(pool.timestamps_by_image, [[0.0]])
        payload = json.loads(self.manifest().read_text(encoding="utf-8"))
        self.assertEqual(payload["version"], FRAME_POOL_VERSION)
        self.assertEqual(payload["coverage"]["candidate_count"], 3)
        self.assertEqual(payload["coverage"]["distinct_count"], 1)
        self.assertEqual(payload["coverage"]["duplicate_timestamps"], [1.0, 2.0])
        self.assertTrue(payload["coverage"]["complete"])
        processor.extract_frame.reset_mock()
        self.assertEqual(self.build(processor), pool)
        processor.extract_frame.assert_not_called()
        self.assertFalse((self.manifest().parent / "raw").exists())

    def test_input_image_budget_still_caps_the_number_of_nine_tile_grids(self):
        pool = self.build(self.processor(duration=18), budget=2)
        self.assertEqual(len(pool.image_paths), 2)
        self.assertEqual([len(group) for group in pool.timestamps_by_image], [9, 9])
        self.assertEqual(pool.timestamps_by_image[0][0], 0)
        self.assertEqual(pool.timestamps_by_image[-1][-1], 17)

    def test_legacy_low_resolution_pool_is_left_intact_and_not_reused(self):
        legacy = self.root / "output" / "visual_frame_pool" / "grid-1"
        legacy.mkdir(parents=True)
        old = legacy / "manifest.json"
        old.write_text('{"images": ["old-grid.jpg"]}', encoding="utf-8")
        processor = self.processor()
        pool = self.build(processor)
        self.assertEqual(processor.extract_frame.call_count, 3)
        self.assertEqual(old.read_text(encoding="utf-8"), '{"images": ["old-grid.jpg"]}')
        self.assertTrue(all("grid-v2-1" in str(path) for path in pool.image_paths))

    def test_outdated_render_settings_and_empty_cache_force_resampling(self):
        for corrupt in (lambda payload: payload.update(version=1),
                lambda payload: payload["render_settings"].update(tile_max_edge=320),
                lambda payload: payload.update(images=[], timestamps=[]),
                lambda payload: payload.update(images=["../outside.jpg"]),
                lambda payload: payload.update(timestamps=[[float("nan")]])):
            processor = self.processor()
            self.build(processor)
            payload = json.loads(self.manifest().read_text(encoding="utf-8"))
            corrupt(payload)
            self.manifest().write_text(json.dumps(payload), encoding="utf-8")
            processor.extract_frame.reset_mock()
            self.build(processor)
            self.assertEqual(processor.extract_frame.call_count, 3)

    def test_all_decode_failures_are_not_cached_as_success(self):
        with self.assertLogs("backend.video_summary.infrastructure.visual_frame_pool", level="WARNING"):
            with self.assertRaises(UserVisibleError) as caught:
                self.build(self.processor(all_fail=True))
        self.assertEqual(caught.exception.code, "visual_frame_extraction_failed")
        self.assertFalse(self.manifest().exists())

    def test_audio_only_is_a_legitimate_empty_result_not_a_cached_visual_success(self):
        processor = self.processor()
        processor.extract_frame.side_effect = NoVideoFramesError("audio only")
        pool = self.build(processor)
        self.assertEqual(pool.image_paths, [])
        self.assertEqual(pool.timestamps_by_image, [])
        self.assertFalse(self.manifest().exists())

    def test_partial_failures_record_missing_coverage_and_are_retried_on_next_run(self):
        processor = self.processor(failure_at=1.0)
        with self.assertLogs("backend.video_summary.infrastructure.visual_frame_pool", level="WARNING") as captured:
            pool = self.build(processor)
        self.assertEqual(pool.timestamps_by_image, [[0.0, 2.0]])
        payload = json.loads(self.manifest().read_text(encoding="utf-8"))
        self.assertEqual(payload["coverage"]["failed_timestamps"], [1.0])
        self.assertFalse(payload["coverage"]["complete"])
        self.assertIn('"failed_count": 1', "\n".join(captured.output))
        recovered = self.processor()
        self.build(recovered)
        self.assertEqual(recovered.extract_frame.call_count, 3)
        self.assertTrue(json.loads(self.manifest().read_text(encoding="utf-8"))["coverage"]["complete"])

    def test_extraction_cancel_is_not_swallowed_or_cached(self):
        processor = self.processor()
        processor.extract_frame.side_effect = InterruptedError("cancelled")
        with self.assertRaises(InterruptedError):
            self.build(processor)
        processor.extract_frame.assert_called_once()
        self.assertFalse(self.manifest().exists())


if __name__ == "__main__":
    unittest.main()
