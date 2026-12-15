"""Rules the graph has to satisfy, declared once and rendered for each place a
rule can run.

A rule is a statement about the ontology ("a route leaves exactly one
warehouse"), not about one store. Where it runs depends on where the data is:

* `cypher`  the property graph in Neptune. This is what the API executes
            (`api/services/rule_check.py`): a query that returns the violating
            rows, so no rows means the rule holds.
* `sparql`  the same check for an RDF endpoint, including a virtual one over
            relational tables. Only `MINUS`, `OPTIONAL` and `GROUP BY … HAVING`
            are used, so it depends on neither SHACL support nor `EXISTS`.
* `shacl`   a shape for stores that validate SHACL (`ontology/shapes.ttl`,
            rendered by `ontology/build_shacl.py`).

This project runs the Cypher form only. The other two are renderings of the
same declaration: no RDF store is deployed, so they have not been executed.

Four kinds:

* range        every `(a)-[:REL]->(b)` joins classes the registry declares for
               REL. Generated, one per relationship type the loader writes.
* cardinality  how many REL edges a node of a class has (`CARDINALITIES`).
* schema       the graph holds no label and no relationship type the registry
               does not declare.
* custom       anything else, hand-written Cypher with a Python reference
               (no SPARQL or SHACL rendering).

`violations()` evaluates every rule on an in-memory graph. The tests replay the
loader over the generated dataset (`tests/loader_graph.py`) and hold each rule
against it: a `violation` rule has no exception there, a `warning` rule is one
the business would like to hold and the data does not fully meet.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from ontology import registry as reg

# No vocabulary is published at this IRI: it names the terms in the renderings.
NAMESPACE = "https://retail-ontology.whchoi.net/ontology#"
SHAPES_NAMESPACE = "https://retail-ontology.whchoi.net/shapes#"
PREFIX = f"PREFIX ret: <{NAMESPACE}>"
# A check returns at most this many violating rows; one more is fetched to know
# whether there are more.
VIOLATION_LIMIT = 50

Row = Dict[str, Any]


@dataclass(frozen=True)
class Cardinality:
    """Every `label` node has between `min` and `max` `rel` edges, leaving it
    (`out`) or arriving at it (`in`)."""

    label: str
    rel: str
    direction: str  # "out" | "in"
    title: str
    min: int = 1
    max: Optional[int] = None
    severity: str = "violation"  # "violation" | "warning"


@dataclass(frozen=True)
class Rule:
    id: str
    kind: str  # "range" | "cardinality" | "schema" | "custom"
    title: str
    severity: str
    labels: Tuple[str, ...]
    rels: Tuple[str, ...]
    cypher: str
    sparql: Optional[str] = None
    shacl: Optional[str] = None
    cardinality: Optional[Cardinality] = None
    # The rule in Python, for a graph held in memory (tests).
    evaluate: Optional[Callable[[Any], List[Row]]] = field(default=None, compare=False, repr=False)


def _exactly_one(label: str, rel: str, direction: str, title: str) -> Cardinality:
    return Cardinality(label, rel, direction, title, min=1, max=1)


CARDINALITIES: Tuple[Cardinality, ...] = (
    _exactly_one("Product", "BY_BRAND", "out", "상품의 브랜드는 정확히 하나"),
    _exactly_one("Product", "IN_CATEGORY", "out", "상품의 카테고리는 정확히 하나"),
    Cardinality("Product", "HAS_INGREDIENT", "out", "상품의 성분은 하나 이상"),
    Cardinality(
        "Product", "AVAILABLE_IN", "out",
        "상품은 판매 채널이 하나 이상 (채널 물류센터에 재고가 없으면 판매 채널이 없음)",
        severity="warning",
    ),
    _exactly_one("Brand", "MANUFACTURED_BY", "out", "브랜드의 제조사는 정확히 하나"),
    _exactly_one("Review", "ABOUT", "out", "리뷰의 대상 상품은 정확히 하나"),
    _exactly_one("Review", "WRITTEN_BY", "out", "리뷰를 쓴 페르소나는 정확히 하나"),
    _exactly_one("Member", "BELONGS_TO", "out", "회원의 등급은 정확히 하나"),
    _exactly_one("Member", "LIVES_IN", "out", "회원의 거주 지역은 정확히 하나"),
    _exactly_one("Member", "MATCHES_PERSONA", "out", "회원의 페르소나는 정확히 하나"),
    _exactly_one("Transaction", "MADE", "in", "거래를 한 회원은 정확히 하나"),
    _exactly_one("Transaction", "OF_PRODUCT", "out", "거래의 상품은 정확히 하나"),
    _exactly_one("Touchpoint", "HAS_TOUCHPOINT", "in", "접점의 회원은 정확히 하나"),
    _exactly_one("Touchpoint", "FROM_CAMPAIGN", "out", "접점을 만든 캠페인은 정확히 하나"),
    Cardinality(
        "Campaign", "TARGETS", "out", "캠페인은 대상 페르소나가 하나 이상", severity="warning",
    ),
    Cardinality(
        "Persona", "HAS_CONCERN", "out", "페르소나는 관심사가 하나 이상", severity="warning",
    ),
    _exactly_one("Warehouse", "LOCATED_IN", "out", "물류센터의 지역은 정확히 하나"),
    Cardinality("Channel", "FULFILLED_BY", "out", "채널은 물류센터 하나 이상에서 출고됨"),
    _exactly_one("Route", "FROM", "out", "운송 구간의 출발 물류센터는 정확히 하나"),
    _exactly_one("Route", "TO", "out", "운송 구간의 도착 물류센터는 정확히 하나"),
    _exactly_one("Route", "CARRIED_BY", "out", "운송 구간의 운송사는 정확히 하나"),
    _exactly_one("Shipment", "VIA", "out", "출하의 운송 구간은 정확히 하나"),
    _exactly_one("Shipment", "CARRIED_BY", "out", "출하의 운송사는 정확히 하나"),
    Cardinality("Shipment", "CONTAINS", "out", "출하에는 상품이 하나 이상 실림"),
    _exactly_one("Inventory", "HELD_AT", "out", "재고가 놓인 물류센터는 정확히 하나"),
    _exactly_one("Inventory", "OF_SKU", "out", "재고의 상품은 정확히 하나"),
)


def ttl_property(rel: str) -> str:
    """`HAS_INGREDIENT` → `hasIngredient`: the relationship as an RDF property."""
    head, *rest = rel.lower().split("_")
    return head + "".join(part.capitalize() for part in rest)


def _names(labels: List[str]) -> str:
    return " 또는 ".join(reg.node(lbl).ko for lbl in labels)


def _bound(c: Cardinality, found: str, or_word: str) -> str:
    """`found < min OR found > max`, with the store's spelling of OR."""
    low = f"{found} < {c.min}"
    return low if c.max is None else f"{low} {or_word} {found} > {c.max}"


