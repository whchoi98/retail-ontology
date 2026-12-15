"""From a competency question to the part of the ontology that answers it.

Given the question as text, propose the classes and relationships it needs, a
class to start the traversal from, a draft verification query, and the concepts
it asks for that the ontology does not have (`gaps`).

Two routes to the same shape of answer:

* the chat model (Sonnet 5.5, one tool call asked for in the system prompt:
  the model rejects a forced `toolChoice`, ADR-0014) reads the question
  against the registry's classes, properties and relationships
* a rule-based route, used when the model is unavailable, slow or answered
  twice without the tool: class names found in the question, joined along the
  shortest path through the registry's relationships

Either way the result is held against the registry before it is returned: a
name the registry does not declare is never shown as a class or relationship,
it becomes a gap; and the draft query gets the same static check a saved CQ
gets.

The question is the user's own text, so it passes the INPUT guardrail before
the model sees it, as a chat message does: when the guardrail intervenes, or
cannot be asked, the model is not called and the rule-based route answers.
"""
from __future__ import annotations

import logging
import re
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Any, Dict, List, Optional, Tuple

from api.aws_clients import bedrock_runtime, converse_params
from api.config import get_settings
from api.services import cypher_guard, guardrails, ontology_schema
from ontology import registry

log = logging.getLogger("retail.cq_suggest")

_MODEL_BUDGET_S = 25
_MODEL_ATTEMPTS = 2
_CALL_THE_TOOL = (
    "That reply was text. Call the `emit_mapping` tool now with that mapping, "
    "and write nothing else."
)
_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="cq-suggest")

Triple = Tuple[str, str, str]

# Words people use for a class, beyond its label. Longer terms are matched
# first, so "회원 등급" is not also read as "회원".
_ALIASES: Dict[str, Tuple[str, ...]] = {
    "Product": ("상품", "제품", "sku", "product"),
    "Brand": ("브랜드", "brand"),
    "Manufacturer": ("제조사", "제조업체", "manufacturer"),
    "Category": ("카테고리", "품목", "category"),
    "Ingredient": ("성분", "원료", "ingredient"),
    "Nutrient": ("영양소", "영양 성분", "nutrient"),
    "Persona": ("페르소나", "고객 유형", "persona"),
    "Concern": ("관심사", "효능", "피부 고민", "concern"),
    "Trend": ("트렌드", "유행", "trend"),
    "Review": ("리뷰", "후기", "평점", "review"),
    "Member": ("회원", "고객", "멤버", "member"),
    "MembershipTier": ("회원 등급", "회원등급", "멤버십 등급", "등급", "tier"),
    "Campaign": ("캠페인", "campaign"),
    "Touchpoint": ("접점", "터치포인트", "touchpoint"),
    "Transaction": ("거래", "구매", "주문", "매출", "transaction"),
    "Promotion": ("프로모션", "할인 행사", "promotion"),
    "IndustryCategory": ("산업 카테고리", "외부 소비", "업종", "industry"),
    "Channel": ("판매 채널", "채널", "판매처", "channel"),
    "Region": ("지역", "시도", "region"),
    "Warehouse": ("물류센터", "물류 센터", "창고", "warehouse"),
    "Carrier": ("운송사", "택배사", "carrier"),
    "Route": ("운송 구간", "구간", "노선", "route"),
    "Shipment": ("출하", "배송", "shipment"),
    "Inventory": ("재고 일수", "재고", "inventory", "stock"),
    "Event": ("이벤트", "명절", "시즌", "event"),
}

# Things retail questions ask about that this ontology does not model.
_KNOWN_GAPS: Dict[str, Tuple[str, ...]] = {
    "반품": ("반품", "환불", "return", "refund"),
    "매장": ("매장", "점포", "store"),
    "공급사": ("공급사", "협력사", "벤더", "supplier", "vendor"),
    "쿠폰": ("쿠폰", "coupon"),
    "장바구니": ("장바구니", "cart"),
    "가격 이력": ("가격 이력", "가격 변동", "price history"),
    "수요 예측": ("수요 예측", "수요", "forecast", "demand"),
    "결제 수단": ("결제 수단", "결제", "payment"),
    "직원": ("직원", "점원", "employee"),
}


