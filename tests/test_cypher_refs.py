"""`ontology/cypher_refs.py`: what a query names, read without a parser."""
from __future__ import annotations

from ontology import cypher_refs as refs
from ontology import registry as reg


def test_labels_relationships_and_directed_triples():
    found = refs.parse(
        "MATCH (p:Product)-[:BY_BRAND]->(b:Brand)-[:MANUFACTURED_BY]->(m:Manufacturer)\n"
        "MATCH (p)<-[:ABOUT]-(r:Review)\n"
        "RETURN p.sku_id, m.name_ko, r.rating"
    )
    assert found.labels == {"Product", "Brand", "Manufacturer", "Review"}
    assert found.rels == {"BY_BRAND", "MANUFACTURED_BY", "ABOUT"}
    assert ("Product", "BY_BRAND", "Brand") in found.triples
    assert ("Review", "ABOUT", "Product") in found.triples  # read against the arrow
    assert refs.check(found).ok


def test_names_inside_string_literals_are_not_references():
    found = refs.parse("MATCH (p:Product) WHERE p.name_ko = '(x:Gadget)-[:OWNS]->(y)' RETURN p.sku_id")
    assert found.labels == {"Product"} and not found.rels


def test_parameters_in_order_without_those_in_literals():
    assert refs.params("MATCH (p:Product {sku_id: $a}) WHERE p.name_ko <> '$b' AND p.price_krw > $c RETURN $a") == ["a", "c"]


def test_a_relationship_map_is_read_with_or_without_a_space():
    for text in (
        "MATCH (m:Member)-[s:HAS_CATEGORY_SPEND {period: $p}]->(i:IndustryCategory) RETURN m.member_id",
        "MATCH (m:Member)-[s:HAS_CATEGORY_SPEND{period: $p}]->(i:IndustryCategory) RETURN m.member_id",
    ):
        assert ("HAS_CATEGORY_SPEND", "period") in refs.parse(text).rel_props


def test_a_property_is_known_when_any_label_of_the_variable_holds_it():
    props = {"Route": {"route_id", "distance_km"}, "Shipment": {"shipment_id", "status"}}
    ok = refs.check(refs.parse("MATCH (x:Route) MATCH (x:Shipment) RETURN x.status"), props)
    assert ok.unknown_props == []
    bad = refs.check(refs.parse("MATCH (x:Route) RETURN x.status"), props)
    assert bad.unknown_props == ["Route.status"]


def test_declared_triples_are_the_registry():
    assert refs.declared_triples() == {e.triple for e in reg.EDGES}


def test_names_without_data_are_listed_and_still_pass():
    found = refs.check(refs.parse("MATCH (pr:Promotion)-[:PROMOTES]->(p:Product) RETURN p.sku_id"))
    assert found.ok and found.not_loaded == ["PROMOTES", "Promotion"]
