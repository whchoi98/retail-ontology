"""Metric store: named, parameterised, read-only queries with an agreed meaning.

A metric is a definition, not a stored value: `{id, name, unit, params, cypher}`.
Running it asks the graph at that moment, so there is nothing to keep in sync
and no second database of numbers. What the store adds is that the formula is
fixed: "등급별 회원 수" is computed the same way every time, by whoever asks.

A definition is stored only if it is a plain read (`cypher_guard.blocked_clause`),
names nothing the registry does not declare, and declares exactly the `$params`
it uses.

The chat agent reaches the store through two tools (`metric_search`,
`metric_run`). It sees contracts, never Cypher, and cannot pass Cypher of its
own (ADR-0019).
"""
from __future__ import annotations

import re
from typing import Annotated, Any, Dict, List, Literal, Optional, Tuple, Union

from pydantic import BaseModel, Field

from api.services import cypher_guard
from api.services import definitions as defs
from api.services.definitions import Doc, InvalidDefinition, VersionConflict
from api.services.store import AlreadyExists, Forbidden, NotFound, get_store
from ontology import registry

KIND = "metric"
SEED_VERSION = 1
PARAM_VALUE_MAX = 200
ID_PATTERN = r"^[a-z][a-z0-9_]{2,47}$"

ParamType = Literal["string", "integer", "number"]
Scalar = Union[str, int, float]


class MetricParam(BaseModel):
    name: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,39}$", max_length=40)
    type: ParamType = "string"
    required: bool = True
    default: Optional[Scalar] = None
    description: str = Field("", max_length=200)
    example: Optional[Scalar] = None


class MetricInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field("", max_length=500)
    unit: str = Field("", max_length=40)
    cypher: str = Field(min_length=1, max_length=4000)
    params: List[MetricParam] = Field(default_factory=list, max_length=8)
    keywords: List[Annotated[str, Field(min_length=1, max_length=40)]] = Field(default_factory=list, max_length=12)


class MetricCreate(MetricInput):
    id: str = Field(pattern=ID_PATTERN, max_length=48)


class MetricUpdate(MetricInput):
    # The version the edit started from; a mismatch means someone else saved first.
    version: int = Field(ge=1)


# ─── built-in metrics ───────────────────────────────────────────────────────
# Ordinary API Cypher: tests/test_graph_contract.py checks every label,
# relationship, direction and property below against the registry.

