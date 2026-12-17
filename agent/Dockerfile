# syntax=docker/dockerfile:1
FROM python:3.12-slim-bookworm AS runtime
RUN useradd -u 10001 -m aster && mkdir -p /run/secrets /var/lib/aster/sources \
    && touch /var/lib/aster/sources/.keep \
    && chown -R 10001:10001 /var/lib/aster/sources && chmod 700 /var/lib/aster/sources
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    LANGGRAPH_STRICT_MSGPACK=true LANGSMITH_TRACING=false \
    ASTER_AGENT_HOST=0.0.0.0 OPENAI_IMAGE_BASE_URL=http://host.docker.internal:62214/v1
WORKDIR /app
COPY requirements.txt ./agent/
RUN python -m pip install --disable-pip-version-check --no-cache-dir -r agent/requirements.txt
COPY *.py ./agent/
RUN python -c "from langchain_core.prompts import ChatPromptTemplate; from langgraph.graph import StateGraph; from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver" \
    && ASTER_TEST_REQUIRE_GRAPH=1 python -m unittest discover -s agent -p 'test_*.py' && rm agent/test_*.py
USER aster
EXPOSE 4322
ENTRYPOINT ["python", "-B", "-u", "agent/server.py"]

FROM runtime AS agent-integration
COPY test_gateway_fixture.py ./agent/
ENTRYPOINT ["python", "-B", "-u", "agent/test_gateway_fixture.py"]

FROM runtime AS agent
