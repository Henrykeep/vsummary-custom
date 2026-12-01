"""Agent 聊天与会话管理路由。

提供 Agent 对话（流式/非流式）、Session 生命周期管理、
上下文预算查询和知识记忆状态监控的 HTTP 端点。
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import closing
from contextvars import copy_context
import json
import logging
import math
from queue import Empty, Queue
from threading import Event, Thread
from time import monotonic

import anyio
from fastapi import APIRouter, HTTPException, Depends
from backend.api.di.container import ApiContainerDep
from backend.api.dependencies import get_workspace_context
from backend.core.context import WorkspaceContext
from backend.core.chat_queue import ChatQueueFull
from backend.api.adapters.chat_execution import ChatExecution
from fastapi.responses import StreamingResponse

from backend.agent.memory.context import AgentContext
from backend.agent.session.directory import chat_scope_key, same_chat_scope, session_created_at, session_title, snapshot_context
from backend.agent.schemas.action_plan import AgentActionPlan, AgentTurnResult, ScopeType
from backend.agent.schemas.stream_events import AgentStreamEvent
from backend.api.dependencies import WorkspaceServicesDep
from backend.api.schemas.responses import (
    AgentChatRequest,
    AgentChatResponse,
    AgentContextUsageRequest,
    AgentContextUsageResponse,
    AgentSessionClearRequest,
    AgentSessionRecoveryRequest,
    AgentSessionRecoveryResponse,
    AgentSessionDirectoryEntry,
    AgentSessionDirectoryResponse,
    AgentSessionImportRequest,
    CitationResponse,
)
from backend.api.schemas.sse import encode_sse_event, context_bound_iterator
from backend.core.ids import new_ulid
from backend.core.metering import bind_operation_id
from backend.shared.llm.litellm_gateway import bind_llm_cancellation, capture_llm_progress
from backend.video_summary.infrastructure.rag.rag_models import (
    RAG_EMBEDDING_REQUIRED_MESSAGE,
    RAG_MODEL_DOWNLOAD_MESSAGE,
)

LOGGER = logging.getLogger(__name__)
router = APIRouter()
_SSE_KEEPALIVE_SECONDS = 12.0
_MODEL_QUEUE_EVENTS = {
    "llm_queue_wait",
    "llm_queue_ready",
    "llm_queue_cancelled",
    "llm_queue_interrupted",
    "llm_queue_requeued",
}


class _AgentStreamingResponse(StreamingResponse):
    def __init__(self, content, *, cancelled: Event, **kwargs):
        super().__init__(content, **kwargs)
        self._cancelled = cancelled
        self._source_iterator = content

    async def listen_for_disconnect(self, receive):
        try:
            await super().listen_for_disconnect(receive)
        finally:
            self._cancelled.set()

    async def __call__(self, scope, receive, send):
        try:
            async with anyio.create_task_group() as tasks:
                async def send_stream():
                    try:
                        await self.stream_response(send)
                    except OSError:
                        pass
                    finally:
                        self._cancelled.set()
                        tasks.cancel_scope.cancel()

                tasks.start_soon(send_stream)
                await self.listen_for_disconnect(receive)
                tasks.cancel_scope.cancel()
        finally:
            self._cancelled.set()
            self._source_iterator.close()
        if self.background is not None:
            await self.background()


@router.post("/api/agent/chat", response_model=AgentChatResponse)
def agent_chat(request: AgentChatRequest, container: WorkspaceServicesDep, host: ApiContainerDep, ownership: WorkspaceContext = Depends(get_workspace_context)) -> AgentChatResponse:
    """POST /api/agent/chat — 非流式 Agent 对话。

    将用户消息送入 LangGraph Agent 图执行完整的一次推理回合，
    返回最终回答、Action Plan 和引文列表。
    若 RAG 模型未就绪则直接返回阻断提示，不执行 Agent 图。

    Args:
        request: 包含 session_id、消息文本和可选上下文的 DTO。
        container: FastAPI 依赖注入的 API 容器。

    Returns:
        AgentChatResponse，含 assistant_message、plan 和 citations。

    Raises:
        HTTPException(503): Agent 图执行过程中发生异常。
    """
    _, context_override = _authorized_session_context(request.session_id, request.context, container, ownership.actor_id)
    summary_block_message = _resolve_summary_block_message(context_override, container)
    if summary_block_message:
        raise HTTPException(status_code=409, detail=summary_block_message)
    rag_block_message = _resolve_rag_block_message(context_override, container)
    if rag_block_message:
        return _build_rag_block_response(context_override, rag_block_message)

    try:
        if host.chat_queue is None:
            result = container.get_agent_graph_service().run_turn(session_id=request.session_id, user_message=request.message, context_override=context_override)
        else:
            execution = ChatExecution(host, ownership)
            try:
                for _ in execution.admission_events():
                    pass
                with execution.running() as check:
                    check()
                    result = container.get_agent_graph_service().run_turn(session_id=request.session_id, user_message=request.message, context_override=context_override)
                    check()
                    execution.finish('succeeded')
            finally:
                execution.finish('failed')
    except Exception as error:
        LOGGER.exception("Agent chat failed")
        raise HTTPException(status_code=503, detail=_format_agent_error(error)) from error
    return AgentChatResponse.from_result(result)


@router.post("/api/agent/chat/stream")
def agent_chat_stream(request: AgentChatRequest, container: WorkspaceServicesDep, host: ApiContainerDep, ownership: WorkspaceContext = Depends(get_workspace_context)) -> StreamingResponse:
    """POST /api/agent/chat/stream — 流式 Agent 对话（SSE）。

    与 `/api/agent/chat` 共享同一请求体，但以 Server-Sent Events 流
    逐步推送思考、Action、回答和引文事件，前端可逐 token 渲染。
    若 RAG 模型未就绪则推送阻断消息后立即结束流。

    Args:
        request: 包含 session_id、消息文本和可选上下文的 DTO。
        container: FastAPI 依赖注入的 API 容器。

    Returns:
        StreamingResponse（`text/event-stream`），逐个推送 Agent 执行事件。

    Raises:
        异常不直接向 HTTP 抛出，而是编码为 ``error`` SSE 事件推送。
    """
    _, context_override = _authorized_session_context(request.session_id, request.context, container, ownership.actor_id)

    try:
        execution = ChatExecution(host, ownership) if host.chat_queue is not None else None
    except ChatQueueFull as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    operation_id = execution.id if execution is not None else new_ulid()
    cancelled = Event()

    def event_iterator():
        summary_block_message = _resolve_summary_block_message(context_override, container)
        if summary_block_message:
            if execution is not None:
                execution.finish('failed')
            yield encode_sse_event("error", {"message": summary_block_message, "operation_id": operation_id})
            return
        rag_block_message = _resolve_rag_block_message(context_override, container)
        if rag_block_message:
            if execution is not None:
                execution.finish('failed')
            yield from _stream_rag_block_message(rag_block_message, operation_id=operation_id)
            return
        debug_trace: dict[str, object] | None = {} if _is_agent_debug_enabled(container) else None
        def events():
            service = container.get_agent_graph_service()
            return service.stream_with_context(session_id=request.session_id, user_message=request.message, context_override=context_override, debug_trace=debug_trace)
        try:
            if execution is None:
                with closing(_bridge_agent_stream(events, operation_id=operation_id, cancelled=cancelled)) as bridge:
                    for event in bridge:
                        if isinstance(event, str):
                            yield event
                        else:
                            yield _encode_agent_event(event, operation_id)
            else:
                for admission in execution.admission_events():
                    if admission is None:
                        yield ': waiting\n\n'
                    else:
                        yield encode_sse_event('queue', {**admission, 'operation_id': operation_id})
                with execution.running() as check:
                    with closing(_bridge_agent_stream(events, operation_id=operation_id, poll_check=check, cancelled=cancelled)) as bridge:
                        for event in bridge:
                            if isinstance(event, str):
                                yield event
                                continue
                            if event.type == 'answer_completed':
                                execution.finish('succeeded')
                            yield _encode_agent_event(event, operation_id)
                    execution.finish('succeeded')
            _log_agent_debug_trace(request, debug_trace)
        except GeneratorExit:
            raise
        except Exception as error:
            _log_agent_debug_trace(request, debug_trace)
            LOGGER.exception('Agent chat stream failed')
            yield encode_sse_event('error', {'message': _format_agent_error(error), 'operation_id': operation_id})
        finally:
            if execution is not None:
                execution.finish('cancelled')

    return _AgentStreamingResponse(
        context_bound_iterator(event_iterator()),
        cancelled=cancelled,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/api/agent/context/usage", response_model=AgentContextUsageResponse)
def get_agent_context_usage(request: AgentContextUsageRequest, container: WorkspaceServicesDep,
        ownership: WorkspaceContext = Depends(get_workspace_context)) -> AgentContextUsageResponse:
    """POST /api/agent/context/usage — 查询上下文预算使用情况。

    返回当前 session 的 token 预算快照，包括各来源（system prompt、
    历史消息、RAG 文档等）的估算 token 数及使用百分比，
    前端据此决定是否需要压缩上下文。

    Args:
        request: 包含 session_id 和可选上下文范围的 DTO。
        container: FastAPI 依赖注入的 API 容器。

    Returns:
        AgentContextUsageResponse，含 token 使用详情与告警级别。
    """
    _, context_override = _authorized_session_context(request.session_id, request.context, container, ownership.actor_id)
    usage = container.get_agent_context_usage().inspect(
        session_id=request.session_id,
        context_override=context_override,
    )
    return AgentContextUsageResponse(
        session_id=usage.session_id,
        scope_type=usage.scope_type,
        memory_key=usage.memory_key,
        estimated_total_tokens=usage.estimated_total_tokens,
        window_tokens=usage.window_tokens,
        reserved_output_tokens=usage.reserved_output_tokens,
        warning_threshold_tokens=usage.warning_threshold_tokens,
        compact_threshold_tokens=usage.compact_threshold_tokens,
        blocking_threshold_tokens=usage.blocking_threshold_tokens,
        remaining_tokens=usage.remaining_tokens,
        usage_percent=usage.usage_percent,
        level=usage.level,
        sources=[
            {
                "id": source.id,
                "label": source.label,
                "estimated_tokens": source.estimated_tokens,
            }
            for source in usage.sources
        ],
    )


@router.get("/api/agent/memory/status")
def get_agent_memory_status(container: WorkspaceServicesDep) -> dict[str, object]:
    """GET /api/agent/memory/status — 查询知识记忆刷新进度。

    返回后台知识记忆刷新任务的状态快照（进度百分比、状态、详情），
    前端按需轮询此端点以展示刷新进度条。

    Args:
        container: FastAPI 依赖注入的 API 容器。

    Returns:
        包含 status、progress、detail 等字段的进度快照字典。
    """
    return container.knowledge_memory_progress_tracker.get_snapshot("agent-memory-refresh").to_dict()


@router.post("/api/agent/session/recover", response_model=AgentSessionRecoveryResponse)
def recover_agent_session(request: AgentSessionRecoveryRequest, container: WorkspaceServicesDep,
        ownership: WorkspaceContext = Depends(get_workspace_context)) -> AgentSessionRecoveryResponse:
    """POST /api/agent/session/recover — 恢复 Agent Session。

    从 session 持久化存储中取出指定 session 的历史消息快照，
    若 session 不存在则返回 restored=False 的空结果。

    Args:
        request: 包含待恢复 session_id 的 DTO。
        container: FastAPI 依赖注入的 API 容器。

    Returns:
        AgentSessionRecoveryResponse，含 restored 标记、消息列表及元数据。
    """
    snapshot, _ = _authorized_session_context(request.session_id, request.context, container, ownership.actor_id)
    if snapshot is None:
        return AgentSessionRecoveryResponse(
            session_id=request.session_id,
            restored=False,
            messages=[],
        )
    return AgentSessionRecoveryResponse(
        session_id=snapshot.session_id,
        restored=True,
        memory_key=snapshot.memory_key,
        updated_at=snapshot.updated_at,
        message_count=snapshot.message_count,
        messages=[
            {
                "role": message.role,
                "content": message.content,
                "created_at": message.created_at,
                "citations": [CitationResponse.from_model(item) for item in message.citations],
            }
            for message in snapshot.messages
        ],
    )


@router.post("/api/agent/session/clear")
def clear_agent_session(request: AgentSessionClearRequest, container: WorkspaceServicesDep,
        ownership: WorkspaceContext = Depends(get_workspace_context)) -> dict[str, object]:
    """POST /api/agent/session/clear — 清除 Agent Session。

    删除指定 session 的所有持久化消息记录，
    用于用户主动重置对话上下文。

    Args:
        request: 包含待清除 session_id 的 DTO。
        container: FastAPI 依赖注入的 API 容器。

    Returns:
        {"status": "cleared", "session_id": ...}
    """
    _, context = _authorized_session_context(request.session_id, request.context, container, ownership.actor_id)
    try:
        container.agent_session_store.clear_snapshot(request.session_id, actor_id=ownership.actor_id, context=context)
    except LookupError as error:
        raise HTTPException(status_code=404, detail="session not found") from error
    return {"status": "cleared", "session_id": request.session_id}


@router.get("/api/agent/sessions", response_model=AgentSessionDirectoryResponse)
def list_agent_sessions(container: WorkspaceServicesDep, scope_type: str, series_id: str, video_id: str | None = None,
        ownership: WorkspaceContext = Depends(get_workspace_context)) -> AgentSessionDirectoryResponse:
    context = _validate_session_context(AgentContext(session_id="directory", scope_type=scope_type,
        series_id=series_id, video_id=video_id), container)
    return _session_directory(context, container, ownership.actor_id)


@router.post("/api/agent/sessions/import", response_model=AgentSessionDirectoryResponse)
def import_agent_sessions(request: AgentSessionImportRequest, container: WorkspaceServicesDep,
        ownership: WorkspaceContext = Depends(get_workspace_context)) -> AgentSessionDirectoryResponse:
    context = _validate_session_context(_build_agent_context_override("directory", request.context), container)
    scope_key = chat_scope_key(context)
    entries = []
    for entry in request.sessions:
        existing = container.agent_session_store.get_snapshot(entry.session_id, actor_id=ownership.actor_id)
        if existing is not None:
            if not same_chat_scope(snapshot_context(existing), context):
                raise HTTPException(status_code=404, detail="session not found")
        elif entry.session_id != scope_key and not (
                entry.session_id.startswith(f"{scope_key}::") and entry.session_id[len(scope_key) + 2:]):
            raise HTTPException(status_code=404, detail="session not found")
        entries.append({"session_id": entry.session_id, "title": entry.title.strip() or "当前对话",
            **({"created_at": entry.created_at.isoformat()} if entry.created_at is not None else {}),
            **({"updated_at": entry.updated_at.isoformat()} if entry.updated_at is not None else {})})
    try:
        container.agent_session_store.register_sessions(context, entries, actor_id=ownership.actor_id)
    except LookupError as error:
        raise HTTPException(status_code=404, detail="session not found") from error
    return _session_directory(context, container, ownership.actor_id)


def _session_directory(context: AgentContext, container, actor_id: str) -> AgentSessionDirectoryResponse:
    snapshots = container.agent_session_store.list_snapshots(context, actor_id=actor_id)
    return AgentSessionDirectoryResponse(scope_key=chat_scope_key(context), sessions=[
        AgentSessionDirectoryEntry(session_id=snapshot.session_id, title=session_title(snapshot),
            created_at=session_created_at(snapshot), updated_at=snapshot.updated_at,
            message_count=snapshot.message_count) for snapshot in snapshots])


def _validate_session_context(context: AgentContext | None, container) -> AgentContext:
    if context is None or context.scope_type not in {"series", "video"} or not context.series_id:
        raise HTTPException(status_code=422, detail="请选择对话所属系列或视频。")
    library = container.list_video_library.run()
    series = next((item for item in library.series if item.id == context.series_id), None)
    if series is None:
        raise HTTPException(status_code=404, detail="session scope not found")
    video = next((item for item in series.videos if item.id == context.video_id), None) if context.scope_type == "video" else None
    if context.scope_type == "video" and video is None:
        raise HTTPException(status_code=404, detail="session scope not found")
    return context.model_copy(update={"series_title": series.title,
        "video_id": video.id if video is not None else None,
        "video_title": video.title if video is not None else None})


def _authorized_session_context(session_id: str, request_context, container, actor_id: str):
    snapshot = container.agent_session_store.get_snapshot(session_id, actor_id=actor_id)
    context = _build_agent_context_override(session_id, request_context)
    if snapshot is not None:
        actual_context = _validate_session_context(snapshot_context(snapshot), container)
        if context is not None and not same_chat_scope(_validate_session_context(context, container), actual_context):
            raise HTTPException(status_code=404, detail="session not found")
        return snapshot, actual_context
    return None, _validate_session_context(context, container) if context is not None else None


def _build_agent_context_override(session_id: str, request_context) -> AgentContext | None:
    """根据请求中的上下文字段构建 `AgentContext` 覆盖对象。

    Args:
        session_id: 当前 session ID。
        request_context: 请求中携带的上下文 DTO。

    Returns:
        若请求上下文为 None 则返回 None，否则返回填充后的 `AgentContext`。
    """
    if request_context is None:
        return None
    return AgentContext(
        session_id=session_id,
        scope_type=request_context.scope_type or "series",
        series_id=request_context.series_id,
        series_title=request_context.series_title,
        video_id=request_context.video_id,
        video_title=request_context.video_title,
    )


def _resolve_rag_block_message(context: AgentContext | None, container) -> str | None:
    """检测当前 scope 是否需要 RAG 模型但模型未就绪，返回阻断提示。

    Args:
        context: Agent 上下文（若为 None 或非 series scope 则不阻断）。
        container: API 容器。

    Returns:
        若 RAG 模型正在下载或尚未下载则返回中文提示文案，否则返回 None。
    """
    if context is None or context.scope_type != ScopeType.SERIES.value:
        return None
    if container.embedding_provider != "fastembed":
        return None
    rag_model_manager = container.rag_model_manager
    if rag_model_manager.has_active_download():
        return RAG_MODEL_DOWNLOAD_MESSAGE
    if not rag_model_manager.is_downloaded("embedding"):
        return RAG_EMBEDDING_REQUIRED_MESSAGE
    return None


def _resolve_summary_block_message(context: AgentContext | None, container) -> str | None:
    """没有 AI 概况时阻止进入对话链路。"""
    if context is None or not context.series_id:
        return None
    if context.scope_type == ScopeType.VIDEO.value:
        if not context.video_id or container.get_video_summary.run(context.series_id, context.video_id) is None:
            return "当前视频尚未生成 AI 概况，请先生成概况后再进行对话。"
        return None
    library = container.list_video_library.run()
    series = next((item for item in library.series if item.id == context.series_id), None)
    if series is None or not any(video.processed for video in series.videos):
        return "当前系列尚未生成 AI 概况，请先生成至少一个视频概况后再进行对话。"
    return None


def _build_rag_block_response(context: AgentContext | None, message: str) -> AgentChatResponse:
    """构造一个“RAG 模型不可用”的占位 AgentTurnResult 响应。

    Args:
        context: 原始 Agent 上下文（用于推断 scope_type）。
        message: 要返回给用户的阻断提示文案。

    Returns:
        包装后的 AgentChatResponse。
    """
    scope_type = ScopeType.SERIES if context is None or context.scope_type == ScopeType.SERIES.value else ScopeType.VIDEO
    return AgentChatResponse.from_result(
        AgentTurnResult(
            assistant_message=message,
            plan=AgentActionPlan(
                scope_type=scope_type,
                reason="rag_model_unavailable",
                tool_calls=[],
                use_answerer=False,
            ),
            tool_results=[],
            citations=[],
        )
    )


def _stream_rag_block_message(message: str, *, operation_id: str):
    """生成“RAG 模型不可用”的 SSE 阻断消息事件流。

    Args:
        message: 阻断提示文案。
        operation_id: 本次对话操作的关联 ID。

    Yields:
        依次推送 answer_started、answer_delta、answer_completed 三个 SSE 事件。
    """
    yield encode_sse_event("answer_started", {"message": "正在检查 RAG 模型", "operation_id": operation_id})
    yield encode_sse_event("answer_delta", {"delta": message, "operation_id": operation_id})
    yield encode_sse_event("answer_completed", {"message": message, "citations": [], "operation_id": operation_id})


def _bridge_agent_stream(
    event_factory: Callable[[], Iterator[AgentStreamEvent]],
    *,
    operation_id: str,
    poll_check: Callable[[], None] | None = None,
    cancelled: Event | None = None,
) -> Iterator[AgentStreamEvent | str]:
    """Run a synchronous graph on a worker thread while keeping SSE observable.

    The synchronous graph can wait for admission or retries while the SSE
    generator continues forwarding progress and checking for disconnects.
    """
    messages: Queue = Queue()
    cancelled = cancelled if cancelled is not None else Event()
    context = copy_context()

    def publish_progress(event_type: str, payload: dict[str, object]) -> None:
        if not cancelled.is_set():
            messages.put(("progress", (event_type, payload)))

    def produce() -> None:
        try:
            def run() -> None:
                with bind_operation_id(operation_id), capture_llm_progress(publish_progress), bind_llm_cancellation(cancelled):
                    events = iter(event_factory())
                    try:
                        while not cancelled.is_set():
                            try:
                                event = next(events)
                            except StopIteration:
                                return
                            if cancelled.is_set():
                                return
                            messages.put(("event", event))
                    finally:
                        close = getattr(events, "close", None)
                        if callable(close):
                            close()
            context.run(run)
        except BaseException as error:
            if not cancelled.is_set():
                messages.put(("error", error))
        finally:
            messages.put(("done", None))

    Thread(target=produce, name=f"agent-stream-{operation_id}", daemon=True).start()
    next_keepalive = monotonic() + _SSE_KEEPALIVE_SECONDS
    waiting_calls: set[str] = set()
    answer_streaming = False
    terminal = False
    try:
        while not cancelled.is_set():
            if poll_check is not None:
                poll_check()
            try:
                kind, value = messages.get(timeout=min(0.25, _SSE_KEEPALIVE_SECONDS))
            except Empty:
                if monotonic() >= next_keepalive and not cancelled.is_set():
                    yield ": keep-alive\n\n"
                    next_keepalive = monotonic() + _SSE_KEEPALIVE_SECONDS
                continue
            if cancelled.is_set():
                return
            next_keepalive = monotonic() + _SSE_KEEPALIVE_SECONDS
            if kind == "event":
                answer_streaming = answer_streaming or value.type == "answer_delta"
                terminal = terminal or value.type in {"answer_completed", "error", "cancelled"}
                yield value
                continue
            if kind == "progress":
                event_type, payload = value
                if terminal:
                    continue
                progress_event = (
                    _model_queue_progress_event(event_type, payload, waiting_calls, answer_streaming=answer_streaming)
                    if event_type in _MODEL_QUEUE_EVENTS
                    else _retry_progress_event(event_type, payload)
                )
                if progress_event is not None:
                    yield progress_event
                continue
            if kind == "error":
                raise value
            if kind == "done":
                return
    finally:
        cancelled.set()


def _model_queue_progress_event(
    event_type: str, payload: dict[str, object], waiting_calls: set[str], *, answer_streaming: bool,
) -> AgentStreamEvent | None:
    call_id = payload.get("call_id")
    if not isinstance(call_id, str) or not call_id:
        return None
    event_payload = {"stage_id": f"model-queue-{call_id}", "node_id": "model_provider"}
    if event_type == "llm_queue_wait":
        if answer_streaming or call_id in waiting_calls:
            return None
        waiting_calls.add(call_id)
        return AgentStreamEvent(type="stage_started", payload={**event_payload, "label": "等待模型名额"})
    if call_id not in waiting_calls:
        return None
    waiting_calls.remove(call_id)
    if event_type == "llm_queue_cancelled":
        return AgentStreamEvent(type="stage_cancelled", payload={**event_payload, "label": "已退出模型队列"})
    if event_type in {"llm_queue_interrupted", "llm_queue_requeued"}:
        return AgentStreamEvent(
            type="stage_completed",
            payload={**event_payload, "label": "模型排队中断，将重新连接"},
        )
    duration = payload.get("duration_ms")
    if isinstance(duration, (int, float)) and not isinstance(duration, bool) and math.isfinite(duration) and duration >= 0:
        event_payload["duration_ms"] = int(duration)
    return AgentStreamEvent(type="stage_completed", payload={**event_payload, "label": "已获得模型名额"})


def _retry_progress_event(event_type: str, payload: dict[str, object]) -> AgentStreamEvent | None:
    if event_type not in {"llm_retry_wait", "llm_retry_ready"}:
        return None
    next_attempt = payload.get("next_attempt")
    call_id = payload.get("call_id")
    call_key = call_id if isinstance(call_id, str) and call_id else "unknown"
    stage_id = f"model-retry-{call_key}-{next_attempt if isinstance(next_attempt, int) else 'next'}"
    label = payload.get("message")
    event_payload: dict[str, object] = {
        "stage_id": stage_id,
        "node_id": "model_provider",
        "call_id": call_id,
        "label": label if isinstance(label, str) and label.strip() else "模型服务暂时不可用，正在重试",
        "attempt": payload.get("attempt"),
        "next_attempt": next_attempt,
        "max_attempts": payload.get("max_attempts"),
        "rate_limit_kind": payload.get("rate_limit_kind"),
        "retry_after_seconds": payload.get("retry_after_seconds"),
    }
    if event_type == "llm_retry_wait":
        return AgentStreamEvent(type="stage_started", payload=event_payload)
    wait_seconds = payload.get("wait_seconds")
    event_payload["duration_ms"] = (
        int(wait_seconds * 1000)
        if isinstance(wait_seconds, (int, float)) and not isinstance(wait_seconds, bool)
        else None
    )
    return AgentStreamEvent(type="stage_completed", payload=event_payload)


def _encode_agent_event(event: AgentStreamEvent, operation_id: str) -> str:
    return encode_sse_event(event.type, {**event.payload, "operation_id": operation_id})


def _format_agent_error(error: Exception) -> str:
    """将 Agent 执行异常按错误特征翻译为中文友好提示。

    识别场景包括：联网搜索超时、模型不支持联网搜索、URL 连接失败、
    模型被上游拦截、通用 LiteLLM 错误等。

    Args:
        error: 原始异常对象。

    Returns:
        面向终端用户的中文错误提示字符串。
    """
    message = str(error).strip()
    if _is_rate_limit_error(error, message):
        normalized = message.lower()
        if "tpm" in normalized or "tokens per minute" in normalized or "token per minute" in normalized:
            return "模型供应商触发每分钟 Token（TPM）限流，自动重试后仍未恢复。请等待约 1 分钟后重试，或更换模型/API Key。"
        if "rpm" in normalized or "requests per minute" in normalized:
            return "模型供应商触发每分钟请求数（RPM）限流，自动重试后仍未恢复。请稍后重试。"
        if "quota" in normalized or "budget" in normalized:
            return "模型供应商的账户额度或配额已用尽，请检查额度后再试。"
        return "模型供应商触发限流（429），自动重试后仍未恢复。请稍后重试。"
    if _is_web_search_timeout(error, message):
        return "联网搜索失败：请求超时，请稍后重试或关闭联网搜索。"
    if _is_unsupported_web_search_error(message):
        return "联网搜索失败：当前模型或供应商不支持联网搜索，请关闭联网搜索或更换支持搜索的模型。"
    if _is_web_search_error(message):
        return f"联网搜索失败：{message}" if message else "联网搜索失败。"
    if _is_model_url_connection_error(message):
        return "url连接错误，请检查拼写或者地址是否可用"
    if "Your request was blocked" in message:
        return "模型请求被上游网关拦截，请检查模型供应商、API 网关或更换官方 API 地址。"
    if "APIError" in message or "OpenAIException" in message or "litellm" in type(error).__module__:
        return f"模型服务调用失败：{message}" if message else "模型服务调用失败。"
    return message or "AI 对话失败。"


def _is_rate_limit_error(error: Exception, message: str) -> bool:
    normalized = message.lower()
    return (
        getattr(error, "status_code", None) == 429
        or "rate limit" in normalized
        or "too many requests" in normalized
        or "429" in normalized
    )


def _is_web_search_timeout(error: Exception, message: str) -> bool:
    """判断异常是否是联网搜索超时错误。"""
    normalized = message.lower()
    return (
        ("web_search" in normalized or "联网搜索" in message)
        and (isinstance(error, TimeoutError) or "timeout" in normalized or "timed out" in normalized)
    )


def _is_unsupported_web_search_error(message: str) -> bool:
    """判断错误消息是否表示当前模型不支持联网搜索。"""
    normalized = message.lower()
    if "web_search_options" not in normalized and "web_search" not in normalized and "联网搜索" not in message:
        return False
    unsupported_markers = (
        "unsupported",
        "not supported",
        "unrecognized",
        "unknown parameter",
        "invalid parameter",
        "does not support",
        "不支持",
    )
    return any(marker in normalized for marker in unsupported_markers)


def _is_web_search_error(message: str) -> bool:
    """判断错误消息是否与联网搜索相关。"""
    normalized = message.lower()
    return "web_search" in normalized or "web_search_options" in normalized or "联网搜索" in message


def _is_model_url_connection_error(message: str) -> bool:
    """判断错误消息是否表示模型 URL 连接失败。"""
    normalized = message.lower()
    connection_markers = (
        "connection error",
        "connecterror",
        "apiconnectionerror",
        "connection refused",
        "name or service not known",
        "nodename nor servname provided",
        "failed to resolve",
        "getaddrinfo failed",
        "temporary failure in name resolution",
        "无法连接",
        "连接失败",
        "拒绝连接",
    )
    return any(marker in normalized for marker in connection_markers)


def _is_agent_debug_enabled(container) -> bool:
    """检查配置中是否启用了 Agent 调试模式。"""
    return container.debug_mode


def _log_agent_debug_trace(request: AgentChatRequest, debug_trace: dict[str, object] | None) -> None:
    """记录 Agent 调试跟踪信息到日志。

    仅在 debug_trace 非空时执行，将 session_id、用户消息和
    完整的 LangGraph 执行路径以 JSON 格式输出。
    """
    if not debug_trace:
        return
    LOGGER.info(
        "Agent debug trace\nsession_id=%s\nmessage=%s\ntrace=%s",
        request.session_id,
        request.message,
        json.dumps(debug_trace, ensure_ascii=False, indent=2, default=str),
    )