_SEEDS: List[Dict[str, Any]] = [
    {
        "id": "members_by_tier",
        "name": "등급별 회원 수와 평균 LTV",
        "description": "회원 등급마다 회원 수, 평균 LTV, 평균 이탈 위험 점수",
        "unit": "명, 원",
        "cypher": (
            "MATCH (m:Member)-[:BELONGS_TO]->(t:MembershipTier)\n"
            "RETURN t.name_en AS tier, count(m) AS members,\n"
            "       avg(m.ltv_krw) AS ltv_avg_krw, avg(m.churn_risk) AS churn_risk_avg\n"
            "ORDER BY members DESC"
        ),
        "params": [],
        "keywords": ["등급", "회원 수", "LTV", "티어"],
    },
    {
        "id": "churn_risk_members",
        "name": "이탈 위험 회원 수",
        "description": "이탈 위험 점수가 기준 이상인 회원을 등급별로 센 값과 평균 미구매 일수",
        "unit": "명, 일",
        "cypher": (
            "MATCH (m:Member)-[:BELONGS_TO]->(t:MembershipTier)\n"
            "WHERE m.churn_risk >= $threshold\n"
            "RETURN t.name_en AS tier, count(m) AS at_risk_members,\n"
            "       avg(m.recency_days) AS recency_days_avg\n"
            "ORDER BY at_risk_members DESC"
        ),
        "params": [{
            "name": "threshold", "type": "number", "required": False, "default": 0.7,
            "description": "이탈 위험 점수 기준 (0과 1 사이)", "example": 0.7,
        }],
        "keywords": ["이탈", "churn", "위험", "휴면"],
    },
    {
        "id": "category_sales",
        "name": "카테고리별 거래 금액",
        "description": "회원 거래를 상품 카테고리로 묶은 거래 수와 금액 합계, 금액이 큰 순서",
        "unit": "건, 원",
        "cypher": (
            "MATCH (tx:Transaction)-[:OF_PRODUCT]->(p:Product)-[:IN_CATEGORY]->(c:Category)\n"
            "RETURN c.gs1_brick_code AS brick_code, c.retail_category_ko AS category,\n"
            "       count(tx) AS transactions, sum(tx.amount_krw) AS sales_krw\n"
            "ORDER BY sales_krw DESC\n"
            "LIMIT $top"
        ),
        "params": [{
            "name": "top", "type": "integer", "required": False, "default": 10,
            "description": "상위 몇 개 카테고리까지 볼지 (최대 100)", "example": 10,
        }],
        "keywords": ["매출", "거래", "카테고리", "판매"],
    },
    {
        "id": "brand_review_rating",
        "name": "브랜드 리뷰 평점",
        "description": "브랜드 하나의 상품에 달린 리뷰 수와 평균 평점",
        "unit": "건, 점",
        "cypher": (
            "MATCH (r:Review)-[:ABOUT]->(p:Product)-[:BY_BRAND]->(b:Brand {brand_id: $brand_id})\n"
            "RETURN b.brand_id AS brand_id, b.name_ko AS brand,\n"
            "       count(r) AS reviews, avg(r.rating) AS rating_avg"
        ),
        "params": [{"name": "brand_id", "description": "브랜드 id", "example": "brn_001"}],
        "keywords": ["리뷰", "평점", "브랜드", "만족도"],
    },
    {
        "id": "campaign_response_rate",
        "name": "캠페인 응답률",
        "description": "캠페인 하나가 회원에게 도달한 접점 수와 그중 응답한 수",
        "unit": "건, 비율",
        "cypher": (
            "MATCH (tp:Touchpoint)-[:FROM_CAMPAIGN]->(c:Campaign {campaign_id: $campaign_id})\n"
            "WITH c, count(tp) AS touchpoints,\n"
            "     sum(CASE WHEN tp.responded THEN 1 ELSE 0 END) AS responded\n"
            "RETURN c.campaign_id AS campaign_id, c.name_ko AS campaign, touchpoints, responded,\n"
            "       toFloat(responded) / touchpoints AS response_rate"
        ),
        "params": [{"name": "campaign_id", "description": "캠페인 id", "example": "cmp_001"}],
        "keywords": ["캠페인", "응답률", "접점", "마케팅"],
    },
    {
        "id": "warehouse_stock",
        "name": "물류센터 재고 수준",
        "description": "물류센터 한 곳이 보유한 SKU 수, 재고 팔레트 합계, 평균 재고 일수",
        "unit": "개, 팔레트, 일",
        "cypher": (
            "MATCH (i:Inventory)-[:HELD_AT]->(w:Warehouse {wh_id: $wh_id})\n"
            "RETURN w.wh_id AS wh_id, w.name_ko AS warehouse, count(i) AS skus,\n"
            "       sum(i.on_hand_pallets) AS on_hand_pallets, avg(i.days_of_cover) AS days_of_cover_avg"
        ),
        "params": [{"name": "wh_id", "description": "물류센터 id", "example": "wh_001"}],
        "keywords": ["재고", "물류센터", "창고", "재고 일수"],
    },
    {
        "id": "shipment_status_by_carrier",
        "name": "운송사별 출하 상태",
        "description": "운송사마다 출하를 상태(배송 완료, 운송 중, 지연, 예외)별로 센 값",
        "unit": "건",
        "cypher": (
            "MATCH (s:Shipment)-[:CARRIED_BY]->(c:Carrier)\n"
            "RETURN c.name_ko AS carrier, s.status AS status, count(s) AS shipments\n"
            "ORDER BY carrier, shipments DESC"
        ),
        "params": [],
        "keywords": ["출하", "배송", "지연", "운송사"],
    },
    {
        "id": "ingredient_product_count",
        "name": "성분 포함 상품 수",
        "description": "성분 하나를 포함한 상품 수와 그 상품들의 평균 가격",
        "unit": "개, 원",
        "cypher": (
            "MATCH (p:Product)-[:HAS_INGREDIENT]->(i:Ingredient {ingredient_id: $ingredient_id})\n"
            "RETURN i.ingredient_id AS ingredient_id, i.name_ko AS ingredient,\n"
            "       count(p) AS products, avg(p.price_krw) AS price_avg_krw"
        ),
        "params": [{
            "name": "ingredient_id", "description": "성분 id (INCI 또는 FoodOn)",
            "example": "inci:niacinamide",
        }],
        "keywords": ["성분", "원료", "INCI", "상품 수"],
    },
]