def _quoted(names: List[str]) -> str:
    return ", ".join(f"'{n}'" for n in names)


# ─── range ──────────────────────────────────────────────────────────────────

def _pairs(rel: str) -> List[Tuple[str, str]]:
    return list(dict.fromkeys((e.src, e.dst) for e in reg.edges_of(rel)))


def loaded_rel_types() -> List[str]:
    """Relationship types the loader writes. A range rule on a type with no
    data would always pass and say nothing."""
    return [rel for rel in reg.rel_types() if any(e.loaded for e in reg.edges_of(rel))]


def _range_rule(rel: str) -> Rule:
    pairs = _pairs(rel)
    dom = list(dict.fromkeys(s for s, _ in pairs))
    rng = list(dict.fromkeys(d for _, d in pairs))
    prop = ttl_property(rel)
    allowed = " OR ".join(f"('{s}' IN labels(a) AND '{d}' IN labels(b))" for s, d in pairs)
    cypher = (
        f"MATCH (a)-[:{rel}]->(b)\n"
        f"WHERE NOT ({allowed})\n"
        "RETURN labels(a) AS source_labels, labels(b) AS target_labels, count(*) AS edges\n"
        f"LIMIT {VIOLATION_LIMIT + 1}"
    )
    minus = "\n".join(
        f"  MINUS {{ ?source ret:{prop} ?target . ?source a ret:{s} . ?target a ret:{d} }}"
        for s, d in pairs
    )
    sparql = (
        f"{PREFIX}\n"
        "SELECT ?source ?target WHERE {\n"
        f"  ?source ret:{prop} ?target .\n"
        f"{minus}\n"
        "}\n"
        f"LIMIT {VIOLATION_LIMIT + 1}"
    )

    def one_of(labels: List[str]) -> str:
        if len(labels) == 1:
            return f"sh:class ret:{labels[0]}"
        members = " ".join(f"[ sh:class ret:{lbl} ]" for lbl in labels)
        return f"sh:or ( {members} )"

    title = f"{rel} 관계의 출발은 {_names(dom)}, 도착은 {_names(rng)}"
    shacl = (
        f"retsh:Range-{prop} a sh:NodeShape ;\n"
        f"    sh:targetSubjectsOf ret:{prop} ;\n"
        f'    sh:message "{title}"@ko ;\n'
        f"    {one_of(dom)} ;\n"
        f"    sh:property [ sh:path ret:{prop} ; {one_of(rng)} ] ."
    )

    def evaluate(graph: Any) -> List[Row]:
        allowed_pairs = set(pairs)
        return [
            {"source_labels": [src], "target_labels": [dst], "edges": len(rows)}
            for (edge_rel, src, dst), rows in graph.edges.items()
            if edge_rel == rel and rows and (src, dst) not in allowed_pairs
        ]

    return Rule(
        id=f"RANGE-{rel}",
        kind="range",
        title=title,
        severity="violation",
        labels=tuple(dict.fromkeys([*dom, *rng])),
        rels=(rel,),
        cypher=cypher,
        sparql=sparql,
        shacl=shacl,
        evaluate=evaluate,
    )


