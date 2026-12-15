"""Graph contract: what the API's Cypher reads is what the ontology declares.

The API is the consumer of the graph. This test reads `api/**/*.py` without
importing it, collects every string that is Cypher (a literal, an f-string or
a concatenation of them; a part computed at run time becomes a placeholder)
and holds it against `ontology/registry.py`:

* every label and relationship type is declared,
* every `(a:A)-[:REL]->(b:B)` joins classes in a declared direction,
* every property read from a labelled node is one the loader writes.

The seeded metrics and competency questions and the ontology's rules are held
to the same check. A router that starts reading a relationship or a property
nothing writes fails here instead of returning empty rows in production.
"""
from __future__ import annotations

import ast
import pathlib
from typing import Iterator, List, Optional, Tuple

import pytest

from api.services import cq, metrics, ontology_schema
from ontology import cypher_refs
from ontology import registry as reg
from ontology import rules as rl

ROOT = pathlib.Path(__file__).resolve().parents[1]
# What stands in for a part of the query that is computed at run time.
HOLE = "__dynamic__"
PROPS = ontology_schema.queryable_properties()


def _text(node: ast.AST) -> Optional[str]:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(v.value if isinstance(v, ast.Constant) else f" {HOLE} " for v in node.values)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left, right = _text(node.left), _text(node.right)
        if left is not None or right is not None:
            return (left if left is not None else f" {HOLE} ") + (right if right is not None else f" {HOLE} ")
    return None


def _cypher_in(path: pathlib.Path) -> Iterator[Tuple[int, str]]:
    seen: set = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if id(node) in seen or not isinstance(node, (ast.BinOp, ast.JoinedStr, ast.Constant)):
            continue
        text = _text(node)
        if text and "MATCH" in text and "(" in text:
            seen.update(id(sub) for sub in ast.walk(node))  # report the whole expression once
            yield node.lineno, text


def _queries() -> List[Tuple[str, int, str]]:
    return [
        (str(path.relative_to(ROOT)), line, text)
        for path in sorted((ROOT / "api").rglob("*.py"))
        for line, text in _cypher_in(path)
    ]


QUERIES = _queries()


def _issues(text: str) -> List[str]:
    found = cypher_refs.check(cypher_refs.parse(text), PROPS)
    out = [f"unknown class {name}" for name in found.unknown_labels if name != HOLE]
    out += [f"unknown relationship {name}" for name in found.unknown_rels if name != HOLE]
    out += [f"undeclared pattern {p}" for p in found.bad_patterns if HOLE not in p]
    out += [f"property the loader does not write: {name}" for name in found.unknown_props
            if not name.startswith(HOLE)]
    out += [f"relationship property not declared: {name}" for name in found.unknown_rel_props]
    return out


def test_the_scan_finds_the_api_queries():
    """A scan that silently finds nothing would pass everything."""
    files = {f for f, _, _ in QUERIES}
    assert len(QUERIES) > 100
    assert {"api/routers/vip.py", "api/routers/logistics.py", "api/routers/safety.py",
            "api/services/neptune.py", "api/services/agent.py", "api/services/metrics.py",
            "api/services/cq.py"} <= files


def test_a_dynamic_part_is_a_placeholder_not_a_miss():
    tree = ast.parse('q = "MATCH (n:" + label + ") " + f"WHERE n.{prop} = $v " "RETURN n"')
    assert _text(tree.body[0].value) == f"MATCH (n: {HOLE} ) WHERE n. {HOLE}  = $v RETURN n"
    assert _issues(f"MATCH (n:{HOLE}) RETURN n.anything") == []
    assert _issues("MATCH (n:Gadget) RETURN n.sku_id") == ["unknown class Gadget"]


@pytest.mark.parametrize("file, line, text", QUERIES, ids=[f"{f}:{n}" for f, n, _ in QUERIES])
def test_api_cypher_reads_only_what_the_ontology_declares(file, line, text):
    assert _issues(text) == [], f"{file}:{line}\n{text}"


def test_api_cypher_reads_no_relationship_without_data():
    """A query over a relationship type the loader does not write returns
    nothing: a scenario should not depend on one."""
    hits = [
        (f, line, name) for f, line, text in QUERIES
        for name in cypher_refs.check(cypher_refs.parse(text), PROPS).not_loaded
    ]
    assert hits == []


@pytest.mark.usefixtures("fresh_store")
def test_seeded_definitions_pass_the_same_check():
    for doc in metrics.list_metrics():
        assert _issues(doc["cypher"]) == [], doc["id"]
    for doc in cq.list_cqs():
        if doc["status"] in ("review", "approved"):
            assert doc["cypher"] and _issues(doc["cypher"]) == [], doc["id"]


def test_rule_cypher_passes_the_same_check():
    for rule in rl.rules():
        assert _issues(rule.cypher) == [], rule.id


def test_every_loaded_class_is_read_by_some_query():
    """The other direction: a class the loader writes and nothing reads is
    either dead data or a query missing from the API."""
    read = set()
    for _, _, text in QUERIES:
        read |= cypher_refs.parse(text).labels
    loaded = {n.label for n in reg.NODES if n.loaded}
    assert loaded <= read, f"loaded and never read: {sorted(loaded - read)}"
