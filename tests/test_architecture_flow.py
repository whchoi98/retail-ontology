"""The architecture map of /ops/architecture is data, so it is checked like data.

web/lib/architecture-flow.json declares the components, the lines between
them, the zones and the flows; web/components/ops/ArchitectureFlow.tsx only
draws them. These tests fail when the map stops describing the system:

* structure — a line, a flow or a step names something that is not declared,
  a step's call does not run along its own lines, a component is in no flow;
* geometry — a component leaves the map or overlaps another, a line is not
  right-angled, does not end on the component it names, runs through a
  component, or meets a line it shares no component with;
* copy — a component without a description or a file, a file or a page that
  does not exist, an API route nobody registered, a glyph standing in for a
  relation;
* limits — every figure a step quotes is read from the code that enforces it.
"""
from __future__ import annotations

import inspect
import json
import pathlib
import re
from typing import Any, Dict, Iterator, List, Tuple

import pytest

from api.config import Settings
from api.main import app
from api.routers import search as search_router
from api.routers.chat import ChatRequest
from api.routers.insights import InsightsRequest
from api.routers.search import SearchRequest
from api.services import agent, cq, cq_suggest, cypher_guard, embedding, memory, metrics, store
from api.services import search as search_service
from ontology import registry

ROOT = pathlib.Path(__file__).resolve().parents[1]
DATA: Dict[str, Any] = json.loads((ROOT / "web/lib/architecture-flow.json").read_text(encoding="utf-8"))
VIEW = (ROOT / "web/components/ops/ArchitectureFlow.tsx").read_text(encoding="utf-8")

MAP = DATA["map"]
NODES: List[Dict[str, Any]] = DATA["nodes"]
ZONES: List[Dict[str, Any]] = DATA["zones"]
EDGES: List[Dict[str, Any]] = DATA["edges"]
FLOWS: List[Dict[str, Any]] = DATA["flows"]
NODE = {n["id"]: n for n in NODES}
EDGE = {e["id"]: e for e in EDGES}
FLOW = {f["id"]: f for f in FLOWS}

# What the copy names before it exists. An entry is removed when the thing is
# written; `test_allow_lists_hold_only_what_is_still_missing` fails on a stale one.
#
# Repo files named in a component's `source`.
FILES_NOT_YET_WRITTEN: set[str] = set()
# Pages a flow links to (`href`).
PAGES_NOT_YET_WRITTEN: set[str] = set()
# API routes quoted in the copy.
ROUTES_NOT_YET_REGISTERED: set[str] = set()


