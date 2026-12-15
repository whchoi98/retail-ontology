"""Competency questions (`api/services/cq.py`): define, share, verify."""
from __future__ import annotations

import re
from unittest import mock

import pytest

from api.services import cq as svc
from api.services import cypher_guard
from api.services.definitions import InvalidDefinition, VersionConflict
from api.services.store import AlreadyExists, Forbidden, NotFound

pytestmark = pytest.mark.usefixtures("fresh_store")

READ = "MATCH (p:Product {sku_id: $sku_id})-[:BY_BRAND]->(b:Brand) RETURN b.brand_id AS brand_id"


def _new(**over):
    body = {"question": "이 상품의 브랜드는 무엇인가?", "role": "md", "cypher": READ,
            "params": {"sku_id": "prd_0001"}}
    return svc.CqInput(**{**body, **over})


def _edit(doc, **over):
    fields = {k: doc[k] for k in ("question", "role", "cypher", "params", "expectation", "gaps")}
    return svc.CqUpdate(**{**fields, "version": doc["version"], **over})


def _answer(rows, **extra):
    return mock.patch.object(
        cypher_guard, "run_readonly",
        return_value={"results": rows, "row_count": len(rows), "latency_ms": 7, **extra},
    )


# ─── seeds ───────────────────────────────────────────────────────────────

def test_the_seeded_questions_are_valid_and_cover_every_status_but_retired():
    docs = svc.list_cqs()
    assert [d["id"] for d in docs] == [f"CQ-{n:04d}" for n in range(1, 11)]
    assert {d["status"] for d in docs} == {"draft", "review", "approved"}
    for doc in docs:
        assert re.match(svc.ID_PATTERN, doc["id"]) and doc["builtin"] and doc["last_run"] is None
        fields = {k: doc[k] for k in ("question", "role", "cypher", "params", "expectation", "gaps")}
        assert svc.problems(svc.CqInput(**fields)) == [], doc["id"]
        if doc["status"] in ("review", "approved"):
            # What is shared for review can be verified: a query the ontology accepts.
            assert doc["check"]["ok"], (doc["id"], cypher_guard.problems(doc["check"]))


def test_a_question_the_ontology_cannot_answer_is_kept_as_a_requirement():
    doc = svc.get_cq("CQ-0010")
    assert doc["status"] == "draft" and doc["cypher"] == "" and doc["gaps"] == ["반품 (Return)"]
    assert doc["check"]["empty"]


# ─── define ──────────────────────────────────────────────────────────────

def test_create_starts_a_draft_with_the_next_number():
    doc = svc.create_cq(_new(), "user-a")
    assert doc["id"] == "CQ-0011" and doc["status"] == "draft" and doc["version"] == 1
    assert doc["owner"] == "user-a" and doc["comments"] == [] and doc["runs"] == []
    assert svc.create_cq(_new(question="둘째"), "user-a")["id"] == "CQ-0012"


def test_two_writers_picking_the_same_number_both_get_an_id(fresh_store):
    real = fresh_store.create
    calls = {"n": 0}

    def taken_once(kind, doc_id, body):
        calls["n"] += 1
        if calls["n"] == 1:
            raise AlreadyExists(doc_id)  # the other writer got there first
        return real(kind, doc_id, body)

    with mock.patch.object(fresh_store, "create", taken_once):
        assert svc.create_cq(_new(), "user-a")["id"] == "CQ-0012"


def test_a_question_may_run_ahead_of_the_ontology():
    doc = svc.create_cq(_new(cypher="MATCH (r:Return)-[:OF]->(p:Product) RETURN p.sku_id", params={}), "u")
    assert doc["check"]["unknown_labels"] == ["Return"] and not doc["check"]["ok"]


