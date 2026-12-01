"""Official Mistral transport for typed text/thinking content unsupported by older SDKs."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator, Mapping
import json
import re
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlsplit

import httpx
from openai.lib._pydantic import to_strict_json_schema
from pydantic import BaseModel


_ENDPOINT = "https://api.mistral.ai/v1/chat/completions"
_DONE = object()


class MistralHTTPError(RuntimeError):
    def __init__(self, response: httpx.Response, *, api_key: str) -> None:
        self.status_code = response.status_code
        self.response = SimpleNamespace(headers={name: response.headers[name]
            for name in ("retry-after", "x-request-id") if name in response.headers})
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        error = payload.get("error", payload) if isinstance(payload, dict) else {}
        error = error if isinstance(error, dict) else {"message": error}
        self.code = _safe_error(error.get("code", ""), api_key)
        self.error_type = _safe_error(error.get("type", ""), api_key)
        detail = _safe_error(error.get("message", error.get("detail", "")), api_key)
        super().__init__(f"Mistral HTTP {self.status_code}: {detail or '模型服务请求失败。'}")


def uses_official_mistral_transport(provider: str, base_url: str) -> bool:
    if provider not in {"openai", "mistral"}:
        return False
    try:
        parsed = urlsplit(base_url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname == "api.mistral.ai"
        and port in {None, 443}
        and parsed.path.rstrip("/") == "/v1"
        and parsed.username is None and parsed.password is None
        and not parsed.query and not parsed.fragment
    )


def _safe_error(value: object, api_key: str) -> str:
    text = str(value)
    if api_key:
        text = text.replace(api_key, "[REDACTED]")
    text = re.sub(r"(?i)Bearer\s+\S+", "Bearer [REDACTED]", text)
    text = re.sub(r"https?://[^\s\"<>]+", "[URL]", text)
    text = re.sub(r"(?i)(api[-_ ]?key|authorization)([\"']?\s*[:=]\s*[\"']?)[^\s,\"'}]+",
        r"\1\2[REDACTED]", text)
    return text[:1500]


def _request_body(kwargs: dict[str, Any]) -> dict[str, Any]:
    body = {name: kwargs[name] for name in ("model", "messages", "temperature", "max_tokens", "stream", "reasoning_effort")
        if kwargs.get(name) is not None}
    response_format = kwargs.get("response_format")
    if isinstance(response_format, type) and issubclass(response_format, BaseModel):
        response_format = {"type": "json_schema", "json_schema": {
            "name": response_format.__name__, "schema": to_strict_json_schema(response_format), "strict": True,
        }}
    if response_format is not None:
        body["response_format"] = response_format
    return body


def _request_timeout(kwargs: dict[str, Any]) -> httpx.Timeout:
    timeout = kwargs.get("timeout")
    if isinstance(timeout, httpx.Timeout):
        return timeout
    seconds = float(timeout) if timeout is not None else 600.0
    return httpx.Timeout(seconds, connect=min(seconds, 15.0), write=min(seconds, 30.0), pool=min(seconds, 15.0))


def _content_parts(value: object) -> tuple[str, str]:
    if value is None:
        return "", ""
    if isinstance(value, str):
        return "", value
    if not isinstance(value, list):
        raise ValueError("Mistral 返回了无法识别的内容格式。")
    reasoning_parts: list[str] = []
    text_parts: list[str] = []
    for part in value:
        if isinstance(part, str):
            text_parts.append(part)
            continue
        if not isinstance(part, Mapping):
            raise ValueError("Mistral 返回了无法识别的内容分块。")
        kind = part.get("type", "text")
        if kind in {"thinking", "reasoning", "reasoning_content"}:
            nested_reasoning, nested_text = _content_parts(part.get("thinking", part.get("reasoning", part.get("text"))))
            reasoning_parts.extend((nested_reasoning, nested_text))
        elif kind in {"text", "output_text"}:
            text = part.get("text", "")
            if isinstance(text, Mapping):
                text = text.get("value", "")
            if not isinstance(text, str):
                raise ValueError("Mistral 返回了无法识别的文字分块。")
            text_parts.append(text)
        else:
            raise ValueError("Mistral 返回了当前尚不支持的内容分块，未丢弃后继续生成。")
    return "".join(reasoning_parts), "".join(text_parts)


def _normalize_response(payload: object, *, api_key: str) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Mistral 返回的响应不是 JSON 对象。")
    if payload.get("error"):
        error = payload["error"]
        detail = error.get("message", "") if isinstance(error, dict) else error
        raise ValueError(f"Mistral 响应错误：{_safe_error(detail, api_key)}")
    choices = payload.get("choices")
    if not isinstance(choices, list):
        raise ValueError("Mistral 响应缺少 choices。")
    normalized_choices = []
    for choice in choices:
        if not isinstance(choice, dict):
            raise ValueError("Mistral 返回的 choices 格式无效。")
        normalized = dict(choice)
        field = "delta" if "delta" in choice else "message"
        message = choice.get(field)
        if not isinstance(message, dict):
            raise ValueError("Mistral 返回的消息格式无效。")
        thinking, text = _content_parts(message.get("content"))
        explicit_reasoning, explicit_text = _content_parts(message.get("reasoning_content", message.get("reasoning")))
        reasoning = explicit_reasoning + explicit_text or thinking
        normalized[field] = {**message, "content": text}
        if reasoning:
            normalized[field]["reasoning_content"] = reasoning
        normalized_choices.append(normalized)
    return {**payload, "choices": normalized_choices}


def _response_json(response: httpx.Response, *, api_key: str) -> dict[str, Any]:
    if not response.is_success:
        raise MistralHTTPError(response, api_key=api_key)
    try:
        payload = response.json()
    except ValueError:
        raise ValueError("Mistral 返回的响应不是有效 JSON。") from None
    return _normalize_response(payload, api_key=api_key)


class _SSEDecoder:
    def __init__(self, api_key: str) -> None:
        self.api_key = api_key
        self.data: list[str] = []
        self.finished = False

    def feed(self, line: str):
        if line.startswith("data:"):
            self.data.append(line[5:].lstrip())
        elif not line and self.data:
            data, self.data = "\n".join(self.data), []
            if data.strip() == "[DONE]":
                self.finished = True
                return _DONE
            try:
                payload = json.loads(data)
            except ValueError:
                raise ValueError("Mistral 返回的流包含无效 JSON。") from None
            normalized = _normalize_response(payload, api_key=self.api_key)
            if any(choice.get("finish_reason") for choice in normalized["choices"]):
                self.finished = True
            return normalized
        return None

    def check_complete(self) -> None:
        if not self.finished:
            raise ConnectionError("Mistral 返回的流提前结束，回答可能不完整。")


class _SyncStream(Iterator):
    def __init__(self, response: httpx.Response, client: httpx.Client, api_key: str) -> None:
        self.response, self.client = response, client
        self.decoder = _SSEDecoder(api_key)
        self.lines = iter(response.iter_lines())
        self.closed = False

    def __next__(self):
        if self.closed:
            raise StopIteration
        try:
            while True:
                try:
                    line = next(self.lines)
                except StopIteration:
                    result = self.decoder.feed("")
                    if result is not None and result is not _DONE:
                        return result
                    self.decoder.check_complete()
                    raise
                result = self.decoder.feed(line)
                if result is _DONE:
                    raise StopIteration
                if result is not None:
                    return result
        except httpx.TimeoutException:
            self.close()
            raise TimeoutError("Mistral 流式请求超时。") from None
        except httpx.TransportError:
            self.close()
            raise ConnectionError("Mistral 流式连接失败。") from None
        except BaseException:
            self.close()
            raise

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                self.response.close()
            finally:
                self.client.close()


class _AsyncStream(AsyncIterator):
    def __init__(self, response: httpx.Response, client: httpx.AsyncClient, api_key: str) -> None:
        self.response, self.client = response, client
        self.decoder = _SSEDecoder(api_key)
        self.lines = response.aiter_lines().__aiter__()
        self.closed = False

    async def __anext__(self):
        if self.closed:
            raise StopAsyncIteration
        try:
            while True:
                try:
                    line = await anext(self.lines)
                except StopAsyncIteration:
                    result = self.decoder.feed("")
                    if result is not None and result is not _DONE:
                        return result
                    self.decoder.check_complete()
                    raise
                result = self.decoder.feed(line)
                if result is _DONE:
                    raise StopAsyncIteration
                if result is not None:
                    return result
        except httpx.TimeoutException:
            await self.aclose()
            raise TimeoutError("Mistral 流式请求超时。") from None
        except httpx.TransportError:
            await self.aclose()
            raise ConnectionError("Mistral 流式连接失败。") from None
        except BaseException:
            await self.aclose()
            raise

    async def aclose(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                await self.response.aclose()
            finally:
                await self.client.aclose()


class MistralHTTPTransport:
    def __init__(self, *, client_factory=httpx.Client, async_client_factory=httpx.AsyncClient):
        self._client_factory = client_factory
        self._async_client_factory = async_client_factory

    def completion(self, **kwargs):
        body = _request_body(kwargs)
        api_key = str(kwargs.get("api_key") or "")
        client = self._client_factory(timeout=_request_timeout(kwargs), follow_redirects=False)
        response = None
        transferred = False
        try:
            request = client.build_request("POST", _ENDPOINT, json=body, headers={"Authorization": f"Bearer {api_key}"})
            response = client.send(request, stream=bool(kwargs.get("stream")))
            if kwargs.get("stream"):
                if not response.is_success:
                    response.read()
                    raise MistralHTTPError(response, api_key=api_key)
                stream = _SyncStream(response, client, api_key)
                transferred = True
                return stream
            return _response_json(response, api_key=api_key)
        except httpx.TimeoutException as error:
            raise TimeoutError("Mistral 请求超时。") from error
        except httpx.TransportError as error:
            raise ConnectionError("Mistral 连接失败。") from error
        finally:
            if not transferred:
                try:
                    if response is not None:
                        response.close()
                finally:
                    client.close()

    async def acompletion(self, **kwargs):
        body = _request_body(kwargs)
        api_key = str(kwargs.get("api_key") or "")
        client = self._async_client_factory(timeout=_request_timeout(kwargs), follow_redirects=False)
        response = None
        transferred = False
        try:
            request = client.build_request("POST", _ENDPOINT, json=body, headers={"Authorization": f"Bearer {api_key}"})
            response = await client.send(request, stream=bool(kwargs.get("stream")))
            if kwargs.get("stream"):
                if not response.is_success:
                    await response.aread()
                    raise MistralHTTPError(response, api_key=api_key)
                stream = _AsyncStream(response, client, api_key)
                transferred = True
                return stream
            return _response_json(response, api_key=api_key)
        except httpx.TimeoutException as error:
            raise TimeoutError("Mistral 请求超时。") from error
        except httpx.TransportError as error:
            raise ConnectionError("Mistral 连接失败。") from error
        finally:
            if not transferred:
                try:
                    if response is not None:
                        await response.aclose()
                finally:
                    await client.aclose()
