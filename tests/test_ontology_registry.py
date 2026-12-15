"""The ontology is registered once on the web and matches the API.

CLAUDE.md "Auto-Sync Rules": a node type lives in the Object Explorer registry
(`_TYPE_REGISTRY`), the ontology schema (`_CLASSES` / `_RELATIONS`), the web
registry (`web/lib/ontology-meta.ts`, which the sidebar, the home page, the
schema page, the object explorer and the graph legend all read) and, if
persistent, data/load.py. IndustryCategory once shipped in 1 of 6 spots.

These checks run offline: Python registries are imported, the TS registry is
parsed with regexes, and the loader's Cypher is scanned as text. Exceptions
live in the explicit allow-lists below so adding a type forces a conscious
decision rather than a silent gap.
"""
from __future__ import annotations

import json
import pathlib
import re

import pytest

from api.routers.objects import _TYPE_REGISTRY
from api.routers.ontology import _CLASSES, _RELATIONS

ROOT = pathlib.Path(__file__).resolve().parents[1]
META_TS = (ROOT / "web/lib/ontology-meta.ts").read_text(encoding="utf-8")
OBJECTS_PAGE = (ROOT / "web/app/objects/[type]/page.tsx").read_text(encoding="utf-8")
SIDEBAR = (ROOT / "web/components/Sidebar.tsx").read_text(encoding="utf-8")
HOME = (ROOT / "web/app/page.tsx").read_text(encoding="utf-8")
LOADER = (ROOT / "data/load.py").read_text(encoding="utf-8")
API_CYPHER = "\n".join(
    p.read_text(encoding="utf-8")
    for p in [*sorted((ROOT / "api/routers").glob("*.py")), ROOT / "api/services/agent.py"]
)

# Schema classes with no Object Explorer page (shown on the schema page only).
SCHEMA_ONLY = {"Nutrient", "Promotion", "Route"}
# Browsable by URL / neighbour taps, intentionally absent from the sidebar + home.
HIDDEN_FROM_NAV = {"shipment", "inventory"}
# Documented relationships with no data yet (no loader writes them, no query reads them).
DOCUMENTED_ONLY = {"HAS_NUTRIENT", "PROMOTES"}

REGISTRY = {slug: spec["label"] for slug, spec in _TYPE_REGISTRY.items()}


def _block(src: str, start: str) -> str:
    i = src.index(start)
    return src[i: src.index("\n];", i)]


_CLASS_ROW = re.compile(
    r"\{\s*label:\s*'(?P<label>\w+)',"
    r"(?:\s*slug:\s*'(?P<slug>[a-z_]+)',)?"
    r"\s*ko:\s*'(?P<ko>[^']*)',"
    r"\s*desc:\s*'(?P<desc>[^']*)',"
    r"\s*domain:\s*'(?P<domain>\w+)',"
    r"\s*icon:\s*\w+,"
    r"(?:\s*count:\s*(?P<count>\d+),)?"
    r"\s*nav:\s*(?P<nav>true|false)\s*\}"
)
WEB_CLASSES = [m.groupdict() for m in _CLASS_ROW.finditer(_block(META_TS, "export const CLASSES"))]
WEB_BY_LABEL = {c["label"]: c for c in WEB_CLASSES}
WEB_DOMAINS = re.findall(
    r"\{\s*id:\s*'(\w+)',\s*ko:\s*'([^']*)',\s*color:\s*'(#[0-9a-fA-F]{6})',\s*shape:\s*'([a-z-]+)'\s*\}",
    _block(META_TS, "export const DOMAINS"),
)
WEB_RELATIONS = re.findall(r"\['(\w+)',\s*'([A-Z_]+)',\s*'(\w+)'\]", _block(META_TS, "export const RELATIONS"))


def _rel_types(src: str) -> set:
    found = set()
    for group in re.findall(r"\[\s*\w*\s*:\s*([A-Z_][A-Z0-9_]*(?:\s*\|\s*:?[A-Z_][A-Z0-9_]*)*)", src):
        found.update(t.strip(" :") for t in group.split("|"))
    return found


def test_the_ts_registry_parses():
    """Every row of CLASSES must match the row pattern; a row written in a new
    shape would otherwise drop out of all the checks below."""
    rows = [line for line in _block(META_TS, "export const CLASSES").splitlines() if "label:" in line]
    assert len(WEB_CLASSES) == len(rows) > 0
    assert len(WEB_DOMAINS) == 5
    assert len(WEB_RELATIONS) > 0


# ─── web registry ↔ API ──────────────────────────────────────────────────

def test_web_slugs_are_the_object_explorer_registry():
    assert {c["slug"]: c["label"] for c in WEB_CLASSES if c["slug"]} == REGISTRY


def test_classes_without_an_explorer_page_are_the_allow_list():
    assert {c["label"] for c in WEB_CLASSES if not c["slug"]} == SCHEMA_ONLY


def test_web_classes_equal_schema_classes():
    api = [(c["label"], c["ko"], c["domain"]) for c in _CLASSES]
    web = [(c["label"], c["ko"], c["domain"]) for c in WEB_CLASSES]
    assert sorted(web) == sorted(api)
    assert len({label for label, _, _ in web}) == len(web), "duplicate class label"


