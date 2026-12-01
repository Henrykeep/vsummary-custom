import base64
import io
import shutil
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from backend.video_summary.generation import FlatMindmapPayload
from backend.video_summary.infrastructure.llm.litellm_mindmap_generator import LiteLLMMindmapGenerator


class _RecordingGateway:
    def __init__(self):
        self.calls = []

    async def acomplete_structured(self, messages, **kwargs):
        self.calls.append(messages)
        return FlatMindmapPayload.model_validate({"nodes": [
            {"id": "root", "parent_id": None, "title": "主题", "summary": f"分支{len(self.calls)}",
             "start_seconds": 0, "end_seconds": 1},
        ]})


class MindmapImageTransportTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        cache_root = Path(__file__).resolve().parents[1] / ".cache"
        cache_root.mkdir(exist_ok=True)
        self.root = Path(tempfile.mkdtemp(prefix="mindmap-image-test-", dir=cache_root))
        self.addCleanup(shutil.rmtree, self.root, True)

    def frame(self, name: str, size=(4000, 3000)) -> Path:
        path = self.root / name
        Image.new("RGB", size, (240, 235, 220)).save(path, format="JPEG", quality=95)
        return path

    async def test_large_frames_are_downscaled_before_upload(self):
        frames = [self.frame("one.jpg"), self.frame("two.jpg")]
        gateway = _RecordingGateway()
        generator = LiteLLMMindmapGenerator(gateway)

        await generator.generate(title="课程", duration_seconds=100, summary_data={}, visual_frame_paths=frames)

        parts = [part for part in gateway.calls[0][0]["content"] if part.get("type") == "image_url"]
        self.assertEqual(len(parts), 2)
        for part in parts:
            encoded = part["image_url"]["url"].split(",", 1)[1]
            with Image.open(io.BytesIO(base64.b64decode(encoded))) as image:
                self.assertLessEqual(max(image.size), 2560)

    async def test_many_frames_are_split_across_bounded_requests(self):
        frames = [self.frame(f"frame-{index}.jpg", size=(320, 180)) for index in range(10)]
        gateway = _RecordingGateway()
        generator = LiteLLMMindmapGenerator(gateway)

        result = await generator.generate(title="课程", duration_seconds=100, summary_data={}, visual_frame_paths=frames)

        image_counts = []
        for call in gateway.calls:
            content = call[0]["content"]
            image_counts.append(
                sum(1 for part in content if part.get("type") == "image_url")
                if isinstance(content, list) else 0
            )
        self.assertTrue(all(count <= 8 for count in image_counts))
        self.assertEqual(sum(image_counts), len(frames))
        self.assertEqual(len(result["children"]), len(gateway.calls))


if __name__ == "__main__":
    unittest.main()