def _var(label: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", label).lower()


def _find_terms(question: str, table: Dict[str, Tuple[str, ...]]) -> List[str]:
    """Keys of `table` whose terms occur in the question, in order of first
    mention. A span of text is claimed by the longest term that covers it."""
    text = question.lower()
    spans: List[Tuple[int, int, str]] = []
    terms = sorted(
        ((term, key) for key, ts in table.items() for term in ts), key=lambda tk: -len(tk[0])
    )
    for term, key in terms:
        # A Latin term must start a word and not run into more letters
        # ("store" is not in "restore").
        pattern = rf"(?<![a-z0-9]){re.escape(term)}(?![a-z])" if term.isascii() else re.escape(term)
        for m in re.finditer(pattern, text):
            if not any(s < m.end() and m.start() < e for s, e, _ in spans):
                spans.append((m.start(), m.end(), key))
    out: List[str] = []
    for _, _, key in sorted(spans):
        if key not in out:
            out.append(key)
    return out


def _neighbours() -> Dict[str, List[Tuple[str, Triple]]]:
    """label -> [(other label, (src, rel, dst))] over every registry
    relationship, usable in both directions. Loaded relationships come first,
    so a path of equal length prefers what the graph holds."""
    adj: Dict[str, List[Tuple[str, Triple]]] = {n.label: [] for n in registry.NODES}
    for e in sorted(registry.EDGES, key=lambda e: not e.loaded):
        adj[e.src].append((e.dst, e.triple))
        adj[e.dst].append((e.src, e.triple))
    return adj


def connect(labels: List[str]) -> List[Triple]:
    """Directed `(src, rel, dst)` relationships that join the given classes
    into one connected pattern: each class is attached to what is already
    joined by the shortest path through the registry. Classes on the way are
    pulled in."""
    if not labels:
        return []
    adj = _neighbours()
    joined = [labels[0]]
    triples: List[Triple] = []
    for target in labels[1:]:
        if target in joined:
            continue
        # BFS from everything joined so far to `target`.
        prev: Dict[str, Optional[Tuple[str, Triple]]] = {lbl: None for lbl in joined}
        queue = deque(joined)
        while queue and target not in prev:
            here = queue.popleft()
            for other, triple in adj[here]:
                if other not in prev:
                    prev[other] = (here, triple)
                    queue.append(other)
        if target not in prev:
            joined.append(target)  # no path: it stays a class on its own
            continue
        path: List[Triple] = []
        at = target
        while prev[at] is not None:
            at, triple = prev[at]  # type: ignore[misc]
            path.append(triple)
        for src, rel, dst in reversed(path):
            if (src, rel, dst) not in triples:
                triples.append((src, rel, dst))
            for lbl in (src, dst):
                if lbl not in joined:
                    joined.append(lbl)
    return triples


def draft_cypher(labels: List[str], triples: List[Triple]) -> str:
    """A read that walks the suggested pattern and returns each class's key."""
    if not labels:
        return ""
    lines: List[str] = []
    bound: List[str] = []

    def node(label: str) -> str:
        if label in bound:
            return f"({_var(label)})"
        bound.append(label)
        return f"({_var(label)}:{label})"

    for src, rel, dst in triples:
        left = node(src)
        lines.append(f"MATCH {left}-[:{rel}]->{node(dst)}")
    for label in labels:
        if label not in bound:
            lines.append(f"MATCH {node(label)}")
    returns = ", ".join(
        f"{_var(lbl)}.{registry.node(lbl).key} AS {_var(lbl)}_{registry.node(lbl).key}"
        for lbl in bound
    )
    lines.append(f"RETURN {returns}")
    lines.append("LIMIT 20")
    return "\n".join(lines)


def _entry(labels: List[str]) -> Optional[str]:
    return next((lbl for lbl in labels if registry.node(lbl).entry), None)


def _from_rules(question: str) -> Dict[str, Any]:
    named = _find_terms(question, _ALIASES)
    triples = connect(named)
    # Classes the join passes through are part of the mapping too.
    labels = list(dict.fromkeys([*named, *(end for s, _, d in triples for end in (s, d))]))
    return {
        "labels": labels,
        "triples": triples,
        "entry": _entry(labels),
        "gaps": _find_terms(question, _KNOWN_GAPS),
        "cypher": draft_cypher(labels, triples),
        "params": {},
        "reasons": {},
    }


# ─── model ──────────────────────────────────────────────────────────────────

# `analysis` comes first on purpose. At low effort Sonnet 5.5 often skips its
# thinking block and reasons in the reply text instead, then writes the tool
# call inside that text in a form Converse does not parse (stopReason
# `tool_use`, no `toolUse` block: two of three live calls on 2026-12-15). A
# field to reason in keeps the reasoning inside the call: 23 of 24 live calls
# returned the block. The field is not used after that.
_TOOL_SCHEMA = {
    "type": "object",
    "properties": {
        "analysis": {
            "type": "string",
            "description": "Two or three sentences of reasoning about the mapping, "
                           "written before the other fields.",
        },
        "classes": {
            "type": "array",
            "description": "Ontology classes the question needs, most central first.",
            "items": {
                "type": "object",
                "properties": {
                    "label": {"type": "string", "description": "Exact class label from the list"},
                    "reason": {
                        "type": "string",
                        "description": "한 문장, 한국어: 이 클래스가 필요한 이유",
                    },
                },
                "required": ["label", "reason"],
            },
        },
        "relations": {
            "type": "array",
            "description": "Relationship types the question needs (exact names from the schema).",
            "items": {"type": "string"},
        },
        "entry_class": {
            "type": "string",
            "description": "The class to start the traversal from (an entry class).",
        },
        "gaps": {
            "type": "array",
            "description": "한국어 명사. 질문에 필요한데 목록에 없는 개념 (없으면 빈 배열).",
            "items": {"type": "string"},
        },
        "cypher": {
            "type": "string",
            "description": "One read-only openCypher query that answers the question, "
                           "or an empty string if the schema cannot answer it.",
        },
        "params": {
            "type": "object",
            "description": "Example value for every $parameter the query uses.",
        },
    },
    "required": ["analysis", "classes", "relations", "entry_class", "gaps", "cypher", "params"],
}

_SYSTEM = (
    "You map competency questions for a Korean retail and consumer-goods ontology onto "
    "its classes and relationships. Use only the class labels, properties and relationship "
    "types you are given, spelled exactly. If the question needs a concept that is not "
    "listed, put it in `gaps` and do not invent a label for it.\n"
    "The query must be a read: MATCH / OPTIONAL MATCH / WHERE / WITH / RETURN / ORDER BY / "
    "LIMIT only, no CALL. Follow the relationship directions as written. Match a specific "
    "node by its key property through a $parameter and give an example value in `params`. "
    "Return named columns (`p.sku_id AS sku_id`), never whole nodes, and end with LIMIT 20 "
    "unless the query aggregates. If the listed schema cannot answer the question, return "
    "an empty `cypher` and say what is missing in `gaps`.\n"
    "Answer only by calling the `emit_mapping` tool, exactly once. Put your reasoning in "
    "its `analysis` field. Write no text before or after the tool call."
)

_ID_EXAMPLES = (
    "Example keys: Product sku_id prd_0001, Brand brand_id brn_001, Ingredient "
    "ingredient_id inci:niacinamide, Concern concern_id con_01, Persona persona_id "
    "per_sensitive_skin, Campaign campaign_id cmp_001, Warehouse wh_id wh_001, Event "
    "event_id ev_seol_2026, MembershipTier name_en Gold, HAS_CATEGORY_SPEND period 2026-Q1."
)


def _class_list() -> str:
    props = ontology_schema.queryable_properties()
    lines = []
    for n in registry.NODES:
        notes = [f"key {n.key}"]
        if n.entry:
            notes.append("entry class")
        if not n.loaded:
            notes.append("declared, no data loaded")
        names = ", ".join(sorted(props.get(n.label, ())))
        lines.append(f"- {n.label} ({n.ko}; {'; '.join(notes)}): {names}")
    return "\n".join(lines)


def _relation_list() -> str:
    lines = []
    for e in registry.EDGES:
        props = f" {{{', '.join(e.props)}}}" if e.props else ""
        note = "" if e.loaded else "  (declared, no data loaded)"
        lines.append(f"({e.src})-[:{e.rel}{props}]->({e.dst}){note}")
    return "\n".join(lines)


def _ask_model(question: str, role: Optional[str]) -> Dict[str, Any]:
    s = get_settings()
    asked_by = f" (asked by: {role})" if role else ""
    user = (
        f"## Classes and their properties\n{_class_list()}\n\n"
        f"## Relationships (direction as written)\n{_relation_list()}\n\n"
        f"{_ID_EXAMPLES}\n\n"
        f"## Competency question{asked_by}\n{question}"
    )
    messages: List[Dict[str, Any]] = [{"role": "user", "content": [{"text": user}]}]
    stop = None
    # The tool choice cannot be forced, so a reply without the call is possible.
    # One more ask (3 to 6 s each) fits the budget `suggest()` gives this route.
    for _ in range(_MODEL_ATTEMPTS):
        resp = bedrock_runtime().converse(
            modelId=s.bedrock_chat_model_id,
            messages=messages,
            system=[{"text": _SYSTEM}],
            toolConfig={
                "tools": [{
                    "toolSpec": {
                        "name": "emit_mapping",
                        "description": "Emit the ontology mapping for the competency question.",
                        "inputSchema": {"json": _TOOL_SCHEMA},
                    },
                }],
                "toolChoice": {"auto": {}},
            },
            # Room for adaptive thinking ahead of the tool call.
            **converse_params(s.bedrock_chat_model_id, max_tokens=4096, effort="low"),
        )
        content = resp.get("output", {}).get("message", {}).get("content", [])
        for block in content:
            tool_use = block.get("toolUse")
            if tool_use and tool_use.get("name") == "emit_mapping":
                return tool_use.get("input") or {}
        stop = resp.get("stopReason")
        log.info("cq suggest: reply without the tool call (stop=%r)", stop)
        said = [{"text": block["text"]} for block in content if block.get("text")]
        if said:
            # What it wrote is the mapping in prose. Asking for that as a call
            # brought the block back in 4 of 4 live cases; the same question
            # asked again from the start failed twice in a row once.
            messages = [
                messages[0],
                {"role": "assistant", "content": said},
                {"role": "user", "content": [{"text": _CALL_THE_TOOL}]},
            ]
    raise RuntimeError(f"no tool_use block in {_MODEL_ATTEMPTS} replies (stop={stop!r})")


class _Blocked(Exception):
    """The guardrail intervened on the question: the model is not called."""


class _Unscreened(Exception):
    """The guardrail could not be asked: the model is not called either."""


def _screen(question: str) -> None:
    """INPUT guardrail on the question. Raises `_Blocked` when it intervenes
    and `_Unscreened` when the check could not be made: text that was not
    screened does not reach the model (a chat message fails the same way)."""
    if not get_settings().bedrock_guardrail_id:
        return
    try:
        _, intervened = guardrails.apply(question, "INPUT")
    except Exception as e:  # noqa: BLE001
        log.warning("cq suggest: guardrail check failed (%s), rule-based suggestion", type(e).__name__)
        raise _Unscreened from e
    if intervened:
        log.warning("cq suggest: guardrail intervened")
        raise _Blocked


def _screened_ask(question: str, role: Optional[str]) -> Dict[str, Any]:
    _screen(question)
    return _ask_model(question, role)


def _scalar(value: Any) -> Any:
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, (int, float)):
        return value
    return str(value)[:200]


