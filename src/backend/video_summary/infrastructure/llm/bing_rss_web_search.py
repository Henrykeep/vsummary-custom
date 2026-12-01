"""基于 Bing RSS 的轻量联网搜索网关。

该网关不依赖额外 API Key：请求 Bing 的公开 RSS 搜索结果，解析标题、链接
与摘要，供 Agent 的联网证据链路使用。它适合作为模型原生
`web_search_options` 不可用时的真实搜索后备。
"""

from __future__ import annotations

import html
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

from collections.abc import Callable
from typing import Any


_DEFAULT_ENDPOINT = "https://www.bing.com/search"
_DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)
_TAG_PATTERN = re.compile(r"<[^>]+>")
_WHITESPACE_PATTERN = re.compile(r"\s+")


class BingRssWebSearchGateway:
    """通过 Bing RSS 搜索并返回可引用结果。

    业务场景：模型供应商不支持原生联网搜索，或原生搜索未返回 citations
    时，使用真实搜索结果为回答提供 URL 与摘要证据。
    """

    def __init__(
        self,
        *,
        endpoint: str = _DEFAULT_ENDPOINT,
        fetch_fn: Callable[[str, int], bytes] | None = None,
        user_agent: str = _DEFAULT_USER_AGENT,
    ) -> None:
        """初始化网关。

        Args:
            endpoint: Bing 搜索地址；测试中可替换为假地址。
            fetch_fn: 可注入的抓取函数，签名 ``(url, timeout_seconds) -> bytes``；
                为 ``None`` 时使用标准库 ``urllib``。
            user_agent: 请求 User-Agent；Bing 对默认 Python UA 不友好。
        """
        self._endpoint = endpoint.strip() or _DEFAULT_ENDPOINT
        self._fetch_fn = fetch_fn or _fetch_url
        self._user_agent = user_agent

    def search(self, query: str, *, max_results: int, timeout_seconds: int) -> list[dict[str, object]]:
        """执行一次 Bing RSS 搜索。

        Args:
            query: 用户查询；为空或仅含空白时抛 ``ValueError``。
            max_results: 最多返回的结果数量；小于等于 0 时返回空列表。
            timeout_seconds: 网络请求超时时间，单位秒。

        Returns:
            每条形如 ``{"title", "url", "text", "snippet"}`` 的结果列表。

        Raises:
            ValueError: 查询为空。
            RuntimeError: 请求失败、XML 无法解析或没有可用结果。
        """
        normalized_query = query.strip()
        if not normalized_query:
            raise ValueError("联网搜索 query 不能为空。")
        if max_results <= 0:
            return []

        url = self._build_search_url(normalized_query)
        try:
            raw_response = self._fetch_fn(url, max(1, int(timeout_seconds)))
        except Exception as error:
            raise RuntimeError(f"Bing RSS 搜索请求失败：{error}") from error

        try:
            root = ET.fromstring(raw_response)
        except ET.ParseError as error:
            raise RuntimeError(f"Bing RSS 搜索结果无法解析：{error}") from error

        results = _parse_rss_items(root, max_results=max_results)
        if not results:
            raise RuntimeError("Bing RSS 搜索未返回可引用来源。")
        return results

    def _build_search_url(self, query: str) -> str:
        """构造 Bing RSS URL。

        参数值使用 ``%20`` 编码空格。Bing RSS 对 ``+`` 编码处理不正确，
        会把空格并入关键词并返回明显无关的泛化结果；市场参数也会降低
        中文长查询的相关性，因此这里只保留必要参数。
        """
        separator = "&" if "?" in self._endpoint else "?"
        params = urllib.parse.urlencode(
            {
                "format": "rss",
                "q": query,
            },
            quote_via=urllib.parse.quote,
        )
        return f"{self._endpoint}{separator}{params}"


def _fetch_url(url: str, timeout_seconds: int) -> bytes:
    """使用标准库抓取 URL 内容。"""
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": _DEFAULT_USER_AGENT,
            "Accept": "application/rss+xml, application/xml;q=0.9, */*;q=0.8",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
        return response.read()


def _parse_rss_items(root: ET.Element, *, max_results: int) -> list[dict[str, object]]:
    """解析 RSS ``item`` 节点，过滤无效 URL 并按 URL 去重。"""
    results: list[dict[str, object]] = []
    seen_urls: set[str] = set()
    for item in root.findall(".//item"):
        link = _clean_text(item.findtext("link"))
        if not _is_http_url(link) or link in seen_urls:
            continue
        title = _clean_text(item.findtext("title")) or link
        description = _clean_text(item.findtext("description"))
        snippet = _truncate(description or title, limit=700)
        seen_urls.add(link)
        results.append(
            {
                "title": _truncate(title, limit=200),
                "url": link,
                "text": snippet,
                "snippet": snippet,
            }
        )
        if len(results) >= max_results:
            break
    return results


def _clean_text(value: Any) -> str:
    """去掉 RSS 摘要中的 HTML 标签、实体和多余空白。"""
    if not isinstance(value, str):
        return ""
    without_tags = _TAG_PATTERN.sub(" ", value)
    return _WHITESPACE_PATTERN.sub(" ", html.unescape(without_tags)).strip()


def _truncate(value: str, *, limit: int) -> str:
    """按字符上限截断文本，并保留可读的省略号。"""
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 1)].rstrip() + "…"


def _is_http_url(value: str) -> bool:
    """判断字符串是否为可引用的 HTTP(S) URL。"""
    if not value:
        return False
    parsed = urllib.parse.urlsplit(value)
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)
