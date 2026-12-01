import json
import unittest
import urllib.parse
from types import SimpleNamespace

from backend.agent_graph.runtime.nodes import build_optional_web_search_node
from backend.api.adapters.agent_runtime_provider import LazyAgentRuntimeProvider
from backend.video_summary.infrastructure.llm.bing_rss_web_search import BingRssWebSearchGateway
from backend.video_summary.infrastructure.llm.exa_web_search import ExaWebSearchGateway
from backend.video_summary.infrastructure.llm.failover_web_search import FailoverWebSearchGateway
from backend.video_summary.infrastructure.llm.litellm_web_search import LiteLLMNativeWebSearchGateway
from backend.video_summary.infrastructure.llm.tavily_web_search import TavilyWebSearchGateway


RSS_SAMPLE = """<?xml version="1.0" encoding="utf-8"?>
<rss><channel>
  <item>
    <title>第一条 &amp; 结果</title>
    <link>https://example.com/a</link>
    <description>&lt;b&gt;这是&lt;/b&gt; 摘要 A</description>
  </item>
  <item>
    <title>重复链接</title>
    <link>https://example.com/a</link>
    <description>重复项</description>
  </item>
  <item>
    <title>第二条结果</title>
    <link>https://example.com/b</link>
    <description>摘要 B</description>
  </item>
  <item>
    <title>非法链接</title>
    <link>javascript:alert(1)</link>
    <description>忽略</description>
  </item>
</channel></rss>
""".encode("utf-8")


class FakeGateway:
    def __init__(self, *, result=None, error=None):
        self.result = result or []
        self.error = error
        self.calls = []

    def search(self, query, *, max_results, timeout_seconds):
        self.calls.append(
            {
                "query": query,
                "max_results": max_results,
                "timeout_seconds": timeout_seconds,
            }
        )
        if self.error is not None:
            raise self.error
        return self.result


class ClockAdvancingFailureGateway(FakeGateway):
    def __init__(self, *, advance_by, clock):
        super().__init__(error=RuntimeError("primary timed out"))
        self.advance_by = advance_by
        self.clock = clock

    def search(self, query, *, max_results, timeout_seconds):
        self.clock[0] += self.advance_by
        return super().search(
            query,
            max_results=max_results,
            timeout_seconds=timeout_seconds,
        )


class BingRssWebSearchTests(unittest.TestCase):
    def test_parses_and_deduplicates_rss_results(self):
        captured = {}

        def fetch(url, timeout_seconds):
            captured["url"] = url
            captured["timeout"] = timeout_seconds
            return RSS_SAMPLE

        gateway = BingRssWebSearchGateway(fetch_fn=fetch)
        results = gateway.search("最新 AI 新闻", max_results=5, timeout_seconds=8)

        self.assertEqual(captured["timeout"], 8)
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(captured["url"]).query)
        self.assertEqual(query["q"], ["最新 AI 新闻"])
        self.assertEqual(query["format"], ["rss"])
        self.assertIn("%20", captured["url"])
        self.assertEqual(len(results), 2)
        self.assertEqual(results[0]["title"], "第一条 & 结果")
        self.assertEqual(results[0]["text"], "这是 摘要 A")
        self.assertEqual(results[1]["url"], "https://example.com/b")

    def test_rejects_empty_query_and_invalid_xml(self):
        gateway = BingRssWebSearchGateway(fetch_fn=lambda _url, _timeout: b"not xml")
        with self.assertRaises(ValueError):
            gateway.search("   ", max_results=5, timeout_seconds=8)
        with self.assertRaises(RuntimeError):
            gateway.search("query", max_results=5, timeout_seconds=8)

    def test_wraps_fetch_errors(self):
        def fail(_url, _timeout):
            raise OSError("network down")

        gateway = BingRssWebSearchGateway(fetch_fn=fail)
        with self.assertRaisesRegex(RuntimeError, "network down"):
            gateway.search("query", max_results=5, timeout_seconds=8)


class TavilyWebSearchTests(unittest.TestCase):
    def test_sends_key_and_parses_results(self):
        captured = {}

        def post(url, headers, body, timeout_seconds):
            captured.update(
                {
                    "url": url,
                    "headers": headers,
                    "payload": json.loads(body.decode("utf-8")),
                    "timeout": timeout_seconds,
                }
            )
            return json.dumps(
                {
                    "results": [
                        {
                            "title": "Tavily 结果",
                            "url": "https://example.com/tavily",
                            "content": "这是 Tavily 返回的摘要。",
                            "score": 0.91,
                            "published_date": "2026-11-20",
                        },
                        {
                            "title": "重复",
                            "url": "https://example.com/tavily",
                            "content": "重复",
                        },
                    ]
                },
                ensure_ascii=False,
            ).encode("utf-8")

        gateway = TavilyWebSearchGateway(
            api_key="tvly-test-key",
            search_context_size="high",
            post_fn=post,
        )
        results = gateway.search("最新 AI 新闻", max_results=5, timeout_seconds=9)

        self.assertEqual(captured["headers"]["Authorization"], "Bearer tvly-test-key")
        self.assertEqual(captured["payload"]["query"], "最新 AI 新闻")
        self.assertEqual(captured["payload"]["search_depth"], "advanced")
        self.assertEqual(captured["timeout"], 9)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["text"], "这是 Tavily 返回的摘要。")
        self.assertEqual(results[0]["published_at"], "2026-11-20")

    def test_requires_api_key(self):
        with self.assertRaises(ValueError):
            TavilyWebSearchGateway(api_key="  ")

    def test_wraps_request_errors(self):
        def fail(_url, _headers, _body, _timeout):
            raise OSError("network down")

        gateway = TavilyWebSearchGateway(api_key="tvly-test-key", post_fn=fail)
        with self.assertRaisesRegex(RuntimeError, "network down"):
            gateway.search("query", max_results=5, timeout_seconds=9)


