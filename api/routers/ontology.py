"""Ontology meta-views (Palantir Foundry "Ontology Manager" inspired).

  • /api/ontology/schema      — the ontology classes (label, Korean name,
                                domain) and the relationships between them,
                                with live Neptune counts so the operator sees
                                DATA-density next to TYPE-density.
  • /api/ontology/standards   — adapter mapping tables (GS1↔식약처,
                                INCI↔한글 성분, FoodOn nutrient catalog).
                                Read from ontology/mappings/*.csv bundled
                                into the API container at build time.
  • /api/ontology/validation  — coverage report: which loaded entities
                                lack a mapping in INCI/KFDA/FoodOn? Used
                                to spot data drift between Neptune and
                                the bundled mapping files.
"""
from __future__ import annotations

import csv
import json
import os
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from api.services import neptune, ontology_schema
from ontology import registry as reg

router = APIRouter(tags=["ontology"])


# ─── Schema (meta-graph) ────────────────────────────────────────────────────

# Declared in ontology/registry.py rather than scraped, so the meta-view stays
# stable even if Neptune is empty. `domain` is one of five groups; the web gives
# each a colour and a node shape (web/lib/ontology-meta.ts), so the API carries
# no colours. tests/test_ontology_registry.py keeps label / ko / domain and the
# relationships equal on both sides.
_CLASSES: List[Dict[str, Any]] = reg.classes()
_RELATIONS: List[Dict[str, Any]] = reg.relations()


class SchemaResponse(BaseModel):
    classes: List[Dict[str, Any]]
    relations: List[Dict[str, Any]]
    node_counts: Dict[str, int]
    edge_counts: Dict[str, int]
    standards: List[Dict[str, str]]


@router.get("/ontology/schema", response_model=SchemaResponse)
def schema() -> SchemaResponse:
    # Hydrate counts so the meta-graph shows DATA density per type.
    node_counts: Dict[str, int] = {}
    edge_counts: Dict[str, int] = {}
    try:
        for r in neptune.open_cypher(
            "MATCH (n) RETURN labels(n)[0] AS lbl, count(n) AS c"
        ):
            node_counts[str(r.get("lbl") or "")] = int(r.get("c") or 0)
        for r in neptune.open_cypher(
            "MATCH ()-[r]->() RETURN type(r) AS rel, count(r) AS c"
        ):
            edge_counts[str(r.get("rel") or "")] = int(r.get("c") or 0)
    except Exception:  # noqa: BLE001
        pass

    standards = [
        {"label": "GS1 GPC",      "scope": "카테고리 brick 코드 (8자리)",        "kind": "global"},
        {"label": "FoodOn",       "scope": "식품과 영양소 온톨로지",             "kind": "global"},
        {"label": "INCI",         "scope": "화장품 성분 명명법",                 "kind": "global"},
        {"label": "schema.org",   "scope": "HealthCondition, Product, Brand 어휘", "kind": "global"},
        {"label": "식약처 (KFDA)", "scope": "식품 유형과 기능성 표시",            "kind": "korea"},
        {"label": "Custom KR",    "scope": "뷰티 소분류 (시카, 한방 등)",        "kind": "korea"},
    ]
    return SchemaResponse(
        classes=_CLASSES,
        relations=_RELATIONS,
        node_counts=node_counts,
        edge_counts=edge_counts,
        standards=standards,
    )


@router.get("/ontology/properties", response_model=ontology_schema.OntologySchema)
def properties() -> ontology_schema.OntologySchema:
    """The declared schema: per class its properties (type, allowed values,
    whether the loader keeps it on the node, joins it or turns it into a
    relationship) and per relationship type its class pairs and properties.
    Built from `ontology/registry.py` and `data/schemas.py`; no graph is read."""
    return ontology_schema.schema()


# ─── Standards mapping (CSV browser) ────────────────────────────────────────

_MAPPINGS_DIR = os.path.abspath(os.path.join(
    os.path.dirname(__file__), "..", "..", "ontology", "mappings",
))


class StandardsListResponse(BaseModel):
    items: List[Dict[str, Any]]


class StandardsTableResponse(BaseModel):
    file: str
    columns: List[str]
    rows: List[Dict[str, str]]
    total: int


def _list_csv_files() -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not os.path.isdir(_MAPPINGS_DIR):
        return out
    for fname in sorted(os.listdir(_MAPPINGS_DIR)):
        if not fname.endswith(".csv"):
            continue
        path = os.path.join(_MAPPINGS_DIR, fname)
        try:
            with open(path, encoding="utf-8") as f:
                # cheap row-count without loading whole CSV
                row_count = sum(1 for _ in f) - 1
        except Exception:  # noqa: BLE001
            row_count = 0
        out.append({"file": fname, "rows": max(row_count, 0)})
    return out


