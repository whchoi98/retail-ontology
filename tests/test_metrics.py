"""The metric store (`api/services/metrics.py`): a metric is a stored
definition, and the only Cypher that runs is the stored one."""
from __future__ import annotations

import re
from unittest import mock

import pytest

from api.services import cypher_guard
from api.services import metrics as svc
from api.services.definitions import InvalidDefinition, VersionConflict
from api.services.store import Forbidden, NotFound

pytestmark = pytest.mark.usefixtures("fresh_store")

READ = "MATCH (p:Product)-[:BY_BRAND]->(b:Brand {brand_id: $brand_id}) RETURN count(p) AS products"


def _new(**over):
    body = {
        "id": "brand_products", "name": "브랜드 상품 수", "unit": "개", "cypher": READ,
        "params": [{"name": "brand_id", "type": "string", "example": "brn_001"}],
    }
    return svc.MetricCreate(**{**body, **over})


def _edit(doc, **over):
    fields = {k: doc[k] for k in ("name", "description", "unit", "cypher", "params", "keywords")}
    return svc.MetricUpdate(**{**fields, "version": doc["version"], **over})


# ─── seeds ───────────────────────────────────────────────────────────────

def test_the_seeded_metrics_are_valid_definitions():
    docs = svc.list_metrics()
    assert len(docs) == 8 and svc.backend() == "memory"
    for doc in docs:
        assert re.match(svc.ID_PATTERN, doc["id"])
        assert doc["builtin"] and doc["owner"] == "system" and doc["version"] == 1
        assert doc["check"]["ok"], (doc["id"], cypher_guard.problems(doc["check"]))
        fields = {k: doc[k] for k in ("name", "description", "unit", "cypher", "params", "keywords")}
        assert svc.problems(svc.MetricInput(**fields)) == [], doc["id"]
        for p in doc["params"]:
            # A page can run a seed as it is: every parameter has a value to offer.
            assert p["default"] is not None or p["example"] is not None, (doc["id"], p["name"])


# ─── create ──────────────────────────────────────────────────────────────

def test_create_stores_a_versioned_owned_definition():
    doc = svc.create_metric(_new(), "user-a")
    assert doc["version"] == 1 and doc["owner"] == "user-a" and doc["builtin"] is False
    assert doc["check"]["ok"]
    assert svc.get_metric("brand_products")["name"] == "브랜드 상품 수"


@pytest.mark.parametrize("over, needle", [
    ({"cypher": "MATCH (p:Product) SET p.x = 1 RETURN p.sku_id", "params": []}, "SET 사용 불가"),
    ({"cypher": "MATCH (g:Gadget) RETURN count(g) AS n", "params": []}, "온톨로지에 없는 클래스: Gadget"),
    ({"cypher": "MATCH (b:Brand)-[:BY_BRAND]->(p:Product) RETURN count(p) AS n", "params": []},
     "온톨로지에 없는 방향 또는 조합"),
    ({"cypher": "MATCH (p:Product) RETURN p.nope AS n", "params": []}, "노드에 없는 속성: Product.nope"),
    ({"cypher": "RETURN 1 AS n", "params": []}, "클래스를 하나 이상"),
    ({"params": []}, "$brand_id이 매개변수 목록에 없습니다"),
    ({"cypher": "MATCH (p:Product) RETURN count(p) AS n"}, "매개변수 brand_id을 Cypher가 쓰지 않습니다"),
    ({"params": [{"name": "brand_id", "type": "integer", "default": "abc"}]}, "brand_id 기본값: 숫자가 아닙니다"),
])
def test_create_refuses_what_cannot_be_stored(over, needle):
    with pytest.raises(InvalidDefinition) as e:
        svc.create_metric(_new(**over), "user-a")
    assert any(needle in p for p in e.value.problems), e.value.problems
    with pytest.raises(NotFound):
        svc.get_metric("brand_products")


def test_create_refuses_an_id_in_use():
    with pytest.raises(InvalidDefinition) as e:
        svc.create_metric(_new(id="members_by_tier"), "user-a")
    assert e.value.problems == ["이미 있는 id입니다: members_by_tier"]


# ─── update, delete ──────────────────────────────────────────────────────

def test_update_bumps_the_version_and_a_stale_save_is_a_conflict():
    doc = svc.create_metric(_new(), "user-a")
    saved = svc.update_metric("brand_products", _edit(doc, name="브랜드별 상품 수"), "user-a")
    assert saved["version"] == 2 and saved["name"] == "브랜드별 상품 수" and saved["updated_by"] == "user-a"
    with pytest.raises(VersionConflict) as e:
        svc.update_metric("brand_products", _edit(doc, name="늦은 저장"), "user-a")
    assert e.value.current == 2
    assert svc.get_metric("brand_products")["name"] == "브랜드별 상품 수"