def seeds() -> List[Tuple[str, Doc]]:
    out: List[Tuple[str, Doc]] = []
    for raw in _SEEDS:
        params = [MetricParam(**p).model_dump() for p in raw["params"]]
        out.append((raw["id"], {
            **raw,
            "params": params,
            "version": 1,
            "owner": "system",
            "builtin": True,
            "created_at": "2026-12-15T00:00:00Z",
            "updated_at": "2026-12-15T00:00:00Z",
        }))
    return out


def _store():
    store = get_store()
    store.seed(KIND, seeds(), SEED_VERSION)
    return store


# ─── validation ─────────────────────────────────────────────────────────────

def problems(definition: MetricInput) -> List[str]:
    """Why this definition cannot be stored (empty: it can)."""
    report = cypher_guard.analyze(definition.cypher)
    out = cypher_guard.problems(report)
    if not report["labels"] and not report["empty"]:
        out.append("클래스를 하나 이상 지정해야 합니다 (예: MATCH (p:Product))")

    declared = [p.name for p in definition.params]
    used = report["params"]
    if len(set(declared)) != len(declared):
        out.append("매개변수 이름이 중복됩니다")
    for name in used:
        if name not in declared:
            out.append(f"Cypher가 쓰는 ${name}이 매개변수 목록에 없습니다")
    for name in declared:
        if name not in used:
            out.append(f"매개변수 {name}을 Cypher가 쓰지 않습니다")
    for p in definition.params:
        if p.default is not None:
            try:
                _coerce(p, p.default)
            except ValueError as e:
                out.append(f"{p.name} 기본값: {e}")
    return out


def _coerce(param: MetricParam, value: Any) -> Scalar:
    if isinstance(value, bool):
        raise ValueError("참, 거짓 값은 받지 않습니다")
    if param.type == "string":
        text = str(value)
        if not text or len(text) > PARAM_VALUE_MAX:
            raise ValueError(f"1자 이상 {PARAM_VALUE_MAX}자 이하여야 합니다")
        return text
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError("숫자가 아닙니다") from None
    if number != number or number in (float("inf"), float("-inf")):
        raise ValueError("숫자가 아닙니다")
    if param.type == "integer":
        if number != int(number):
            raise ValueError("정수가 아닙니다")
        return int(number)
    return number


def bind(definition: Doc, raw: Optional[Dict[str, Any]]) -> Dict[str, Scalar]:
    """Values for the declared params from caller input (defaults applied,
    types coerced). Raises `InvalidDefinition` listing every problem."""
    raw = dict(raw or {})
    bound: Dict[str, Scalar] = {}
    issues: List[str] = []
    for spec in definition.get("params", []):
        p = MetricParam(**spec)
        value = raw.pop(p.name, None)
        if value is None or value == "":
            value = p.default
        if value is None:
            if p.required:
                issues.append(f"{p.name} 값이 필요합니다")
            continue
        try:
            bound[p.name] = _coerce(p, value)
        except ValueError as e:
            issues.append(f"{p.name}: {e}")
    for name in raw:
        issues.append(f"정의에 없는 매개변수입니다: {name}")
    if issues:
        raise InvalidDefinition(issues)
    return bound


# ─── CRUD ───────────────────────────────────────────────────────────────────

def _public(doc: Doc) -> Doc:
    """A stored definition plus what is derived from it at read time."""
    return {**doc, "check": cypher_guard.analyze(doc.get("cypher", ""))}


def backend() -> str:
    return _store().backend


def list_metrics() -> List[Doc]:
    return [_public(d) for d in _store().list(KIND)]


def get_metric(metric_id: str) -> Doc:
    doc = _store().get(KIND, metric_id)
    if doc is None:
        raise NotFound(metric_id)
    return _public(doc)


def create_metric(definition: MetricCreate, actor: str) -> Doc:
    issues = problems(definition)
    if issues:
        raise InvalidDefinition(issues)
    stamp = defs.now()
    doc: Doc = {
        **definition.model_dump(),
        "version": 1,
        "owner": actor,
        "builtin": False,
        "created_at": stamp,
        "updated_at": stamp,
    }
    try:
        return _public(_store().create(KIND, definition.id, doc))
    except AlreadyExists:
        raise InvalidDefinition([f"이미 있는 id입니다: {definition.id}"]) from None