# ─── cardinality ────────────────────────────────────────────────────────────

def _cardinality_rule(c: Cardinality) -> Rule:
    prop = ttl_property(c.rel)
    key = reg.node(c.label).key
    arrow = f"(n)-[r:{c.rel}]->(m)" if c.direction == "out" else f"(n)<-[r:{c.rel}]-(m)"
    cypher = (
        f"MATCH (n:{c.label})\n"
        f"OPTIONAL MATCH {arrow}\n"
        "WITH n, count(r) AS found\n"
        f"WHERE {_bound(c, 'found', 'OR')}\n"
        f"RETURN n.{key} AS {key}, found\n"
        f"LIMIT {VIOLATION_LIMIT + 1}"
    )
    triple = f"?node ret:{prop} ?other" if c.direction == "out" else f"?other ret:{prop} ?node"
    sparql = (
        f"{PREFIX}\n"
        "SELECT ?node (COUNT(?other) AS ?found) WHERE {\n"
        f"  ?node a ret:{c.label} .\n"
        f"  OPTIONAL {{ {triple} }}\n"
        "}\n"
        "GROUP BY ?node\n"
        f"HAVING ({_bound(c, 'COUNT(?other)', '||')})\n"
        f"LIMIT {VIOLATION_LIMIT + 1}"
    )
    path = f"ret:{prop}" if c.direction == "out" else f"[ sh:inversePath ret:{prop} ]"
    counts = f"sh:minCount {c.min}" + (f" ; sh:maxCount {c.max}" if c.max is not None else "")
    severity = "sh:Violation" if c.severity == "violation" else "sh:Warning"
    shape_id = f"Card-{c.label}-{prop}-{c.direction}-min{c.min}"
    shacl = (
        f"retsh:{shape_id} a sh:NodeShape ;\n"
        f"    sh:targetClass ret:{c.label} ;\n"
        f"    sh:severity {severity} ;\n"
        f'    sh:message "{c.title}"@ko ;\n'
        f"    sh:property [ sh:path {path} ; {counts} ] ."
    )

    def evaluate(graph: Any) -> List[Row]:
        found: Counter = Counter()
        for (edge_rel, src, dst), rows in graph.edges.items():
            if edge_rel != c.rel:
                continue
            if c.direction == "out" and src == c.label:
                found.update(s for s, _ in rows)
            if c.direction == "in" and dst == c.label:
                found.update(d for _, d in rows)
        out: List[Row] = []
        for node_key in graph.nodes.get(c.label, {}):
            n = found.get(node_key, 0)
            if n < c.min or (c.max is not None and n > c.max):
                out.append({key: node_key, "found": n})
        return out

    return Rule(
        id=f"CARD-{c.label}-{c.rel}-{c.direction}-MIN{c.min}",
        kind="cardinality",
        title=c.title,
        severity=c.severity,
        labels=(c.label,),
        rels=(c.rel,),
        cypher=cypher,
        sparql=sparql,
        shacl=shacl,
        cardinality=c,
        evaluate=evaluate,
    )


