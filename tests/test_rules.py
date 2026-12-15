"""The ontology's rules (`ontology/rules.py`) and their runner
(`api/services/rule_check.py`).

Each rule is checked three ways: its Cypher is a read the gateway accepts and
the registry recognises; its in-memory form catches a planted violation; and,
when the generated dataset is present, the rule is held against the graph the
loader would write (`tests/loader_graph.py`).
"""
from __future__ import annotations

import collections
import re
from typing import Any, Dict, List, Tuple
from unittest import mock

import pytest

from tests import loader_graph
from api.services import cypher_guard, rule_check
from ontology import build_shacl
from ontology import registry as reg
from ontology import rules as rl

RULES = rl.rules()
BY_ID = {r.id: r for r in RULES}


class Graph:
    """The shape `rl.violations` reads."""

    def __init__(self) -> None:
        self.nodes: Dict[str, Dict[str, Dict[str, Any]]] = collections.defaultdict(dict)
        self.edges: Dict[Tuple[str, str, str], List[Tuple[str, str]]] = collections.defaultdict(list)

    def node(self, label: str, key: str, **props: Any) -> "Graph":
        self.nodes[label][key] = props
        return self

    def edge(self, src: str, s: str, rel: str, dst: str, d: str) -> "Graph":
        self.edges[(rel, src, dst)].append((s, d))
        return self


# ─── the declaration ─────────────────────────────────────────────────────

def test_one_range_rule_per_relationship_type_the_loader_writes():
    kinds = collections.Counter(r.kind for r in RULES)
    assert kinds == {"range": 36, "cardinality": len(rl.CARDINALITIES), "schema": 2, "custom": 4}
    assert [r.rels[0] for r in RULES if r.kind == "range"] == rl.loaded_rel_types()
    assert set(reg.rel_types()) - set(rl.loaded_rel_types()) == {"HAS_NUTRIENT", "PROMOTES"}
    assert len(BY_ID) == len(RULES), "rule ids must be unique"
    assert rl.rule("RANGE-BY_BRAND") == BY_ID["RANGE-BY_BRAND"]
    with pytest.raises(KeyError):
        rl.rule("NOPE")


def test_every_cardinality_names_a_declared_relationship_end():
    for c in rl.CARDINALITIES:
        ends = {e.src if c.direction == "out" else e.dst for e in reg.edges_of(c.rel)}
        assert c.label in ends, f"{c.label} is not the {c.direction} end of {c.rel}"
        assert c.direction in ("out", "in") and c.severity in ("violation", "warning")
        assert c.min >= 1 and (c.max is None or c.max >= c.min)


@pytest.mark.parametrize("rule", RULES, ids=lambda r: r.id)
def test_the_cypher_is_a_read_the_registry_recognises(rule):
    assert cypher_guard.blocked_clause(rule.cypher) is None
    report = cypher_guard.analyze(rule.cypher)
    assert report["ok"], cypher_guard.problems(report)
    assert rule.cypher.endswith(f"LIMIT {rl.VIOLATION_LIMIT + 1}")
    assert set(rule.labels) <= set(reg.labels()) and set(rule.rels) <= set(reg.rel_types())
    assert rule.evaluate is not None


def test_range_and_cardinality_rules_have_all_three_renderings():
    for rule in RULES:
        if rule.kind in ("range", "cardinality"):
            assert rule.sparql.startswith(rl.PREFIX) and "retsh:" in rule.shacl
        else:
            assert rule.sparql is None and rule.shacl is None


def test_a_relationship_with_two_class_pairs_allows_both():
    rule = BY_ID["RANGE-CARRIED_BY"]
    assert "('Route' IN labels(a) AND 'Carrier' IN labels(b)) OR ('Shipment' IN labels(a)" in rule.cypher
    assert rule.sparql.count("MINUS") == 2
    assert "sh:or ( [ sh:class ret:Route ] [ sh:class ret:Shipment ] )" in rule.shacl
    assert rule.title == "CARRIED_BY 관계의 출발은 운송 구간 또는 출하, 도착은 운송사"


