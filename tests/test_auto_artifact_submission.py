from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from backend.api.di.bootstrap import _submit_auto_artifact_job


class AutoArtifactSubmissionTests(unittest.TestCase):
    def setUp(self):
        self.jobs = Mock()

    def test_without_execution_claim_uses_workspace_identity(self):
        _submit_auto_artifact_job(
            self.jobs,
            workspace_id="workspace-from-workspace",
            claim=None,
            series_id="series-1",
            video_id="video-1",
            artifact="knowledge_cards",
        )

        self.assertEqual(
            self.jobs.submit.call_args.kwargs,
            {
                "workspace_id": "workspace-from-workspace",
                "resource_type": "video",
                "resource_id": "video-1",
                "operation": "generate_video_knowledge_cards",
                "request_payload": {
                    "series_id": "series-1",
                    "video_id": "video-1",
                },
                "active_key": "video:video-1:generate_video_knowledge_cards",
                "idempotency_scope_id": None,
                "idempotency_key": None,
                "parent_job_id": None,
            },
        )

    def test_execution_claim_controls_workspace_and_parent(self):
        claim = SimpleNamespace(
            id="parent-job",
            workspace_id="workspace-from-claim",
        )

        _submit_auto_artifact_job(
            self.jobs,
            workspace_id="workspace-from-workspace",
            claim=claim,
            series_id="series-1",
            video_id="video-1",
            artifact="mindmap",
        )

        kwargs = self.jobs.submit.call_args.kwargs
        self.assertEqual(kwargs["workspace_id"], "workspace-from-claim")
        self.assertEqual(kwargs["parent_job_id"], "parent-job")
        self.assertEqual(kwargs["operation"], "generate_video_mindmap")
        self.assertEqual(
            kwargs["request_payload"],
            {
                "series_id": "series-1",
                "video_id": "video-1",
                "max_depth": None,
            },
        )


if __name__ == "__main__":
    unittest.main()
