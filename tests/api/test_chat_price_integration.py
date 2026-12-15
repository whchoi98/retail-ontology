"""/api/chat stream termination and /api/price/compare SKU de-duplication."""
from __future__ import annotations

from unittest.mock import patch

import pytest

pytestmark = pytest.mark.asyncio


async def test_chat_stream_ends_with_stop_event_when_agent_raises(client):
    def boom(**_kwargs):
        yield {"type": "phase", "data": {"name": "guardrail"}}
        raise RuntimeError("bedrock down")

    with patch("api.routers.chat.agent.converse_stream", side_effect=boom):
        resp = await client.post("/api/chat", json={"session_id": "sess_test", "message": "hi"})
    assert resp.status_code == 200
    frames = [f for f in resp.text.split("\n\n") if f.strip()]
    assert frames[-1].startswith("event: stop")
    assert "RuntimeError" in frames[-1]


async def test_price_compare_returns_each_sku_once(client):
    hits = [
        {"sku_id": "prd_1", "text": "product"},
        {"sku_id": "prd_1", "text": "review of prd_1"},
        {"sku_id": "prd_2", "text": "product"},
        {"sku_id": "prd_1", "text": "another review"},
        {"sku_id": "prd_3", "text": "product"},
    ]
    with patch("api.routers.price.search_svc.hybrid_search", return_value=hits) as search, \
         patch("api.routers.price.neptune.open_cypher", return_value=[]):
        resp = await client.post("/api/price/compare", json={"q": "크림", "top_k": 3})
    assert resp.status_code == 200
    assert [c["sku_id"] for c in resp.json()["candidates"]] == ["prd_1", "prd_2", "prd_3"]
    assert search.call_args.kwargs["top_k"] == 9  # over-fetch to survive duplicates


@pytest.mark.parametrize("q", ["", "가" * 501])
async def test_price_compare_rejects_an_empty_or_over_long_query(client, q):
    with patch("api.routers.price.search_svc.hybrid_search") as search:
        resp = await client.post("/api/price/compare", json={"q": q})
    assert resp.status_code == 422
    search.assert_not_called()
