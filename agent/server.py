"""Internal HTTP service for running Aster workflows and streaming NDJSON events."""

import asyncio
import hashlib
import hmac
import json
import os
from contextlib import suppress
from pathlib import Path
from urllib.parse import quote, urlencode

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.requests import ClientDisconnect

from gateway import AgentError
from site_files import IDENTIFIER, SiteFiles
from worker import ACTION_NODES, CONNECTION_ACTIONS, run_job


MAX_REQUEST = 64 << 20
MAX_EVENT = 28 << 20
NDJSON = "application/x-ndjson"
NO_STORE = {"Cache-Control": "no-store"}


def secret(name):
    path = os.getenv(name + "_FILE")
    return Path(path).read_text(encoding="utf-8").rstrip("\r\n") if path else os.getenv(name, "")


def checkpoint_dsn(password):
    host = os.getenv("PGHOST", "db")
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    user = quote(os.getenv("PGUSER", "aster_app"), safe="")
    name = quote(os.getenv("PGDATABASE", "aster"), safe="")
    options = urlencode(
        {
            "sslmode": os.getenv("PGSSLMODE", "disable"),
            "connect_timeout": 4,
            "application_name": "aster",
            "options": "-c search_path=aster -c statement_timeout=20000 -c lock_timeout=8000",
        },
        quote_via=quote,
    )
    port = os.getenv("PGPORT", "5432")
    return f"postgres://{user}:{quote(password, safe='')}@{host}:{port}/{name}?{options}"


def ndjson(event):
    return json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"


def error_event(status, message):
    return {"type": "error", "status": status, "message": message}


def reject(status, message):
    return Response(ndjson(error_event(status, message)), status_code=status, media_type=NDJSON, headers=NO_STORE)


class AgentRuntime:
    def __init__(self, runner):
        password_file = os.getenv("ASTER_DB_PASSWORD_FILE")
        if password_file:
            password = Path(password_file).read_text(encoding="utf-8").rstrip("\r\n")
        else:
            password = os.getenv("PGPASSWORD", "")
        if not password:
            raise ValueError("请设置 ASTER_DB_PASSWORD_FILE 或 PGPASSWORD。")
        token = hmac.new(password.encode(), b"aster-agent-rpc-v1", hashlib.sha256).hexdigest()
        self.authorization = f"Bearer {token}".encode()
        self.key = secret("OPENAI_IMAGE_API_KEY").strip()
        self.gateway = os.getenv("OPENAI_IMAGE_BASE_URL", "http://localhost:62214/v1").rstrip("/")
        if self.gateway not in {f"http://{host}:62214/v1" for host in ("localhost", "127.0.0.1", "host.docker.internal")}:
            raise ValueError("OPENAI_IMAGE_BASE_URL 必须指向指定的本机 62214 接口。")
        self.runner = runner
        self.files = SiteFiles(os.getenv("ASTER_SOURCE_DIR", "data/sources"))
        self.slots = asyncio.BoundedSemaphore(2)
        self.dsn = checkpoint_dsn(password)
        self.environment = {
            "OPENAI_IMAGE_BASE_URL": self.gateway,
            "OPENAI_IMAGE_API_KEY": self.key,
            "OPENAI_IMAGE_MODEL": os.getenv("OPENAI_IMAGE_MODEL", ""),
        }

    async def run_workflow(self, job, progress, file_activity):
        base_files = {}

        async def load_sources():
            nonlocal base_files
            progress("正在读取项目文件")
            try:
                base_files = await asyncio.to_thread(self.files.load, job["thread_id"], job["source_version"])
            except (OSError, ValueError) as exc:
                raise AgentError("无法读取当前项目的源码文件。") from exc
            for path in base_files:
                file_activity("read", path)
            return base_files

        result = await self.runner(
            job, progress, self.environment, self.dsn,
            load_sources=load_sources if job.get("source_version") else None,
        )
        artifact_id = job.get("artifact_id")
        if not artifact_id or result.get("chat_reply"):
            return result

        files = result.pop("files")
        key = job.get("api_key") or self.key
        if key and (key.encode() in ndjson(result) or any(
            key in name or key in content for name, content in files.items()
        )):
            raise AgentError("模型返回含有凭据，已停止保存。")
        progress("正在保存网页项目文件")
        try:
            await asyncio.to_thread(self.files.write, job["thread_id"], artifact_id, files)
        except (OSError, ValueError) as exc:
            raise AgentError("无法保存网页项目文件。") from exc
        for path, content in sorted(files.items()):
            if base_files.get(path) != content:
                file_activity("write", path)
        for path in sorted(base_files.keys() - files.keys()):
            file_activity("delete", path)
        result["artifact_id"] = artifact_id
        return result

    async def execute(self, job, events):
        key = job.get("api_key") or self.key

        def progress(message):
            events.put_nowait(ndjson({"type": "phase", "message": message}))

        def file_activity(kind, path):
            if not key or key not in path:
                events.put_nowait(ndjson({"type": "activity", "kind": kind, "target": path, "status": "done"}))

        try:
            timeout = 35 if job["action"] in CONNECTION_ACTIONS else 300
            async with asyncio.timeout(timeout):
                result = await self.run_workflow(job, progress, file_activity)
            encoded = ndjson({**result, "type": "result"})
        except TimeoutError:
            encoded = ndjson(error_event(504, "Python Agent 执行超时。"))
        except ModuleNotFoundError:
            encoded = ndjson(error_event(503, "Agent 缺少 LangGraph 或 PostgreSQL checkpoint 依赖，请重建 Docker 服务。"))
        except AgentError as exc:
            encoded = ndjson(error_event(getattr(exc, "status", 502), str(exc)))
        except Exception:
            encoded = ndjson(error_event(502, "智能体工作流异常，请检查 LangGraph 配置后重试。"))
        if len(encoded) > MAX_EVENT or (key and key.encode() in encoded):
            encoded = ndjson(error_event(502, "智能体返回格式异常，已停止处理。"))
        events.put_nowait(encoded)
        events.put_nowait(None)


