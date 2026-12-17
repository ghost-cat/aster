"""Offline contract tests. Only provider responses are replaced."""
import asyncio
from importlib.util import find_spec
import os
import unittest
from unittest.mock import AsyncMock, patch

import httpx

import worker
from conversation import context_for, message
from gateway import AgentError, Gateway, Rejected, read_stream

SECRET = "only-used-by-tests-12345"
ENV = {"OPENAI_IMAGE_API_KEY": SECRET}
DOC = ('<!doctype html><html><head><title>客户待办</title><meta name="description" content="保存新任务">'
       '</head><body><button>保存</button><script>const tasks=localStorage.getItem("tasks")||"[]";'
       'document.querySelector("button").onclick=()=>localStorage.setItem("tasks",tasks)'
       '</script></body></html>')
HAS_GRAPH = find_spec("langgraph") is not None and find_spec("langchain_core") is not None
if os.environ.get("ASTER_TEST_REQUIRE_GRAPH") == "1" and not HAS_GRAPH:
    raise RuntimeError("LangGraph and LangChain are required for the Docker tests")


class Workflow(unittest.IsolatedAsyncioTestCase):
    async def test_template_artwork_stays_in_the_preview_without_sending_base64_to_model(self):
        image = "data:image/webp;base64,YXJ0"
        previous = DOC.replace("<button>", f'<img src="{image}" alt="配图"><button>', 1)
        builder = worker.Builder(None, lambda _: None)
        builder.previous = previous
        source, images = worker.reference_images(previous)
        self.assertNotIn(image, source)
        self.assertEqual(images, {"__ASTER_IMAGE_1__": image})
        with patch.object(builder, "ask", return_value=source) as generate:
            state = {"request": "增加筛选", "issue": "", "messages": [], "attempt": 0}
            state.update(await builder.write(state))
            self.assertNotIn(image, generate.call_args.args[1])
            self.assertIn("__ASTER_IMAGE_1__", generate.call_args.args[1])
            self.assertEqual((await builder.validate(state))["issue"], "")
            self.assertEqual(builder.html, previous)

    async def test_context_includes_only_completed_turns_and_preserves_full_record(self):
        rows = [
            message("user", "已保存的需求", "generate", "first"),
            message("assistant", "已生成", "generate", "first", "completed"),
            message("user", "被限流的需求", "generate", "second"),
            message("assistant", "限流", "generate", "second", "failed"),
            message("user", "中断的需求", "generate", "third"),
        ]
        context = context_for(rows)
        self.assertIn("已保存的需求", context)
        self.assertNotIn("被限流的需求", context)
        self.assertNotIn("中断的需求", context)
        self.assertEqual(len(rows), 5)

    @unittest.skipUnless(HAS_GRAPH, "Requires the real LangGraph runtime")
    async def test_generation_and_conditional_repair(self):
        from langgraph.checkpoint.memory import InMemorySaver

        phases = []
        job = {"action": "generate", "text": "增加筛选", "previous": "last-source", "thread_id": "tasks"}
        client = Gateway(job, ENV)
        saver = InMemorySaver()
        config = {"configurable": {"thread_id": job["thread_id"]}}

        replies = iter([
            {"data": [{"id": "image-model"}, {"id": "codex-auto-review"}, {"id":"gpt-reserve"}, {"id": "unit-coder"}]},
            {"output_text": "not html"}, {"output_text": DOC}
        ])

        async def request(path, payload=None):
            if path == "/responses":
                snapshot = await saver.aget(config)
                user = snapshot["channel_values"]["messages"][-1]
                self.assertEqual((user["role"], user["text"]), ("user", "增加筛选"))
            return next(replies)

        client.request = AsyncMock(side_effect=request)
        builder = worker.Builder(client, phases.append)
        result = await builder.run(job, checkpointer=saver)
        self.assertEqual(result["html"], DOC)
        self.assertEqual(result["title"], "客户待办")
        self.assertEqual(result["model"], "unit-coder")
        calls = client.request.call_args_list
        self.assertEqual([c.args[0] for c in calls], ["/models"]+["/responses"]*2)
        self.assertIn("last-source", str(calls[1]))
        self.assertIn("Missing complete", str(calls[2]))
        self.assertIn("正在修复校验问题", phases)
        self.assertNotIn(SECRET, str(calls))
        snapshots = [snapshot async for snapshot in builder.graph(saver).aget_state_history(config)]
        self.assertIn(("repair",), [state.next for state in snapshots])
        self.assertTrue(all("html" not in state.values and "previous" not in state.values for state in snapshots))
        self.assertEqual(snapshots[0].values["messages"][-1]["status"], "completed")

    @unittest.skipUnless(HAS_GRAPH, "Requires the real LangGraph runtime")
    async def test_no_canned_app_on_errors(self):
        from langgraph.checkpoint.memory import InMemorySaver

        job = {"action": "generate", "text": "待办清单", "model": "unit", "thread_id": "tasks"}
        client = Gateway(job, ENV)
        saver = InMemorySaver()
        client.request = AsyncMock(return_value={"output_text": "bad document"})
        with self.assertRaisesRegex(AgentError, "校验"):
            await worker.Builder(client, lambda x: None).run(job, checkpointer=saver)
        self.assertEqual(client.request.call_count, 2)
        client.request = AsyncMock(side_effect=Rejected(401, SECRET))
        with self.assertRaisesRegex(AgentError, "401") as error:
            await worker.Builder(client, lambda x: None).run(job, checkpointer=saver)
        self.assertNotIn(SECRET, str(error.exception))
        self.assertEqual(client.request.call_count, 1)
        after = await saver.aget({"configurable": {"thread_id": job["thread_id"]}})
        messages = after["channel_values"]["messages"]
        self.assertEqual([row["role"] for row in messages], ["user", "assistant", "user", "assistant"])
        self.assertEqual(messages[-1]["status"], "failed")

    @unittest.skipUnless(HAS_GRAPH, "Requires the real LangGraph runtime")
    async def test_image_takes_its_own_node_and_does_not_checkpoint_image_bytes(self):
        from langgraph.checkpoint.memory import InMemorySaver

        job = {"action": "image", "text": "画一朵云", "thread_id": "cover"}
        client = Gateway(job, dict(ENV, OPENAI_IMAGE_MODEL="test-image"))
        client.request = AsyncMock(return_value={"data": [{"b64_json": "YWJj"}]})
        saver = InMemorySaver()
        builder = worker.Builder(client, lambda _: None)
        out = await builder.run(job, checkpointer=saver)
        self.assertEqual(out["image"], "data:image/png;base64,YWJj")
        self.assertEqual(client.request.call_args.args[0], "/images/generations")
        snapshots = [snapshot async for snapshot in builder.graph(saver).aget_state_history({"configurable": {"thread_id": "cover"}})]
        self.assertIn(("make_image",), [state.next for state in snapshots])
        self.assertEqual(snapshots[0].values["messages"][-1]["text"], "配图已生成。")
        self.assertNotIn("YWJj", str(snapshots[0].values))

    async def test_only_configured_endpoint_and_auth(self):
        with self.assertRaises(AgentError):
            Gateway({}, {})
        with self.assertRaises(AgentError):
            Gateway({}, dict(ENV, OPENAI_IMAGE_BASE_URL="https://example.invalid/v1"))
        for host in ("localhost", "host.docker.internal"):
            job = {"model": "test", "action": "probe"}
            client = Gateway(job, dict(ENV, OPENAI_IMAGE_BASE_URL="http://"+host+":62214/v1"))
            def respond(request):
                self.assertEqual(str(request.url), f"http://{host}:62214/v1/responses")
                self.assertEqual(request.method, "POST")
                self.assertEqual(request.headers["Authorization"], "Bearer " + SECRET)
                return httpx.Response(200, json={"output_text": "OK"})

            api = httpx.AsyncClient(transport=httpx.MockTransport(respond))
            with patch("gateway.httpx.AsyncClient", return_value=api):
                self.assertEqual(await client.text("Reply OK.", "ping"), "OK")
                self.assertEqual(client.protocol, "responses")

    async def test_page_configured_providers_use_their_own_address_key_and_protocol(self):
        for base, key, protocol, path in (
            ("https://api.openai.com/v1", "openai-page-key", "responses", "/v1/responses"),
            ("https://api.deepseek.com", "deepseek-page-key", "chat", "/chat/completions"),
        ):
            def respond(request):
                self.assertEqual(request.url.host, base.split("/")[2])
                self.assertEqual(request.url.path, path)
                self.assertEqual(request.headers["Authorization"], "Bearer " + key)
                return httpx.Response(200, json={"output_text": "OK"})

            client = Gateway({"base_url": base, "api_key": key, "model": "test", "protocol": protocol}, {})
            api = httpx.AsyncClient(transport=httpx.MockTransport(respond))
            with patch("gateway.httpx.AsyncClient", return_value=api):
                self.assertEqual(await client.text("Reply OK.", "ping"), "OK")

    async def test_protocol_and_stream(self):
        job = {"model": "text-coder", "action": "optimize", "text": "建一个看板"}
        client = Gateway(job, ENV)
        client.request = AsyncMock(side_effect=[
            Rejected(404), {"choices":[{"message":{"content":"看板计划"}}]}
        ])
        out = await client.text("优化需求", job["text"])
        self.assertEqual((client.protocol, out), ("chat", "看板计划"))
        self.assertEqual(client.request.call_args.args[0], "/chat/completions")
        async def events(*frames):
            for frame in frames:
                yield frame

        stream = events(b'data: {"type":"response.output_text.delta","delta":"hello"}',
                        b'data: {"type":"response.output_text.done","text":"hello"}', b'data: [DONE]')
        self.assertEqual(await read_stream(stream), "hello")
        with self.assertRaises(AgentError):
            await read_stream(events(b'data: {"type":"response.incomplete"}'))

    async def test_terminal_frame_does_not_wait_for_socket_close(self):
        async def stream(terminal):
            yield b'data: {"type":"response.output_text.delta","delta":"partial"}\n'
            yield terminal
            self.fail("A completed response must exit before waiting for another chunk")
        frames = [
            (b'data: {"type":"response.completed","response":{"output_text":"complete"}}\n', "complete"),
            (b'data: [DONE]\n', "partial"),
            (b'data: {"choices":[{"finish_reason":"stop","delta":{"content":" result"}}]}\n', "partial result"),
        ]
        for terminal, expected in frames:
            self.assertEqual(await read_stream(stream(terminal)), expected)

    async def test_limited_response_returns_without_reading_body(self):
        client = Gateway({"action":"generate","model":"test-coder"}, ENV)
        class UnreadResponse(httpx.AsyncByteStream):
            async def __aiter__(self):
                raise AssertionError("rate limited response body should not be read")
                yield b""

        transport = httpx.MockTransport(lambda _: httpx.Response(429, headers={"Retry-After": "12"}, stream=UnreadResponse()))
        api = httpx.AsyncClient(transport=transport)
        with patch("gateway.httpx.AsyncClient", return_value=api):
            with self.assertRaisesRegex(Rejected, "12 秒.*429") as exc:
                await client.text("system", "user")
            self.assertEqual(exc.exception.status, 429)

    async def test_cancel_closes_an_idle_gateway_response(self):
        entered = asyncio.Event()
        closed = asyncio.Event()

        class IdleResponse(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'data: {"type":"response.output_text.delta",'
                yield b'"delta":"partial"}\n'
                entered.set()
                await asyncio.Event().wait()

            async def aclose(self):
                closed.set()

        transport = httpx.MockTransport(lambda _: httpx.Response(
            200, headers={"Content-Type": "text/event-stream"}, stream=IdleResponse(),
        ))
        api = httpx.AsyncClient(transport=transport)
        client = Gateway({"action": "generate", "model": "test-coder"}, ENV)
        with patch("gateway.httpx.AsyncClient", return_value=api):
            task = asyncio.create_task(client.text("system", "user"))
            try:
                await asyncio.wait_for(entered.wait(), 2)
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
        self.assertTrue(closed.is_set())

    async def test_image_only_interface(self):
        client = Gateway({}, ENV)
        client.request = AsyncMock(side_effect=[{"data":[{"id":"unit-image"}]},
                                           {"data":[{"b64_json":"YWJj"}]}])
        with self.assertRaisesRegex(AgentError, "文本模型"):
            await client.choose_text()
        self.assertEqual(await client.image("云"), "data:image/png;base64,YWJj")
        self.assertEqual(client.request.call_args.args[0], "/images/generations")

    async def test_audit(self):
        for html in (DOC.replace("localStorage.setItem","other"), DOC.replace("<script>","<script src='/remote'>"),
                     DOC.replace("</body>","<iframe></iframe></body>"), DOC[:-12]):
            self.assertTrue(worker.audit(html)["issue"])
        self.assertFalse(worker.audit("```html\n" + DOC + "\n```")["issue"])


if __name__ == "__main__":
    unittest.main()
