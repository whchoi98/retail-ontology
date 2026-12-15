"""The declared schema (`GET /api/ontology/properties`) says what the loader writes.

`ontology/registry.py` names, per class, the record model in `data/schemas.py`
and which fields become relationships or are dropped;
`api/services/ontology_schema.py` joins the two. These tests run the real
loader with `neptune_cypher` patched, over one generated record per class, and
compare what reached the graph with what the document states. When
`data/output` exists (it is gitignored) the generated dataset is checked too.
"""
from __future__ import annotations

import collections
import json
import pathlib
import re
from datetime import date
from typing import Any, Dict, List, Literal, Optional, Set, Tuple, get_args, get_origin
from unittest import mock

import pytest
from pydantic import BaseModel

import data.load as loader
import data.schemas as models
from api.services import ontology_schema
from ontology import registry as reg

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data/output"

# Class → the file data/load.py reads its records from. Category and Ingredient
# come from ontology/mappings (data/public adapters), not from a row file.
FILES = {
    "Manufacturer": "manufacturers.json", "Brand": "brands.json", "Concern": "concerns.json",
    "Trend": "trends.json", "Persona": "personas.ndjson", "Product": "products.ndjson",
    "Review": "reviews.ndjson", "MembershipTier": "tiers.json", "Campaign": "campaigns.json",
    "Member": "members.json", "Transaction": "transactions.json", "Touchpoint": "touchpoints.json",
    "IndustryCategory": "industry_categories.json", "Region": "regions.json",
    "Channel": "channels.json", "Carrier": "carriers.json", "Warehouse": "warehouses.json",
    "Route": "routes.json", "Shipment": "shipments.json", "Event": "events.json",
    "Inventory": "inventory.json",
}
FROM_MAPPINGS = {"Category", "Ingredient"}
SCHEMA = ontology_schema.schema()
CLASSES = {c.label: c for c in SCHEMA.classes}


# ─── the document ────────────────────────────────────────────────────────

def test_counts_are_the_registry():
    assert SCHEMA.class_count == len(reg.NODES) == 25
    assert SCHEMA.relation_count == len(reg.EDGES) == 40
    assert SCHEMA.relation_type_count == len(reg.rel_types()) == 38
    assert SCHEMA.entry_count == len(reg.entry_labels()) == 17
    assert SCHEMA.property_count == sum(len(c.fields) for c in SCHEMA.classes)


def test_every_class_has_a_model_and_its_key():
    for spec in reg.NODES:
        model = ontology_schema.model_of(spec.label)
        assert spec.key in model.model_fields, f"{spec.label}.{spec.key}"
        assert [f.name for f in CLASSES[spec.label].fields if f.identifier] == [spec.key]
        declared = set(model.model_fields)
        assert set(spec.edge_only) | set(spec.not_loaded) <= declared, spec.label


def test_name_field_is_a_node_property():
    props = ontology_schema.node_properties()
    for spec in reg.NODES:
        if spec.loaded:
            assert spec.name in props[spec.label], f"{spec.label}.{spec.name}"


def test_every_edge_field_exists_on_its_record_model():
    for e in reg.EDGES:
        assert e.src in CLASSES and e.dst in CLASSES
        if e.field:
            assert e.record in (e.src, e.dst), e
            assert e.field in ontology_schema.model_of(e.record).model_fields, f"{e.record}.{e.field}"
        else:
            assert e.derived_ko, f"{e.rel}: no field and no derivation"


def test_a_field_points_at_the_relationships_made_from_it():
    brand = {f.name: f for f in CLASSES["Product"].fields}["brand_id"]
    assert [(r.rel, r.target, r.outgoing) for r in brand.refs] == [("BY_BRAND", "Brand", True)]
    assert brand.storage == "node"
    # A reverse key: the Transaction record holds the member, the edge leaves the Member.
    member = {f.name: f for f in CLASSES["Transaction"].fields}["member_id"]
    assert [(r.rel, r.target, r.outgoing) for r in member.refs] == [("MADE", "Member", False)]
    assert member.storage == "edge"


def test_enumerations_and_defaults_are_shown():
    fields = {f.name: f for f in CLASSES["Warehouse"].fields}
    assert fields["type"].values == ["mfr", "rdc", "3pl", "lastmile"]
    assert fields["cold_chain"].default == "false"
    assert fields["operator_name_ko"].added_by_loader
    assert {f.name: f for f in CLASSES["Manufacturer"].fields}["country"].default == "KR"


def test_classes_without_data_state_it():
    for label in ("Nutrient", "Promotion"):
        assert not CLASSES[label].loaded
        assert {f.storage for f in CLASSES[label].fields} == {"dropped"}
    by_rel = {r.rel: r for r in SCHEMA.relations}
    assert not by_rel["HAS_NUTRIENT"].loaded and not by_rel["PROMOTES"].loaded
    assert by_rel["INVOLVES"].targets == ["Ingredient", "Category"]
    assert by_rel["HAS_CATEGORY_SPEND"].props == ["period", "amount_krw"]


# ─── the document against the loader ─────────────────────────────────────

