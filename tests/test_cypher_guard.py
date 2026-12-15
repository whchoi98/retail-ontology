"""The read-only gateway (`api/services/cypher_guard.py`).

It is the only wall between a query a user saved and Neptune: the API task role
can write to the graph (the loader shares the task definition), so every way of
smuggling a write past the check has a test here (ADR-0019).
"""
from __future__ import annotations

import json
from unittest import mock

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError, ReadTimeoutError

from api.services import cypher_guard as guard

READ = "MATCH (p:Product)-[:BY_BRAND]->(b:Brand) RETURN p.sku_id AS sku_id, b.name_ko AS brand"


@pytest.mark.parametrize("cypher, clause", [
    ("CREATE (p:Product {sku_id: 'x'})", "CREATE"),
    ("MATCH (p:Product) DELETE p", "DELETE"),
    ("match (p:Product) detach   delete p", "DETACH DELETE"),
    ("MATCH (p:Product) SET p.price_krw = 1 RETURN p.sku_id", "SET"),
    ("MATCH (p:Product) REMOVE p.name_ko RETURN p.sku_id", "REMOVE"),
    ("MERGE (p:Product {sku_id: 'x'}) RETURN p.sku_id", "MERGE"),
    ("MATCH (p:Product) FOREACH (x IN [1] | sEt p.a = x)", "FOREACH"),
    ("LOAD CSV FROM 'file:///x' AS row RETURN row", "LOAD CSV"),
    ("USING PERIODIC COMMIT 10 MATCH (p:Product) RETURN p.sku_id", "USING PERIODIC COMMIT"),
    ("CALL db.labels()", "CALL"),
    ("MATCH (p:Product) CALL { WITH p RETURN p.sku_id AS s } RETURN s", "CALL"),
    ("DROP INDEX x", "DROP"),
])
def test_write_and_procedure_clauses_are_refused(cypher, clause):
    assert guard.blocked_clause(cypher) == clause


@pytest.mark.parametrize("cypher, clause", [
    # Comments are whitespace in Cypher: they must not split a clause out of sight.
    ("LOAD/**/CSV FROM 'x' AS r RETURN r", "LOAD CSV"),
    ("MATCH (n) CALL/**/db.labels() YIELD label RETURN label", "CALL"),
    ("MATCH (p:Product) // harmless\n DETACH // still a write\n DELETE p", "DELETE"),
    # A backtick-quoted namespace is still a procedure call.
    ("MATCH (n) CALL `db`.labels() YIELD label RETURN label", "CALL"),
    # Some parsers decode \uXXXX anywhere in the text.
    ("MATCH (p:Product) WHERE p.name_ko = '\\u0053ET' RETURN p.sku_id", "\\u ESCAPE"),
    # Not a write, and not something a definition needs.
    ("EXPLAIN MATCH (p:Product) RETURN p.sku_id", "EXPLAIN AT START"),
    ("PROFILE MATCH (p:Product) RETURN p.sku_id", "PROFILE AT START"),
])
def test_ways_around_the_refusal_are_refused_too(cypher, clause):
    assert guard.blocked_clause(cypher) == clause


def test_a_plain_read_passes():
    assert guard.blocked_clause(READ) is None
    assert guard.blocked_clause("  // why\nMATCH (p:Product) RETURN count(p) AS n") is None
    assert guard.blocked_clause("UNWIND [1, 2] AS x RETURN x") is None
    # A property that merely starts with a clause name is not that clause.
    assert guard.blocked_clause("MATCH (s:Shipment) RETURN s.dispatched_at, s.settled") is None


def test_a_keyword_inside_a_string_literal_is_refused_not_missed():
    """A false positive by design: values belong in parameters."""
    assert guard.blocked_clause("MATCH (p:Product) WHERE p.name_ko = 'Gift Set' RETURN p.sku_id") == "SET"


# ─── row cap ─────────────────────────────────────────────────────────────

def test_cap_rows_appends_clamps_and_keeps():
    assert guard.cap_rows("MATCH (p:Product) RETURN p.sku_id") == "MATCH (p:Product) RETURN p.sku_id\nLIMIT 100"
    assert guard.cap_rows("MATCH (p:Product) RETURN p.sku_id LIMIT 5000;").endswith("LIMIT 100")
    assert guard.cap_rows("MATCH (p:Product) RETURN p.sku_id LIMIT 7").endswith("LIMIT 7")
    assert guard.cap_rows("MATCH (p:Product) RETURN p.sku_id LIMIT 7", 3).endswith("LIMIT 3")


def test_cap_rows_binds_a_limit_parameter_and_never_exceeds_the_cap():
    q = "MATCH (p:Product) RETURN p.sku_id LIMIT $top"
    assert guard.cap_rows(q, 100, {"top": 10}).endswith("LIMIT 10")
    assert guard.cap_rows(q, 100, {"top": 5000}).endswith("LIMIT 100")
    assert guard.cap_rows(q, 100, {"top": -3}).endswith("LIMIT 0")
    # Not a whole number: the cap, not whatever the text says.
    assert guard.cap_rows(q, 100, {"top": "10"}).endswith("LIMIT 100")
    assert guard.cap_rows(q, 100, {"top": True}).endswith("LIMIT 100")
    assert guard.cap_rows(q, 100, {}).endswith("LIMIT 100")


def test_truncate_rows_marks_a_partial_answer():
    rows = [{"n": i} for i in range(150)]
    out = guard.truncate_rows(rows, 100)
    assert out["row_count"] == 100 and out["truncated"] and out["rows_returned_by_db"] == 150
    whole = guard.truncate_rows(rows[:10], 100)
    assert whole == {"results": rows[:10], "row_count": 10}
    wide = guard.truncate_rows([{"text": "가" * 500} for _ in range(50)], 100, max_bytes=4000)
    assert wide["truncated"] and 0 < wide["row_count"] < 50 and "note" in wide


