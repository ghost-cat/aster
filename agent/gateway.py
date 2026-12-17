"""Gateway adapter for OpenAI-compatible text and image APIs."""
from __future__ import annotations

import base64
import json
import os
import re
from urllib.parse import urlsplit

import httpx


class AgentError(Exception):
    """Safe, actionable message for the client. Never forward provider bodies."""


class Rejected(AgentError):
    def __init__(self, status, hint="", retry_after=""):
        self.status = status
        self.hint = hint.lower()[:2000]
        msg = {
            400: "接口拒绝了请求，请确认模型和协议支持文本生成。",
            401: "API 密钥未通过认证，请在页面设置中更新密钥。",
            403: "此密钥没有使用该模型的权限。",
            404: "指定的接口或模型不存在，请在设置中检查协议和模型名。",
            405: "当前接口不支持该协议。",
            413: "请求过大，请缩短需求或历史代码。",
            429: "AI 网关限制了本次请求，请稍后重试或检查模型额度。",
        }.get(status, "API 请求失败，请检查接口服务。")
        if status == 429 and re.fullmatch(r"[0-9]{1,6}", retry_after):
            msg = f"AI 网关正在限流，请等待至少 {retry_after} 秒后再重试。"
        super().__init__(f"{msg} (HTTP {status})")


def part_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "".join(p.get("text", "") for p in value if isinstance(p, dict)
                       and p.get("type") in ("text", "output_text"))
    return ""


def reply_text(result):
    choices = result.get("choices") or []
    if choices:
        msg = choices[0].get("message") or choices[0].get("delta") or {}
        return part_text(msg.get("content"))
    direct = result.get("output_text")
    if isinstance(direct, str):
        return direct
    return "".join(part_text(item.get("content")) for item in result.get("output", [])
                   if item.get("type") == "message")


async def event_lines(response):
    pending = bytearray()
    total = 0
    async for chunk in response.aiter_bytes():
        total += len(chunk)
        if total > 12_000_000:
            raise AgentError("模型回复过长，请尝试精简需求。")
        parts = chunk.split(b"\n")
        for part in parts[:-1]:
            pending.extend(part)
            yield bytes(pending)
            pending.clear()
        pending.extend(parts[-1])
    if pending:
        yield bytes(pending)


async def read_stream(response):
    chunks = []
    final = ""
    async for raw in response:
        if not raw.startswith(b"data:"):
            continue
        line = raw[5:].strip()
        if line == b"[DONE]":
            break
        if not line:
            continue
        event = json.loads(line)
        kind = event.get("type")
        if event.get("error") or kind in ("response.failed", "error", "response.incomplete"):
            raise AgentError("模型生成被中断，请检查服务日志或缩短需求。")
        if kind == "response.output_text.delta":
            chunks.append(event.get("delta", ""))
        elif kind == "response.completed":
            final = reply_text(event.get("response", {}))
            break
        elif kind == "response.output_text.done":
            final = event.get("text", "")
        elif event.get("choices"):
            choice = event["choices"][0]
            chunks.append(reply_text(event))
            if choice.get("finish_reason") in ("length", "content_filter"):
                raise AgentError("模型未能返回完整内容，请精简需求后重试。")
            if choice.get("finish_reason") == "stop":
                break
    return final or "".join(chunks)


_IMAGE = re.compile(r"image|dall-e|flux|stable-diffusion|imagen", re.I)
_NON_TEXT = re.compile(r"image|dall-e|flux|imagen|stable-diffusion|embed|whisper|audio|speech|tts|sora|moderation|realtime|rerank|video|transcri", re.I)
_SPECIALIZED = re.compile(r"(?:^|[._:/-])(?:auto-review|review|reserve|guard|safety)(?:$|[._:/-])", re.I)