# ─── schema: nothing in the graph the registry does not declare ─────────────

def _known_labels(graph: Any) -> List[Row]:
    known = set(reg.labels())
    return [
        {"label": label, "nodes": len(nodes)}
        for label, nodes in graph.nodes.items() if nodes and label not in known
    ]


def _known_rels(graph: Any) -> List[Row]:
    known = set(reg.rel_types())
    found: Counter = Counter()
    for (rel, _, _), rows in graph.edges.items():
        if rel not in known:
            found[rel] += len(rows)
    return [{"rel": rel, "edges": n} for rel, n in found.items()]


def _schema_rules() -> Tuple[Rule, ...]:
    return (
        Rule(
            id="SCHEMA-KNOWN-LABELS",
            kind="schema",
            title="그래프의 모든 노드 레이블은 온톨로지에 선언된 클래스",
            severity="violation",
            labels=(),
            rels=(),
            cypher=(
                "MATCH (n)\n"
                "UNWIND labels(n) AS label\n"
                "WITH label, count(*) AS nodes\n"
                f"WHERE NOT label IN [{_quoted(reg.labels())}]\n"
                "RETURN label, nodes\n"
                f"LIMIT {VIOLATION_LIMIT + 1}"
            ),
            evaluate=_known_labels,
        ),
        Rule(
            id="SCHEMA-KNOWN-RELATIONSHIPS",
            kind="schema",
            title="그래프의 모든 관계 유형은 온톨로지에 선언된 관계",
            severity="violation",
            labels=(),
            rels=(),
            cypher=(
                "MATCH ()-[r]->()\n"
                "WITH type(r) AS rel, count(*) AS edges\n"
                f"WHERE NOT rel IN [{_quoted(reg.rel_types())}]\n"
                "RETURN rel, edges\n"
                f"LIMIT {VIOLATION_LIMIT + 1}"
            ),
            evaluate=_known_rels,
        ),
    )


# ─── custom ─────────────────────────────────────────────────────────────────

def _edge_map(graph: Any, rel: str, src: str, dst: str) -> Dict[str, Set[str]]:
    out: Dict[str, Set[str]] = defaultdict(set)
    for s, d in graph.edges.get((rel, src, dst), ()):
        out[s].add(d)
    return out


def _avoided_ingredient(graph: Any) -> List[Row]:
    avoids = _edge_map(graph, "AVOIDS_INGREDIENT", "Concern", "Ingredient")
    has = _edge_map(graph, "HAS_INGREDIENT", "Product", "Ingredient")
    return [
        {"sku_id": sku, "concern_id": concern, "ingredient_id": ingredient}
        for sku, concern in graph.edges.get(("TARGETS_CONCERN", "Product", "Concern"), ())
        for ingredient in sorted(avoids[concern] & has[sku])
    ]


def _cold_inventory(graph: Any) -> List[Row]:
    warehouses = graph.nodes.get("Warehouse", {})
    inventory = graph.nodes.get("Inventory", {})
    return [
        {"inv_id": inv, "wh_id": wh}
        for inv, wh in graph.edges.get(("HELD_AT", "Inventory", "Warehouse"), ())
        if inventory[inv].get("temperature") == "cold" and warehouses[wh].get("cold_chain") is False
    ]


def _route_endpoints(graph: Any) -> List[Row]:
    to = dict(graph.edges.get(("TO", "Route", "Warehouse"), ()))
    return [
        {"route_id": route, "wh_id": wh}
        for route, wh in graph.edges.get(("FROM", "Route", "Warehouse"), ())
        if to.get(route) == wh
    ]


def _over_capacity(graph: Any) -> List[Row]:
    return [
        {"inv_id": inv, "on_hand_pallets": p.get("on_hand_pallets"),
         "capacity_pallets": p.get("capacity_pallets")}
        for inv, p in graph.nodes.get("Inventory", {}).items()
        if p.get("on_hand_pallets") is not None and p.get("capacity_pallets") is not None
        and p["on_hand_pallets"] > p["capacity_pallets"]
    ]