# ─── static report ───────────────────────────────────────────────────────

def test_analyze_accepts_a_declared_read():
    report = guard.analyze(READ)
    assert report["ok"] and report["read_only"] and not report["empty"]
    assert report["labels"] == ["Brand", "Product"] and report["rels"] == ["BY_BRAND"]
    assert guard.problems(report) == []


def test_analyze_names_what_the_registry_lacks():
    report = guard.analyze("MATCH (g:Gadget)-[:OWNS]->(b:Brand) RETURN b.brand_id")
    assert not report["ok"]
    assert report["unknown_labels"] == ["Gadget"] and report["unknown_rels"] == ["OWNS"]
    assert guard.problems(report) == ["온톨로지에 없는 클래스: Gadget", "온톨로지에 없는 관계: OWNS"]


def test_analyze_checks_direction_properties_and_relationship_properties():
    wrong_way = guard.analyze("MATCH (b:Brand)-[:BY_BRAND]->(p:Product) RETURN p.sku_id")
    assert wrong_way["bad_patterns"] == ["(Brand)-[:BY_BRAND]->(Product)"]
    assert guard.analyze("MATCH (p:Product)<-[:BY_BRAND]-(b:Brand) RETURN p.sku_id")["bad_patterns"]
    assert guard.analyze("MATCH (b:Brand)<-[:BY_BRAND]-(p:Product) RETURN p.sku_id")["ok"]
    assert guard.analyze("MATCH (b:Brand) RETURN b.nope")["unknown_props"] == ["Brand.nope"]
    spend = guard.analyze(
        "MATCH (m:Member)-[s:HAS_CATEGORY_SPEND {period: $p}]->(i:IndustryCategory) "
        "RETURN s.amount_krw, s.nope"
    )
    assert spend["unknown_rel_props"] == ["HAS_CATEGORY_SPEND.nope"] and spend["params"] == ["p"]


def test_analyze_says_when_a_declared_name_has_no_data():
    report = guard.analyze("MATCH (p:Product)-[:HAS_NUTRIENT]->(n:Nutrient) RETURN p.sku_id")
    assert report["ok"] and report["not_loaded"] == ["HAS_NUTRIENT", "Nutrient"]


def test_analyze_of_nothing_is_not_ok():
    report = guard.analyze("   ")
    assert report["empty"] and not report["ok"]
    assert guard.problems(report) == ["Cypher가 비어 있습니다"]


# ─── running ─────────────────────────────────────────────────────────────

def _client(result=None, error=None):
    client = mock.MagicMock()
    if error is not None:
        client.execute_open_cypher_query.side_effect = error
    else:
        client.execute_open_cypher_query.return_value = {"results": result or []}
    return mock.patch.object(guard, "_client", return_value=client), client


def _client_error(status: int, code: str) -> ClientError:
    return ClientError(
        {"Error": {"Code": code, "Message": "detail"}, "ResponseMetadata": {"HTTPStatusCode": status}},
        "ExecuteOpenCypherQuery",
    )


def test_run_sends_the_capped_query_and_json_parameters():
    patcher, client = _client([{"sku_id": "prd_0001"}])
    with patcher:
        out = guard.run_readonly("MATCH (p:Product {sku_id: $id}) RETURN p.sku_id AS sku_id", {"id": "prd_0001"})
    kwargs = client.execute_open_cypher_query.call_args.kwargs
    assert kwargs["openCypherQuery"].endswith("LIMIT 100")
    assert json.loads(kwargs["parameters"]) == {"id": "prd_0001"}
    assert out["results"] == [{"sku_id": "prd_0001"}] and out["row_count"] == 1 and "latency_ms" in out


def test_a_write_is_refused_before_anything_is_sent():
    patcher, client = _client()
    with patcher, pytest.raises(guard.ReadOnlyViolation) as e:
        guard.run_readonly("MATCH (p:Product) DETACH DELETE p")
    assert e.value.clause == "DETACH DELETE"
    client.execute_open_cypher_query.assert_not_called()


def test_an_empty_query_is_a_query_error():
    with pytest.raises(guard.QueryError):
        guard.run_readonly("  ")


@pytest.mark.parametrize("error", [
    _client_error(400, "MalformedQueryException"),
    _client_error(500, "TimeLimitExceededException"),
    _client_error(500, "MemoryLimitExceededException"),
    ReadTimeoutError(endpoint_url="https://neptune.invalid"),
])
def test_a_query_neptune_refused_or_could_not_finish_is_a_query_error(error):
    patcher, _ = _client(error=error)
    with patcher, pytest.raises(guard.QueryError):
        guard.run_readonly(READ)


@pytest.mark.parametrize("error", [
    _client_error(403, "AccessDeniedException"),
    _client_error(429, "ThrottlingException"),
    _client_error(500, "InternalFailureException"),
    EndpointConnectionError(endpoint_url="https://neptune.invalid"),
])
def test_a_graph_that_was_not_asked_is_unavailable_not_a_query_error(error):
    patcher, _ = _client(error=error)
    with patcher, pytest.raises(guard.GraphUnavailable):
        guard.run_readonly(READ)


def test_the_client_makes_one_attempt_with_short_timeouts():
    guard._client.cache_clear()
    try:
        config = guard._client().meta.config
        assert config.retries["total_max_attempts"] == 1
        assert config.connect_timeout == 3 and config.read_timeout == 20
    finally:
        guard._client.cache_clear()
