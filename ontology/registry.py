"""Knowledge-graph contract registry: every Neptune label and relationship
type of the retail ontology, declared once on the Python side.

* `NODES` — one `NodeSpec` per class (25): label, Korean name, domain, the
  business-key property, the record model in `data/schemas.py`, which record
  fields the loader turns into relationships without keeping them on the node,
  which it drops, and the properties it adds that no record holds.
* `EDGES` — one `EdgeSpec` per `(source)-[:TYPE]->(target)` (40): the record
  field it is derived from, or a sentence on how it is derived when there is no
  field, and the properties the relationship carries.

Consumers:
* `api/routers/ontology.py` — `_CLASSES` / `_RELATIONS` (the schema page) are
  built from here, so the API and this file cannot drift.
* `api/services/ontology_schema.py` — the property document of `/schema`.
* `ontology/cypher_refs.py` — a saved query (competency question, metric) may
  only name what is declared here.
* `ontology/rules.py` — range and cardinality rules are generated from `EDGES`.
* `tests/test_ontology_registry.py`, `tests/test_ontology_schema.py` — the web
  registry (`web/lib/ontology-meta.ts`), the loader (`data/load.py`) and the
  record models must agree with it.

`data/load.py` stays hand-written Cypher (ADR-0016); this file describes what
it writes and the tests hold the two together.

Pure Python, no third-party imports: it ships in the API image, which is also
the loader image.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

# Lists are stored as one string: Neptune openCypher has no list properties
# (data/load.py:_flatten_props joins scalars with this separator).
LIST_SEPARATOR = ";"

DOMAINS: Dict[str, str] = {
    "catalog": "상품",
    "standards": "분류·성분",
    "shopper": "고객 이해",
    "membership": "회원·마케팅",
    "logistics": "유통·물류",
}


@dataclass(frozen=True)
class ExtraProp:
    """A node property the loader writes that the record model does not hold."""

    name: str
    type: str  # string | integer | number | boolean | date
    note_ko: str


@dataclass(frozen=True)
class NodeSpec:
    label: str
    ko: str
    domain: str
    key: str  # business-key property, e.g. sku_id
    model: str  # class in data/schemas.py describing one record
    name: str = "name_ko"  # property shown as the node's name
    # A traversal may start here: the class has few, named nodes that a question
    # refers to by name or id. High-volume leaf classes (Review, Transaction,
    # Touchpoint, Shipment, Inventory, Route) are reached from an entry node.
    entry: bool = False
    # False: the class is in the schema but the loader writes no node of it.
    loaded: bool = True
    # Record fields that only become relationships (not kept on the node).
    edge_only: Tuple[str, ...] = ()
    # Record fields the loader drops (neither a property nor a relationship).
    not_loaded: Tuple[str, ...] = ()
    extra: Tuple[ExtraProp, ...] = ()
    source: str = ""  # where the records come from


@dataclass(frozen=True)
class EdgeSpec:
    """`(src)-[:rel]->(dst)`.

    `record` is the class whose record carries `field`; it is `src` for a
    forward key (Product.brand_id) and `dst` for a reverse one
    (Transaction.member_id makes Member-[:MADE]->Transaction). `derived_ko`
    says how the relationship is made when no single field holds it.
    """

    src: str
    rel: str
    dst: str
    record: str = ""
    field: str = ""
    props: Tuple[str, ...] = ()
    derived_ko: str = ""
    # False: documented in the schema, but nothing writes it and no query reads it.
    loaded: bool = True

    @property
    def triple(self) -> Tuple[str, str, str]:
        return (self.src, self.rel, self.dst)


NODES: Tuple[NodeSpec, ...] = (
    # ── catalog ────────────────────────────────────────────────────────────
    NodeSpec(
        "Product", "상품", "catalog", "sku_id", "Product", entry=True,
        edge_only=("ingredients", "target_concern_ids"), not_loaded=("nutrients",),
        source="data/output/products.ndjson",
    ),
    NodeSpec("Brand", "브랜드", "catalog", "brand_id", "Brand", entry=True,
             source="data/output/brands.json"),
    NodeSpec("Manufacturer", "제조사", "catalog", "mfr_id", "Manufacturer", entry=True,
             source="data/output/manufacturers.json"),
    # ── standards ──────────────────────────────────────────────────────────
    NodeSpec("Category", "카테고리", "standards", "gs1_brick_code", "Category",
             name="retail_category_ko", entry=True,
             source="ontology/mappings/gs1-gpc-to-kfda-food.csv, data/public/beauty_categories.py"),
    NodeSpec("Ingredient", "성분", "standards", "ingredient_id", "Ingredient", entry=True,
             source="ontology/mappings/inci-to-korean.csv, ontology/mappings/foodon-to-korean.json"),
    NodeSpec("Nutrient", "영양소", "standards", "nutrient_id", "Nutrient", loaded=False),
    # ── shopper ────────────────────────────────────────────────────────────
    NodeSpec(
        "Persona", "페르소나", "shopper", "persona_id", "Persona", name="label_ko", entry=True,
        edge_only=("concern_ids",),
        extra=(ExtraProp("is_spine", "boolean", "기준 페르소나 5개에만 true로 설정"),),
        source="data/output/personas.ndjson",
    ),
    NodeSpec("Concern", "관심사/효능", "shopper", "concern_id", "Concern", entry=True,
             edge_only=("prefers_ingredient_ids", "avoids_ingredient_ids"),
             source="data/output/concerns.json"),
    NodeSpec("Trend", "트렌드", "shopper", "trend_id", "Trend", entry=True,
             edge_only=("involves_ingredient_ids", "involves_brick_codes"),
             source="data/output/trends.json"),
    NodeSpec("Review", "리뷰", "shopper", "review_id", "Review", name="title_ko",
             edge_only=("sku_id", "persona_id"), source="data/output/reviews.ndjson"),
    # ── membership ─────────────────────────────────────────────────────────
    NodeSpec("Member", "회원", "membership", "member_id", "Member", entry=True,
             edge_only=("persona_id", "primary_channel_id", "region_id"),
             source="data/output/members.json"),
    NodeSpec("MembershipTier", "회원등급", "membership", "tier_id", "MembershipTier", entry=True,
             source="data/output/tiers.json"),
    NodeSpec("Campaign", "캠페인", "membership", "campaign_id", "Campaign", entry=True,
             edge_only=("target_persona_ids",), source="data/output/campaigns.json"),
    NodeSpec("Touchpoint", "접점", "membership", "touchpoint_id", "Touchpoint", name="type",
             edge_only=("member_id", "campaign_id"), source="data/output/touchpoints.json"),
    NodeSpec("Transaction", "거래", "membership", "transaction_id", "Transaction", name="ts",
             edge_only=("member_id", "sku_id"), not_loaded=("channel_id",),
             source="data/output/transactions.json"),
    NodeSpec("Promotion", "프로모션", "membership", "promotion_id", "Promotion", loaded=False),
    NodeSpec("IndustryCategory", "산업 카테고리", "membership", "industry_id", "IndustryCategory",
             entry=True, edge_only=("gs1_brick_codes",),
             source="data/output/industry_categories.json"),
    # ── logistics ──────────────────────────────────────────────────────────
    NodeSpec("Channel", "채널", "logistics", "channel_id", "Channel", entry=True,
             source="data/output/channels.json"),
    NodeSpec("Region", "지역", "logistics", "region_code", "Region", entry=True,
             source="data/output/regions.json"),
    NodeSpec(
        "Warehouse", "물류센터", "logistics", "wh_id", "Warehouse", entry=True,
        edge_only=("operator_mfr_id", "operator_channel_id"),
        extra=(ExtraProp("operator_name_ko", "string", "운영 주체 이름 (레코드의 operator_mfr_id 값)"),),
        source="data/output/warehouses.json",
    ),
    NodeSpec("Carrier", "운송사", "logistics", "carrier_id", "Carrier", entry=True,
             source="data/output/carriers.json"),
    NodeSpec("Route", "운송 구간", "logistics", "route_id", "Route", name="route_id",
             source="data/output/routes.json"),
    NodeSpec("Shipment", "출하", "logistics", "shipment_id", "Shipment", name="shipment_id",
             edge_only=("sku_ids",), source="data/output/shipments.json"),
    NodeSpec("Inventory", "재고", "logistics", "inv_id", "Inventory", name="inv_id",
             source="data/output/inventory.json"),
    NodeSpec("Event", "이벤트", "logistics", "event_id", "Event", entry=True,
             edge_only=("affected_brick_codes", "affected_region_codes"),
             source="data/output/events.json"),
)

EDGES: Tuple[EdgeSpec, ...] = (
    EdgeSpec("Product", "BY_BRAND", "Brand", "Product", "brand_id"),
    EdgeSpec("Brand", "MANUFACTURED_BY", "Manufacturer", "Brand", "manufacturer_id"),
    EdgeSpec("Product", "IN_CATEGORY", "Category", "Product", "gs1_brick_code"),
    EdgeSpec("Product", "HAS_INGREDIENT", "Ingredient", "Product", "ingredients"),
    EdgeSpec("Product", "HAS_NUTRIENT", "Nutrient", "Product", "nutrients", loaded=False),
    EdgeSpec("Product", "TARGETS_CONCERN", "Concern", "Product", "target_concern_ids"),
    EdgeSpec("Concern", "PREFERS_INGREDIENT", "Ingredient", "Concern", "prefers_ingredient_ids"),
    EdgeSpec("Concern", "AVOIDS_INGREDIENT", "Ingredient", "Concern", "avoids_ingredient_ids"),
    EdgeSpec("Trend", "INVOLVES", "Ingredient", "Trend", "involves_ingredient_ids"),
    EdgeSpec("Trend", "INVOLVES", "Category", "Trend", "involves_brick_codes"),
    EdgeSpec("Persona", "HAS_CONCERN", "Concern", "Persona", "concern_ids"),
    EdgeSpec("Review", "ABOUT", "Product", "Review", "sku_id"),
    EdgeSpec("Review", "WRITTEN_BY", "Persona", "Review", "persona_id"),
    EdgeSpec("Promotion", "PROMOTES", "Product", "Promotion", "applies_to_sku_ids", loaded=False),
    EdgeSpec(
        "Product", "AVAILABLE_IN", "Channel",
        derived_ko="채널이 운영하는 RDC나 라스트마일 센터에 그 SKU의 재고가 있으면 생성",
    ),
    # Logistics
    EdgeSpec("Warehouse", "LOCATED_IN", "Region", "Warehouse", "region_code"),
    EdgeSpec("Manufacturer", "OPERATES", "Warehouse", "Warehouse", "operator_mfr_id"),
    EdgeSpec("Channel", "FULFILLED_BY", "Warehouse", "Warehouse", "operator_channel_id"),
    EdgeSpec("Route", "FROM", "Warehouse", "Route", "from_wh_id"),
    EdgeSpec("Route", "TO", "Warehouse", "Route", "to_wh_id"),
    EdgeSpec("Route", "CARRIED_BY", "Carrier", "Route", "carrier_id"),
    EdgeSpec("Shipment", "VIA", "Route", "Shipment", "route_id"),
    EdgeSpec("Shipment", "CARRIED_BY", "Carrier", "Shipment", "carrier_id"),
    EdgeSpec("Shipment", "CONTAINS", "Product", "Shipment", "sku_ids"),
    EdgeSpec("Event", "AFFECTS_REGION", "Region", "Event", "affected_region_codes"),
    EdgeSpec("Event", "AFFECTS_CATEGORY", "Category", "Event", "affected_brick_codes"),
    EdgeSpec("Inventory", "HELD_AT", "Warehouse", "Inventory", "wh_id"),
    EdgeSpec("Inventory", "OF_SKU", "Product", "Inventory", "sku_id"),
    # Membership
    EdgeSpec("Member", "BELONGS_TO", "MembershipTier", "Member", "tier"),
    EdgeSpec("Member", "MATCHES_PERSONA", "Persona", "Member", "persona_id"),
    EdgeSpec("Member", "PREFERS_CHANNEL", "Channel", "Member", "primary_channel_id"),
    EdgeSpec("Member", "MADE", "Transaction", "Transaction", "member_id"),
    EdgeSpec("Transaction", "OF_PRODUCT", "Product", "Transaction", "sku_id"),
    EdgeSpec("Member", "HAS_TOUCHPOINT", "Touchpoint", "Touchpoint", "member_id"),
    EdgeSpec("Touchpoint", "FROM_CAMPAIGN", "Campaign", "Touchpoint", "campaign_id"),
    EdgeSpec("Campaign", "TARGETS", "Persona", "Campaign", "target_persona_ids"),
    EdgeSpec("Member", "LIVES_IN", "Region", "Member", "region_id"),
    EdgeSpec(
        "Persona", "DERIVED_FROM", "Persona",
        derived_ko="서술형 페르소나(psn_*)의 이름에 기준 페르소나(per_*)의 키워드가 있으면 생성",
    ),
    # External consumption panel (scenario M)
    EdgeSpec(
        "Member", "HAS_CATEGORY_SPEND", "IndustryCategory",
        props=("period", "amount_krw"),
        derived_ko="외부 소비 패널의 회원별 분기 지출 한 행마다 생성 (data/output/external_spend.json)",
    ),
    EdgeSpec("IndustryCategory", "OVERLAPS_WITH", "Category", "IndustryCategory", "gs1_brick_codes"),
)

_BY_LABEL: Dict[str, NodeSpec] = {n.label: n for n in NODES}


def labels() -> List[str]:
    return [n.label for n in NODES]


def rel_types() -> List[str]:
    """Relationship types in declaration order, each once."""
    return list(dict.fromkeys(e.rel for e in EDGES))


def node(label: str) -> Optional[NodeSpec]:
    return _BY_LABEL.get(label)


def edges_of(rel: str) -> List[EdgeSpec]:
    return [e for e in EDGES if e.rel == rel]


def edge_props(rel: str) -> Tuple[str, ...]:
    """Properties a relationship type carries (the union over its class pairs)."""
    return tuple(dict.fromkeys(p for e in EDGES if e.rel == rel for p in e.props))


def entry_labels() -> List[str]:
    return [n.label for n in NODES if n.entry]


def leaf_labels() -> List[str]:
    """Loaded classes a traversal reaches from an entry node."""
    return [n.label for n in NODES if n.loaded and not n.entry]


def classes() -> List[Dict[str, str]]:
    """`label`, `ko`, `domain` per class: the shape of the schema API."""
    return [{"label": n.label, "ko": n.ko, "domain": n.domain} for n in NODES]


def relations() -> List[Dict[str, str]]:
    """`source`, `target`, `label` per relationship: the shape of the schema API."""
    return [{"source": e.src, "target": e.dst, "label": e.rel} for e in EDGES]