class ExaWebSearchTests(unittest.TestCase):
    def test_sends_key_and_parses_deduplicated_results(self):
        captured = {}

        def post(url, headers, body, timeout_seconds):
            captured.update(
                {
                    "url": url,
                    "headers": headers,
                    "payload": json.loads(body.decode("utf-8")),
                    "timeout": timeout_seconds,
                }
            )
            return json.dumps(
                {
                    "results": [
                        {
                            "title": "Exa 结果",
                            "url": "https://example.com/exa",
                            "text": "这是 Exa 返回的正文。",
                            "score": 0.87,
                            "publishedDate": "2026-11-21",
                        },
                        {
                            "title": "仅高亮",
                            "url": "https://example.com/highlight",
                            "highlights": ["第一句。", "第二句。"],
                        },
                        {
                            "title": "重复",
                            "url": "https://example.com/exa",
                            "text": "重复内容。",
                        },
                        {
                            "title": "非法链接",
                            "url": "javascript:alert(1)",
                            "text": "忽略。",
                        },
                    ]
                },
                ensure_ascii=False,
            ).encode("utf-8")

        gateway = ExaWebSearchGateway(
            api_key="exa-test-key",
            search_context_size="high",
            post_fn=post,
        )
        results = gateway.search("最新 AI 新闻", max_results=5, timeout_seconds=12)

        self.assertEqual(captured["headers"]["x-api-key"], "exa-test-key")
        self.assertEqual(captured["payload"]["query"], "最新 AI 新闻")
        self.assertEqual(captured["payload"]["type"], "neural")
        self.assertEqual(captured["payload"]["numResults"], 5)
        self.assertEqual(captured["payload"]["contents"]["text"]["maxCharacters"], 1200)
        self.assertEqual(captured["timeout"], 12)
        self.assertEqual(len(results), 2)
        self.assertEqual(results[0]["text"], "这是 Exa 返回的正文。")
        self.assertEqual(results[0]["published_at"], "2026-11-21")
        self.assertEqual(results[1]["text"], "第一句。 第二句。")

    def test_requires_api_key_and_wraps_request_errors(self):
        with self.assertRaises(ValueError):
            ExaWebSearchGateway(api_key="  ")

        def fail(_url, _headers, _body, _timeout):
            raise OSError("network down")

        gateway = ExaWebSearchGateway(api_key="exa-test-key", post_fn=fail)
        with self.assertRaisesRegex(RuntimeError, "network down"):
            gateway.search("query", max_results=5, timeout_seconds=9)


class FailoverWebSearchTests(unittest.TestCase):
    def setUp(self):
        self.now = 0.0
        self.clock = lambda: self.now
        self.fallback_result = [
            {"title": "来源", "url": "https://example.com", "text": "摘要", "snippet": "摘要"}
        ]

    def test_primary_failure_falls_back_and_opens_cooldown(self):
        primary = FakeGateway(error=RuntimeError("native unavailable"))
        fallback = FakeGateway(result=self.fallback_result)
        gateway = FailoverWebSearchGateway(
            primary=primary,
            fallback=fallback,
            primary_timeout_seconds=6,
            primary_cooldown_seconds=300,
            clock=self.clock,
        )

        self.assertEqual(gateway.search("query", max_results=5, timeout_seconds=10), self.fallback_result)
        self.assertEqual(primary.calls[0]["timeout_seconds"], 6)
        self.assertEqual(fallback.calls[0]["timeout_seconds"], 10)

        gateway.search("query", max_results=5, timeout_seconds=10)
        self.assertEqual(len(primary.calls), 1)
        self.assertEqual(len(fallback.calls), 2)

    def test_empty_primary_result_also_triggers_fallback(self):
        primary = FakeGateway(result=[])
        fallback = FakeGateway(result=self.fallback_result)
        gateway = FailoverWebSearchGateway(primary=primary, fallback=fallback, clock=self.clock)

        self.assertEqual(gateway.search("query", max_results=5, timeout_seconds=10), self.fallback_result)

    def test_both_fail_raises_combined_error(self):
        gateway = FailoverWebSearchGateway(
            primary=FakeGateway(error=RuntimeError("primary down")),
            fallback=FakeGateway(error=RuntimeError("fallback down")),
            clock=self.clock,
        )
        with self.assertRaisesRegex(RuntimeError, "primary down.*fallback down"):
            gateway.search("query", max_results=5, timeout_seconds=10)

    def test_primary_success_skips_fallback(self):
        primary_result = [
            {"title": "原生", "url": "https://example.com/native", "text": "摘要", "snippet": "摘要"}
        ]
        primary = FakeGateway(result=primary_result)
        fallback = FakeGateway(result=self.fallback_result)
        gateway = FailoverWebSearchGateway(primary=primary, fallback=fallback, clock=self.clock)

        self.assertEqual(gateway.search("query", max_results=5, timeout_seconds=10), primary_result)
        self.assertEqual(fallback.calls, [])

    def test_fallback_uses_only_the_remaining_total_budget(self):
        now = [0.0]
        primary = ClockAdvancingFailureGateway(advance_by=7.0, clock=now)
        fallback = FakeGateway(result=self.fallback_result)
        gateway = FailoverWebSearchGateway(
            primary=primary,
            fallback=fallback,
            primary_timeout_seconds=6,
            clock=lambda: now[0],
        )

        self.assertEqual(gateway.search("query", max_results=5, timeout_seconds=10), self.fallback_result)
        self.assertEqual(fallback.calls[0]["timeout_seconds"], 3)


