"""HTTP surface of the metric store, the competency questions, the rules and
the declared schema (ADR-0019), with the graph and the model mocked.

What the web client reads from a failed save is part of the contract
(`web/lib/http.ts`): 422 carries `problems`, 409 carries `current_version`,
403 carries `message`.
"""
from __future__ import annotations

from unittest import mock

import pytest

from api.services import cq_suggest, cypher_guard, rule_check
from ontology import rules as rl

pytestmark = [pytest.mark.asyncio, pytest.mark.usefixtures("fresh_store")]

READ = "MATCH (p:Product)-[:BY_BRAND]->(b:Brand {brand_id: $brand_id}) RETURN count(p) AS products"
METRIC = {
    "id": "brand_products", "name": "브랜드 상품 수", "unit": "개", "cypher": READ,
    "params": [{"name": "brand_id", "type": "string", "example": "brn_001"}],
}


def _no_graph():
    return mock.patch.object(cypher_guard, "run_readonly", side_effect=cypher_guard.GraphUnavailable("x"))


def _rows(rows):
    return mock.patch.object(
        cypher_guard, "run_readonly",
        return_value={"results": rows, "row_count": len(rows), "latency_ms": 5},
    )


# ─── metrics ─────────────────────────────────────────────────────────────

async def test_metrics_list_names_the_store(client):
    r = await client.get("/api/metrics")
    body = r.json()
    assert r.status_code == 200 and body["count"] == 8 and body["store"] == "memory"
    assert body["metrics"][0]["check"]["ok"] is True


async def test_metric_lifecycle_over_http(client):
    made = await client.post("/api/metrics", json=METRIC)
    assert made.status_code == 201 and made.json()["version"] == 1 and made.json()["owner"] == "anonymous"

    edit = {k: v for k, v in METRIC.items() if k != "id"}
    saved = await client.put("/api/metrics/brand_products", json={**edit, "name": "브랜드별 상품 수", "version": 1})
    assert saved.status_code == 200 and saved.json()["version"] == 2

    stale = await client.put("/api/metrics/brand_products", json={**edit, "version": 1})
    assert stale.status_code == 409
    assert stale.json()["detail"]["current_version"] == 2 and "먼저 저장" in stale.json()["detail"]["message"]

    with _rows([{"products": 12}]):
        ran = await client.post("/api/metrics/brand_products/run", json={"params": {"brand_id": "brn_001"}})
    assert ran.status_code == 200 and ran.json()["status"] == "ok" and ran.json()["rows"] == [{"products": 12}]

    assert (await client.delete("/api/metrics/brand_products")).json() == {"deleted": True}
    assert (await client.get("/api/metrics/brand_products")).status_code == 404
    assert (await client.delete("/api/metrics/brand_products")).status_code == 404


async def test_a_metric_that_is_not_a_plain_read_is_refused_with_reasons(client):
    bad = {**METRIC, "cypher": "MATCH (p:Product) DETACH DELETE p", "params": []}
    r = await client.post("/api/metrics", json=bad)
    assert r.status_code == 422
    assert r.json()["detail"]["problems"] == ["읽기 전용 질의만 저장하고 실행합니다: DETACH DELETE 사용 불가"]
    checked = await client.post("/api/metrics/validate", json={k: v for k, v in bad.items() if k != "id"})
    assert checked.status_code == 200 and checked.json()["ok"] is False
    assert checked.json()["check"]["blocked_clause"] == "DETACH DELETE"
    assert (await client.get("/api/metrics")).json()["count"] == 8


async def test_metric_request_bounds(client):
    assert (await client.post("/api/metrics", json={**METRIC, "id": "Bad-Id"})).status_code == 422
    assert (await client.post("/api/metrics", json={**METRIC, "cypher": "M" * 4001})).status_code == 422
    assert (await client.get("/api/metrics/Bad-Id")).status_code == 422
    r = await client.post("/api/metrics/brand_review_rating/run", json={"params": {}})
    assert r.status_code == 422 and r.json()["detail"]["problems"] == ["brand_id 값이 필요합니다"]


async def test_a_seeded_metric_is_not_deleted_and_a_missing_graph_is_not_a_500(client):
    r = await client.delete("/api/metrics/members_by_tier")
    assert r.status_code == 403 and r.json()["detail"]["message"] == "기본 제공 지표는 삭제할 수 없습니다"
    with _no_graph():
        ran = await client.post("/api/metrics/members_by_tier/run")
    assert ran.status_code == 200 and ran.json()["status"] == "graph_unavailable" and ran.json()["rows"] == []


async def test_a_store_that_stopped_answers_503(client, fresh_store):
    from api.services.store import StoreUnavailable

    with mock.patch.object(fresh_store, "list", side_effect=StoreUnavailable("OperationalError")):
        r = await client.get("/api/metrics")
    assert r.status_code == 503 and "저장소" in r.json()["detail"]["message"]


# ─── competency questions ────────────────────────────────────────────────