def _from_model(raw: Dict[str, Any]) -> Dict[str, Any]:
    """The model's answer with everything the registry does not declare moved
    to gaps."""
    known = set(registry.labels())
    rels = set(registry.rel_types())
    labels: List[str] = []
    reasons: Dict[str, str] = {}
    gaps = [str(g).strip()[:40] for g in raw.get("gaps") or [] if str(g).strip()]
    for item in raw.get("classes") or []:
        if not isinstance(item, dict):
            continue
        label = str(item.get("label", "")).strip()
        if label in known:
            if label not in labels:
                labels.append(label)
                reasons[label] = str(item.get("reason", ""))[:200]
        elif label and label not in gaps:
            gaps.append(label[:40])
    cypher = str(raw.get("cypher") or "").strip()[:4000]
    if cypher and cypher_guard.blocked_clause(cypher):
        cypher = ""  # a write is never offered as a draft
    report = cypher_guard.analyze(cypher)
    # The query is the link to the ontology: what it names is part of the suggestion.
    for label in report["labels"]:
        if label in known and label not in labels:
            labels.append(label)
    wanted = list(dict.fromkeys([*(str(r) for r in raw.get("relations") or []), *report["rels"]]))
    for rel in wanted:
        if rel not in rels and rel not in gaps:
            gaps.append(rel[:40])
    triples = [
        e.triple for e in registry.EDGES
        if e.rel in wanted and e.src in labels and e.dst in labels
    ]
    entry = str(raw.get("entry_class") or "")
    if entry not in labels or not registry.node(entry).entry:
        entry = _entry(labels) or ""
    params = raw.get("params") if isinstance(raw.get("params"), dict) else {}
    return {
        "labels": labels,
        "triples": list(dict.fromkeys(triples)),
        "entry": entry or None,
        "gaps": list(dict.fromkeys(gaps))[:12],
        "cypher": cypher,
        "params": {str(k): _scalar(v) for k, v in params.items() if k in report["params"]},
        "reasons": reasons,
    }