@pytest.mark.parametrize("over, needle", [
    ({"cypher": "MATCH (p:Product) DETACH DELETE p", "params": {}}, "읽기 전용 질의만 저장합니다: DETACH DELETE"),
    ({"params": {}}, "$sku_id의 값이 없습니다"),
    ({"params": {"sku_id": "prd_0001", "extra": 1}}, "매개변수 extra을 검증 질의가 쓰지 않습니다"),
    ({"cypher": ""}, "검증 질의가 없으면 매개변수 값을 둘 수 없습니다"),
    ({"expectation": {"kind": "max_rows", "value": 100}}, "'행 수 이하' 기대값은 99 이하여야 합니다"),
    ({"expectation": {"kind": "contains", "text": "  "}}, "'값 포함' 기대 조건에는 찾을 문자열이 필요합니다"),
])
def test_create_refuses_what_cannot_be_stored(over, needle):
    with pytest.raises(InvalidDefinition) as e:
        svc.create_cq(_new(**over), "user-a")
    assert any(needle in p for p in e.value.problems), e.value.problems
    assert len(svc.list_cqs()) == 10


def test_update_conflicts_on_a_stale_version_and_respects_the_owner():
    doc = svc.create_cq(_new(), "user-a")
    saved = svc.update_cq(doc["id"], _edit(doc, question="이 상품은 어느 브랜드의 것인가?"), "user-a")
    assert saved["version"] == 2
    with pytest.raises(VersionConflict) as e:
        svc.update_cq(doc["id"], _edit(doc, question="늦은 저장"), "user-a")
    assert e.value.current == 2
    with pytest.raises(Forbidden):
        svc.update_cq(doc["id"], _edit(saved, question="남의 것"), "user-b")


def test_editing_an_approved_question_sends_it_back_to_review():
    doc = svc.get_cq("CQ-0001")
    assert doc["status"] == "approved"
    saved = svc.update_cq("CQ-0001", _edit(doc, question="이 상품의 성분과 그 표준은?"), "user-b")
    assert saved["status"] == "review"
    last = saved["comments"][-1]
    assert last["kind"] == "status" and last["to"] == "review" and last["by"] == "user-b"
    # A change that is not to the question, query or expectation leaves the approval.
    other = svc.get_cq("CQ-0002")
    assert svc.update_cq("CQ-0002", _edit(other, gaps=["규제 근거"]), "user-b")["status"] == "approved"


def test_a_run_belongs_to_the_query_it_ran():
    doc = svc.create_cq(_new(), "user-a")
    with _answer([{"brand_id": "brn_001"}]):
        ran = svc.run_cq(doc["id"], "user-a")
    assert ran["last_run"]["status"] == "pass"
    kept = svc.update_cq(doc["id"], _edit(ran, question="같은 질의, 다른 문장"), "user-a")
    assert len(kept["runs"]) == 1
    dropped = svc.update_cq(doc["id"], _edit(kept, expectation={"kind": "min_rows", "value": 2}), "user-a")
    assert dropped["runs"] == [] and dropped["last_run"] is None


def test_delete_is_for_the_owner_and_never_for_a_seed():
    doc = svc.create_cq(_new(), "user-a")
    with pytest.raises(Forbidden):
        svc.delete_cq(doc["id"], "user-b")
    with pytest.raises(Forbidden):
        svc.delete_cq("CQ-0001", "user-a")
    assert svc.delete_cq(doc["id"], "user-a") is True
    assert svc.delete_cq(doc["id"], "user-a") is False


# ─── share ───────────────────────────────────────────────────────────────

def test_status_follows_the_allowed_transitions():
    doc = svc.create_cq(_new(), "user-a")
    with pytest.raises(InvalidDefinition) as e:
        svc.set_status(doc["id"], "approved", "user-b")
    assert e.value.problems == ["draft 상태에서 approved 상태로 바꿀 수 없습니다"]
    review = svc.set_status(doc["id"], "review", "user-a", "검토 부탁드립니다")
    assert review["status"] == "review" and review["comments"][-1]["text"] == "검토 부탁드립니다"
    approved = svc.set_status(doc["id"], "approved", "user-b")
    assert approved["status"] == "approved" and approved["approved_by"] == "user-b"
    assert svc.set_status(doc["id"], "retired", "user-a")["status"] == "retired"
    assert svc.set_status(doc["id"], "draft", "user-a")["status"] == "draft"