async def test_cq_define_share_verify_over_http(client):
    listed = (await client.get("/api/cq")).json()
    assert listed["count"] == 10 and listed["store"] == "memory"

    made = await client.post("/api/cq", json={
        "question": "이 브랜드의 상품은 몇 개인가?", "role": "md", "cypher": READ,
        "params": {"brand_id": "brn_001"}})
    cq_id = made.json()["id"]
    assert made.status_code == 201 and cq_id == "CQ-0011" and made.json()["status"] == "draft"

    early = await client.post(f"/api/cq/{cq_id}/status", json={"to": "approved"})
    assert early.status_code == 422 and "바꿀 수 없습니다" in early.json()["detail"]["problems"][0]
    assert (await client.post(f"/api/cq/{cq_id}/status", json={"to": "review", "note": "검토 요청"})).status_code == 200

    said = await client.post(f"/api/cq/{cq_id}/comments", json={"text": "기대 행 수가 맞습니까?"})
    assert [c["kind"] for c in said.json()["comments"]] == ["status", "comment"]

    with _rows([{"products": 12}]):
        ran = await client.post(f"/api/cq/{cq_id}/run")
    assert ran.json()["last_run"]["status"] == "pass" and ran.json()["last_run"]["stage"] == "data"
    approved = await client.post(f"/api/cq/{cq_id}/status", json={"to": "approved"})
    assert approved.json()["status"] == "approved" and approved.json()["approved_by"] == "anonymous"

    body = {k: approved.json()[k] for k in ("question", "role", "cypher", "params", "expectation", "gaps")}
    edited = await client.put(f"/api/cq/{cq_id}", json={**body, "question": "브랜드별 상품 수는?", "version": approved.json()["version"]})
    assert edited.status_code == 200 and edited.json()["status"] == "review"
    stale = await client.put(f"/api/cq/{cq_id}", json={**body, "version": 1})
    assert stale.status_code == 409 and stale.json()["detail"]["current_version"] == edited.json()["version"]

    assert (await client.delete(f"/api/cq/{cq_id}")).json() == {"deleted": True}
    assert (await client.delete("/api/cq/CQ-0001")).status_code == 403
    assert (await client.get("/api/cq/CQ-9999")).status_code == 404
    assert (await client.get("/api/cq/nope")).status_code == 422


async def test_cq_request_bounds(client):
    assert (await client.post("/api/cq", json={"question": ""})).status_code == 422
    assert (await client.post("/api/cq", json={"question": "가" * 501})).status_code == 422
    assert (await client.post("/api/cq", json={"question": "q", "role": "ceo"})).status_code == 422
    assert (await client.post("/api/cq/CQ-0001/comments", json={"text": ""})).status_code == 422
    assert (await client.post("/api/cq/CQ-0001/comments", json={"text": "가" * 1001})).status_code == 422
    assert (await client.post("/api/cq/CQ-0001/status", json={"to": "done"})).status_code == 422
    r = await client.post("/api/cq", json={"question": "q", "cypher": "MATCH (p:Product) SET p.x = 1"})
    assert r.status_code == 422 and "SET" in r.json()["detail"]["problems"][0]


async def test_cq_run_all_and_coverage(client):
    with _no_graph():
        out = (await client.post("/api/cq/run-all")).json()
    # Nothing could be verified: nothing is reported as passed.
    assert out["total"] == 10 and out["skipped"] == 10 and out["pass"] == 0
    cov = (await client.get("/api/cq/coverage")).json()
    assert cov["cq_count"] == 10 and cov["classes_total"] == 25
    assert {"name": "반품 (Return)", "cqs": ["CQ-0010"]} in cov["gaps"]


async def test_cq_suggest_stores_nothing(client):
    with mock.patch.object(cq_suggest, "_screened_ask", side_effect=RuntimeError("no model")):
        r = await client.post("/api/cq/suggest", json={"question": "브랜드별 상품 수는?", "role": "md"})
    body = r.json()
    assert r.status_code == 200 and body["source"] == "rules" and body["check"]["ok"] is True
    assert [c["label"] for c in body["classes"]] == ["Brand", "Product"]
    assert (await client.get("/api/cq")).json()["count"] == 10
    assert (await client.post("/api/cq/suggest", json={"question": "가" * 501})).status_code == 422


# ─── rules, declared schema ──────────────────────────────────────────────

async def test_rules_list_and_run_without_a_graph(client):
    rule_check._cache.update(at=0.0, result=None)
    listed = (await client.get("/api/rules")).json()
    assert listed["count"] == len(rl.rules()) == 68 and listed["last_run"] is None
    assert {"cypher", "sparql", "shacl"} <= set(listed["rules"][0])
    with _no_graph():
        ran = (await client.post("/api/rules/run")).json()
    assert ran["graph"] == "unavailable" and ran["skipped"] == 68 and ran["pass"] == 0
    assert (await client.get("/api/rules")).json()["last_run"]["graph"] == "unavailable"
    rule_check._cache.update(at=0.0, result=None)


async def test_declared_schema_reads_no_graph(client):
    with mock.patch("api.routers.ontology.neptune.open_cypher", side_effect=AssertionError("no graph read")):
        r = await client.get("/api/ontology/properties")
    body = r.json()
    assert r.status_code == 200
    assert (body["class_count"], body["relation_count"], body["relation_type_count"], body["entry_count"]) == (25, 40, 38, 17)
    member = next(c for c in body["classes"] if c["label"] == "Member")
    persona = next(f for f in member["fields"] if f["name"] == "persona_id")
    assert persona["storage"] == "edge" and persona["refs"][0]["rel"] == "MATCHES_PERSONA"


async def test_put_and_delete_pass_cors_preflight(client):
    for method in ("PUT", "DELETE"):
        r = await client.options("/api/metrics/members_by_tier", headers={
            "Origin": "https://retail-ontology.test.invalid", "Access-Control-Request-Method": method})
        assert r.status_code == 200 and method in r.headers["access-control-allow-methods"]
