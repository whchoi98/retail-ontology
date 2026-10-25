"""Knowledge-graph type registration stays consistent across its six spots.

CLAUDE.md "Auto-Sync Rules": a node type must be registered in the Object
Explorer registry, the web TYPE_META / LABEL_TO_SLUG maps, the sidebar, the
ontology schema (_CLASSES / _RELATIONS), the home page chips and (if loaded)
data/load.py. IndustryCategory once shipped in 1 of 6 spots. These checks
run offline: Python registries are imported, the TS files are parsed with
regexes, and the loader's Cypher is scanned as text.

Exceptions live in the explicit allow-lists below so adding a type forces a
conscious decision rather than a silent gap.
"""
from __future__ import annotations

import json
import pathlib
import re

import pytest

from api.routers.objects import _TYPE_REGISTRY
from api.routers.ontology import _CLASSES, _RELATIONS

ROOT = pathlib.Path(__file__).resolve().parents[1]
OBJECTS_PAGE = (ROOT / "web/app/objects/[type]/page.tsx").read_text(encoding="utf-8")
SIDEBAR = (ROOT / "web/components/Sidebar.tsx").read_text(encoding="utf-8")
HOME = (ROOT / "web/app/page.tsx").read_text(encoding="utf-8")
LOADER = (ROOT / "data/load.py").read_text(encoding="utf-8")
API_CYPHER = "\n".join(
    p.read_text(encoding="utf-8")
    for p in [*sorted((ROOT / "api/routers").glob("*.py")), ROOT / "api/services/agent.py"]
)

# Schema classes with no Object Explorer page (documented in the ER view only).
SCHEMA_ONLY = {"Nutrient", "Promotion", "Route"}
# Browsable by URL / neighbour taps, intentionally absent from the sidebar + home.
HIDDEN_FROM_NAV = {"shipment", "inventory"}
# Documented relationships with no data yet (no loader writes them, no query reads them).
DOCUMENTED_ONLY = {"HAS_NUTRIENT", "PROMOTES"}

REGISTRY = {slug: spec["label"] for slug, spec in _TYPE_REGISTRY.items()}
CLASS_COLORS = {c["label"]: c["color"].lower() for c in _CLASSES}


def _block(src: str, start: str) -> str:
    i = src.index(start)
    return src[i: src.index("\n};", i)]


TYPE_META = {
    slug: color.lower()
    for slug, color in re.findall(
        r"^\s*(\w+):\s*\{\s*ko:.*?color:\s*'(#[0-9a-fA-F]{6})'", _block(OBJECTS_PAGE, "const TYPE_META"), re.M,
    )
}
LABEL_TO_SLUG = dict(re.findall(r"(\w+):\s*'([a-z_]+)'", _block(OBJECTS_PAGE, "const LABEL_TO_SLUG")))
SIDEBAR_SLUGS = set(re.findall(r"href:\s*'/objects/([a-z_]+)'", SIDEBAR))
HOME_CHIPS = {
    slug: (label_en, label_ko, color.lower())
    for slug, label_en, label_ko, color in re.findall(
        r"href:\s*'/objects/([a-z_]+)',\s*label_en:\s*'(\w+)',\s*label_ko:\s*'([^']*)',\s*color:\s*'(#[0-9a-fA-F]{6})'",
        HOME,
    )
}


def _rel_types(src: str) -> set:
    found = set()
    for group in re.findall(r"\[\s*\w*\s*:\s*([A-Z_][A-Z0-9_]*(?:\s*\|\s*:?[A-Z_][A-Z0-9_]*)*)", src):
        found.update(t.strip(" :") for t in group.split("|"))
    return found


def test_type_meta_covers_registry():
    assert set(TYPE_META) == set(REGISTRY)


def test_label_to_slug_is_inverse_of_registry():
    assert LABEL_TO_SLUG == {label: slug for slug, label in REGISTRY.items()}


def test_schema_classes_cover_registry():
    labels = set(CLASS_COLORS)
    assert set(REGISTRY.values()) <= labels
    assert labels - set(REGISTRY.values()) == SCHEMA_ONLY


def test_sidebar_lists_every_navigable_type():
    assert SIDEBAR_SLUGS == set(REGISTRY) - HIDDEN_FROM_NAV


def test_home_chips_match_sidebar_and_labels():
    assert set(HOME_CHIPS) == SIDEBAR_SLUGS
    for slug, (label_en, _ko, _color) in HOME_CHIPS.items():
        assert label_en == REGISTRY[slug], slug


@pytest.mark.parametrize("slug", sorted(REGISTRY))
def test_type_color_is_identical_everywhere(slug):
    label = REGISTRY[slug]
    colors = {"TYPE_META": TYPE_META[slug], "_CLASSES": CLASS_COLORS[label]}
    if slug in HOME_CHIPS:
        colors["home"] = HOME_CHIPS[slug][2]
    assert len(set(colors.values())) == 1, colors


def test_type_colors_are_unique():
    seen = {}
    for label, color in CLASS_COLORS.items():
        assert color not in seen, f"{label} reuses {seen.get(color)}'s color {color}"
        seen[color] = label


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


# Home chip counts vs the synthetic data the loader reads.
_COUNT_SOURCES = {
    "product": ("products.ndjson", 0), "brand": ("brands.json", 0), "manufacturer": ("manufacturers.json", 0),
    "persona": ("personas.ndjson", 5),  # + 5 spine personas MERGEd by the loader
    "review": ("reviews.ndjson", 0), "channel": ("channels.json", 0), "region": ("regions.json", 0),
    "warehouse": ("warehouses.json", 0), "carrier": ("carriers.json", 0), "event": ("events.json", 0),
    "member": ("members.json", 0), "tier": ("tiers.json", 0), "campaign": ("campaigns.json", 0),
    "transaction": ("transactions.json", 0), "touchpoint": ("touchpoints.json", 0),
    "industry_category": ("industry_categories.json", 0),
}


def _row_count(name: str) -> int:
    path = ROOT / "data/output" / name
    if name.endswith(".ndjson"):
        return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip())
    data = json.loads(path.read_text(encoding="utf-8"))
    return len(data if isinstance(data, list) else data.get("items", []))


@pytest.mark.parametrize("slug", sorted(_COUNT_SOURCES))
def test_home_chip_counts_match_synthetic_data(slug):
    fname, extra = _COUNT_SOURCES[slug]
    if not (ROOT / "data/output" / fname).exists():
        pytest.skip("data/output not generated (gitignored)")
    m = re.search(r"\((\d[\d,]*)\)", HOME_CHIPS[slug][1])
    assert m, f"{slug} chip has no count"
    assert int(m.group(1).replace(",", "")) == _row_count(fname) + extra