def update_metric(metric_id: str, definition: MetricUpdate, actor: str) -> Doc:
    issues = problems(definition)
    if issues:
        raise InvalidDefinition(issues)

    def apply(current: Doc) -> Doc:
        if defs.owned_by_someone_else(current, actor):
            raise Forbidden("다른 사용자가 만든 지표는 만든 사람만 수정할 수 있습니다")
        if int(current.get("version", 1)) != definition.version:
            raise VersionConflict(int(current.get("version", 1)))
        return {
            **current,
            **definition.model_dump(exclude={"version"}),
            "version": definition.version + 1,
            "updated_at": defs.now(),
            "updated_by": actor,
        }

    return _public(_store().mutate(KIND, metric_id, apply))


def delete_metric(metric_id: str, actor: str) -> bool:
    """Delete a metric its owner created. A seeded metric is never deleted: the
    seed is written once, so it would be gone for everyone and not come back."""
    doc = _store().get(KIND, metric_id)
    if doc is None:
        return False
    if doc.get("builtin"):
        raise Forbidden("기본 제공 지표는 삭제할 수 없습니다")
    if defs.owned_by_someone_else(doc, actor):
        raise Forbidden("다른 사용자가 만든 지표는 만든 사람만 삭제할 수 있습니다")
    return _store().delete(KIND, metric_id)


# ─── search and run ─────────────────────────────────────────────────────────

_TOKEN = re.compile(r"[0-9A-Za-z가-힣_\-]{2,}")


def _class_names(labels: List[str]) -> List[str]:
    out: List[str] = []
    for label in labels:
        out.append(label)
        spec = registry.node(label)
        if spec is not None:
            out.append(spec.ko)
    return out


def _score(query: str, doc: Doc) -> int:
    """How well a question matches a metric. Korean has no word boundaries a
    regex can trust ("회원의"), so a term counts when it is inside the question
    or a question token is inside the metric's text."""
    q = query.lower()
    strong = [doc["id"], doc["name"], *doc.get("keywords", [])]
    weak = [doc.get("description", ""), *_class_names(doc["check"]["labels"])]
    score = 0
    for text in strong:
        for term in _TOKEN.findall(text.lower()):
            if term in q:
                score += 3
    for text in weak:
        for term in _TOKEN.findall(text.lower()):
            if term in q:
                score += 1
    haystack = " ".join(strong + weak).lower()
    for token in set(_TOKEN.findall(q)):
        if token in haystack:
            score += 1
    return score


def _summary(doc: Doc) -> Doc:
    """The contract of a metric: what it is and what it takes. No Cypher."""
    return {
        "id": doc["id"],
        "name": doc["name"],
        "description": doc.get("description", ""),
        "unit": doc.get("unit", ""),
        "version": doc.get("version", 1),
        "params": [
            {k: p.get(k) for k in ("name", "type", "required", "default", "description", "example")}
            for p in doc.get("params", [])
        ],
    }


def search_metrics(query: str, limit: int = 5) -> List[Doc]:
    """Metrics that fit a question, best first. An empty question lists them all."""
    docs = list_metrics()
    query = (query or "").strip()
    if not query:
        return [_summary(d) for d in docs][:20]
    scored = sorted(((_score(query, d), d) for d in docs), key=lambda sd: (-sd[0], sd[1]["id"]))
    return [{**_summary(d), "score": s} for s, d in scored if s > 0][:limit]


def run_metric(metric_id: str, raw_params: Optional[Dict[str, Any]] = None) -> Doc:
    """Run a stored metric. `status` is `ok`, `graph_unavailable` (the graph
    could not be asked, so no figure is implied) or `query_error` (Neptune
    refused the query)."""
    doc = get_metric(metric_id)
    bound = bind(doc, raw_params)
    out: Doc = {
        "metric_id": doc["id"],
        "name": doc["name"],
        "unit": doc.get("unit", ""),
        "version": doc.get("version", 1),
        "params": bound,
        "columns": [],
        "rows": [],
        "row_count": 0,
    }
    try:
        result = cypher_guard.run_readonly(doc["cypher"], bound)
    except (cypher_guard.ReadOnlyViolation, cypher_guard.QueryError) as e:
        return {**out, "status": "query_error", "error": str(e)}
    except cypher_guard.GraphUnavailable:
        return {
            **out,
            "status": "graph_unavailable",
            "note": "그래프에 연결하지 못해 값을 계산하지 않았습니다",
        }
    rows = result["results"]
    columns = list(rows[0].keys()) if rows and isinstance(rows[0], dict) else []
    return {
        **out,
        "status": "ok",
        "columns": columns,
        "rows": rows,
        "row_count": result["row_count"],
        "truncated": bool(result.get("truncated")),
        "latency_ms": result["latency_ms"],
    }
