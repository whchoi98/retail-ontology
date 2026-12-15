"""Safety-check endpoint: the subgraph carries the relationships it draws.

The scoring query already returns which concerns a product targets and which
avoided ingredients it contains; the response must turn those into edges, or
the page shows a column of unconnected nodes. neptune.open_cypher is mocked.
"""
from __future__ import annotations

from unittest.mock import patch

import pytest

CONCERN_ROWS = [{
    "c": {"~id": "n-concern", "~labels": ["Concern"],
          "~properties": {"concern_id": "cnc_pregnancy", "name_ko": "임산부 친화"}},
    "avoided_ings": ["inci:retinol", "inci:salicylic-acid"],
}]
PRODUCT_ROWS = [
    {"p": {"~id": "n-safe", "~labels": ["Product"],
           "~properties": {"sku_id": "prd_0001", "name_ko": "순한 크림", "domain": "beauty"}},
     "concern_match": 1, "hit_concerns": ["cnc_pregnancy"], "violations": [], "vc": 0},
    {"p": {"~id": "n-bad", "~labels": ["Product"],
           "~properties": {"sku_id": "prd_0002", "name_ko": "레티놀 세럼", "domain": "beauty"}},
     "concern_match": 0, "hit_concerns": [], "violations": ["inci:retinol"], "vc": 1},
]


@pytest.mark.asyncio
async def test_safety_subgraph_links_products_concerns_and_avoided_ingredients(client) -> None:
    with patch("api.routers.safety.neptune.open_cypher", side_effect=[CONCERN_ROWS, PRODUCT_ROWS]):
        resp = await client.post("/api/safety-check", json={"profile_id": "pregnant", "top_k": 5})
    assert resp.status_code == 200
    body = resp.json()
    assert [h["sku_id"] for h in body["safe"]] == ["prd_0001"]
    assert [h["sku_id"] for h in body["violating"]] == ["prd_0002"]

    graph = body["subgraph"]
    node_ids = {n["data"]["id"] for n in graph["nodes"]}
    # Only the ingredient a drawn product violates becomes a node.
    assert node_ids == {"n-concern", "n-safe", "n-bad", "ingredient:inci:retinol"}
    edges = {(e["data"]["source"], e["data"]["label"], e["data"]["target"]) for e in graph["edges"]}
    assert edges == {
        ("n-safe", "TARGETS_CONCERN", "n-concern"),
        ("n-bad", "HAS_INGREDIENT", "ingredient:inci:retinol"),
        ("n-concern", "AVOIDS_INGREDIENT", "ingredient:inci:retinol"),
    }
    # Every edge ends on a node of the same response.
    assert all(s in node_ids and t in node_ids for s, _, t in edges)