def test_schema_api_carries_no_colours():
    """Colour and shape belong to the web's five domains, not to a class."""
    assert all("color" not in c for c in _CLASSES)


def test_web_relations_equal_schema_relations():
    api = sorted((r["source"], r["label"], r["target"]) for r in _RELATIONS)
    assert sorted(WEB_RELATIONS) == api
    assert len(set(WEB_RELATIONS)) == len(WEB_RELATIONS), "duplicate relation"
    labels = set(WEB_BY_LABEL)
    assert all(s in labels and t in labels for s, _, t in WEB_RELATIONS)


# ─── domains ─────────────────────────────────────────────────────────────

def test_every_class_belongs_to_a_declared_domain():
    ids = {d[0] for d in WEB_DOMAINS}
    assert {c["domain"] for c in WEB_CLASSES} == ids


def test_domains_differ_in_both_colour_and_shape():
    """Shape is the second encoding for colour-blind readers, so no two
    domains may share either."""
    colours = [d[2].lower() for d in WEB_DOMAINS]
    shapes = [d[3] for d in WEB_DOMAINS]
    assert len(set(colours)) == len(colours)
    assert len(set(shapes)) == len(shapes)


# ─── navigation ──────────────────────────────────────────────────────────

def test_nav_flags_match_the_allow_list():
    hidden = {c["slug"] for c in WEB_CLASSES if c["slug"] and c["nav"] == "false"}
    assert hidden == HIDDEN_FROM_NAV
    assert all(c["nav"] == "false" for c in WEB_CLASSES if not c["slug"])


@pytest.mark.parametrize("name,src", [("Sidebar.tsx", SIDEBAR), ("app/page.tsx", HOME)])
def test_navigation_is_built_from_the_registry(name, src):
    assert "NAV_CLASSES" in src, f"{name} must list classes from lib/ontology-meta.ts"
    assert not re.search(r"['\"`]/objects/[a-z_]+['\"`]", src), f"{name} hardcodes an /objects/<slug> link"


def test_object_explorer_reads_the_registry():
    assert "classBySlug" in OBJECTS_PAGE and "classMeta" in OBJECTS_PAGE
    assert "TYPE_META" not in OBJECTS_PAGE and "LABEL_TO_SLUG" not in OBJECTS_PAGE


# ─── loader ──────────────────────────────────────────────────────────────

def test_every_registered_type_is_loaded():
    merged = set(re.findall(r"MERGE \(\w+:(\w+) \{", LOADER))
    assert set(REGISTRY.values()) <= merged, set(REGISTRY.values()) - merged


def test_relationships_queried_by_the_api_are_loaded():
    loaded = _rel_types(LOADER)
    queried = _rel_types(API_CYPHER)
    assert queried <= loaded, f"queried but never created: {sorted(queried - loaded)}"


def test_documented_relationships_match_the_loader():
    documented = {r["label"] for r in _RELATIONS}
    loaded = _rel_types(LOADER)
    assert loaded <= documented, f"created but undocumented: {sorted(loaded - documented)}"
    assert documented - loaded == DOCUMENTED_ONLY


# ─── counts vs the synthetic data the loader reads ───────────────────────

# label → (file under data/output, nodes the loader adds on top of the rows)
_COUNT_SOURCES = {
    "Product": ("products.ndjson", 0), "Brand": ("brands.json", 0), "Manufacturer": ("manufacturers.json", 0),
    "Persona": ("personas.ndjson", 5),  # + 5 spine personas MERGEd by the loader
    "Concern": ("concerns.json", 0), "Trend": ("trends.json", 0), "Review": ("reviews.ndjson", 0),
    "Member": ("members.json", 0), "MembershipTier": ("tiers.json", 0), "Campaign": ("campaigns.json", 0),
    "Touchpoint": ("touchpoints.json", 0), "Transaction": ("transactions.json", 0),
    "IndustryCategory": ("industry_categories.json", 0),
    "Channel": ("channels.json", 0), "Region": ("regions.json", 0), "Warehouse": ("warehouses.json", 0),
    "Carrier": ("carriers.json", 0), "Route": ("routes.json", 0), "Shipment": ("shipments.json", 0),
    "Inventory": ("inventory.json", 0), "Event": ("events.json", 0),
}
# Derived by MERGE from other rows, or schema-only: no row file to count.
UNCOUNTED = {"Category", "Ingredient", "Nutrient", "Promotion"}


def _row_count(name: str) -> int:
    path = ROOT / "data/output" / name
    if name.endswith(".ndjson"):
        return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip())
    data = json.loads(path.read_text(encoding="utf-8"))
    return len(data if isinstance(data, list) else data.get("items", []))


def test_counted_classes_are_the_ones_with_a_row_file():
    assert {c["label"] for c in WEB_CLASSES if c["count"]} == set(_COUNT_SOURCES)
    assert {c["label"] for c in WEB_CLASSES if not c["count"]} == UNCOUNTED


@pytest.mark.parametrize("label", sorted(_COUNT_SOURCES))
def test_web_counts_match_synthetic_data(label):
    fname, extra = _COUNT_SOURCES[label]
    if not (ROOT / "data/output" / fname).exists():
        pytest.skip("data/output not generated (gitignored)")
    assert int(WEB_BY_LABEL[label]["count"]) == _row_count(fname) + extra
