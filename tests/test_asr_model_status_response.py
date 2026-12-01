from pathlib import Path
from types import SimpleNamespace
import unittest

from backend.local.routes.settings import _to_asr_model_response, list_rag_models
from backend.video_summary.infrastructure.asr.huggingface_asr_models import AsrModelInfo
from backend.video_summary.infrastructure.rag.rag_models import RagModelStatus


class AsrModelStatusResponseTests(unittest.TestCase):
    def test_latest_job_identity_is_present_for_active_and_terminal_states(self):
        for status in ("queued", "running", "cancelling", "succeeded", "cancelled", "failed"):
            with self.subTest(status=status):
                job = SimpleNamespace(id="job-current", status=status, failure_detail="下载失败")
                active = job if status in {"queued", "running", "cancelling"} else None
                event = SimpleNamespace(progress=25.0, detail="下载中")
                repository = SimpleNamespace(active_for_resource=lambda **kwargs: active,
                    latest_for_resource=lambda **kwargs: job, latest_event=lambda *args, **kwargs: event)
                tracker = SimpleNamespace(get_snapshot=lambda key: SimpleNamespace(status="idle", progress=None, detail=None, error=None))
                container = SimpleNamespace(job_repository=repository, model_download_progress_tracker=tracker,
                    whisper_cpp_model_manager=SimpleNamespace(resolve_model_dir=lambda identifier: Path("D:/models") / identifier))
                model = AsrModelInfo("small", "Small", status == "succeeded", True, False, "模型结构校验说明")
                response = _to_asr_model_response("whisper_cpp", model, container, context=SimpleNamespace(workspace_id="workspace"))
                self.assertEqual(response.job_id, "job-current")
                self.assertEqual(response.downloaded, status == "succeeded")
                if active is not None:
                    self.assertEqual(response.status, "cancelling" if status == "cancelling" else "running")
                    self.assertEqual(response.detail, "下载中")
                elif status == "failed":
                    self.assertEqual(response.error, "下载失败")
                else:
                    self.assertEqual(response.detail, "模型结构校验说明")
                    self.assertEqual(response.status, "completed" if status == "succeeded" else "cancelled")
                    self.assertIsNone(response.progress)

    def test_terminal_status_is_explicit_without_fabricating_progress(self):
        for status, ready, expected in (("cancelled", False, "cancelled"), ("succeeded", True, "completed"), ("succeeded", False, "idle")):
            with self.subTest(status=status, ready=ready):
                job = SimpleNamespace(id="latest-job", status=status)
                repository = SimpleNamespace(active_for_resource=lambda **kwargs: None,
                    latest_for_resource=lambda **kwargs: job, latest_event=lambda *args, **kwargs: None)
                rag = RagModelStatus("embedding", "Embedding", "example/model", "D:/models", "检索", ready,
                    "idle", 40.0, "验证状态", None)
                tracker = SimpleNamespace(get_snapshot=lambda key: SimpleNamespace(status="idle", progress=40.0, detail=None, error=None))
                container = SimpleNamespace(job_repository=repository, model_download_progress_tracker=tracker,
                    rag_model_manager=SimpleNamespace(list_models=lambda: [rag]),
                    whisper_cpp_model_manager=SimpleNamespace(resolve_model_dir=lambda identifier: Path("D:/models") / identifier))
                context = SimpleNamespace(workspace_id="workspace")
                asr = _to_asr_model_response("whisper_cpp", AsrModelInfo("small", "Small", ready, True, False, "验证状态"), container, context=context)
                responses = [asr, *list_rag_models(container, context)]
                for response in responses:
                    self.assertEqual(response.status, expected)
                    self.assertEqual(response.job_id, "latest-job")
                    self.assertIsNone(response.progress)
                    self.assertEqual(response.detail, "验证状态")


if __name__ == "__main__":
    unittest.main()
