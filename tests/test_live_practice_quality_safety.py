import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


MODULE_PATH = Path(__file__).resolve().parents[1] / "tools" / "verify_practice_quality.py"


def _module():
    spec = importlib.util.spec_from_file_location("verify_practice_quality", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class LivePracticeSafetyTests(unittest.TestCase):
    def test_default_run_refuses_before_creating_an_async_or_model_request(self):
        module = _module()
        with patch.object(module.sys, "argv", ["verify_practice_quality.py"]), \
                patch.object(module, "run_checks") as checks, patch.object(module.sys, "stderr", Mock()):
            with self.assertRaises(SystemExit) as stopped:
                module.main()
        self.assertEqual(stopped.exception.code, 2)
        checks.assert_not_called()

    def test_opt_in_cannot_set_an_unbounded_provider_call_budget(self):
        module = _module()
        for budget in ("0", "7", "1000", "-1"):
            with self.subTest(budget=budget), patch.object(module.sys, "argv", ["verify_practice_quality.py", "--live", "--max-calls", budget]), \
                    patch.object(module, "run_checks") as checks, patch.object(module.sys, "stderr", Mock()), self.assertRaises(SystemExit):
                module.main()
            checks.assert_not_called()

    def test_eval_fixture_is_self_contained_with_explicit_constraints(self):
        module = _module()
        data = module.source_fixture()
        unsupported = module.unsupported_fixture(data)
        self.assertEqual(data["source"]["video_id"], "synthetic-video")
        self.assertIn("本节没有给出任何统一数值", data["source"]["segments"][1]["text"])
        self.assertEqual(len(unsupported["questions"]), 3)
        self.assertEqual({question["sources"][0]["segment_id"] for question in unsupported["questions"]}, {"rule"})
        self.assertEqual(data["source"]["segments"][1]["start_seconds"], 40)


if __name__ == "__main__":
    unittest.main()
