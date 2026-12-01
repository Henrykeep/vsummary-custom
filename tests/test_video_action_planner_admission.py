import unittest
from types import SimpleNamespace

from backend.agent_graph.actions.video_action_planner import requires_video_action
from backend.agent_graph.runtime.nodes import build_plan_and_execute_video_actions_node


class _Planner:
    def __init__(self):
        self.calls = 0

    def run(self, **arguments):
        self.calls += 1
        self.arguments = arguments
        return SimpleNamespace(
            tool_calls=[SimpleNamespace(model_dump=lambda mode="json": {"tool_name": "video_seek"})],
            action_summary="已定位到相关片段。",
        )


class _Executor:
    def execute_call(self, call, context):
        return SimpleNamespace(model_dump=lambda mode="json": {"ok": True})


def _state(message):
    return {
        "session_id": "video|course|lesson",
        "series_id": "course",
        "video_id": "lesson",
        "user_message": message,
        "evidence_items": [{"text": "DDS 使用 QoS 配置通信质量。"}],
        "memory_messages": [],
    }


class VideoActionPlannerAdmissionTests(unittest.TestCase):
    def test_information_question_skips_planner_round(self):
        planner = _Planner()
        node = build_plan_and_execute_video_actions_node(
            video_action_planner=planner,
            tool_executor=_Executor(),
        )

        result = node(_state("请解释 QoS 的 reliability 与 history 有什么区别？"))

        self.assertEqual(planner.calls, 0)
        self.assertEqual(result["tool_calls"], [])
        self.assertEqual(result["tool_results"], [])
        self.assertEqual(result["action_summary"], "")

    def test_explicit_workspace_action_still_uses_planner(self):
        planner = _Planner()
        node = build_plan_and_execute_video_actions_node(
            video_action_planner=planner,
            tool_executor=_Executor(),
        )

        result = node(_state("请跳到 02:15，定位 QoS 不匹配的演示。"))

        self.assertEqual(planner.calls, 1)
        self.assertEqual(result["tool_calls"], [{"tool_name": "video_seek"}])
        self.assertEqual(result["tool_results"], [{"ok": True}])

    def test_note_actions_keep_the_planner_round(self):
        self.assertTrue(requires_video_action("帮我把这一段记到笔记里"))
        self.assertTrue(requires_video_action("整理成笔记并保存"))
        self.assertFalse(requires_video_action("这段内容说明了什么？"))


if __name__ == "__main__":
    unittest.main()