class TaskResponse(StreamingResponse):
    def __init__(self, runtime, job):
        self.events = asyncio.Queue()
        super().__init__(self.iter_events(), media_type=NDJSON, headers=NO_STORE)
        self.runtime = runtime
        self.job = job

    async def iter_events(self):
        while (event := await self.events.get()) is not None:
            yield event

    async def __call__(self, scope, receive, send):
        # A disconnect must cancel the in-process workflow even when no progress event is pending.
        workflow = asyncio.create_task(self.runtime.execute(self.job, self.events))
        stream = asyncio.create_task(self.stream_response(send))
        disconnect = asyncio.create_task(self.listen_for_disconnect(receive))
        try:
            await asyncio.wait((workflow, stream, disconnect), return_when=asyncio.FIRST_COMPLETED)
            if workflow.done() and not disconnect.done():
                await workflow
                await asyncio.wait((stream, disconnect), return_when=asyncio.FIRST_COMPLETED)
            if stream.done():
                with suppress(OSError):
                    await stream
        finally:
            for task in (workflow, stream, disconnect):
                task.cancel()
            try:
                await asyncio.gather(workflow, stream, disconnect, return_exceptions=True)
            finally:
                self.runtime.slots.release()


async def read_task(request):
    length = int(request.headers.get("content-length", "0"))
    media = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media != "application/json" or not 0 < length <= MAX_REQUEST:
        raise ValueError("invalid request size or content type")
    body = bytearray()
    async with asyncio.timeout(10):
        async for chunk in request.stream():
            if len(body) + len(chunk) > length:
                raise ValueError("invalid request size")
            body.extend(chunk)
    job = json.loads(body)
    if len(body) != length or not isinstance(job, dict):
        raise ValueError("invalid task")
    action = job.get("action")
    if not isinstance(action, str) or action not in ACTION_NODES:
        raise ValueError("invalid task")
    if any(field in job for field in ("base_url", "api_key")) and not all(
        isinstance(job.get(field), str) and 0 < len(job[field]) <= 512 for field in ("base_url", "api_key")
    ):
        raise ValueError("invalid provider configuration")
    if "artifact_id" in job or "source_version" in job:
        identifiers = [job.get("thread_id"), job.get("artifact_id")]
        if "source_version" in job:
            identifiers.append(job["source_version"])
        if action != "generate" or not all(
            isinstance(value, str) and IDENTIFIER.fullmatch(value) for value in identifiers
        ):
            raise ValueError("invalid artifact identifiers")
    return job


def create_app(runner=run_job):
    runtime = AgentRuntime(runner)
    app = FastAPI(title="Aster Agent", version="1.0")

    def authorized(request):
        return hmac.compare_digest(request.headers.get("authorization", "").encode(), runtime.authorization)

    async def file_response(request, read, *args):
        if not authorized(request):
            return JSONResponse({"error": "Agent 服务认证失败。"}, 403, headers=NO_STORE)
        try:
            value = await asyncio.to_thread(read, *args)
            return JSONResponse(value, headers=NO_STORE)
        except (ValueError, UnicodeError):
            return JSONResponse({"error": "无效的文件路径。"}, 400, headers=NO_STORE)
        except FileNotFoundError:
            return JSONResponse({"error": "项目文件不存在。"}, 404, headers=NO_STORE)

    @app.get("/v1/projects/{project}/versions/{version}/files")
    async def files(request: Request, project: str, version: str):
        def read_tree():
            return {"entry": "index.html", "tree": runtime.files.tree(project, version)}
        return await file_response(request, read_tree)

    @app.get("/v1/projects/{project}/versions/{version}/file")
    async def file(request: Request, project: str, version: str, path: str):
        def read_file():
            return {"path": path, "content": runtime.files.read(project, version, path)}
        return await file_response(request, read_file)

    @app.get("/healthz")
    async def health():
        return JSONResponse({"ok": True, "configured": bool(runtime.key), "base": runtime.gateway}, headers=NO_STORE)

    @app.post("/v1/tasks", response_class=StreamingResponse, responses={200: {"content": {NDJSON: {}}}})
    async def tasks(request: Request):
        if not authorized(request):
            return reject(403, "Agent 服务认证失败，请检查工作区配置。")
        if runtime.slots.locked():
            return reject(429, "智能体正在忙，请稍后再试。")
        await runtime.slots.acquire()
        response = None
        try:
            job = await read_task(request)
            if not job.get("api_key") and not runtime.key:
                return reject(503, "请先在页面设置中填写 API 密钥。")
            response = TaskResponse(runtime, job)
            return response
        except (ValueError, TypeError, RecursionError, ClientDisconnect):
            return reject(400, "Agent 任务格式无效或请求过大。")
        except TimeoutError:
            return reject(408, "读取 Agent 任务请求超时。")
        finally:
            if response is None:
                runtime.slots.release()

    return app


def serve(app: FastAPI):
    host = os.getenv("ASTER_AGENT_HOST", "127.0.0.1")
    port = int(os.getenv("ASTER_AGENT_PORT", "4322"))
    uvicorn.run(app, host=host, port=port, access_log=False, timeout_graceful_shutdown=3)


def main():
    try:
        serve(create_app())
    except (OSError, ValueError) as exc:
        raise SystemExit(f"Agent 服务启动失败：{exc}")


if __name__ == "__main__":
    main()
