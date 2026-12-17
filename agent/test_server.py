import asyncio
import hmac
import http.client
import json
import os
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch

import uvicorn

from gateway import Gateway
from server import AgentRuntime, create_app
import worker


class AgentHTTPTest(unittest.TestCase):
    def setUp(self):
        self.cancelled = {task: threading.Event() for task in ("first", "second")}

        async def run(job, progress, environment, dsn, *, load_sources=None):
            progress("进入 Agent 服务执行")
            if job["text"] in self.cancelled:
                try:
                    await asyncio.sleep(60)
                finally:
                    self.cancelled[job["text"]].set()
            return {"text": "OK"}

        self.enterContext(patch.dict(os.environ, {"PGPASSWORD": "test-password", "ASTER_DB_PASSWORD_FILE": "",
                                                "OPENAI_IMAGE_API_KEY": "test-gateway-key", "OPENAI_IMAGE_API_KEY_FILE": ""}))
        listener = self.enterContext(socket.socket())
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        self.port = listener.getsockname()[1]
        app = create_app(run)
        agent = uvicorn.Server(uvicorn.Config(app, log_level="critical", timeout_graceful_shutdown=1))
        thread = threading.Thread(target=agent.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()

        def shutdown():
            agent.should_exit = True
            thread.join(5)
            self.assertFalse(thread.is_alive())

        self.addCleanup(shutdown)

    def connect(self, body=None, method="POST", path="/v1/tasks", authenticated=True):
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        self.addCleanup(client.close)
        headers = {"Content-Type": "application/json"}
        if authenticated:
            token = hmac.digest(b"test-password", b"aster-agent-rpc-v1", "sha256").hex()
            headers["Authorization"] = "Bearer " + token
        client.request(method, path, body=body, headers=headers)
        result = client.getresponse()
        self.addCleanup(result.close)
        return client, result

    def test_health_authentication_and_stream(self):
        _, health = self.connect(method="GET", path="/healthz", authenticated=False)
        self.assertTrue(json.load(health)["configured"])
        body = b'{"action":"probe","text":"test"}'
        _, denied = self.connect(body, authenticated=False)
        self.assertEqual(denied.status, 403)
        _, reply = self.connect(body)
        self.assertEqual(reply.status, 200)
        self.assertEqual(reply.getheader("Content-Type"), "application/x-ndjson")
        events = [json.loads(line) for line in reply]
        self.assertEqual([event["type"] for event in events], ["phase", "result"])
        self.assertEqual(events[-1]["text"], "OK")

    def test_disconnect_cancels_workflow_and_releases_capacity(self):
        active = {task: self.connect(json.dumps({"action": "generate", "text": task})) for task in self.cancelled}
        _, limited = self.connect(b'{"action":"generate","text":"limited"}')
        self.assertEqual(limited.status, 429)
        for task, (client, reply) in active.items():
            self.assertEqual(json.loads(reply.readline())["type"], "phase")
            reply.close()
            client.close()
            self.assertTrue(self.cancelled[task].wait(3), "workflow was not cancelled on disconnect")
        _, next_job = self.connect(b'{"action":"probe","text":"test"}')
        self.assertEqual(next_job.status, 200)
        next_job.read()

    def test_invalid_body_preserves_ndjson_error(self):
        for body in (b'{', b'{"action":"unsupported"}', b'{"action":[]}'):
            _, result = self.connect(body)
            self.assertEqual(result.status, 400)
            self.assertEqual(json.loads(result.read())["type"], "error")


class AgentConversationTest(unittest.IsolatedAsyncioTestCase):
    async def test_routes_chat_and_reports_only_changed_files_after_a_successful_save(self):
        thread, source = "a" * 32, "b" * 32
        previous = {
            "index.html": '<html><head><title>待办</title><link rel="stylesheet" href="styles/main.css"></head>'
                          '<body><script src="scripts/main.js"></script></body></html>',
            "scripts/main.js": 'localStorage.getItem("data");localStorage.setItem("data","1")',
            "styles/main.css": "button{color:blue}",
            "styles/unused.css": "",
        }
        patch_files = {"styles/main.css": "button{color:green}", "scripts/nav/menu.js": "const open = true"}
        calls = []

        async def run(job, progress, environment, dsn, *, load_sources=None):
            gateway = Gateway(job, environment)

            async def request(path, payload):
                calls.append(payload["instructions"])
                if payload["instructions"] == worker.ROUTE_CONVERSATION:
                    result = ({"intent": "chat", "reply": "你好！"} if job["text"] == "你好" else {"intent": "build"})
                else:
                    result = {"files": patch_files, "remove": ["styles/unused.css"]}
                return {"output_text": json.dumps(result, ensure_ascii=False)}

            gateway.request = request
            return await worker.Builder(gateway, progress, load_sources).run(job)

        async def send(text, version):
            events = asyncio.Queue()
            await runtime.execute({"action": "generate", "conversation": True, "text": text, "model": "test-coder",
                                   "thread_id": thread, "source_version": source, "artifact_id": version}, events)
            frames = []
            while (item := events.get_nowait()) is not None:
                frames.append(json.loads(item))
            operations = [(frame["kind"], frame["target"]) for frame in frames if frame["type"] == "activity"]
            return operations, frames[-1]

        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {
            "ASTER_SOURCE_DIR": folder, "PGPASSWORD": "test-password", "ASTER_DB_PASSWORD_FILE": "",
            "OPENAI_IMAGE_API_KEY": "test-gateway-key", "OPENAI_IMAGE_API_KEY_FILE": "",
        }):
            runtime = AgentRuntime(run)
            runtime.files.write(thread, source, previous)
            with patch.object(runtime.files, "load", side_effect=AssertionError("chat should not read files")):
                operations, chat = await send("你好", "c" * 32)
            self.assertEqual(chat.get("chat_reply"), "你好！")
            self.assertEqual(operations, [])
            self.assertEqual(calls, [worker.ROUTE_CONVERSATION])
            self.assertFalse(runtime.files.directory(thread, "c" * 32).exists())

            operations, result = await send("把按钮改成绿色", "d" * 32)
            reads = [("read", path) for path in sorted(previous)]
            self.assertEqual(result.get("artifact_id"), "d" * 32)
            self.assertEqual(operations, reads + [("write", path) for path in sorted(patch_files)] + [
                ("delete", "styles/unused.css"),
            ])
            self.assertEqual(runtime.files.load(thread, "d" * 32)["index.html"], previous["index.html"])

            with patch.object(runtime.files, "write", side_effect=OSError("disk error")):
                operations, failed = await send("把按钮改成绿色", "e" * 32)
            self.assertEqual(failed["type"], "error")
            self.assertEqual(operations, reads)