def test_only_the_creator_changes_or_deletes_a_definition():
    doc = svc.create_metric(_new(), "user-a")
    with pytest.raises(Forbidden):
        svc.update_metric("brand_products", _edit(doc, name="남의 것"), "user-b")
    with pytest.raises(Forbidden):
        svc.delete_metric("brand_products", "user-b")
    assert svc.delete_metric("brand_products", "user-a") is True
    assert svc.delete_metric("brand_products", "user-a") is False


def test_a_seeded_metric_is_editable_by_anyone_and_never_deleted():
    doc = svc.get_metric("members_by_tier")
    saved = svc.update_metric("members_by_tier", _edit(doc, unit="명 "), "user-b")
    assert saved["version"] == 2 and saved["builtin"] and saved["updated_by"] == "user-b"
    with pytest.raises(Forbidden):
        svc.delete_metric("members_by_tier", "user-b")


def test_an_update_is_validated_like_a_new_definition():
    doc = svc.create_metric(_new(), "user-a")
    with pytest.raises(InvalidDefinition):
        svc.update_metric("brand_products", _edit(doc, cypher="MATCH (p:Product) DETACH DELETE p", params=[]), "user-a")
    assert svc.get_metric("brand_products")["version"] == 1


# ─── parameters ──────────────────────────────────────────────────────────

def test_bind_applies_defaults_and_types():
    doc = svc.get_metric("category_sales")
    assert svc.bind(doc, {}) == {"top": 10}
    assert svc.bind(doc, {"top": "25"}) == {"top": 25}
    assert svc.bind(svc.get_metric("churn_risk_members"), {"threshold": "0.5"}) == {"threshold": 0.5}


@pytest.mark.parametrize("metric_id, raw, needle", [
    ("brand_review_rating", {}, "brand_id 값이 필요합니다"),
    ("category_sales", {"top": "many"}, "top: 숫자가 아닙니다"),
    ("category_sales", {"top": 2.5}, "top: 정수가 아닙니다"),
    ("category_sales", {"top": True}, "top: 참, 거짓 값은 받지 않습니다"),
    ("category_sales", {"top": 5, "extra": 1}, "정의에 없는 매개변수입니다: extra"),
    ("brand_review_rating", {"brand_id": "x" * 201}, "brand_id: 1자 이상 200자 이하여야 합니다"),
])
def test_bind_names_every_bad_value(metric_id, raw, needle):
    with pytest.raises(InvalidDefinition) as e:
        svc.bind(svc.get_metric(metric_id), raw)
    assert needle in e.value.problems


# ─── run ─────────────────────────────────────────────────────────────────

def test_run_executes_the_stored_cypher_with_bound_values():
    rows = [{"category": "스킨케어", "sales_krw": 1200000}]
    with mock.patch.object(cypher_guard, "run_readonly",
                           return_value={"results": rows, "row_count": 1, "latency_ms": 12}) as run:
        out = svc.run_metric("category_sales", {"top": 3})
    cypher, params = run.call_args.args
    assert cypher == svc.get_metric("category_sales")["cypher"] and params == {"top": 3}
    assert out["status"] == "ok" and out["rows"] == rows and out["columns"] == ["category", "sales_krw"]
    assert out["params"] == {"top": 3} and out["truncated"] is False and out["version"] == 1


def test_a_graph_that_cannot_be_asked_yields_no_figure():
    with mock.patch.object(cypher_guard, "run_readonly", side_effect=cypher_guard.GraphUnavailable("x")):
        out = svc.run_metric("members_by_tier")
    assert out["status"] == "graph_unavailable" and out["rows"] == [] and out["row_count"] == 0


def test_a_query_neptune_refused_is_reported_as_such():
    with mock.patch.object(cypher_guard, "run_readonly", side_effect=cypher_guard.QueryError("syntax")):
        out = svc.run_metric("members_by_tier")
    assert out["status"] == "query_error" and out["error"] == "syntax"


def test_bad_parameters_stop_a_run_before_the_graph_is_asked():
    with mock.patch.object(cypher_guard, "run_readonly") as run, pytest.raises(InvalidDefinition):
        svc.run_metric("brand_review_rating", {})
    run.assert_not_called()


# ─── search (the agent's view) ───────────────────────────────────────────

def test_search_returns_contracts_without_cypher():
    found = svc.search_metrics("이탈 위험이 높은 회원")
    assert found and found[0]["id"] == "churn_risk_members"
    for item in found:
        assert "cypher" not in item and {"id", "name", "params", "version"} <= set(item)
    assert svc.search_metrics("zzzz 없는 말") == []
    assert len(svc.search_metrics("")) == 8  # no question: the whole list