def test_renderings_follow_direction_and_bounds():
    made = BY_ID["CARD-Transaction-MADE-in-MIN1"]
    assert "OPTIONAL MATCH (n)<-[r:MADE]-(m)" in made.cypher and "found < 1 OR found > 1" in made.cypher
    assert "RETURN n.transaction_id AS transaction_id, found" in made.cypher
    assert "OPTIONAL { ?other ret:made ?node }" in made.sparql and "COUNT(?other) < 1 || COUNT(?other) > 1" in made.sparql
    assert "[ sh:inversePath ret:made ] ; sh:minCount 1 ; sh:maxCount 1" in made.shacl
    at_least = BY_ID["CARD-Shipment-CONTAINS-out-MIN1"]
    assert "WHERE found < 1\n" in at_least.cypher and "sh:maxCount" not in at_least.shacl
    warn = BY_ID["CARD-Product-AVAILABLE_IN-out-MIN1"]
    assert warn.severity == "warning" and "sh:severity sh:Warning" in warn.shacl
    assert rl.ttl_property("HAS_CATEGORY_SPEND") == "hasCategorySpend" and rl.ttl_property("FROM") == "from"


def test_shapes_file_is_what_the_rules_render():
    assert build_shacl.main(["--check"]) == 0, "run `python -m ontology.build_shacl`"
    text = build_shacl.render_shacl()
    assert text.count("a sh:NodeShape") == 36 + len(rl.CARDINALITIES)
    assert build_shacl.render_sparql().count("SELECT") == 36 + len(rl.CARDINALITIES)


def test_a_stale_shapes_file_is_reported(tmp_path, capsys):
    stale = tmp_path / "shapes.ttl"
    stale.write_text("# old\n", encoding="utf-8")
    assert build_shacl.main(["--check", "--out", str(stale)]) == 1
    assert "stale" in capsys.readouterr().err
    assert build_shacl.main(["--out", str(stale)]) == 0
    assert build_shacl.main(["--check", "--out", str(stale)]) == 0


# ─── the in-memory form catches a planted violation ──────────────────────

def _columns(rule: rl.Rule) -> List[str]:
    """Column names of the rule's RETURN."""
    returned = rule.cypher.split("RETURN", 1)[1].rsplit("LIMIT", 1)[0]
    return [re.split(r"\s+AS\s+", item.strip())[-1] for item in returned.split(",")]


def test_range_rule_reports_an_undeclared_class_pair():
    g = Graph().edge("Product", "prd_1", "BY_BRAND", "Brand", "brn_1")
    assert rl.violations(BY_ID["RANGE-BY_BRAND"], g) == []
    g.edge("Review", "rv_1", "BY_BRAND", "Brand", "brn_1").edge("Review", "rv_2", "BY_BRAND", "Brand", "brn_1")
    assert rl.violations(BY_ID["RANGE-BY_BRAND"], g) == [
        {"source_labels": ["Review"], "target_labels": ["Brand"], "edges": 2}]


def test_cardinality_rule_reports_too_few_and_too_many():
    g = Graph().node("Product", "prd_ok").node("Product", "prd_none").node("Product", "prd_two")
    g.edge("Product", "prd_ok", "BY_BRAND", "Brand", "brn_1")
    g.edge("Product", "prd_two", "BY_BRAND", "Brand", "brn_1").edge("Product", "prd_two", "BY_BRAND", "Brand", "brn_2")
    assert rl.violations(BY_ID["CARD-Product-BY_BRAND-out-MIN1"], g) == [
        {"sku_id": "prd_none", "found": 0}, {"sku_id": "prd_two", "found": 2}]
    # An incoming count: the member end of MADE.
    g.node("Transaction", "tx_1").node("Transaction", "tx_orphan")
    g.edge("Member", "mem_1", "MADE", "Transaction", "tx_1")
    assert rl.violations(BY_ID["CARD-Transaction-MADE-in-MIN1"], g) == [
        {"transaction_id": "tx_orphan", "found": 0}]