def _source(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def _steps() -> Iterator[Tuple[Dict[str, Any], int, Dict[str, Any]]]:
    for flow in FLOWS:
        for i, step in enumerate(flow["steps"], start=1):
            yield flow, i, step


def fact(flow_id: str, step_no: int, label: str) -> str:
    """The value of one fact row; `step_no` counts from 1 as the page does."""
    step = FLOW[flow_id]["steps"][step_no - 1]
    for row in step.get("facts", []):
        if row["label"] == label:
            return row["value"]
    raise AssertionError(f"{flow_id} step {step_no} has no fact {label!r}")


def text_of(flow_id: str, step_no: int) -> str:
    return FLOW[flow_id]["steps"][step_no - 1]["text"]


def _bounds(model, field: str) -> Dict[str, Any]:
    """`min_length`, `max_length`, `ge`, `le` and `default` of a Pydantic field."""
    info = model.model_fields[field]
    out: Dict[str, Any] = {"default": info.default}
    for meta in info.metadata:
        for key in ("min_length", "max_length", "ge", "le"):
            if getattr(meta, key, None) is not None:
                out[key] = getattr(meta, key)
    return out


def _one(pattern: str, text: str) -> str:
    found = re.findall(pattern, text)
    assert len(found) == 1, f"{pattern!r} matched {len(found)} times"
    return found[0]


# ─── structure ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("kind", ["nodes", "zones", "edges", "flows"])
def test_ids_are_unique(kind):
    ids = [item["id"] for item in DATA[kind]]
    assert len(ids) == len(set(ids)), f"duplicate {kind} id"


def test_a_line_joins_two_declared_components():
    for e in EDGES:
        assert e["from"] in NODE, f"{e['id']}: {e['from']} is not a component"
        assert e["to"] in NODE, f"{e['id']}: {e['to']} is not a component"
        assert e["from"] != e["to"], f"{e['id']} joins a component to itself"
        assert e["id"] == f"{e['from']}-{e['to']}", f"{e['id']} is not named after its ends"


def test_a_step_names_declared_components_and_lines():
    for flow, i, step in _steps():
        where = f"{flow['id']} step {i}"
        assert step["nodes"], f"{where} lights nothing"
        assert step["edges"], f"{where} moves along no line"
        for node_id in step["nodes"]:
            assert node_id in NODE, f"{where}: {node_id} is not a component"
        assert len(step["nodes"]) == len(set(step["nodes"])), f"{where} names a component twice"
        for move in step["edges"]:
            assert move["id"] in EDGE, f"{where}: {move['id']} is not a line"
            assert move["dir"] in ("fwd", "back"), f"{where}: {move['id']} has direction {move['dir']!r}"


def test_a_step_moves_along_lines_between_its_own_components():
    """A call goes from one lit component to another lit component, and every
    lit component is on one of the step's lines."""
    for flow, i, step in _steps():
        where = f"{flow['id']} step {i}"
        lit = set(step["nodes"])
        touched: set[str] = set()
        for move in step["edges"]:
            edge = EDGE[move["id"]]
            assert {edge["from"], edge["to"]} <= lit, f"{where}: {move['id']} leaves the step's components"
            touched |= {edge["from"], edge["to"]}
        assert touched == lit, f"{where}: {sorted(lit - touched)} is lit but on no line"


def test_a_step_has_one_caller():
    """Read as calls (`fwd` from the line's start, `back` from its end), the
    lines of a step leave one component and reach the rest: a single flipped
    direction gives a second caller or a component called from two sides."""
    for flow, i, step in _steps():
        where = f"{flow['id']} step {i}"
        calls = []
        for move in step["edges"]:
            edge = EDGE[move["id"]]
            calls.append((edge["from"], edge["to"]) if move["dir"] == "fwd" else (edge["to"], edge["from"]))
        callers = {a for a, _ in calls}
        called = [b for _, b in calls]
        assert len(called) == len(set(called)), f"{where}: a component is called from two sides"
        assert len(callers - set(called)) == 1, f"{where}: callers {sorted(callers - set(called))}"


def test_every_component_and_line_is_in_some_flow():
    used_nodes = {n for _, _, step in _steps() for n in step["nodes"]}
    used_edges = {m["id"] for _, _, step in _steps() for m in step["edges"]}
    assert set(NODE) == used_nodes, f"in no flow: {sorted(set(NODE) - used_nodes)}"
    assert set(EDGE) == used_edges, f"in no flow: {sorted(set(EDGE) - used_edges)}"


def test_flows_have_four_to_seven_steps():
    for flow in FLOWS:
        assert 4 <= len(flow["steps"]) <= 7, f"{flow['id']} has {len(flow['steps'])} steps"


def test_play_advances_every_3_2_seconds():
    assert MAP["stepMs"] == 3200


# ─── components: description, files, pages, routes ──────────────────────────

def test_every_component_says_what_it_does_and_where():
    for n in NODES:
        assert n["title"].strip() and n["sub"].strip(), f"{n['id']} has no title or sub"
        assert len(n["does"].strip()) >= 20, f"{n['id']} has no description"
        assert n["source"], f"{n['id']} names no file"
        assert len(n["source"]) == len(set(n["source"])), f"{n['id']} names a file twice"


def test_files_in_the_component_table_exist():
    missing = [
        f"{n['id']}: {path}"
        for n in NODES for path in n["source"]
        if not (ROOT / path).exists() and path not in FILES_NOT_YET_WRITTEN
    ]
    assert not missing, "\n".join(missing)


def _pages() -> set[str]:
    """Routes of the web app: static pages, plus the areas of `/ops/[area]`."""
    app_dir = ROOT / "web/app"
    routes: set[str] = set()
    for page in app_dir.rglob("page.tsx"):
        parts = [p for p in page.parent.relative_to(app_dir).parts if not (p.startswith("(") and p.endswith(")"))]
        if any(p.startswith("[") for p in parts):
            continue
        routes.add("/" + "/".join(parts))
    areas = _source("web/app/ops/[area]/page.tsx")
    block = areas[areas.index("const AREAS"):]
    block = block[: block.index("\n};")]
    routes |= {f"/ops/{name}" for name in re.findall(r"^  (\w+): \{", block, flags=re.M)}
    return routes


def test_a_flow_links_to_a_page_that_exists():
    pages = _pages()
    for flow in FLOWS:
        if "href" not in flow:
            assert "hrefLabel" not in flow, f"{flow['id']} has a link label and no link"
            continue
        assert flow.get("hrefLabel"), f"{flow['id']} links without a label"
        assert flow["href"] in pages or flow["href"] in PAGES_NOT_YET_WRITTEN, f"{flow['id']}: no page {flow['href']}"


def _quoted_api_routes() -> set[str]:
    """`/api/...` paths set in backticks anywhere in the copy (not patterns)."""
    texts = [n["does"] for n in NODES]
    texts += [f["summary"] for f in FLOWS]
    texts += [step["text"] for _, _, step in _steps()]
    quoted = {code for text in texts for code in text.split("`")[1::2]}
    return {q for q in quoted if q.startswith("/api/") and "*" not in q}


def test_api_routes_in_the_copy_are_registered():
    registered = {route.path for route in app.routes}
    unknown = _quoted_api_routes() - registered - ROUTES_NOT_YET_REGISTERED
    assert not unknown, f"not a route of api.main: {sorted(unknown)}"


def test_allow_lists_hold_only_what_is_still_missing():
    """An entry outlives its reason the moment the file, page or route exists."""
    stale = [p for p in FILES_NOT_YET_WRITTEN if (ROOT / p).exists()]
    stale += [p for p in PAGES_NOT_YET_WRITTEN if p in _pages()]
    stale += [r for r in ROUTES_NOT_YET_REGISTERED if r in {route.path for route in app.routes}]
    assert not stale, f"now exists, remove from the allow-list in this file: {sorted(stale)}"


def test_every_component_has_an_icon_in_the_view():
    block = VIEW[VIEW.index("const ICON"):]
    block = block[: block.index("};")]
    keys = set(re.findall(r"(\w+): \w+", block))
    assert set(NODE) <= keys, f"no icon: {sorted(set(NODE) - keys)}"


def test_the_view_moves_lines_only_when_motion_is_allowed():
    """The moving dashes are an SVG <animate> rendered behind the reduced-motion
    query, not a CSS class (scripts/check_web_design_tokens.py refuses those)."""
    assert "(prefers-reduced-motion: reduce)" in VIEW
    assert re.search(r"\{moving && motion && \(\s*<animate\b", VIEW)
    assert 'attributeName="stroke-dashoffset"' in VIEW


# ─── geometry ───────────────────────────────────────────────────────────────

Box = Tuple[float, float, float, float]  # left, top, right, bottom
Seg = Tuple[Tuple[float, float], Tuple[float, float]]


def _box(item: Dict[str, Any]) -> Box:
    return (item["x"], item["y"], item["x"] + item["w"], item["y"] + item["h"])


def _segments(edge: Dict[str, Any]) -> List[Seg]:
    pts = [tuple(p) for p in edge["points"]]
    return list(zip(pts, pts[1:]))


def _on_outline(point: Tuple[float, float], box: Box) -> bool:
    x, y = point
    left, top, right, bottom = box
    on_side = x in (left, right) and top <= y <= bottom
    on_cap = y in (top, bottom) and left <= x <= right
    return on_side or on_cap


def _enters(seg: Seg, box: Box) -> bool:
    """An axis-aligned segment passes through the inside of a box."""
    (x1, y1), (x2, y2) = seg
    left, top, right, bottom = box
    if y1 == y2:
        return top < y1 < bottom and max(min(x1, x2), left) < min(max(x1, x2), right)
    return left < x1 < right and max(min(y1, y2), top) < min(max(y1, y2), bottom)


def _touch(a: Seg, b: Seg) -> bool:
    """Two axis-aligned segments share a point: they cross, meet or overlap."""
    ax1, ax2 = sorted((a[0][0], a[1][0]))
    ay1, ay2 = sorted((a[0][1], a[1][1]))
    bx1, bx2 = sorted((b[0][0], b[1][0]))
    by1, by2 = sorted((b[0][1], b[1][1]))
    return ax1 <= bx2 and bx1 <= ax2 and ay1 <= by2 and by1 <= ay2


def test_components_are_inside_the_map_and_apart():
    for n in NODES:
        left, top, right, bottom = _box(n)
        assert 0 <= left < right <= MAP["width"], f"{n['id']} leaves the map"
        assert 0 <= top < bottom <= MAP["height"], f"{n['id']} leaves the map"
    for i, a in enumerate(NODES):
        for b in NODES[i + 1:]:
            al, at, ar, ab = _box(a)
            bl, bt, br, bb = _box(b)
            apart = ar + 8 <= bl or br + 8 <= al or ab + 8 <= bt or bb + 8 <= at
            assert apart, f"{a['id']} and {b['id']} are closer than 8"


def test_a_zone_is_inside_the_map_and_holds_whole_components():
    for z in ZONES:
        left, top, right, bottom = _box(z)
        assert 0 <= left < right <= MAP["width"] and 0 <= top < bottom <= MAP["height"], f"{z['id']} leaves the map"
        assert z["title"].strip()
        held = 0
        for n in NODES:
            nl, nt, nr, nb = _box(n)
            inside = left < nl and nr < right and top < nt and nb < bottom
            outside = nr <= left or right <= nl or nb <= top or bottom <= nt
            assert inside or outside, f"{n['id']} sits on the border of {z['id']}"
            held += inside
        assert held, f"{z['id']} holds no component"


def test_lines_are_right_angled_and_end_on_their_components():
    for e in EDGES:
        pts = e["points"]
        assert len(pts) >= 2, f"{e['id']} has no path"
        for (x1, y1), (x2, y2) in _segments(e):
            assert (x1 == x2) != (y1 == y2), f"{e['id']} has a segment that is not horizontal or vertical"
        assert _on_outline(tuple(pts[0]), _box(NODE[e["from"]])), f"{e['id']} does not start on {e['from']}"
        assert _on_outline(tuple(pts[-1]), _box(NODE[e["to"]])), f"{e['id']} does not end on {e['to']}"
        for x, y in pts:
            assert 0 <= x <= MAP["width"] and 0 <= y <= MAP["height"], f"{e['id']} leaves the map"


def test_a_line_passes_through_no_component():
    for e in EDGES:
        for seg in _segments(e):
            for n in NODES:
                assert not _enters(seg, _box(n)), f"{e['id']} runs through {n['id']}"


def test_lines_meet_only_at_a_component_they_share():
    for i, a in enumerate(EDGES):
        for b in EDGES[i + 1:]:
            if {a["from"], a["to"]} & {b["from"], b["to"]}:
                continue
            met = any(_touch(s, t) for s in _segments(a) for t in _segments(b))
            assert not met, f"{a['id']} and {b['id']} meet and share no component"


# ─── copy ───────────────────────────────────────────────────────────────────

def _copy() -> Iterator[Tuple[str, str, str]]:
    """(where, kind, text) for every string the page shows. `label` is a title
    or a fact label, `sentence` is prose, `value` is a fact value."""
    for n in NODES:
        yield f"node {n['id']}", "label", n["title"]
        yield f"node {n['id']}", "label", n["sub"]
        yield f"node {n['id']}", "sentence", n["does"]
    for z in ZONES:
        yield f"zone {z['id']}", "label", z["title"]
    for flow in FLOWS:
        yield f"flow {flow['id']}", "label", flow["title"]
        yield f"flow {flow['id']}", "sentence", flow["summary"]
        if "hrefLabel" in flow:
            yield f"flow {flow['id']}", "label", flow["hrefLabel"]
    for flow, i, step in _steps():
        where = f"{flow['id']} step {i}"
        yield where, "label", step["title"]
        yield where, "sentence", step["text"]
        for row in step.get("facts", []):
            yield where, "label", row["label"]
            yield where, "value", row["value"]


def _outside_code(text: str) -> str:
    return "".join(text.split("`")[0::2])


def test_copy_has_no_glyph_standing_in_for_words():
    for where, _, text in _copy():
        for glyph in ("—", "–", "→", "←", "·", "!", "…", "✓", "✔"):
            assert glyph not in text, f"{where}: {glyph!r} in {text!r}"
        assert text == text.strip(), f"{where}: stray whitespace in {text!r}"
        assert text.count("`") % 2 == 0, f"{where}: unbalanced backtick in {text!r}"


def test_a_slash_appears_only_in_code_and_values():
    for where, kind, text in _copy():
        if kind == "value":
            continue
        assert "/" not in _outside_code(text), f"{where}: slash outside code in {text!r}"


def test_labels_have_no_period_and_sentences_end_with_one():
    for where, kind, text in _copy():
        if kind == "label":
            assert not text.endswith("."), f"{where}: label ends with a period: {text!r}"
        elif kind == "sentence":
            assert text.endswith("."), f"{where}: sentence does not end with a period: {text!r}"


def test_fact_labels_are_unique_within_a_step():
    for flow, i, step in _steps():
        labels = [row["label"] for row in step.get("facts", [])]
        assert len(labels) == len(set(labels)), f"{flow['id']} step {i} repeats a fact label"


# ─── limits the copy quotes, read from the code that enforces them ──────────

def test_request_path_limits():
    edge = _source("infra-cdk/lib/edge-stack.ts")
    compute = _source("infra-cdk/lib/compute-stack.ts")

    assert "CachePolicy.CACHING_DISABLED" in edge
    assert fact("request", 1, "캐시 정책") == "CachingDisabled"
    read_timeout = _one(r"readTimeout: Duration\.seconds\((\d+)\)", edge)
    assert fact("request", 1, "origin 응답 대기") == f"{read_timeout}초"

    jwks_hours = int(_one(r"JWKS_TTL_MS = (\d+) \* 1000", edge)) // 3600
    jwks_timeout = int(_one(r"https\.get\(JWKS_URI, \{ timeout: (\d+) \}", edge)) // 1000
    assert fact("request", 2, "검증 키(JWKS)") == f"Cognito에서 받아 {jwks_hours}시간 보관, 요청 제한 시간 {jwks_timeout}초"
    node_major = _one(r"lambda\.Runtime\.NODEJS_(\d+)_X", edge)
    fn_timeout = _one(r"runtime: lambda\.Runtime\.NODEJS_\d+_X,[^}]*?timeout: Duration\.seconds\((\d+)\)", edge)
    assert fact("request", 2, "함수") == f"Node.js {node_major}, 제한 시간 {fn_timeout}초"
    for path in fact("request", 2, "검증하지 않는 경로").split(", "):
        # The edge function holds its paths as escaped regular expressions.
        assert path.strip("/").split("/")[-1] in edge, f"{path} is not a public path of the edge function"

    idle = _one(r"idleTimeout: Duration\.seconds\((\d+)\)", compute)
    assert fact("request", 3, "ALB 유휴 제한 시간") == f"{idle}초"

    priority = _one(r"priority: (\d+),", compute)
    assert fact("request", 4, "api 규칙") == f"우선순위 {priority}, 포트 8000, 상태 확인 /healthz"
    assert fact("request", 4, "web 규칙") == "기본 동작, 포트 3000, 상태 확인 /api/health-web"
    for needle in ("containerPort: 8000", "containerPort: 3000", "path: '/healthz'", "path: '/api/health-web'"):
        assert needle in compute, needle
    assert re.findall(r"desiredCount: (\d+),", compute) == ["2", "2"]
    assert "태스크 2개씩" in text_of("request", 4)

    ttl = int(_one(r"_ORIGIN_SECRET_CACHE[^\n]*TTLCache\(maxsize=\d+, ttl=(\d+)\)", _source("api/aws_clients.py")))
    assert fact("request", 5, "시크릿 보관") == f"{ttl // 60}분"
    # The step says the deployed API does not verify the token again.
    assert "DEMO_PUBLIC_MODE: 'true'" in compute
    assert "REQUIRE_ORIGIN_AUTH: 'true'" in compute


def test_login_limits():
    edge = _source("infra-cdk/lib/edge-stack.ts")
    auth = _source("api/routers/auth.py")

    assert "selfSignUpEnabled: false" in edge
    assert "mfa: cognito.Mfa.OPTIONAL" in edge and "otp: true" in edge
    assert fact("login", 2, "MFA") == "선택, TOTP"
    min_length = _one(r"minLength: (\d+),", edge)
    assert fact("login", 2, "비밀번호") == f"{min_length}자 이상, 숫자와 대소문자"
    for needle in ("requireDigits: true", "requireLowercase: true", "requireUppercase: true"):
        assert needle in edge, needle

    exchange_timeout = _one(r"timeout=(\d+),", auth)
    assert fact("login", 4, "제한 시간") == f"{exchange_timeout}초"
    assert "status_code=502" in auth

    hour = int(_one(r'"max_age": (\d+)\}', auth)) // 3600
    days = int(_one(r"max_age=(\d+) \* 24 \* 3600", auth))
    assert fact("login", 5, "쿠키 유효 시간") == f"id_token과 access_token {hour}시간, refresh_token {days}일"
    assert '"httponly": True, "secure": True, "samesite": "lax"' in auth
    assert fact("login", 5, "쿠키 속성") == "HttpOnly, Secure, SameSite=Lax"


def test_chat_limits():
    source = inspect.getsource(agent)
    message = _bounds(ChatRequest, "message")
    session = _bounds(ChatRequest, "session_id")
    assert fact("chat", 1, "메시지 길이") == f"{message['min_length']}자에서 {message['max_length']}자"
    assert fact("chat", 1, "세션 id 길이") == f"{session['min_length']}자에서 {session['max_length']}자"

    assert fact("chat", 4, "도구") == f"{len(agent.TOOL_SPECS)}개"
    rounds = _one(r"for round_idx in range\((\d+)\)", source)
    assert fact("chat", 4, "모델 호출") == f"최대 {rounds}회"
    max_tokens, effort = _one(r'converse_params\(s\.bedrock_chat_model_id, max_tokens=(\d+), effort="(\w+)"\)', source)
    assert fact("chat", 4, "출력 토큰") == f"호출마다 최대 {max_tokens}"
    assert fact("chat", 4, "effort") == effort

    top_k = inspect.signature(memory.retrieve_long_term).parameters["top_k"].default
    assert fact("chat", 5, "장기 기억 검색") == f"상위 {top_k}건"


def test_the_chat_flow_names_every_agent_tool():
    quoted = {code for step in FLOW["chat"]["steps"] for code in step["text"].split("`")[1::2]}
    tools = {spec["toolSpec"]["name"] for spec in agent.TOOL_SPECS}
    assert tools <= quoted, f"the chat flow does not mention {sorted(tools - quoted)}"


def test_search_limits():
    q = _bounds(SearchRequest, "q")
    top_k = _bounds(SearchRequest, "top_k")
    assert fact("search", 1, "검색어 길이") == f"{q['min_length']}자에서 {q['max_length']}자"
    assert fact("search", 1, "결과 수") == f"{top_k['ge']}건에서 {top_k['le']}건, 기본 {top_k['default']}건"

    assert fact("search", 3, "모델") == Settings.model_fields["bedrock_embed_model_id"].default
    query_type = fact("search", 3, "input_type")
    assert f'input_type="{query_type}"' in inspect.getsource(embedding.embed_query)
    dim = Settings.model_fields["bedrock_embed_dim"].default
    assert f"{dim}차원" in text_of("search", 3)
    assert NODE["embed"]["sub"] == f"{dim}차원"
    assert f"{dim}차원" in NODE["embed"]["does"]

    pool = inspect.signature(search_service.hybrid_search).parameters["candidate_pool"].default
    assert fact("search", 4, "후보") == f"검색마다 {pool}건"
    k = inspect.signature(search_service._rrf_merge).parameters["k"].default
    assert fact("search", 4, "RRF 상수 k") == str(k)
    assert f"_rrf_merge(knn_raw, bm25_raw, k={k})" in inspect.getsource(search_service.hybrid_search)

    assert fact("search", 5, "범위") == f"{search_router._SUBGRAPH_HOPS}-hop"
    tops = set(re.findall(r"hits\[:(\d+)\]", inspect.getsource(search_router)))
    assert len(tops) == 1 and f"상위 {tops.pop()}건" in FLOW["search"]["steps"][4]["title"]


def test_insights_limits():
    source = _source("api/routers/insights.py")
    q = _bounds(InsightsRequest, "q")
    days = _bounds(InsightsRequest, "period_days")
    assert fact("insights", 1, "질문 길이") == f"{q['min_length']}자에서 {q['max_length']}자"
    assert fact("insights", 1, "기간") == f"{days['ge']}일에서 {days['le']}일, 기본 {days['default']}일"

    trends = _one(r"ORDER BY fanout DESC LIMIT (\d+)", source)
    names = _one(r"ingredients\[\.\.(\d+)\] AS top_ingredients", source)
    assert f"트렌드 {trends}개" in text_of("insights", 2)
    assert f"성분 이름 {names}개" in text_of("insights", 2)

    max_tokens, effort = _one(r'converse_params\(s\.bedrock_chat_model_id, max_tokens=(\d+), effort="(\w+)"\)', source)
    assert fact("insights", 3, "출력 토큰") == f"최대 {max_tokens}"
    assert fact("insights", 3, "effort") == effort
    # The step says this path calls no guardrail; the map lights none for it.
    assert "guardrails" not in source
    assert fact("insights", 3, "Guardrails") == "이 경로에서는 호출하지 않음"
    assert all("guardrail" not in step["nodes"] for step in FLOW["insights"]["steps"])


def test_saved_definition_limits():
    metric_cypher = _bounds(metrics.MetricInput, "cypher")
    cq_cypher = _bounds(cq.CqInput, "cypher")
    assert metric_cypher["max_length"] == cq_cypher["max_length"]
    assert fact("saved", 1, "Cypher 길이") == f"최대 {metric_cypher['max_length']}자"
    metric_params = _bounds(metrics.MetricInput, "params")
    assert metric_params["max_length"] == _bounds(cq.CqInput, "params")["max_length"]
    assert fact("saved", 1, "매개변수") == f"최대 {metric_params['max_length']}개"
    question = _bounds(cq.CqInput, "question")
    assert fact("saved", 1, "역량 질문 길이") == f"{question['min_length']}자에서 {question['max_length']}자"

    suggest = inspect.getsource(cq_suggest)
    max_tokens, effort = _one(r'converse_params\(s\.bedrock_chat_model_id, max_tokens=(\d+), effort="(\w+)"\)', suggest)
    assert fact("saved", 2, "출력 토큰") == f"최대 {max_tokens}"
    assert fact("saved", 2, "effort") == effort
    assert fact("saved", 2, "모델 제한 시간") == f"{cq_suggest._MODEL_BUDGET_S}초"
    for source_name in fact("saved", 2, "응답의 source").split(" 또는 "):
        assert f'"{source_name}"' in suggest, source_name
    # The step says the question passes the INPUT guardrail before the model.
    assert 'guardrails.apply(question, "INPUT")' in suggest

    for clause in fact("saved", 3, "거부하는 절").split(", "):
        assert cypher_guard.blocked_clause(f"MATCH (n:Product) {clause} n") == clause, clause
    assert (ROOT / fact("saved", 3, "레지스트리")).exists()
    assert fact("saved", 3, "저장 단위").startswith(f"{store.TABLE} 테이블")
    assert f"`{store.TABLE}`" in NODE["aurora"]["does"]

    assert fact("saved", 4, "행 제한") == f"{cypher_guard.MAX_ROWS}행"
    assert fact("saved", 4, "크기 제한") == f"{cypher_guard.RESULT_MAX_BYTES // 1000}KB"
    assert fact("saved", 4, "응답 대기") == f"{cypher_guard._READ_TIMEOUT_S}초"
    assert fact("saved", 4, "역량 질문 실행 기록") == f"최근 {cq.RUNS_KEPT}건"

    run = inspect.getsource(metrics.run_metric)
    for status in fact("saved", 5, "지표 status").split(", "):
        assert f'"{status}"' in run, status
    verify = inspect.getsource(cq._verify)
    for status in fact("saved", 5, "역량 질문 status").split(", "):
        assert f'"status": "{status}"' in verify or f'"{status}"' in inspect.getsource(cq._judge), status
    assert {store.PostgresStore.backend, store.MemoryStore.backend} == set(fact("saved", 5, "store").split(" 또는 "))


def test_data_load_limits():
    load = _source("data/load.py")
    assert 'os.environ.get("SYNTHETIC_DATA_BUCKET")' in load
    assert 'Prefix="data/output/"' in load
    # The step says the task definition does not set the bucket.
    assert "SYNTHETIC_DATA_BUCKET" not in _source("infra-cdk/lib/compute-stack.ts")

    batch = _one(r"def index_to_opensearch\(batch_size: int = (\d+)\)", load)
    assert fact("load", 3, "묶음 크기") == f"{batch}건"
    doc_type = fact("load", 3, "input_type")
    assert f'"input_type": "{doc_type}"' in load
    for label in ("문장 필드", "벡터 필드"):
        assert f'"{fact("load", 4, label)}"' in load, label


def test_neptune_class_counts():
    declared = len(registry.NODES)
    loaded = sum(1 for n in registry.NODES if n.loaded)
    assert f"{declared}개" in NODE["neptune"]["does"]
    assert f"{loaded}개" in NODE["neptune"]["does"]