def test_review_needs_a_query_and_approval_needs_one_the_ontology_accepts():
    with pytest.raises(InvalidDefinition) as e:
        svc.set_status("CQ-0010", "review", "user-a")
    assert e.value.problems == ["검증 질의가 없는 질문은 검토나 승인으로 넘길 수 없습니다"]
    ahead = svc.create_cq(_new(cypher="MATCH (r:Return) RETURN count(r) AS n", params={}), "user-a")
    svc.set_status(ahead["id"], "review", "user-a")
    with pytest.raises(InvalidDefinition) as e:
        svc.set_status(ahead["id"], "approved", "user-b")
    assert e.value.problems == ["온톨로지 검사를 통과하지 못한 질문은 승인할 수 없습니다"]


def test_a_question_whose_last_verification_failed_is_not_approved():
    doc = svc.create_cq(_new(), "user-a")
    svc.set_status(doc["id"], "review", "user-a")
    with _answer([]):
        assert svc.run_cq(doc["id"], "user-a")["last_run"]["status"] == "fail"
    with pytest.raises(InvalidDefinition) as e:
        svc.set_status(doc["id"], "approved", "user-b")
    assert e.value.problems == ["마지막 검증이 실패한 질문은 승인할 수 없습니다"]
    # Not verified at all (the graph was not reachable) does not block: it is not a fail.
    with mock.patch.object(cypher_guard, "run_readonly", side_effect=cypher_guard.GraphUnavailable("x")):
        assert svc.run_cq(doc["id"], "user-a")["last_run"]["status"] == "skipped"
    assert svc.set_status(doc["id"], "approved", "user-b")["status"] == "approved"


def test_comments_are_kept_in_order_and_bounded():
    doc = svc.create_cq(_new(), "user-a")
    for n in range(svc.COMMENTS_KEPT + 5):
        out = svc.add_comment(doc["id"], f"의견 {n}", "user-b")
    assert len(out["comments"]) == svc.COMMENTS_KEPT
    assert out["comments"][-1] == {**out["comments"][-1], "text": f"의견 {svc.COMMENTS_KEPT + 4}", "by": "user-b", "kind": "comment"}
    with pytest.raises(NotFound):
        svc.add_comment("CQ-9999", "없는 질문", "user-b")


# ─── verify ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("expectation, count, status", [
    ({"kind": "min_rows", "value": 1}, 0, "fail"),
    ({"kind": "min_rows", "value": 1}, 3, "pass"),
    ({"kind": "max_rows", "value": 0}, 0, "pass"),
    ({"kind": "max_rows", "value": 0}, 4, "fail"),
    ({"kind": "max_rows", "value": 5}, 5, "pass"),
])
def test_row_count_expectations(expectation, count, status):
    rows = [{"n": i} for i in range(count)]
    assert svc._judge(expectation, rows, count, False)[0] == status


def test_a_text_expectation_on_a_cut_result_proves_nothing():
    rows = [{"product": "수분 크림"}]
    hit = {"kind": "contains", "text": "크림"}
    miss = {"kind": "contains", "text": "세럼"}
    assert svc._judge(hit, rows, 1, False)[0] == "pass"
    assert svc._judge(miss, rows, 1, False)[0] == "fail"
    assert svc._judge(miss, rows, 40, True)[0] == "skipped"  # 39 rows were not looked at
    assert svc._judge(hit, rows, 40, True)[0] == "pass"      # found is found


def test_verification_stops_at_the_ontology_before_asking_the_graph():
    doc = svc.create_cq(_new(cypher="MATCH (r:Return)-[:OF]->(p:Product) RETURN p.sku_id", params={}), "u")
    with mock.patch.object(cypher_guard, "run_readonly") as run:
        out = svc.run_cq(doc["id"], "u")["last_run"]
    run.assert_not_called()
    assert out["status"] == "fail" and out["stage"] == "ontology" and "Return" in out["detail"]