def test_schema_rules_report_what_the_registry_does_not_declare():
    g = Graph().node("Product", "prd_1").node("Gadget", "g_1").node("Gadget", "g_2")
    g.edge("Product", "prd_1", "OWNS", "Gadget", "g_1")
    assert rl.violations(BY_ID["SCHEMA-KNOWN-LABELS"], g) == [{"label": "Gadget", "nodes": 2}]
    assert rl.violations(BY_ID["SCHEMA-KNOWN-RELATIONSHIPS"], g) == [{"rel": "OWNS", "edges": 1}]
    assert "'Product'" in BY_ID["SCHEMA-KNOWN-LABELS"].cypher and "'BY_BRAND'" in BY_ID["SCHEMA-KNOWN-RELATIONSHIPS"].cypher


def test_custom_rules_report_their_planted_violation():
    g = Graph()
    g.edge("Product", "prd_1", "TARGETS_CONCERN", "Concern", "con_1")
    g.edge("Concern", "con_1", "AVOIDS_INGREDIENT", "Ingredient", "inci:x")
    g.edge("Product", "prd_1", "HAS_INGREDIENT", "Ingredient", "inci:x")
    g.edge("Product", "prd_2", "HAS_INGREDIENT", "Ingredient", "inci:x")  # does not target the concern
    assert rl.violations(BY_ID["BIZ-CONCERN-AVOIDED-INGREDIENT"], g) == [
        {"sku_id": "prd_1", "concern_id": "con_1", "ingredient_id": "inci:x"}]

    g.node("Warehouse", "wh_cold", cold_chain=True).node("Warehouse", "wh_dry", cold_chain=False)
    g.node("Inventory", "inv_ok", temperature="cold", on_hand_pallets=5, capacity_pallets=10)
    g.node("Inventory", "inv_bad", temperature="cold", on_hand_pallets=12, capacity_pallets=10)
    g.node("Inventory", "inv_dry", temperature="ambient", on_hand_pallets=1, capacity_pallets=1)
    g.edge("Inventory", "inv_ok", "HELD_AT", "Warehouse", "wh_cold")
    g.edge("Inventory", "inv_bad", "HELD_AT", "Warehouse", "wh_dry")
    g.edge("Inventory", "inv_dry", "HELD_AT", "Warehouse", "wh_dry")
    assert rl.violations(BY_ID["BIZ-COLD-INVENTORY-COLD-CHAIN"], g) == [{"inv_id": "inv_bad", "wh_id": "wh_dry"}]
    assert rl.violations(BY_ID["BIZ-INVENTORY-WITHIN-CAPACITY"], g) == [
        {"inv_id": "inv_bad", "on_hand_pallets": 12, "capacity_pallets": 10}]

    g.edge("Route", "rt_ok", "FROM", "Warehouse", "wh_cold").edge("Route", "rt_ok", "TO", "Warehouse", "wh_dry")
    g.edge("Route", "rt_loop", "FROM", "Warehouse", "wh_dry").edge("Route", "rt_loop", "TO", "Warehouse", "wh_dry")
    assert rl.violations(BY_ID["BIZ-ROUTE-ENDPOINTS-DIFFER"], g) == [{"route_id": "rt_loop", "wh_id": "wh_dry"}]


# ─── the rules against the generated dataset ─────────────────────────────

needs_dataset = pytest.mark.skipif(
    not loader_graph.available(), reason="data/output not generated (gitignored)")


@needs_dataset
def test_the_loader_writes_only_what_the_registry_declares():
    graph = loader_graph.loaded_graph()
    declared = {e.triple for e in reg.EDGES}
    written = {(src, rel, dst) for (rel, src, dst), rows in graph.edges.items() if rows}
    assert written <= declared, sorted(written - declared)
    assert written == {e.triple for e in reg.EDGES if e.loaded}
    assert set(graph.nodes) == {n.label for n in reg.NODES if n.loaded}


@needs_dataset
@pytest.mark.parametrize("rule", [r for r in RULES if r.severity == "violation"], ids=lambda r: r.id)
def test_a_violation_rule_holds_on_the_generated_dataset(rule):
    rows = rl.violations(rule, loader_graph.loaded_graph())
    assert rows == [], f"{rule.title}: {len(rows)} violating, e.g. {rows[:3]}"


