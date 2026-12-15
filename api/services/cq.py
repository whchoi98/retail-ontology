"""Competency questions (CQ): the questions the ontology has to be able to
answer, kept as shared, verifiable records instead of a list in a document.

One CQ goes through a cycle:

* define  — the question, who asks it, a verification query and what its
            result must look like (`Expectation`)
* share   — `draft → review → approved`, with comments; reviewing is open to
            everyone who can reach the page
* verify  — in two stages. *Ontology*: the query may only name classes,
            relationships and properties the registry declares (static, no
            graph). *Data*: the query is run read-only and the result is held
            against the expectation

A CQ may be saved before the ontology can answer it: that is what a
requirement is. The names it needs and the registry lacks show up as gaps
(`coverage()`), which is how a CQ drives the next change to the ontology.

The link between a CQ and the ontology is the query: the classes and
relationships it names are read out of it (`ontology/cypher_refs.py`).
"""
from __future__ import annotations

import json
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Annotated, Any, Dict, List, Literal, Optional, Tuple, Union

from pydantic import BaseModel, Field

from api.services import cypher_guard
from api.services import definitions as defs
from api.services.definitions import Doc, InvalidDefinition, VersionConflict
from api.services.store import AlreadyExists, Forbidden, NotFound, get_store
from ontology import registry

KIND = "cq"
SEED_VERSION = 1
RUNS_KEPT = 20
COMMENTS_KEPT = 200
SAMPLE_ROWS = 3
SAMPLE_MAX_BYTES = 1500
ID_PATTERN = r"^CQ-\d{4,6}$"

# Who asks. Not the shopper `Persona` class of the ontology: the job of the
# person who needs the answer.
Role = Literal["md", "marketing", "logistics", "safety", "data"]
Status = Literal["draft", "review", "approved", "retired"]
Scalar = Union[str, int, float]

# What may follow what. Editing an approved CQ sends it back to review (update_cq).
TRANSITIONS: Dict[str, Tuple[str, ...]] = {
    "draft": ("review", "retired"),
    "review": ("approved", "draft", "retired"),
    "approved": ("review", "retired"),
    "retired": ("draft",),
}


class Expectation(BaseModel):
    """What the verification query's result must look like for the CQ to pass."""

    # min_rows: at least `value` rows. max_rows: at most `value` rows (0 means
    # "must not exist"). contains: some returned value contains `text`.
    kind: Literal["min_rows", "max_rows", "contains"] = "min_rows"
    value: int = Field(1, ge=0, le=cypher_guard.MAX_ROWS)
    text: str = Field("", max_length=200)


