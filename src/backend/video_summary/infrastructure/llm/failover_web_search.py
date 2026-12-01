"""联网搜索的主备切换网关。

当主搜索（例如模型原生 ``web_search_options``）失败或未返回结果时，
自动切换到真实搜索后备。主搜索失败后会进入冷却期，避免每次对话都先
等待一个已知不可用的通道。
"""

from __future__ import annotations

import logging

from threading import Lock
from time import monotonic
from typing import Any


LOGGER = logging.getLogger(__name__)


class FailoverWebSearchGateway:
    """按“主搜索 → 备用搜索”顺序执行，并维护主搜索冷却时间。"""

    def __init__(
        self,
        *,
        primary: Any,
        fallback: Any,
        primary_timeout_seconds: int = 6,
        primary_cooldown_seconds: int = 300,
        clock=monotonic,
    ) -> None:
        """初始化网关。

        Args:
            primary: 主搜索网关，需实现 ``search(query, max_results=..., timeout_seconds=...)``。
            fallback: 备用搜索网关，接口与主搜索一致。
            primary_timeout_seconds: 主搜索单次等待上限，避免原生通道拖慢整体链路。
            primary_cooldown_seconds: 主搜索失败后的冷却时间，期间直接走备用搜索。
            clock: 单调时钟函数，测试中可注入。
        """
        self._primary = primary
        self._fallback = fallback
        self._primary_timeout_seconds = max(1, int(primary_timeout_seconds))
        self._primary_cooldown_seconds = max(0, int(primary_cooldown_seconds))
        self._clock = clock
        self._primary_retry_at = 0.0
        self._lock = Lock()

    def search(self, query: str, *, max_results: int, timeout_seconds: int) -> list[dict[str, object]]:
        """先尝试主搜索，失败或为空时回退到备用搜索。

        ``timeout_seconds`` 是整条调用链的总预算。主搜索失败后会先用掉一部分，
        备用搜索只能使用剩余时间，避免多层回退把一次搜索拖成几十秒。

        Raises:
            RuntimeError: 主搜索和备用搜索均失败。
        """
        started_at = self._clock()
        total_timeout_seconds = max(1, int(timeout_seconds))
        primary_error: Exception | None = None
        if self._primary_available():
            try:
                results = self._primary.search(
                    query,
                    max_results=max_results,
                    timeout_seconds=min(total_timeout_seconds, self._primary_timeout_seconds),
                )
                if results:
                    return list(results)[:max_results]
                primary_error = RuntimeError("主搜索未返回结果。")
            except Exception as error:
                primary_error = error
            self._open_primary_cooldown()
            LOGGER.warning("Primary web search failed; falling back to backup search: %s", primary_error)
        else:
            primary_error = RuntimeError("主搜索处于冷却期。")

        remaining_seconds = int(total_timeout_seconds - max(0.0, self._clock() - started_at))
        if remaining_seconds <= 0:
            raise RuntimeError(f"联网搜索失败；总超时预算已耗尽；主搜索：{primary_error}") from primary_error
        try:
            results = self._fallback.search(
                query,
                max_results=max_results,
                timeout_seconds=remaining_seconds,
            )
        except Exception as error:
            raise RuntimeError(f"联网搜索失败；主搜索：{primary_error}；备用搜索：{error}") from error
        if not results:
            raise RuntimeError(f"联网搜索未返回可引用来源；主搜索：{primary_error}")
        return list(results)[:max_results]

    def _primary_available(self) -> bool:
        """判断主搜索是否已过冷却期。"""
        with self._lock:
            return self._clock() >= self._primary_retry_at

    def _open_primary_cooldown(self) -> None:
        """记录主搜索失败并开启冷却期。"""
        with self._lock:
            self._primary_retry_at = self._clock() + self._primary_cooldown_seconds