def suggest(question: str, role: Optional[str] = None) -> Dict[str, Any]:
    """Classes, relationships, entry class, gaps and a draft query for a CQ.

    `source` is `model` or `rules`; `check` is the registry check on the draft
    query; `guardrail_blocked` says the rules answered because the guardrail
    intervened on the question.
    """
    source = "model"
    blocked = False
    try:
        found = _from_model(_pool.submit(_screened_ask, question, role).result(_MODEL_BUDGET_S))
    except _Blocked:
        found, source, blocked = _from_rules(question), "rules", True
    except _Unscreened:
        found, source = _from_rules(question), "rules"
    except FutureTimeout:
        log.warning("cq suggest: model exceeded %ss, rule-based suggestion", _MODEL_BUDGET_S)
        found, source = _from_rules(question), "rules"
    except Exception as e:  # noqa: BLE001
        log.warning("cq suggest: model failed (%s), rule-based suggestion", type(e).__name__)
        found, source = _from_rules(question), "rules"
    if source == "model" and not found["labels"] and not found["gaps"]:
        found, source = _from_rules(question), "rules"

    classes = []
    for label in found["labels"]:
        spec = registry.node(label)
        classes.append({
            "label": label,
            "ko": spec.ko,
            "domain": spec.domain,
            "entry": spec.entry,
            "loaded": spec.loaded,
            "reason": found["reasons"].get(label, ""),
        })
    return {
        "question": question,
        "source": source,
        "guardrail_blocked": blocked,
        "classes": classes,
        "relations": [{"src": s, "rel": r, "dst": d} for s, r, d in found["triples"]],
        "entry_class": found["entry"],
        "gaps": found["gaps"],
        "cypher": found["cypher"],
        "params": found["params"],
        "check": cypher_guard.analyze(found["cypher"]),
    }