def _sample(tp: Any, name: str) -> Any:
    """A value of the field's type that the loader will not skip."""
    origin = get_origin(tp)
    args = [a for a in get_args(tp) if a is not type(None)]
    if origin in ontology_schema._UNIONS:
        return _sample(args[0], name)
    if origin in (list, List):
        return [_sample(args[0], name)]
    if origin is Literal:
        return get_args(tp)[0]
    if isinstance(tp, type) and issubclass(tp, BaseModel):
        return _record(tp)
    if tp is bool:
        return True
    if tp is int:
        return 3
    if tp is float:
        return 1.5
    if tp is date:
        return "2026-01-02"
    return f"{name}-1"


def _record(model: type) -> Dict[str, Any]:
    return {n: _sample(info.annotation, n) for n, info in model.model_fields.items()}


def _generated_rows() -> Dict[str, List[Dict[str, Any]]]:
    rows = {FILES[label]: [_record(ontology_schema.model_of(label))] for label in FILES}
    # Ids the loader resolves by lookup must exist under the names it expects.
    rows["members.json"][0]["tier"] = "Gold"
    # OPERATES is made where a manufacturer carries the warehouse operator's name.
    rows["warehouses.json"][0]["operator_mfr_id"] = rows["manufacturers.json"][0]["name_ko"]
    rows["external_spend.json"] = [_record(models.ExternalCategorySpend)]
    return rows


_SET_P = re.compile(r"(?:MERGE|MATCH) \((\w+):(\w+) \{(\w+): \$id\}\) SET \1 \+= \$p")
_KEYED = re.compile(r"\(\w*:(\w+) \{(\w+): \$\w+\}\)")


def _run_loader(rows: Dict[str, List[Dict[str, Any]]]) -> Tuple[Dict[str, Set[str]], Dict[str, Set[str]], str]:
    """(properties written per label, key property used per label, all Cypher)."""
    written: Dict[str, Set[str]] = collections.defaultdict(set)
    keys: Dict[str, Set[str]] = collections.defaultdict(set)
    text: List[str] = []

    def cypher(query: str, parameters: Optional[Dict[str, Any]] = None) -> list:
        text.append(query)
        m = _SET_P.search(query)
        if m and parameters and "p" in parameters:
            written[m.group(2)].update(parameters["p"])
        for label, key in _KEYED.findall(query):
            keys[label].add(key)
        for label, prop in re.findall(r"SET (\w+)\.(\w+) = ", query) + re.findall(r",\s+(\w+)\.(\w+) = ", query):
            holder = re.search(rf"\({label}:(\w+)", query)
            if holder:
                written[holder.group(1)].add(prop)
        if "STARTS WITH 'psn_'" in query:
            # The narrative personas the DERIVED_FROM bridge reads back.
            return [{"pid": "psn_001", "label": "임산부"}]
        return []

    with mock.patch.object(loader, "neptune_cypher", cypher), \
            mock.patch.object(loader, "load_jsonish", lambda path: rows.get(path.name, [])):
        loader.load_neptune()
    return written, keys, "\n".join(text)


def _expected(label: str) -> Set[str]:
    """Node properties the document states for a class, without the key."""
    return {
        f.name for f in CLASSES[label].fields
        if f.storage in ("node", "node_joined") and not f.identifier
    }


def test_loader_writes_exactly_the_stated_properties_for_generated_records():
    written, keys, _ = _run_loader(_generated_rows())
    for label in FILES:
        spec = reg.node(label)
        assert keys[label] == {spec.key}, f"{label} key"
        got = written[label] - {spec.key}
        assert got == _expected(label), (
            f"{label}: loader wrote {sorted(got - _expected(label))} that the schema does not state, "
            f"schema states {sorted(_expected(label) - got)} that the loader did not write"
        )


def test_mapping_classes_carry_their_model_fields():
    """Category and Ingredient get their properties from ontology/mappings."""
    written, keys, _ = _run_loader(_generated_rows())
    for label in FROM_MAPPINGS:
        assert keys[label] == {reg.node(label).key}
        assert written[label] and written[label] <= _expected(label), sorted(written[label] - _expected(label))


def test_every_loaded_relationship_is_written_by_the_loader():
    _, _, text = _run_loader(_generated_rows())
    for e in reg.EDGES:
        made = re.search(rf"\[\w*:{e.rel}[ \]{{]", text) is not None
        assert made == e.loaded, f"{e.rel}: registry says loaded={e.loaded}"
    for prop in reg.edge_props("HAS_CATEGORY_SPEND"):
        assert re.search(rf"HAS_CATEGORY_SPEND[^\n]*\b{prop}\b", text), prop


# ─── the models against the generated dataset ────────────────────────────

def _rows(name: str) -> List[Dict[str, Any]]:
    path = OUTPUT / name
    if name.endswith(".ndjson"):
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("label", sorted(FILES))
def test_generated_rows_validate_against_their_model(label):
    if not (OUTPUT / FILES[label]).exists():
        pytest.skip("data/output not generated (gitignored)")
    model = ontology_schema.model_of(label)
    for row in _rows(FILES[label]):
        model.model_validate(row)
        assert set(row) <= set(model.model_fields), f"{label}: undeclared {sorted(set(row) - set(model.model_fields))}"