def test_verification_outcomes_on_the_data_stage():
    doc = svc.create_cq(_new(), "user-a")
    with _answer([{"brand_id": "brn_001"}]) as run:
        ok = svc.run_cq(doc["id"], "user-b")["last_run"]
    assert run.call_args.args == (READ, {"sku_id": "prd_0001"})
    assert ok["status"] == "pass" and ok["stage"] == "data" and ok["row_count"] == 1
    assert ok["sample"] == [{"brand_id": "brn_001"}] and ok["by"] == "user-b"

    with mock.patch.object(cypher_guard, "run_readonly", side_effect=cypher_guard.QueryError("syntax")):
        err = svc.run_cq(doc["id"], "user-b")["last_run"]
    assert err["status"] == "error" and err["detail"] == "syntax"

    with mock.patch.object(cypher_guard, "run_readonly", side_effect=cypher_guard.GraphUnavailable("x")):
        skipped = svc.run_cq(doc["id"], "user-b")["last_run"]
    assert skipped["status"] == "skipped" and "건너뛰었습니다" in skipped["detail"]

    assert svc.run_cq("CQ-0010", "user-b")["last_run"] == {
        **svc.get_cq("CQ-0010")["last_run"], "status": "skipped", "detail": "검증 질의가 없습니다"}


def test_rows_are_counted_as_the_graph_returned_them_not_as_they_were_cut():
    doc = svc.create_cq(_new(expectation={"kind": "max_rows", "value": 10}), "user-a")
    with _answer([{"brand_id": "x"}] * 4, truncated=True, rows_returned_by_db=60):
        out = svc.run_cq(doc["id"], "user-a")["last_run"]
    assert out["status"] == "fail" and out["row_count"] == 60


def test_runs_are_kept_newest_first_and_bounded():
    doc = svc.create_cq(_new(), "user-a")
    with _answer([{"brand_id": "brn_001"}]):
        for _ in range(svc.RUNS_KEPT + 3):
            out = svc.run_cq(doc["id"], "user-a")
    assert len(out["runs"]) == svc.RUNS_KEPT and out["last_run"] == out["runs"][0]


def test_run_all_verifies_everything_that_is_not_retired():
    svc.set_status("CQ-0003", "retired", "user-a")
    with _answer([{"n": 1}]):
        out = svc.run_all("user-a")
    assert out["total"] == 9 and "CQ-0003" not in [d["id"] for d in out["cqs"]]
    # CQ-0010 has no query: skipped, never counted as a pass.
    assert out["pass"] == 8 and out["skipped"] == 1 and out["fail"] == 0 and out["error"] == 0


# ─── coverage ────────────────────────────────────────────────────────────

def test_coverage_links_questions_to_classes_relationships_and_gaps():
    cov = svc.coverage()
    assert cov["cq_count"] == 10 and cov["classes_total"] == 25 and cov["relations_total"] == 38
    by_label = {c["label"]: c for c in cov["classes"]}
    assert "CQ-0001" in by_label["Product"]["cqs"] and "CQ-0006" in by_label["Inventory"]["cqs"]
    assert by_label["Nutrient"]["cqs"] == [] and by_label["Nutrient"]["loaded"] is False
    by_rel = {r["rel"]: r for r in cov["relations"]}
    assert by_rel["HAS_CATEGORY_SPEND"]["cqs"] == ["CQ-0009"]
    assert by_rel["INVOLVES"]["dst"] == ["Ingredient", "Category"]
    assert {"name": "반품 (Return)", "cqs": ["CQ-0010"]} in cov["gaps"]
    assert cov["classes_covered"] == sum(1 for c in cov["classes"] if c["cqs"])
    assert 0 < cov["relations_covered"] < cov["relations_total"]


def test_a_retired_question_covers_nothing():
    before = svc.coverage()
    svc.set_status("CQ-0009", "retired", "user-a")
    after = svc.coverage()
    assert after["cq_count"] == before["cq_count"] - 1
    assert {r["rel"]: r for r in after["relations"]}["HAS_CATEGORY_SPEND"]["cqs"] == []
