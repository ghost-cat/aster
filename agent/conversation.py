"""LangGraph conversation state stored in the workspace PostgreSQL schema."""
from __future__ import annotations

import json
import operator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Annotated, TypedDict

from gateway import AgentError


class CheckpointUnavailable(AgentError):
    status = 503


class ConversationBusy(AgentError):
    status = 409


class ConversationState(TypedDict, total=False):
    messages: Annotated[list[dict], operator.add]


def message(role, text, action, turn, status=None):
    row = {"role": role, "text": text, "action": action, "turn": turn,
           "created_at": datetime.now(timezone.utc).isoformat()}
    if status is not None:
        row["status"] = status
    return row


def context_for(history, include_chat=False):
    """Use recent completed turns. Failed and pending requests stay in storage."""
    rows = history[-24:]
    actions = {"generate", "chat"} if include_chat else {"generate"}
    completed = {row["turn"] for row in rows
                 if row.get("action") in actions and row.get("status") == "completed"}
    relevant = [{"role": row["role"], "text": row["text"][:600]}
                for row in rows if row.get("turn") in completed]
    return json.dumps(relevant[-12:], ensure_ascii=False) if relevant else ""


def turn_messages(job, turn, include_history):
    history = []
    if include_history:
        # Projects created before checkpoints can seed the conversation from versions.
        for index, row in enumerate(job.get("history", [])):
            role = row["role"]
            history.append(message(role, row["text"], "generate", f"legacy-{index // 2}",
                                   "completed" if role == "assistant" else None))
    return [*history, message("user", job["text"], job["action"], turn)]


@asynccontextmanager
async def open_checkpoint(thread, dsn):
    from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
    from psycopg import Error as PostgresError

    if not dsn:
        raise CheckpointUnavailable("Agent 缺少 PostgreSQL checkpoint 配置。")

    try:
        async with AsyncPostgresSaver.from_conn_string(dsn) as saver:
            # A database-scoped lock prevents concurrent writers to the same project thread.
            async with saver.conn.cursor() as cur:
                await cur.execute("SELECT pg_try_advisory_lock(hashtextextended(%s, 72063)) AS locked", (thread,))
                if not (await cur.fetchone())["locked"]:
                    raise ConversationBusy("此会话正在处理上一条消息，请等待它结束。")
                await cur.execute("SELECT pg_advisory_lock(1723356257)")
            try:
                await saver.setup()
            finally:
                async with saver.conn.cursor() as cur:
                    await cur.execute("SELECT pg_advisory_unlock(1723356257)")
            yield saver
    except PostgresError as exc:
        raise CheckpointUnavailable("未能保存 AI 对话，请检查 PostgreSQL 连接后重试。") from exc