class AutoWebSearchRoutingTests(unittest.TestCase):
    def _build_gateway(self, *, exa_api_key="", tavily_api_key=""):
        provider = object.__new__(LazyAgentRuntimeProvider)
        settings = SimpleNamespace(
            web_search=SimpleNamespace(
                enabled=True,
                provider="auto",
                mode="auto",
                search_context_size="medium",
                timeout_seconds=30,
            )
        )
        env_settings = SimpleNamespace(
            provider="openai",
            model="gpt-test",
            base_url="https://api.example.com",
            api_key="sk-test",
            exa_api_key=exa_api_key,
            tavily_api_key=tavily_api_key,
        )
        return provider._build_web_search_gateway(
            settings=settings,
            env_settings=env_settings,
        )

    def test_auto_prefers_exa_then_tavily_then_bing_then_native(self):
        gateway = self._build_gateway(exa_api_key="exa-test", tavily_api_key="tvly-test")

        self.assertIsInstance(gateway, FailoverWebSearchGateway)
        self.assertIsInstance(gateway._primary, ExaWebSearchGateway)
        self.assertEqual(gateway._primary_timeout_seconds, 12)
        self.assertIsInstance(gateway._fallback, FailoverWebSearchGateway)
        self.assertIsInstance(gateway._fallback._primary, TavilyWebSearchGateway)
        self.assertIsInstance(gateway._fallback._fallback, FailoverWebSearchGateway)
        self.assertIsInstance(gateway._fallback._fallback._primary, BingRssWebSearchGateway)
        self.assertIsInstance(
            gateway._fallback._fallback._fallback,
            LiteLLMNativeWebSearchGateway,
        )

    def test_auto_skips_missing_exa_key(self):
        gateway = self._build_gateway(tavily_api_key="tvly-test")

        self.assertIsInstance(gateway, FailoverWebSearchGateway)
        self.assertIsInstance(gateway._primary, TavilyWebSearchGateway)
        self.assertIsInstance(gateway._fallback, FailoverWebSearchGateway)
        self.assertIsInstance(gateway._fallback._primary, BingRssWebSearchGateway)


class OptionalWebSearchNodeTests(unittest.TestCase):
    def test_search_failure_does_not_abort_graph(self):
        node = build_optional_web_search_node(
            web_search_gateway=FakeGateway(error=RuntimeError("timeout")),
            web_search_settings=SimpleNamespace(enabled=True, max_results=5, timeout_seconds=10),
        )
        state = {
            "session_id": "session",
            "scope_type": "series",
            "series_id": "series",
            "user_message": "请联网搜索最新资料",
            "retrieval_results": [],
        }

        result = node(state)

        self.assertEqual(result["web_search_results"], [])
        self.assertFalse(result["web_search_used"])
        self.assertIn("timeout", result["web_search_error"])

    def test_prefers_normalized_query(self):
        gateway = FakeGateway(
            result=[{"title": "来源", "url": "https://example.com", "text": "摘要", "snippet": "摘要"}]
        )
        node = build_optional_web_search_node(
            web_search_gateway=gateway,
            web_search_settings=SimpleNamespace(enabled=True, max_results=5, timeout_seconds=10),
        )
        state = {
            "session_id": "session",
            "scope_type": "series",
            "series_id": "series",
            "user_message": "你能不能帮我联网查一下那个东西",
            "query_understanding": {"normalized_query": "STM32 端侧 AI 部署限制"},
            "retrieval_results": [],
        }

        node(state)

        self.assertEqual(gateway.calls[0]["query"], "STM32 端侧 AI 部署限制")


if __name__ == "__main__":
    unittest.main()