@needs_dataset
@pytest.mark.parametrize("rule", [r for r in RULES if r.severity == "warning"], ids=lambda r: r.id)
def test_a_warning_rule_reports_rows_in_the_shape_of_its_cypher(rule):
    """A warning is a rule the data does not fully meet: were it to hold with no
    exception it should be a violation rule, so it is expected to find rows."""
    rows = rl.violations(rule, loader_graph.loaded_graph())
    assert rows, f"{rule.id} holds on the dataset: declare it as a violation rule"
    assert list(rows[0]) == _columns(rule)


# ─── the runner ──────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def _no_cached_run():
    rule_check._cache.update(at=0.0, result=None)
    yield
    rule_check._cache.update(at=0.0, result=None)


def _graph(answer):
    def run(cypher, params=None, *, max_rows=100):
        rows = answer(cypher)
        if isinstance(rows, Exception):
            raise rows
        return {"results": rows[:max_rows], "row_count": min(len(rows), max_rows), "latency_ms": 3}
    return mock.patch.object(cypher_guard, "run_readonly", side_effect=run)


def test_listing_describes_every_rule_and_has_no_run_yet():
    listed = rule_check.list_rules()
    assert [r["id"] for r in listed] == [r.id for r in RULES]
    assert set(listed[0]) == {"id", "kind", "title", "severity", "labels", "rels", "cypher", "sparql", "shacl"}
    assert rule_check.last_run() is None


def test_a_run_passes_fails_and_warns_by_severity():
    def answer(cypher):
        if "[:BY_BRAND]" in cypher and "labels(a)" in cypher:
            return [{"source_labels": ["Review"], "target_labels": ["Brand"], "edges": 2}]
        if "[r:AVAILABLE_IN]" in cypher:
            return [{"sku_id": f"prd_{n:04d}", "found": 0} for n in range(60)]
        return []

    with _graph(answer) as run:
        out = rule_check.run_rules()
    assert run.call_count == len(RULES)
    assert all(c.kwargs == {"max_rows": rl.VIOLATION_LIMIT + 1} for c in run.call_args_list)
    assert out["graph"] == "neptune" and out["total"] == len(RULES)
    assert (out["fail"], out["warn"], out["pass"]) == (1, 1, len(RULES) - 2)
    by_id = {r["rule_id"]: r for r in out["results"]}
    assert by_id["RANGE-BY_BRAND"]["status"] == "fail" and by_id["RANGE-BY_BRAND"]["violations"] == 1
    many = by_id["CARD-Product-AVAILABLE_IN-out-MIN1"]
    assert many["status"] == "warn" and many["violations"] == 50 and many["more"] is True
    assert len(many["sample"]) == rule_check.SAMPLE_ROWS
    assert rule_check.last_run() == out


def test_no_graph_means_nothing_was_checked():
    with _graph(lambda cypher: cypher_guard.GraphUnavailable("EndpointConnectionError")) as run:
        out = rule_check.run_rules()
    assert run.call_count == 1  # the probe; the others are not attempted
    assert out["graph"] == "unavailable" and out["skipped"] == len(RULES) and out["pass"] == 0
    assert {r["status"] for r in out["results"]} == {"skipped"}


def test_one_rule_that_is_not_answered_does_not_discard_the_others():
    def answer(cypher):
        if "[r:HELD_AT]" in cypher:
            return cypher_guard.GraphUnavailable("InternalFailureException")
        if "[r:OF_SKU]" in cypher:
            return cypher_guard.QueryError("20초 안에 끝나지 않았습니다")
        return []

    with _graph(answer):
        out = rule_check.run_rules()
    assert out["graph"] == "neptune" and out["error"] == 2 and out["pass"] == len(RULES) - 2
    by_id = {r["rule_id"]: r for r in out["results"]}
    assert "응답하지 못했습니다" in by_id["CARD-Inventory-HELD_AT-out-MIN1"]["detail"]
    assert by_id["CARD-Inventory-OF_SKU-out-MIN1"]["detail"] == "20초 안에 끝나지 않았습니다"