class CqInput(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    role: Optional[Role] = None
    cypher: str = Field("", max_length=4000)
    params: Dict[str, Scalar] = Field(default_factory=dict, max_length=8)
    expectation: Expectation = Field(default_factory=Expectation)
    # Concepts the question needs and the ontology does not have yet.
    gaps: List[Annotated[str, Field(min_length=1, max_length=80)]] = Field(default_factory=list, max_length=12)


class CqUpdate(CqInput):
    version: int = Field(ge=1)


# ─── built-in CQs ───────────────────────────────────────────────────────────
# Like the metrics, these queries are checked by tests/test_graph_contract.py
# against the registry.

_SEEDS: List[Dict[str, Any]] = [
    {
        "id": "CQ-0001",
        "question": "이 상품에는 어떤 성분이 들어 있고 각 성분은 어느 표준에 속하는가?",
        "role": "md",
        "cypher": (
            "MATCH (p:Product {sku_id: $sku_id})-[:HAS_INGREDIENT]->(i:Ingredient)\n"
            "RETURN i.ingredient_id AS ingredient_id, i.name_ko AS ingredient, i.standard AS standard"
        ),
        "params": {"sku_id": "prd_0001"},
        "status": "approved",
    },
    {
        "id": "CQ-0002",
        "question": "임산부가 피해야 하는 성분이 들어간 상품은 무엇인가?",
        "role": "safety",
        "cypher": (
            "MATCH (c:Concern {concern_id: $concern_id})-[:AVOIDS_INGREDIENT]->(i:Ingredient)"
            "<-[:HAS_INGREDIENT]-(p:Product)\n"
            "RETURN p.sku_id AS sku_id, p.name_ko AS product, i.ingredient_id AS ingredient_id\n"
            "LIMIT 20"
        ),
        "params": {"concern_id": "con_16"},
        "status": "approved",
    },
    {
        "id": "CQ-0003",
        "question": "관심사를 겨냥한 상품에 그 관심사가 피하는 성분이 들어 있지 않은가?",
        "role": "safety",
        "cypher": (
            "MATCH (p:Product)-[:TARGETS_CONCERN]->(c:Concern {concern_id: $concern_id})"
            "-[:AVOIDS_INGREDIENT]->(i:Ingredient)<-[:HAS_INGREDIENT]-(p)\n"
            "RETURN p.sku_id AS sku_id, p.name_ko AS product, i.ingredient_id AS ingredient_id"
        ),
        "params": {"concern_id": "con_01"},
        # A rule, not a lookup: a row here is a product that contradicts its own claim.
        "expectation": {"kind": "max_rows", "value": 0},
        "status": "review",
    },
    {
        "id": "CQ-0004",
        "question": "이 페르소나에 속한 회원은 등급별로 몇 명인가?",
        "role": "marketing",
        "cypher": (
            "MATCH (m:Member)-[:MATCHES_PERSONA]->(per:Persona {persona_id: $persona_id})\n"
            "MATCH (m)-[:BELONGS_TO]->(t:MembershipTier)\n"
            "RETURN t.name_en AS tier, count(m) AS members\n"
            "ORDER BY members DESC"
        ),
        "params": {"persona_id": "per_sensitive_skin"},
        "status": "approved",
    },
    {
        "id": "CQ-0005",
        "question": "이 캠페인은 어떤 페르소나를 겨냥했고 응답한 회원은 몇 명인가?",
        "role": "marketing",
        "cypher": (
            "MATCH (c:Campaign {campaign_id: $campaign_id})-[:TARGETS]->(per:Persona)\n"
            "MATCH (m:Member)-[:HAS_TOUCHPOINT]->(tp:Touchpoint)-[:FROM_CAMPAIGN]->(c)\n"
            "WHERE tp.responded = true\n"
            "RETURN per.persona_id AS persona_id, per.label_ko AS persona,\n"
            "       count(DISTINCT m) AS responded_members"
        ),
        "params": {"campaign_id": "cmp_002"},
        "status": "approved",
    },
    {
        "id": "CQ-0006",
        "question": "이 물류센터에서 재고 일수가 7일 미만인 상품은 무엇인가?",
        "role": "logistics",
        "cypher": (
            "MATCH (i:Inventory)-[:HELD_AT]->(w:Warehouse {wh_id: $wh_id})\n"
            "MATCH (i)-[:OF_SKU]->(p:Product)\n"
            "WHERE i.days_of_cover < 7\n"
            "RETURN p.sku_id AS sku_id, p.name_ko AS product,\n"
            "       i.on_hand_pallets AS on_hand_pallets, i.days_of_cover AS days_of_cover\n"
            "ORDER BY days_of_cover"
        ),
        "params": {"wh_id": "wh_018"},
        "status": "approved",
    },
    {
        "id": "CQ-0007",
        "question": "지연된 출하는 어느 구간과 운송사에서 많이 발생했는가?",
        "role": "logistics",
        "cypher": (
            "MATCH (s:Shipment)-[:VIA]->(r:Route)-[:FROM]->(a:Warehouse)\n"
            "MATCH (r)-[:TO]->(b:Warehouse)\n"
            "MATCH (s)-[:CARRIED_BY]->(c:Carrier)\n"
            "WHERE s.status = 'delayed'\n"
            "RETURN a.name_ko AS origin, b.name_ko AS destination, c.name_ko AS carrier,\n"
            "       count(s) AS delayed_shipments\n"
            "ORDER BY delayed_shipments DESC\n"
            "LIMIT 20"
        ),
        "params": {},
        "status": "approved",
    },
    {
        "id": "CQ-0008",
        "question": "이벤트가 영향을 주는 카테고리의 상품은 어느 채널에서 판매되는가?",
        "role": "md",
        "cypher": (
            "MATCH (e:Event {event_id: $event_id})-[:AFFECTS_CATEGORY]->(c:Category)"
            "<-[:IN_CATEGORY]-(p:Product)-[:AVAILABLE_IN]->(ch:Channel)\n"
            "RETURN c.gs1_brick_code AS brick_code, ch.name_ko AS channel,\n"
            "       count(DISTINCT p) AS products\n"
            "ORDER BY products DESC"
        ),
        "params": {"event_id": "ev_seol_2026"},
        "status": "review",
    },
    {
        "id": "CQ-0009",
        "question": "회원의 외부 소비가 큰 업종은 무엇인가?",
        "role": "marketing",
        "cypher": (
            "MATCH (m:Member)-[s:HAS_CATEGORY_SPEND {period: $period}]->(i:IndustryCategory)\n"
            "RETURN i.industry_id AS industry_id, i.name_ko AS industry,\n"
            "       count(m) AS members, sum(s.amount_krw) AS external_spend_krw\n"
            "ORDER BY external_spend_krw DESC"
        ),
        "params": {"period": "2026-Q1"},
        "status": "approved",
    },
    {
        "id": "CQ-0010",
        "question": "반품이 많은 상품은 어느 제조사의 것인가?",
        "role": "md",
        "cypher": "",
        "params": {},
        # The ontology has no return or refund record: this question is a requirement.
        "gaps": ["반품 (Return)"],
        "status": "draft",
    },
]


def seeds() -> List[Tuple[str, Doc]]:
    stamp = "2026-12-15T00:00:00Z"
    out: List[Tuple[str, Doc]] = []
    for raw in _SEEDS:
        body = CqInput(**{k: v for k, v in raw.items() if k not in ("id", "status")}).model_dump()
        out.append((raw["id"], {
            "id": raw["id"],
            **body,
            "status": raw["status"],
            "version": 1,
            "owner": "system",
            "builtin": True,
            "created_at": stamp,
            "updated_at": stamp,
            "comments": [],
            "runs": [],
        }))
    return out


def _store():
    store = get_store()
    store.seed(KIND, seeds(), SEED_VERSION)
    return store


def backend() -> str:
    return _store().backend


# ─── validation ─────────────────────────────────────────────────────────────

def problems(definition: CqInput) -> List[str]:
    """Why this CQ cannot be stored. Names the ontology lacks are not a reason
    (a CQ may run ahead of the ontology), but anything that is not a plain read
    always is."""
    out: List[str] = []
    # The gateway reads at most MAX_ROWS rows, so "at most MAX_ROWS" could not
    # tell exactly that many from more. Checked with or without a query: the
    # query may be added later, the bound is stored now.
    if (
        definition.expectation.kind == "max_rows"
        and definition.expectation.value >= cypher_guard.MAX_ROWS
    ):
        out.append(
            f"'행 수 이하' 기대값은 {cypher_guard.MAX_ROWS - 1} 이하여야 합니다 "
            f"(검증은 {cypher_guard.MAX_ROWS}행까지만 읽습니다)"
        )
    if definition.expectation.kind == "contains" and not definition.expectation.text.strip():
        out.append("'값 포함' 기대 조건에는 찾을 문자열이 필요합니다")
    cypher = definition.cypher.strip()
    if not cypher:
        if definition.params:
            out.append("검증 질의가 없으면 매개변수 값을 둘 수 없습니다")
        return out
    report = cypher_guard.analyze(cypher)
    if not report["read_only"]:
        out.append(f"읽기 전용 질의만 저장합니다: {report['blocked_clause']} 사용 불가")
    for name in report["params"]:
        if name not in definition.params:
            out.append(f"검증 질의가 쓰는 ${name}의 값이 없습니다")
    for name in definition.params:
        if name not in report["params"]:
            out.append(f"매개변수 {name}을 검증 질의가 쓰지 않습니다")
    return out


def _public(doc: Doc) -> Doc:
    """A stored CQ plus what is derived at read time: the ontology check on its
    query and the most recent verification run."""
    runs = doc.get("runs") or []
    return {
        **doc,
        "check": cypher_guard.analyze(doc.get("cypher", "")),
        "last_run": runs[0] if runs else None,
    }


# ─── CRUD ───────────────────────────────────────────────────────────────────

_ID = re.compile(r"^CQ-(\d{4,})$")


def list_cqs() -> List[Doc]:
    return [_public(d) for d in _store().list(KIND)]


def get_cq(cq_id: str) -> Doc:
    doc = _store().get(KIND, cq_id)
    if doc is None:
        raise NotFound(cq_id)
    return _public(doc)


def create_cq(definition: CqInput, actor: str) -> Doc:
    issues = problems(definition)
    if issues:
        raise InvalidDefinition(issues)
    store = _store()
    stamp = defs.now()
    body: Doc = {
        **definition.model_dump(),
        "status": "draft",
        "version": 1,
        "owner": actor,
        "builtin": False,
        "created_at": stamp,
        "updated_at": stamp,
        "comments": [],
        "runs": [],
    }
    # Ids are sequential for people to say out loud; two tasks can pick the same
    # next number, so the insert decides and the loser takes the following one.
    taken = [int(m.group(1)) for m in (_ID.match(d["id"]) for d in store.list(KIND)) if m]
    number = max(taken, default=0) + 1
    for _ in range(20):
        cq_id = f"CQ-{number:04d}"
        try:
            return _public(store.create(KIND, cq_id, {**body, "id": cq_id}))
        except AlreadyExists:
            number += 1
    raise RuntimeError("could not allocate a CQ id")


def update_cq(cq_id: str, definition: CqUpdate, actor: str) -> Doc:
    issues = problems(definition)
    if issues:
        raise InvalidDefinition(issues)

    def apply(current: Doc) -> Doc:
        if defs.owned_by_someone_else(current, actor):
            raise Forbidden("다른 사용자가 만든 질문의 정의는 만든 사람만 수정할 수 있습니다")
        if int(current.get("version", 1)) != definition.version:
            raise VersionConflict(int(current.get("version", 1)))
        fields = definition.model_dump(exclude={"version"})
        changed = any(
            current.get(k) != fields[k] for k in ("question", "cypher", "params", "expectation")
        )
        updated = {
            **current,
            **fields,
            "version": definition.version + 1,
            "updated_at": defs.now(),
            "updated_by": actor,
        }
        # A run belongs to the query and expectation it ran with: kept, it would
        # show the edited query as verified and feed the approval gate.
        if any(current.get(k) != fields[k] for k in ("cypher", "params", "expectation")):
            updated["runs"] = []
        # What was approved is no longer what is stored.
        if changed and current.get("status") == "approved":
            updated["status"] = "review"
            updated["comments"] = _with_comment(
                current, actor, "승인 후 내용이 바뀌어 다시 검토합니다", kind="status", to="review",
            )
        return updated

    return _public(_store().mutate(KIND, cq_id, apply))


def delete_cq(cq_id: str, actor: str) -> bool:
    """Delete a CQ its owner wrote. A seeded CQ is never deleted (the seed is
    written once and would not come back); retire it instead."""
    doc = _store().get(KIND, cq_id)
    if doc is None:
        return False
    if doc.get("builtin"):
        raise Forbidden("기본 제공 질문은 삭제할 수 없습니다. 폐기 상태로 바꾸세요")
    if defs.owned_by_someone_else(doc, actor):
        raise Forbidden("다른 사용자가 만든 질문은 만든 사람만 삭제할 수 있습니다")
    return _store().delete(KIND, cq_id)


# ─── share: status, comments ────────────────────────────────────────────────

def _with_comment(doc: Doc, actor: str, text: str, *, kind: str = "comment", to: str = "") -> List[Doc]:
    entry: Doc = {"by": actor, "at": defs.now(), "text": text, "kind": kind}
    if to:
        entry["to"] = to
    return [*(doc.get("comments") or []), entry][-COMMENTS_KEPT:]


def add_comment(cq_id: str, text: str, actor: str) -> Doc:
    def apply(current: Doc) -> Doc:
        return {**current, "comments": _with_comment(current, actor, text)}

    return _public(_store().mutate(KIND, cq_id, apply))


def set_status(cq_id: str, to: str, actor: str, note: str = "") -> Doc:
    def apply(current: Doc) -> Doc:
        status = current.get("status", "draft")
        if to not in TRANSITIONS.get(status, ()):
            raise InvalidDefinition([f"{status} 상태에서 {to} 상태로 바꿀 수 없습니다"])
        if to in ("review", "approved"):
            report = cypher_guard.analyze(current.get("cypher", ""))
            if report["empty"]:
                raise InvalidDefinition(["검증 질의가 없는 질문은 검토나 승인으로 넘길 수 없습니다"])
            if to == "approved":
                if not report["ok"]:
                    raise InvalidDefinition(["온톨로지 검사를 통과하지 못한 질문은 승인할 수 없습니다"])
                runs = current.get("runs") or []
                if runs and runs[0]["status"] in ("fail", "error"):
                    raise InvalidDefinition(["마지막 검증이 실패한 질문은 승인할 수 없습니다"])
        updated = {**current, "status": to, "updated_at": defs.now()}
        updated["comments"] = _with_comment(current, actor, note, kind="status", to=to)
        if to == "approved":
            updated["approved_by"] = actor
        return updated

    return _public(_store().mutate(KIND, cq_id, apply))


# ─── verify ─────────────────────────────────────────────────────────────────

def _sample(rows: List[Any]) -> List[Any]:
    kept: List[Any] = []
    used = 0
    for row in rows[:SAMPLE_ROWS]:
        size = len(json.dumps(row, ensure_ascii=False, default=str).encode("utf-8"))
        if used + size > SAMPLE_MAX_BYTES:
            break
        kept.append(row)
        used += size
    return kept


def _judge(expectation: Doc, rows: List[Any], count: int, truncated: bool) -> Tuple[str, str]:
    """`(status, detail)` for a result of `count` rows.

    `rows` holds fewer than `count` when the result was cut at the gateway's
    size cap. Row counts are judged on `count`; a text search that misses on a
    cut result proves nothing and is `skipped`, not a fail.
    """
    kind = expectation.get("kind", "min_rows")
    value = int(expectation.get("value", 1))
    if kind == "max_rows":
        return ("pass" if count <= value else "fail"), f"{count}행 (기대: {value}행 이하)"
    if kind == "contains":
        text = str(expectation.get("text", ""))
        needle = text.lower()
        hit = any(
            needle in str(v).lower() for row in rows if isinstance(row, dict) for v in row.values()
        )
        if not hit and truncated:
            return (
                "skipped",
                f"결과가 잘려 {count}행 중 {len(rows)}행만 확인했습니다. 반환 열을 줄여 다시 검증하세요",
            )
        return ("pass" if hit else "fail"), f"{count}행, '{text}' {'포함' if hit else '없음'}"
    return ("pass" if count >= value else "fail"), f"{count}행 (기대: {value}행 이상)"


def _verify(doc: Doc) -> Doc:
    """One verification run of a CQ, not yet stored.

    `status`: pass, fail, skipped (nothing could be concluded) or error.
    `stage` says where a fail came from: `ontology` (the query names something
    the registry lacks) or `data` (the graph answered and the result missed the
    expectation).
    """
    report = cypher_guard.analyze(doc.get("cypher", ""))
    if report["empty"]:
        return {"status": "skipped", "detail": "검증 질의가 없습니다"}
    if not report["read_only"]:
        return {"status": "error", "detail": f"읽기 전용이 아닌 구문: {report['blocked_clause']}"}
    if not report["ok"]:
        missing = (
            report["unknown_labels"] + report["unknown_rels"] + report["bad_patterns"]
            + report["unknown_props"] + report["unknown_rel_props"]
        )
        return {
            "status": "fail",
            "stage": "ontology",
            "detail": "온톨로지에 없는 이름: " + ", ".join(missing),
        }
    try:
        result = cypher_guard.run_readonly(doc["cypher"], doc.get("params") or {})
    except cypher_guard.GraphUnavailable:
        return {
            "status": "skipped",
            "stage": "data",
            "detail": "그래프에 연결하지 못해 데이터 검증을 건너뛰었습니다. 온톨로지 검사는 통과했습니다",
        }
    except (cypher_guard.QueryError, cypher_guard.ReadOnlyViolation) as e:
        return {"status": "error", "stage": "data", "detail": str(e)[:300]}
    rows = result["results"]
    truncated = bool(result.get("truncated"))
    # What the graph returned, not what survived the size cap.
    count = int(result.get("rows_returned_by_db", result["row_count"]))
    status, detail = _judge(doc.get("expectation") or {}, rows, count, truncated)
    return {
        "status": status,
        "stage": "data",
        "detail": detail,
        "row_count": count,
        "latency_ms": result["latency_ms"],
        "sample": _sample(rows),
    }


def run_cq(cq_id: str, actor: str) -> Doc:
    """Verify one CQ and keep the run in its history (newest first)."""
    doc = _store().get(KIND, cq_id)
    if doc is None:
        raise NotFound(cq_id)
    run = {"at": defs.now(), "by": actor, **_verify(doc)}

    def apply(current: Doc) -> Doc:
        return {**current, "runs": [run, *(current.get("runs") or [])][:RUNS_KEPT]}

    return _public(_store().mutate(KIND, cq_id, apply))


def run_all(actor: str) -> Doc:
    """Verify every CQ that is not retired: the regression run after an
    ontology or data change."""
    ids = [d["id"] for d in _store().list(KIND) if d.get("status") != "retired"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        docs = list(pool.map(lambda cq_id: run_cq(cq_id, actor), ids))
    counts = {"pass": 0, "fail": 0, "skipped": 0, "error": 0}
    for d in docs:
        counts[d["last_run"]["status"]] += 1
    return {"total": len(docs), **counts, "cqs": docs}


# ─── CQ ↔ ontology coverage ─────────────────────────────────────────────────

def coverage() -> Doc:
    """Which classes and relationships the CQs exercise, which none does, and
    which concepts the CQs ask for that the ontology does not have."""
    live = [d for d in list_cqs() if d.get("status") != "retired"]
    by_label: Dict[str, List[str]] = {n.label: [] for n in registry.NODES}
    by_rel: Dict[str, List[str]] = {r: [] for r in registry.rel_types()}
    gaps: Dict[str, List[str]] = {}
    for d in live:
        check = d["check"]
        for label in check["labels"]:
            if label in by_label:
                by_label[label].append(d["id"])
        for rel in check["rels"]:
            if rel in by_rel:
                by_rel[rel].append(d["id"])
        for name in [*d.get("gaps", []), *check["unknown_labels"], *check["unknown_rels"]]:
            gaps.setdefault(name, []).append(d["id"])

    classes = [
        {"label": n.label, "ko": n.ko, "domain": n.domain, "entry": n.entry,
         "loaded": n.loaded, "cqs": by_label[n.label]}
        for n in registry.NODES
    ]
    relations = []
    for rel in registry.rel_types():
        rules = registry.edges_of(rel)
        relations.append({
            "rel": rel,
            "src": list(dict.fromkeys(e.src for e in rules)),
            "dst": list(dict.fromkeys(e.dst for e in rules)),
            "loaded": any(e.loaded for e in rules),
            "cqs": by_rel[rel],
        })
    return {
        "cq_count": len(live),
        "classes": classes,
        "relations": relations,
        "gaps": [{"name": k, "cqs": sorted(set(v))} for k, v in sorted(gaps.items())],
        "classes_covered": sum(1 for c in classes if c["cqs"]),
        "classes_total": len(classes),
        "relations_covered": sum(1 for r in relations if r["cqs"]),
        "relations_total": len(relations),
    }
