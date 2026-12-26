"""
Conversational agent for Scenario B.

Implementation strategy — we use Bedrock Converse API with tool-use directly
rather than AgentCore Runtime; this gives explicit control over tool calls
displayed in the right-side log panel (spec § 4.2 wow moment).

Tools exposed to the model:
  - search.semantic       → reuses Scenario A pipeline
  - kb.retrieve           → Bedrock Knowledge Base
  - neptune.query         → openCypher subgraph fetch
  - memory.recall         → AgentCore Memory long-term
  - metric_search / metric_run → the metric store: the model picks a stored
    definition and its parameter values, it never writes Cypher (ADR-0019)
"""
from __future__ import annotations

import json
import time
from collections import deque
from threading import Lock
from typing import Any, Deque, Dict, Generator, List, Optional

from api.aws_clients import bedrock_runtime, converse_params
from api.config import get_settings
from api.services import guardrails, kb, memory, metrics, neptune, search
from api.services.definitions import InvalidDefinition
from api.services.store import NotFound, StoreUnavailable


# In-process tool-call trace ring buffer for /api/ops/trace.
# Per-API-instance only — with 2 ECS tasks behind ALB, trace queries land
# on whichever instance the ALB routed to. Adequate for a demo, not for
# durable observability.
_TRACE_BUF: Deque[Dict[str, Any]] = deque(maxlen=200)
_TRACE_LOCK = Lock()


def _push_trace(*, session_id: str, actor_id: str, tool: str, input_: Dict[str, Any]) -> None:
    with _TRACE_LOCK:
        _TRACE_BUF.append({
            "ts": time.time(),
            "session_id": session_id,
            "actor_id": actor_id,
            "tool": tool,
            "input": input_,
        })