@router.get("/ontology/standards", response_model=StandardsListResponse)
def standards_list() -> StandardsListResponse:
    return StandardsListResponse(items=_list_csv_files())


# ─── Validation report (mapping coverage) ───────────────────────────────────
#
# For each external standard bundled at /ontology/mappings, sample the loaded
# Neptune graph and report which entities reference an ID that doesn't appear
# in the corresponding mapping file. This surfaces silent data drift between
# the loader output and the standards bundle (e.g., a new SKU references
# `foodon:99999999` that no Korean translation exists for).


class ValidationCheck(BaseModel):
    name: str               # human-readable check name
    standard: str           # GS1 / INCI / FOODON / KFDA
    expected: int           # number of distinct refs in graph
    covered: int            # number that map cleanly
    missing: List[str]      # up to 30 unresolved IDs (sample)
    severity: str           # ok / warn / error
    note: str


class ValidationResponse(BaseModel):
    checks: List[ValidationCheck]


def _read_csv_keys(path: str, *key_cols: str) -> set[str]:
    """Read a CSV and return the union of values across the given columns
    (first match wins per-row, falling back to next column if missing).
    Trying multiple columns lets validators cope with mappings that may
    rename keys across versions.
    """
    if not os.path.isfile(path):
        return set()
    keys: set[str] = set()
    with open(path, encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            for col in key_cols:
                v = (row.get(col) or "").strip()
                if v:
                    keys.add(v)
                    break
    return keys


def _inci_slug(name: str) -> str:
    """Mirror data/public/inci.py::_slug. The loader stores ingredient_id as
    `inci:{_slug(inci_name)}`, but the CSV only has the human-readable
    `inci_name` column. To compare apples-to-apples, slugify CSV names
    into the same `inci:...` form before set-diff."""
    return (
        name.lower()
        .replace(" ", "-")
        .replace("/", "-")
        .replace(",", "")
        .replace("(", "")
        .replace(")", "")
    )


def _read_json_keys(path: str) -> set[str]:
    if not os.path.isfile(path):
        return set()
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return set(str(k) for k in data.keys()) if isinstance(data, dict) else set()
    except Exception:  # noqa: BLE001
        return set()


def _severity(missing: int, expected: int) -> str:
    # Nothing to check is not a pass: an empty population usually means the
    # filter or the loader is wrong, and "0 / 0 (100%)" hid exactly that.
    if expected == 0:
        return "warn"
    ratio = missing / expected
    if ratio == 0:
        return "ok"
    if ratio < 0.05:
        return "warn"
    return "error"


@router.get("/ontology/validation", response_model=ValidationResponse)
def validation_report() -> ValidationResponse:
    checks: List[ValidationCheck] = []

    # 1. INCI — every `inci:*` Ingredient should appear in
    #    inci-to-korean.csv. The CSV stores readable `inci_name` (e.g.
    #    "Tocopherol") but Neptune nodes store the slugified ID
    #    `inci:tocopherol` — we slugify the CSV side to match.
    inci_path = os.path.join(_MAPPINGS_DIR, "inci-to-korean.csv")
    inci_csv_names = _read_csv_keys(inci_path, "inci_name", "inci_id", "id")
    inci_keys = {f"inci:{_inci_slug(n)}" for n in inci_csv_names}
    # Match on the ID prefix: the loader MERGEs Ingredient stubs with only
    # `ingredient_id`, so a `standard` property filter matched nothing.
    rows = neptune.open_cypher(
        "MATCH (n:Ingredient) WHERE n.ingredient_id STARTS WITH 'inci:' "
        "RETURN n.ingredient_id AS id"
    )
    inci_ids = {str(r["id"]) for r in rows if r.get("id")}
    inci_missing = sorted(inci_ids - inci_keys)[:30]
    checks.append(ValidationCheck(
        name="INCI 한글 매핑 커버리지",
        standard="INCI",
        expected=len(inci_ids),
        covered=len(inci_ids & inci_keys),
        missing=inci_missing,
        severity=_severity(len(inci_ids - inci_keys), len(inci_ids)),
        note="inci:* Ingredient 노드의 ingredient_id가 inci-to-korean.csv (slug 매칭)에 존재하는지",
    ))

    # 2. FoodOn — every `foodon:NNNNNNN` Ingredient ID should appear in the
    #    Korean alias map (foodon-to-korean.json). Recently hydrated.
    foodon_path = os.path.join(_MAPPINGS_DIR, "foodon-to-korean.json")
    foodon_keys = _read_json_keys(foodon_path)
    rows = neptune.open_cypher(
        "MATCH (n:Ingredient) WHERE n.ingredient_id STARTS WITH 'foodon:' "
        "RETURN n.ingredient_id AS id"
    )
    foodon_ids = {str(r["id"]) for r in rows if r.get("id")}
    foodon_missing = sorted(foodon_ids - foodon_keys)[:30]
    checks.append(ValidationCheck(
        name="FoodOn 한글 매핑 커버리지",
        standard="FOODON",
        expected=len(foodon_ids),
        covered=len(foodon_ids & foodon_keys),
        missing=foodon_missing,
        severity=_severity(len(foodon_ids - foodon_keys), len(foodon_ids)),
        note="foodon:NNNNNNN ID가 foodon-to-korean.json에 존재하는지",
    ))

    # 3. GS1 GPC ↔ KFDA — every food-domain Product with a brick code
    #    should map to a KFDA category path via gs1-gpc-to-kfda-food.csv.
    #    Beauty/personal-care brick codes are out of scope for the food
    #    CSV (they have a separate KFDA cosmetics adapter, not bundled
    #    in this demo), so we filter the Neptune side to grocery Products
    #    (Category stubs carry no `domain`; Product does).
    gs1_path = os.path.join(_MAPPINGS_DIR, "gs1-gpc-to-kfda-food.csv")
    gs1_keys = _read_csv_keys(gs1_path, "gs1_brick_code", "brick_code")
    rows = neptune.open_cypher(
        "MATCH (p:Product)-[:IN_CATEGORY]->(c:Category) "
        "WHERE c.gs1_brick_code IS NOT NULL AND p.domain = 'grocery' "
        "RETURN DISTINCT c.gs1_brick_code AS code"
    )
    gs1_codes = {str(r["code"]) for r in rows if r.get("code")}
    gs1_missing = sorted(gs1_codes - gs1_keys)[:30]
    checks.append(ValidationCheck(
        name="GS1 GPC와 식약처(식품) 매핑 커버리지",
        standard="GS1/KFDA",
        expected=len(gs1_codes),
        covered=len(gs1_codes & gs1_keys),
        missing=gs1_missing,
        severity=_severity(len(gs1_codes - gs1_keys), len(gs1_codes)),
        note="식품 도메인 Product가 참조하는 GS1 brick code가 KFDA 식품 매핑 CSV에 있는지 (뷰티 brick은 범위 외)",
    ))

    # 4. Channel coverage — every Product should be reachable from at least
    #    one Channel via AVAILABLE_IN. This catches broken loader runs.
    # Count isolated products separately — the sample list is capped at 30,
    # so `total - len(sample)` overstated coverage (0/250 read as 220/250).
    rows = neptune.open_cypher(
        "MATCH (p:Product) "
        "OPTIONAL MATCH (p)-[:AVAILABLE_IN]->(c:Channel) "
        "WITH p, count(c) AS chans "
        "WITH count(p) AS total, "
        "     sum(CASE WHEN chans = 0 THEN 1 ELSE 0 END) AS isolated, "
        "     collect(CASE WHEN chans = 0 THEN p.sku_id END) AS isolated_skus "
        "RETURN total, isolated, isolated_skus"
    ) or [{}]
    total_products = int(rows[0].get("total") or 0)
    isolated_n = int(rows[0].get("isolated") or 0)
    isolated_skus = sorted(str(x) for x in (rows[0].get("isolated_skus") or []) if x)[:30]
    checks.append(ValidationCheck(
        name="상품의 채널 적재 커버리지",
        standard="LOADER",
        expected=total_products,
        covered=total_products - isolated_n,
        missing=isolated_skus,
        severity=_severity(isolated_n, total_products),
        note="모든 Product가 최소 1개 Channel과 AVAILABLE_IN 연결돼야 함 (지정 채널 누락 검출)",
    ))

    return ValidationResponse(checks=checks)


@router.get("/ontology/standards/{filename}", response_model=StandardsTableResponse)
def standards_table(filename: str, limit: int = 500) -> StandardsTableResponse:
    if "/" in filename or "\\" in filename or filename.startswith("."):
        raise HTTPException(status_code=400, detail="invalid filename")
    if not filename.endswith(".csv"):
        raise HTTPException(status_code=400, detail="only .csv allowed")
    path = os.path.join(_MAPPINGS_DIR, filename)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"not found: {filename}")
    rows: List[Dict[str, str]] = []
    columns: List[str] = []
    try:
        with open(path, encoding="utf-8") as f:
            reader = csv.DictReader(f)
            columns = list(reader.fieldnames or [])
            for i, r in enumerate(reader):
                if i >= int(limit):
                    break
                rows.append({k: (v or "") for k, v in r.items()})
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"read failed: {e}")
    return StandardsTableResponse(
        file=filename, columns=columns, rows=rows, total=len(rows),
    )