_CUSTOM: Tuple[Rule, ...] = (
    Rule(
        id="BIZ-CONCERN-AVOIDED-INGREDIENT",
        kind="custom",
        title="관심사를 겨냥한 상품에는 그 관심사가 피하는 성분이 없어야 함",
        severity="warning",
        labels=("Product", "Concern", "Ingredient"),
        rels=("TARGETS_CONCERN", "AVOIDS_INGREDIENT", "HAS_INGREDIENT"),
        cypher=(
            "MATCH (p:Product)-[:TARGETS_CONCERN]->(c:Concern)-[:AVOIDS_INGREDIENT]->(i:Ingredient)"
            "<-[:HAS_INGREDIENT]-(p)\n"
            "RETURN p.sku_id AS sku_id, c.concern_id AS concern_id, i.ingredient_id AS ingredient_id\n"
            f"LIMIT {VIOLATION_LIMIT + 1}"
        ),
        evaluate=_avoided_ingredient,
    ),
    Rule(
        id="BIZ-COLD-INVENTORY-COLD-CHAIN",
        kind="custom",
        title="냉장 재고는 콜드체인 물류센터에 있어야 함",
        severity="violation",
        labels=("Inventory", "Warehouse"),
        rels=("HELD_AT",),
        cypher=(
            "MATCH (i:Inventory)-[:HELD_AT]->(w:Warehouse)\n"
            "WHERE i.temperature = 'cold' AND w.cold_chain = false\n"
            "RETURN i.inv_id AS inv_id, w.wh_id AS wh_id\n"
            f"LIMIT {VIOLATION_LIMIT + 1}"
        ),
        evaluate=_cold_inventory,
    ),
    Rule(
        id="BIZ-ROUTE-ENDPOINTS-DIFFER",
        kind="custom",
        title="운송 구간의 출발과 도착 물류센터는 서로 달라야 함",
        severity="violation",
        labels=("Route", "Warehouse"),
        rels=("FROM", "TO"),
        cypher=(
            "MATCH (a:Warehouse)<-[:FROM]-(r:Route)-[:TO]->(b:Warehouse)\n"
            "WHERE a.wh_id = b.wh_id\n"
            "RETURN r.route_id AS route_id, a.wh_id AS wh_id\n"
            f"LIMIT {VIOLATION_LIMIT + 1}"
        ),
        evaluate=_route_endpoints,
    ),
    Rule(
        id="BIZ-INVENTORY-WITHIN-CAPACITY",
        kind="custom",
        title="재고 팔레트 수는 배정된 용량을 넘지 않아야 함",
        severity="violation",
        labels=("Inventory",),
        rels=(),
        cypher=(
            "MATCH (i:Inventory)\n"
            "WHERE i.on_hand_pallets > i.capacity_pallets\n"
            "RETURN i.inv_id AS inv_id, i.on_hand_pallets AS on_hand_pallets,\n"
            "       i.capacity_pallets AS capacity_pallets\n"
            f"LIMIT {VIOLATION_LIMIT + 1}"
        ),
        evaluate=_over_capacity,
    ),
)


@lru_cache(maxsize=1)
def _all() -> Tuple[Rule, ...]:
    return (
        *(_range_rule(rel) for rel in loaded_rel_types()),
        *(_cardinality_rule(c) for c in CARDINALITIES),
        *_schema_rules(),
        *_CUSTOM,
    )


def rules() -> List[Rule]:
    """Every rule: one range rule per loaded relationship type, the declared
    cardinalities, the two schema rules, then the hand-written ones. The first
    rule is the probe that decides whether the graph can be asked, so it is a
    small one."""
    return list(_all())


def rule(rule_id: str) -> Rule:
    for r in rules():
        if r.id == rule_id:
            return r
    raise KeyError(rule_id)


def violations(r: Rule, graph: Any) -> List[Row]:
    """Violating rows of a rule on a graph held in memory, in the shape the
    rule's Cypher returns. `graph.nodes[label][key]` is a node's properties and
    `graph.edges[(rel, source label, target label)]` a list of `(source key,
    target key)`."""
    if r.evaluate is None:
        raise ValueError(f"{r.id} has no in-memory form")
    return r.evaluate(graph)