def recent_traces(*, limit: int = 50, session_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Return up to `limit` most recent tool-call trace entries, newest first.
    Optional `session_id` filter narrows to a single chat session."""
    with _TRACE_LOCK:
        snapshot = list(_TRACE_BUF)
    if session_id:
        snapshot = [e for e in snapshot if e.get("session_id") == session_id]
    return list(reversed(snapshot))[:max(1, min(limit, 200))]

TOOL_SPECS = [
    {
        "toolSpec": {
            "name": "semantic_search",
            "description": "한국어 의미 검색. 상품/리뷰 SKU 후보를 반환.",
            "inputSchema": {"json": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "description": "검색어"},
                    "top_k": {"type": "integer", "default": 10},
                },
            }},
        }
    },
    {
        "toolSpec": {
            "name": "kb_lookup",
            "description": "Bedrock Knowledge Base에서 비정형 문서(매뉴얼/리뷰) 검색.",
            "inputSchema": {"json": {
                "type": "object",
                "required": ["query"],
                "properties": {"query": {"type": "string"}, "top_k": {"type": "integer", "default": 5}},
            }},
        }
    },
    {
        "toolSpec": {
            "name": "neptune_subgraph",
            "description": "Neptune 그래프에서 SKU 주변 서브그래프 조회 (Cytoscape 표시용).",
            "inputSchema": {"json": {
                "type": "object",
                "required": ["sku_ids"],
                "properties": {"sku_ids": {"type": "array", "items": {"type": "string"}},
                               "hops": {"type": "integer", "default": 2}},
            }},
        }
    },
    {
        "toolSpec": {
            "name": "memory_recall",
            "description": "현재 사용자의 장기 메모리 회수 (페르소나 선호/제약).",
            # No actor_id here: the model never sees the real one and would
            # invent it. The server always scopes recall to the caller.
            "inputSchema": {"json": {
                "type": "object",
                "required": ["query"],
                "properties": {"query": {"type": "string"}},
            }},
        }
    },
    # ── Logistics tools (Scenario H + chat panel) ──────────────────────
    {
        "toolSpec": {
            "name": "nearest_warehouses",
            "description": (
                "특정 위치(서울/부산/광주 등 주요 도시명 또는 lat/lng)에서 가장 가까운 "
                "물류 거점을 거리순으로 반환. cold_only=true면 냉장 거점만."
            ),
            "inputSchema": {"json": {
                "type": "object",
                "properties": {
                    "region_name": {"type": "string", "description": "서울/부산/대구/인천/광주/대전/울산/세종/수원 등"},
                    "lat": {"type": "number"},
                    "lng": {"type": "number"},
                    "limit": {"type": "integer", "default": 5},
                    "cold_only": {"type": "boolean", "default": False},
                },
            }},
        }
    },
    {
        "toolSpec": {
            "name": "shortest_path",
            "description": "두 물류 거점 간 최단 경로(BFS, max 4 hops). 이름(예: '마컬 송파', '쿠팡 광주FC') 또는 wh_id 모두 허용.",
            "inputSchema": {"json": {
                "type": "object",
                "required": ["from_wh", "to_wh"],
                "properties": {
                    "from_wh": {"type": "string", "description": "출발 거점 이름 또는 wh_id"},
                    "to_wh":   {"type": "string", "description": "도착 거점 이름 또는 wh_id"},
                },
            }},
        }
    },
    {
        "toolSpec": {
            "name": "inventory_lookup",
            "description": "특정 거점의 재고 또는 특정 SKU의 거점별 재고 조회.",
            "inputSchema": {"json": {
                "type": "object",
                "properties": {
                    "wh_id":  {"type": "string", "description": "거점 ID"},
                    "sku_id": {"type": "string", "description": "상품 ID"},
                    "limit":  {"type": "integer", "default": 30},
                },
            }},
        }
    },
    # ── Metric store (ADR-0019) ────────────────────────────────────────
    {
        "toolSpec": {
            "name": "metric_search",
            "description": (
                "저장된 지표를 찾는다. 이름, 설명, 단위, 매개변수를 반환하고 질의문은 반환하지 않는다. "
                "수치를 묻는 질문에는 먼저 이 도구로 맞는 지표가 있는지 확인한다."
            ),
            "inputSchema": {"json": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "찾는 지표를 설명하는 말. 비우면 전체 목록"},
                },
            }},
        }
    },
    {
        "toolSpec": {
            "name": "metric_run",
            "description": (
                "metric_search가 반환한 지표 하나를 id로 실행한다. 저장된 정의만 실행하며 "
                "Cypher는 받지 않는다. status가 ok일 때만 rows에 값이 있다."
            ),
            "inputSchema": {"json": {
                "type": "object",
                "required": ["metric_id"],
                "properties": {
                    "metric_id": {"type": "string", "description": "metric_search 결과의 id"},
                    "params": {"type": "object", "description": "지표가 선언한 매개변수의 값"},
                },
            }},
        }
    },
]


# Major Korean city centroids — used by nearest_warehouses to resolve a
# region_name to lat/lng without an extra Neptune round-trip. Matches
# data/synthetic/logistics.py warehouse jitter centers.
_REGION_COORDS: Dict[str, tuple] = {
    "서울": (37.5665, 126.9780), "seoul": (37.5665, 126.9780),
    "부산": (35.1796, 129.0756), "busan": (35.1796, 129.0756),
    "대구": (35.8714, 128.6014), "daegu": (35.8714, 128.6014),
    "인천": (37.4563, 126.7052), "incheon": (37.4563, 126.7052),
    "광주": (35.1595, 126.8526), "gwangju": (35.1595, 126.8526),
    "대전": (36.3504, 127.3845), "daejeon": (36.3504, 127.3845),
    "울산": (35.5384, 129.3114), "ulsan": (35.5384, 129.3114),
    "세종": (36.4801, 127.2890),
    "수원": (37.2636, 127.0286),
    "성남": (37.4449, 127.1389),
    "고양": (37.6584, 126.8320),
    "용인": (37.2411, 127.1776),
    "창원": (35.2280, 128.6811),
    "청주": (36.6424, 127.4890),
    "전주": (35.8242, 127.1480),
    "포항": (36.0190, 129.3435),
}


SYSTEM_PROMPT = (
    "당신은 한국 Retail/CPG 쇼퍼·물류 어시스턴트입니다. 사용자의 라이프스타일·관심사를 "
    "memory_recall로 먼저 확인하고, 적절한 도구를 호출해 답변합니다. "
    "도구 가이드:\n"
    "- 상품/SKU 추천: semantic_search, kb_lookup, neptune_subgraph\n"
    "- 물류 거점/경로 질문(예: '서울에서 가장 가까운 냉장 거점', "
    "'마컬 송파 → 쿠팡 광주FC 최단 경로'): nearest_warehouses 또는 "
    "shortest_path 도구를 반드시 사용하세요. 도시명은 region_name으로 직접 전달.\n"
    "- 재고 조회: inventory_lookup\n"
    "- 수치 질문(등급별 회원 수, 카테고리 매출, 캠페인 응답률, 물류센터 재고, 운송사별 출하 상태 등): "
    "metric_search로 저장된 지표를 먼저 찾고, 맞는 지표가 있으면 metric_run으로 실행하세요. "
    "매개변수는 metric_search 결과의 params를 따르고, 필요한 값을 모르면 사용자에게 물어보세요. "
    "맞는 지표가 없으면 없다고 답하고, metric_run의 status가 ok가 아니면 값을 계산하지 못했다고 "
    "답하세요. 수치를 추정해서 말하지 않습니다.\n"
    "도구 결과를 받으면 한국어로 핵심 수치(거리 km, 거점 이름, 회사, hop 수, 시간)를 "
    "요약해 사용자에게 답변하세요. 도구만 호출하고 끝내지 말 것. "
    "임산부에게 카페인/알코올, 미성년에게 성인 콘텐츠는 절대 권유하지 않습니다."
)


def converse_stream(
    *, session_id: str, user_message: str, actor_id: str = "anonymous",
) -> Generator[Dict[str, Any], None, None]:
    """
    SSE-style generator. Yields dicts: {"type": "...", "data": {...}}
      - "log": tool call observability for right-panel
      - "delta": text chunk for chat UI
      - "stop": end of response
    """
    s = get_settings()
    yield {"type": "phase", "data": {"name": "guardrail", "detail": "입력 가드레일 검사"}}
    safe_msg, intervened = guardrails.apply(user_message, source="INPUT")
    if intervened:
        yield {"type": "guardrail", "data": {"action": "input_scrub"}}

    memory.save_event(session_id, {"role": "user", "text": safe_msg, "actor_id": actor_id})
    yield {"type": "phase", "data": {"name": "memory", "detail": "사용자 메시지 저장"}}

    history: List[Dict[str, Any]] = [
        {"role": "user", "content": [{"text": safe_msg}]},
    ]

    for round_idx in range(8):  # max tool-use rounds
        yield {"type": "phase", "data": {
            "name": "bedrock", "detail": f"Sonnet 5.6 추론 (round {round_idx + 1})",
        }}
        # Multi-step tool use → effort "medium". The assistant message is
        # appended unchanged below so any reasoning blocks are passed back.
        resp = bedrock_runtime().converse(
            modelId=s.bedrock_chat_model_id,
            system=[{"text": SYSTEM_PROMPT}],
            messages=history,
            toolConfig={"tools": TOOL_SPECS},
            **converse_params(s.bedrock_chat_model_id, max_tokens=8192, effort="medium"),
        )
        msg = resp["output"]["message"]
        history.append(msg)

        tool_uses = [b["toolUse"] for b in msg["content"] if "toolUse" in b]
        text_blocks = [b["text"] for b in msg["content"] if "text" in b]

        for t in text_blocks:
            yield {"type": "delta", "data": {"text": t}}

        if not tool_uses:
            break

        tool_results: List[Dict[str, Any]] = []
        for tu in tool_uses:
            _push_trace(
                session_id=session_id, actor_id=actor_id,
                tool=tu["name"], input_=tu.get("input") or {},
            )
            yield {"type": "phase", "data": {"name": f"tool:{tu['name']}", "detail": "도구 실행"}}
            yield {"type": "log", "data": {"tool": tu["name"], "input": tu["input"]}}
            try:
                result = _dispatch_tool(tu["name"], tu["input"], actor_id=actor_id)
                # Bedrock Converse `toolResult.content[].json` must be a JSON
                # object (key/value), not an array. Several tools (e.g.
                # semantic_search, kb_lookup) return lists — wrap so the
                # model still sees the data and the API doesn't reject the
                # whole turn with ValidationException.
                json_payload = ({"items": result, "count": len(result)}
                                if isinstance(result, list) else result)
                # Documents must be plain JSON — AgentCore memory records carry
                # datetime `createdAt`, which fails botocore param validation.
                json_payload = json.loads(json.dumps(json_payload, default=str))
                tool_results.append({
                    "toolResult": {"toolUseId": tu["toolUseId"],
                                   "content": [{"json": json_payload}], "status": "success"},
                })
            except Exception as e:  # noqa: BLE001
                tool_results.append({
                    "toolResult": {"toolUseId": tu["toolUseId"],
                                   "content": [{"text": str(e)}], "status": "error"},
                })
        history.append({"role": "user", "content": tool_results})

    final_text = "\n".join(
        b["text"] for m in history if m["role"] == "assistant"
        for b in m["content"] if "text" in b
    )
    if not final_text.strip():
        # A refusal, or max_tokens spent on thinking: there is no text block.
        final_text = "모델이 답변을 만들지 못했습니다. 질문을 바꿔 다시 시도해 주세요."
        yield {"type": "delta", "data": {"text": final_text}}
    yield {"type": "phase", "data": {"name": "guardrail-out", "detail": "응답 가드레일 검사"}}
    safe_out, _ = guardrails.apply(final_text, source="OUTPUT")
    memory.save_event(session_id, {"role": "assistant", "text": safe_out, "actor_id": actor_id})
    yield {"type": "stop", "data": {"final": safe_out}}


def _dispatch_tool(name: str, args: Dict[str, Any], *, actor_id: str) -> Any:
    if name == "semantic_search":
        return [dict(h) for h in search.hybrid_search(args["query"], top_k=args.get("top_k", 10))]
    if name == "kb_lookup":
        return [dict(r) for r in kb.lookup(args["query"], top_k=args.get("top_k", 5))]
    if name == "neptune_subgraph":
        return neptune.subgraph_for_skus(args["sku_ids"], hops=args.get("hops", 2))
    if name == "memory_recall":
        return memory.retrieve_long_term(actor_id, args["query"])
    if name == "nearest_warehouses":
        return _tool_nearest_warehouses(args)
    if name == "shortest_path":
        return _tool_shortest_path(args)
    if name == "inventory_lookup":
        return _tool_inventory_lookup(args)
    if name == "metric_search":
        return {"metrics": metrics.search_metrics(str(args.get("query") or ""))}
    if name == "metric_run":
        return _tool_metric_run(args)
    raise ValueError(f"unknown tool: {name}")


def _tool_metric_run(args: Dict[str, Any]) -> Dict[str, Any]:
    """Run a stored metric by id. The model supplies an id and parameter
    values; the Cypher that runs is the stored one, through the read-only
    gateway. Every outcome that is not a figure says so in `status`."""
    metric_id = str(args.get("metric_id") or "")
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    try:
        return metrics.run_metric(metric_id, params)
    except NotFound:
        return {"status": "not_found", "metric_id": metric_id,
                "note": "없는 지표입니다. metric_search로 id를 확인하세요"}
    except InvalidDefinition as e:
        return {"status": "invalid_params", "metric_id": metric_id, "problems": e.problems}
    except StoreUnavailable:
        return {"status": "store_unavailable", "metric_id": metric_id,
                "note": "지표 저장소가 응답하지 않아 실행하지 못했습니다"}


# ─── Logistics tool implementations ────────────────────────────────────────
# Light wrappers around the openCypher queries used by api/routers/logistics.py
# so that the chat agent can answer logistics questions inline (Scenario H
# inline panel + Scenario B "냉장 거점 5개" type queries).

def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    import math
    R = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    h = (math.sin(dlat / 2) ** 2
         + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2))
         * math.sin(dlng / 2) ** 2)
    return round(R * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h)), 1)


def _tool_nearest_warehouses(args: Dict[str, Any]) -> Dict[str, Any]:
    region = (args.get("region_name") or "").strip()
    if region and region.lower() in _REGION_COORDS:
        lat, lng = _REGION_COORDS[region.lower() if region.isascii() else region]
    elif region in _REGION_COORDS:
        lat, lng = _REGION_COORDS[region]
    elif args.get("lat") is not None and args.get("lng") is not None:
        lat, lng = float(args["lat"]), float(args["lng"])
    else:
        # Default Seoul if neither region nor lat/lng provided.
        lat, lng = _REGION_COORDS["서울"]
    cold_only = bool(args.get("cold_only", False))
    limit = max(1, min(int(args.get("limit", 5)), 30))
    where = " WHERE coalesce(w.cold_chain, false) = true" if cold_only else ""
    rows = neptune.open_cypher(
        f"MATCH (w:Warehouse){where} "
        "RETURN w.wh_id AS wh_id, w.name_ko AS name_ko, w.type AS type, "
        "       w.region_code AS region_code, w.lat AS lat, w.lng AS lng, "
        "       w.cold_chain AS cold_chain"
    )
    scored: List[Dict[str, Any]] = []
    for r in rows:
        try:
            wlat = float(r.get("lat") or 0); wlng = float(r.get("lng") or 0)
        except (TypeError, ValueError):
            continue
        if wlat == 0 and wlng == 0:
            continue
        scored.append({
            "wh_id": r.get("wh_id"),
            "name_ko": r.get("name_ko"),
            "type": r.get("type"),
            "region_code": r.get("region_code"),
            "lat": wlat, "lng": wlng,
            "cold_chain": bool(r.get("cold_chain")),
            "distance_km": _haversine_km(lat, lng, wlat, wlng),
        })
    scored.sort(key=lambda x: x["distance_km"])
    return {
        "origin": {"lat": lat, "lng": lng, "region": region or "Seoul (default)"},
        "results": scored[:limit],
        "count": len(scored[:limit]),
    }


def _resolve_wh_id(name_or_id: str) -> Optional[str]:
    """Resolve a warehouse name fragment OR wh_id to a canonical wh_id."""
    if not name_or_id:
        return None
    rows = neptune.open_cypher(
        "MATCH (w:Warehouse {wh_id: $id}) RETURN w.wh_id AS wh_id LIMIT 1",
        parameters={"id": name_or_id},
    )
    if rows:
        return str(rows[0].get("wh_id") or "")
    rows = neptune.open_cypher(
        "MATCH (w:Warehouse) WHERE w.name_ko CONTAINS $q "
        "RETURN w.wh_id AS wh_id, w.name_ko AS name_ko LIMIT 1",
        parameters={"q": name_or_id},
    )
    if rows:
        return str(rows[0].get("wh_id") or "")
    return None


def _tool_shortest_path(args: Dict[str, Any]) -> Dict[str, Any]:
    from_q = str(args.get("from_wh") or args.get("from") or "")
    to_q = str(args.get("to_wh") or args.get("to") or "")
    f_id = _resolve_wh_id(from_q)
    t_id = _resolve_wh_id(to_q)
    if not f_id or not t_id:
        return {"found": False, "from_wh": from_q, "to_wh": to_q,
                "error": f"warehouse not found: from={from_q!r} to={to_q!r}"}
    if f_id == t_id:
        return {"found": True, "from_wh_id": f_id, "to_wh_id": t_id, "hops": [],
                "total_distance_km": 0.0, "total_transit_hours": 0.0}
    # Pull all routes once and BFS in Python — cheap (~200 routes max).
    edges = neptune.open_cypher(
        "MATCH (rt:Route) "
        "RETURN rt.route_id AS route_id, rt.from_wh_id AS from_id, "
        "       rt.to_wh_id AS to_id, rt.carrier_id AS carrier_id, "
        "       rt.distance_km AS distance_km, rt.transit_hours AS transit_hours"
    )
    adj: Dict[str, List[Dict[str, Any]]] = {}
    for e in edges:
        a, b = str(e.get("from_id") or ""), str(e.get("to_id") or "")
        if not a or not b:
            continue
        adj.setdefault(a, []).append({
            "to": b, "route_id": e.get("route_id"),
            "carrier_id": e.get("carrier_id"),
            "distance_km": float(e.get("distance_km") or 0),
            "transit_hours": float(e.get("transit_hours") or 0),
        })
    # BFS up to 4 hops.
    queue: List[List[Dict[str, Any]]] = [[{"node": f_id, "edge": None}]]
    seen = {f_id}
    while queue:
        path = queue.pop(0)
        last = path[-1]["node"]
        if len(path) > 5:
            continue
        for ed in adj.get(last, []):
            nxt = ed["to"]
            new_path = path + [{"node": nxt, "edge": ed}]
            if nxt == t_id:
                hops = []
                total_d = total_t = 0.0
                for step in new_path[1:]:
                    e = step["edge"]
                    hops.append({
                        "from_wh_id": e and adj_back_lookup(adj, e["route_id"]),
                        "route_id": e["route_id"],
                        "carrier_id": e["carrier_id"],
                        "distance_km": e["distance_km"],
                        "transit_hours": e["transit_hours"],
                        "to_wh_id": step["node"],
                    })
                    total_d += e["distance_km"]
                    total_t += e["transit_hours"]
                return {
                    "found": True, "from_wh_id": f_id, "to_wh_id": t_id,
                    "hops": hops,
                    "total_distance_km": round(total_d, 1),
                    "total_transit_hours": round(total_t, 1),
                }
            if nxt not in seen:
                seen.add(nxt)
                queue.append(new_path)
    return {"found": False, "from_wh_id": f_id, "to_wh_id": t_id,
            "error": "no path within 4 hops"}


def adj_back_lookup(adj: Dict[str, List[Dict[str, Any]]], route_id: str) -> Optional[str]:
    for a, edges in adj.items():
        for e in edges:
            if e.get("route_id") == route_id:
                return a
    return None


def _tool_inventory_lookup(args: Dict[str, Any]) -> Dict[str, Any]:
    wh_id = (args.get("wh_id") or "").strip()
    sku_id = (args.get("sku_id") or "").strip()
    limit = max(1, min(int(args.get("limit", 30)), 100))
    if wh_id:
        rows = neptune.open_cypher(
            "MATCH (i:Inventory)-[:HELD_AT]->(w:Warehouse {wh_id: $wh}) "
            "OPTIONAL MATCH (i)-[:OF_SKU]->(p:Product) "
            "RETURN i.inv_id AS inv_id, p.sku_id AS sku_id, p.name_ko AS sku_name, "
            "       i.on_hand_pallets AS on_hand, i.days_of_cover AS dov, "
            "       i.temperature AS temp "
            "ORDER BY i.on_hand_pallets DESC LIMIT $k",
            parameters={"wh": wh_id, "k": limit},
        )
        return {"wh_id": wh_id, "items": [dict(r) for r in rows]}
    if sku_id:
        rows = neptune.open_cypher(
            "MATCH (i:Inventory)-[:OF_SKU]->(p:Product {sku_id: $sku}) "
            "OPTIONAL MATCH (i)-[:HELD_AT]->(w:Warehouse) "
            "RETURN i.inv_id AS inv_id, w.wh_id AS wh_id, w.name_ko AS wh_name, "
            "       i.on_hand_pallets AS on_hand, i.days_of_cover AS dov "
            "ORDER BY i.on_hand_pallets DESC LIMIT $k",
            parameters={"sku": sku_id, "k": limit},
        )
        return {"sku_id": sku_id, "items": [dict(r) for r in rows]}
    return {"error": "either wh_id or sku_id is required"}
