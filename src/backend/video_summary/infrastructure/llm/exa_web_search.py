"""基于 Exa Search API 的联网搜索网关。

Exa 面向 AI/RAG 场景，返回结构化网页结果和正文片段。本实现直接走
HTTP，不引入额外 SDK 依赖。
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from collections.abc import Callable, Mapping, Sequence
from typing import Any


_DEFAULT_ENDPOINT = "https://api.exa.ai/search"


class ExaWebSearchGateway:
    """调用 Exa Search API 并归一化为联网证据。"""

    def __init__(
        self,
        *,
        api_key: str,
        search_context_size: str = "medium",
        endpoint: str = _DEFAULT_ENDPOINT,
        post_fn: Callable[[str, dict[str, str], bytes, int], bytes] | None = None,
    ) -> None:
        """初始化网关。

        Args:
            api_key: Exa API Key；为空时抛 ``ValueError``。
            search_context_size: 搜索深度；``high`` 使用 ``neural``，其它值
                使用 ``auto``。
            endpoint: Search API 地址。
            post_fn: 可注入的 HTTP POST 函数，便于测试。

        Raises:
            ValueError: API Key 为空。
        """
        normalized_key = api_key.strip()
        if not normalized_key:
            raise ValueError("缺少 Exa API Key，无法启用 Exa 搜索。")
        self._api_key = normalized_key
        self._endpoint = endpoint.strip() or _DEFAULT_ENDPOINT
        self._search_type = "neural" if search_context_size.strip().lower() == "high" else "auto"
        self._post_fn = post_fn or _post_json

    def search(self, query: str, *, max_results: int, timeout_seconds: int) -> list[dict[str, object]]:
        """执行一次 Exa 搜索。

        Args:
            query: 搜索词；为空时抛 ``ValueError``。
            max_results: 最多返回的结果数量。
            timeout_seconds: 网络请求超时时间，单位秒。

        Returns:
            每条形如 ``{"title", "url", "text", "snippet"}`` 的结果列表。

        Raises:
            ValueError: 查询为空。
            RuntimeError: 请求失败、响应无法解析或没有可用结果。
        """
        normalized_query = query.strip()
        if not normalized_query:
            raise ValueError("联网搜索 query 不能为空。")
        if max_results <= 0:
            return []

        payload = {
            "query": normalized_query,
            "type": self._search_type,
            "numResults": int(max_results),
            "contents": {
                "text": {"maxCharacters": 1200},
                "highlights": {"numSentences": 3},
            },
        }
        headers = {
            "x-api-key": self._api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        try:
            raw_response = self._post_fn(
                self._endpoint,
                headers,
                json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                max(1, int(timeout_seconds)),
            )
        except Exception as error:
            raise RuntimeError(f"Exa 搜索请求失败：{error}") from error

        try:
            response = json.loads(raw_response.decode("utf-8", "replace"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise RuntimeError(f"Exa 搜索结果无法解析：{error}") from error

        results = _parse_results(response, max_results=max_results)
        if not results:
            raise RuntimeError("Exa 搜索未返回可引用来源。")
        return results


def _post_json(url: str, headers: dict[str, str], body: bytes, timeout_seconds: int) -> bytes:
    """使用标准库发送 JSON POST 请求。"""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:300]
        raise RuntimeError(f"HTTP {error.code}: {detail}") from error


def _parse_results(response: Any, *, max_results: int) -> list[dict[str, object]]:
    """解析 Exa 响应中的 ``results`` 数组，并按 URL 去重。"""
    results_payload = response.get("results") if isinstance(response, Mapping) else None
    if not isinstance(results_payload, Sequence):
        return []

    results: list[dict[str, object]] = []
    seen_urls: set[str] = set()
    for item in results_payload:
        if not isinstance(item, Mapping):
            continue
        url = str(item.get("url", "")).strip()
        if not value_is_http_url(url) or url in seen_urls:
            continue
        text = str(item.get("text", "")).strip()
        highlights = item.get("highlights")
        if not text and isinstance(highlights, Sequence):
            text = " ".join(str(part).strip() for part in highlights if str(part).strip())
        title = str(item.get("title", "")).strip() or url
        seen_urls.add(url)
        results.append(
            {
                "title": title[:200],
                "url": url,
                "text": text[:1200],
                "snippet": text[:700],
                "score": item.get("score"),
                "published_at": str(item.get("publishedDate", "")).strip(),
            }
        )
        if len(results) >= max_results:
            break
    return results


def value_is_http_url(value: str) -> bool:
    """判断字符串是否为可引用的 HTTP(S) URL。"""
    return value.startswith(("http://", "https://"))
