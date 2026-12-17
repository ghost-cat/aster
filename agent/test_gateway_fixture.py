"""Run the Agent service with a deterministic model gateway for Compose integration tests."""

import asyncio
import json

import server
import worker
from gateway import Gateway, Rejected


async def run_fixture(job, progress, environment, dsn, *, load_sources=None):
    async def reply(path, payload=None):
        if path == "/models":
            return {"data": [{"id": "test-coder"}]}
        assert path == "/responses"
        brief = payload["input"][0]["content"][0]["text"]
        if payload["instructions"] == worker.ROUTE_CONVERSATION:
            result = {"intent": "chat", "reply": "你好！有什么可以帮你？"} if job["text"] == "你好" else {"intent": "build"}
            return {"output_text": json.dumps(result, ensure_ascii=False)}
        if thread := job.get("thread_id"):
            from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

            async with AsyncPostgresSaver.from_conn_string(dsn) as saver:
                saved = await saver.aget_tuple({"configurable": {"thread_id": thread}})
                last = saved.checkpoint["channel_values"]["messages"][-1]
                assert last["role"] == "user" and last["text"] == job["text"]
        if job["text"] == "模拟限流":
            raise Rejected(429)
        if job["text"] == "停止运行中的任务":
            await asyncio.sleep(15)
        if job["text"] == "加标签":
            assert "近期对话" in brief and "客户待办" in brief and "模拟限流" not in brief
        if job["text"] == "修改这个模板":
            assert "templateMarker" in brief and "上版源代码" in brief
        title = "继续编辑" if "oldMarker" in brief else "待办"
        if job.get("source_version") and "templateMarker" not in brief:
            return {"output_text": json.dumps({"files": {"index.html": (
                '<!doctype html><html><head>'
                f'<title>{title}</title><link rel="stylesheet" href="styles/main.css"></head>'
                '<body><button>测试</button><script src="scripts/main.js"></script></body></html>'
            ), "styles/main.css": "button{color:green}"}}, ensure_ascii=False)}
        if job.get("artifact_id"):
            return {"output_text": json.dumps({"files": {
                "index.html": (
                    f'<!doctype html><html><head><title>{title}</title>'
                    '<link rel="stylesheet" href="styles/main.css"></head><body><button>测试</button>'
                    '<script src="scripts/main.js"></script></body></html>'
                ),
                "styles/main.css": "button{color:blue}",
                "scripts/main.js": 'const oldMarker=localStorage.getItem("data");localStorage.setItem("data","1")',
            }}, ensure_ascii=False)}
        return {"output_text": (
            f"<!doctype html><html><head><title>{title}</title></head><body><button>测试</button>"
            '<script>const oldMarker=localStorage.getItem("data");localStorage.setItem("data","1")</script>'
            "</body></html>"
        )}

    gateway = Gateway(job, environment)
    gateway.request = reply
    return await worker.run_job(job, progress, environment, dsn, gateway=gateway, load_sources=load_sources)


if __name__ == "__main__":
    server.serve(server.create_app(runner=run_fixture))