class Gateway:
    def __init__(self, job, environ=None):
        env = os.environ if environ is None else environ
        configured = job.get("base_url")
        self.url = urlsplit((configured or env.get("OPENAI_IMAGE_BASE_URL", "http://localhost:62214/v1")).rstrip("/"))
        local = (self.url.scheme == "http" and self.url.hostname in {"localhost", "127.0.0.1", "host.docker.internal"}
                 and self.url.port == 62214 and self.url.path == "/v1")
        remote = bool(configured) and self.url.scheme == "https" and bool(self.url.hostname)
        if self.url.query or self.url.fragment or self.url.username is not None or not (local or remote):
            raise AgentError("API 地址无效。请输入 HTTPS 地址或本机 62214 接口。")
        self.key = (job.get("api_key", "") if configured else env.get("OPENAI_IMAGE_API_KEY", "")).strip()
        if not self.key:
            raise AgentError("请先在页面设置中填写 API 密钥。")
        self.model = job.get("model", "").strip()
        self.image_model = env.get("OPENAI_IMAGE_MODEL", "")
        self.protocol = job.get("protocol") or "auto"
        self.cached = None
        self.action = job.get("action", "")

    async def request(self, path, payload=None):
        timeout = 8 if payload is None else (25 if self.action == "probe" else 120)
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(timeout, connect=8)) as client:
                async with client.stream(
                    "GET" if payload is None else "POST", self.url.geturl() + path, json=payload,
                    headers={"Authorization": "Bearer " + self.key, "Accept": "application/json, text/event-stream"},
                ) as result:
                    if not 200 <= result.status_code < 300:
                        if result.status_code == 429:
                            raise Rejected(429, retry_after=result.headers.get("Retry-After", ""))
                        hint = b""
                        if result.status_code in (400, 422):
                            async for chunk in result.aiter_bytes():
                                hint += chunk[:2048 - len(hint)]
                                if len(hint) == 2048:
                                    break
                        raise Rejected(result.status_code, hint.decode("utf-8", "replace"))
                    if "event-stream" in result.headers.get("content-type", ""):
                        return {"output_text": await read_stream(event_lines(result))}
                    data = bytearray()
                    async for chunk in result.aiter_bytes():
                        if len(data) + len(chunk) > 26_000_000:
                            raise AgentError("API 回复超过大小限制。")
                        data.extend(chunk)
                    value = json.loads(data)
                    if not isinstance(value, dict) or value.get("error"):
                        raise AgentError("API 没有返回可用的结果。")
                    return value
        except httpx.TimeoutException as exc:
            raise AgentError("等待 AI 接口超时，请重试。") from exc
        except httpx.RequestError as exc:
            raise AgentError("无法连接 AI 接口，请检查 API 地址和网络。") from exc
        except (ValueError, UnicodeError) as exc:
            raise AgentError("接口返回的内容无法解析，请检查接口协议。") from exc

    async def models(self):
        if self.cached is None:
            try:
                result = await self.request("/models")
            except Rejected as exc:
                if exc.status in (404, 405, 403):
                    raise AgentError("接口不提供模型列表。请在设置中手动填写文本模型名，再测试连接。") from exc
                raise
            self.cached = [m["id"] for m in result.get("data", []) if isinstance(m, dict)
                           and isinstance(m.get("id"), str) and re.fullmatch(r"[\w./:@+-]{1,128}",m["id"],re.ASCII)]
        return self.cached

    async def choose_text(self):
        if not self.model:
            names = [name for name in await self.models()
                     if not _NON_TEXT.search(name) and not _SPECIALIZED.search(name)]
            if not names:
                raise AgentError("此接口未列出文本模型。仅有图片权限无法生成代码，请在同一接口启用文本模型。")
            self.model = next((m for m in names if "codex" in m.lower() or "coder" in m.lower()),
                              next((m for m in names if "gpt-" in m.lower()), names[0]))
        if _NON_TEXT.search(self.model) or _SPECIALIZED.search(self.model):
            raise AgentError("请选择能生成网页代码的文本模型。")
        return self.model

    async def text(self, system, user):
        model = await self.choose_text()
        protocols = ("responses", "chat") if self.protocol == "auto" else (self.protocol,)
        for index, proto in enumerate(protocols):
            if proto == "responses":
                path = "/responses"
                payload = {"model": model, "instructions": system, "input": [
                    {"role": "user", "content": [{"type": "input_text", "text": user}]}
                ], "stream": True, "store": False}
            elif proto == "chat":
                path = "/chat/completions"
                payload = {"model": model, "messages": [{"role": "system", "content": system},
                           {"role": "user", "content": user}], "stream": False}
            else:
                raise AgentError("请选择已支持的文本协议。")
            try:
                result = await self.request(path, payload)
            except Rejected as exc:
                if (exc.status in (400, 422) and "stream" in exc.hint and
                        any(key in exc.hint for key in ("unsupported", "must be", "not support", "required"))):
                    payload["stream"] = not payload["stream"]
                    result = await self.request(path, payload)
                elif index+1 < len(protocols) and (exc.status in (404,405,501)
                      or (exc.status in (400,422) and ("not supported" in exc.hint or "unsupported" in exc.hint))):
                    continue
                else:
                    raise
            content = reply_text(result).strip()
            if not content:
                raise AgentError("API 没有返回文本，请检查密钥是否具备代码生成权限。")
            if self.key in content:
                raise AgentError("API 回复含凭据，已停止保存。")
            self.protocol = proto
            return content
        raise AgentError("该接口不支持文本生成。")

    async def image(self, prompt):
        model = self.image_model
        if not model:
            try:
                model = next((m for m in await self.models() if _IMAGE.search(m)), "")
            except AgentError:
                pass
        model = model or "gpt-image-1"
        value = await self.request("/images/generations", {"model":model, "prompt":prompt,
                                                       "size":"1536x1024", "n":1})
        data = (value.get("data") or [{}])[0].get("b64_json")
        if not isinstance(data, str) or not data or len(data)>24000000:
            raise AgentError("图片接口未返回有效的 b64_json 图片。")
        try:
            base64.b64decode(data, validate=True)
        except ValueError as exc:
            raise AgentError("图片内容无效。") from exc
        return "data:image/png;base64,"+data

