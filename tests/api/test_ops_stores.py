"""GET /api/ops/stores (api/services/store_contents.py).

What the three stores hold. What these tests pin:

* the graph lists every class and relationship type of the registry, a 0 for
  one the graph has none of, and nothing at all when the graph was not asked;
* the search index reports its count, its kinds, its vector field and five
  samples, each read with its own reason, and never a vector;
* the document store reports definitions per kind and nothing about authors;
* each store answers on its own, under one deadline, kept for 30 s.

Neptune, OpenSearch and the document store are mocks: nothing here reaches AWS.
"""
from __future__ import annotations

import json
import time
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Optional
from unittest.mock import MagicMock, patch

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError

from api.config import get_settings
from api.services import infra_status, store_contents
from api.services.store import MemoryStore, StoreUnavailable
from ontology import registry as reg

VECTOR = "bedrock-knowledge-base-default-vector"
TEXT = store_contents.TEXT_FIELD
META = store_contents.META_FIELD


def _unreachable() -> EndpointConnectionError:
    return EndpointConnectionError(endpoint_url="https://store.invalid")


# ─── fakes ──────────────────────────────────────────────────────────────────


class FakeGraph:
    """`store_contents._cypher`: answers the three fixed queries."""

    def __init__(self) -> None:
        self.nodes: Dict[str, int] = {"Product": 250, "Member": 500, "Review": 2480, "Ghost": 3}
        self.rels: Dict[str, int] = {"IN_CATEGORY": 250, "CARRIED_BY": 40, "HAUNTS": 2}
        self.samples: Dict[str, Any] = {"Product": "SKU-0001", "Member": "mem_0001", "Ghost": None}
        self.queries: List[str] = []
        self.fail: Dict[str, BaseException] = {}  # "classes" | "rels" | "samples" → raised

    def __call__(self, query: str) -> List[Dict[str, Any]]:
        self.queries.append(query)
        if query == store_contents._CLASS_COUNTS:
            kind, rows = "classes", [{"label": k, "c": v} for k, v in self.nodes.items()]
        elif query == store_contents._REL_COUNTS:
            kind, rows = "rels", [{"rel": k, "c": v} for k, v in self.rels.items()]
        else:
            kind, rows = "samples", [{"label": k, "sample_id": v} for k, v in self.samples.items()]
        if kind in self.fail:
            raise self.fail[kind]
        return rows


def _doc(doc_id: str, meta: Optional[Dict[str, Any]], text: str) -> Dict[str, Any]:
    source: Dict[str, Any] = {TEXT: text, VECTOR: [0.1] * 8}
    if meta is not None:
        source[META] = json.dumps(meta, ensure_ascii=False)
    return {"_id": doc_id, "_source": source}


INDEX_DOCS = [
    _doc("d1", {"type": "review", "review_id": "rev_0001", "sku_id": "SKU-0001"}, "순해서 아이에게 쓰기 좋아요 " * 20),
    _doc("d2", {"type": "review", "review_id": "rev_0002", "sku_id": "SKU-0002"}, "향이 강하지 않습니다"),
    _doc("d3", {"type": "product", "sku_id": "SKU-0001"}, "저자극 유아 로션\n200ml"),
    _doc("d4", {"type": "review", "review_id": "rev_0003", "sku_id": "SKU-0001"}, "재구매했습니다"),
    _doc("d5", {"type": "product", "sku_id": "SKU-0002"}, "글루텐 프리 쿠키"),
    _doc("d6", {"type": "review", "review_id": "rev_0004", "sku_id": "SKU-0002"}, "바삭합니다"),
    _doc("d7", None, "a Knowledge Base chunk with no metadata"),
]


class FakeIndex:
    """An opensearch-py client over INDEX_DOCS that honours `_source`."""

    def __init__(self, docs: Optional[List[Dict[str, Any]]] = None) -> None:
        self.docs = INDEX_DOCS if docs is None else docs
        self.bodies: List[Dict[str, Any]] = []
        self.fail: Dict[str, BaseException] = {}  # "count" | "kinds" | "ids" | "first" | "mapping"
        self.indices = SimpleNamespace(get_mapping=self._mapping)
        self.mapping: Dict[str, Any] = {
            TEXT: {"type": "text"},
            META: {"type": "text", "index": False},
            VECTOR: {
                "type": "knn_vector", "dimension": 1536,
                "method": {"name": "hnsw", "engine": "faiss", "space_type": "l2", "parameters": {"m": 16}},
            },
        }

    def _raise(self, what: str) -> None:
        if what in self.fail:
            raise self.fail[what]

    def count(self, index: str, **_: Any) -> Dict[str, Any]:
        self._raise("count")
        return {"count": len(self.docs)}

    def _mapping(self, index: str, **_: Any) -> Dict[str, Any]:
        self._raise("mapping")
        return {index: {"mappings": {"properties": self.mapping}}}

    def search(self, index: str, body: Dict[str, Any], **_: Any) -> Dict[str, Any]:
        self.bodies.append(body)
        query = body["query"]
        if "ids" in query:
            self._raise("ids")
            wanted = query["ids"]["values"]
            docs = [d for d in self.docs if d["_id"] in wanted]
        elif body["size"] == store_contents.KIND_SCAN:
            self._raise("kinds")
            docs = self.docs
        else:
            self._raise("first")
            docs = self.docs
        fields = body.get("_source")
        hits = [
            {"_id": d["_id"], "_source": {k: v for k, v in d["_source"].items() if fields is None or k in fields}}
            for d in docs[: body["size"]]
        ]
        return {"hits": {"hits": hits}}


class FakeStore:
    def __init__(self, backend: str = "postgres") -> None:
        self.backend = backend
        self.docs: Dict[str, List[Dict[str, Any]]] = {
            "cq": [
                {"id": "cq-01", "question": "임산부에게 맞지 않는 성분이 든 상품은 무엇인가", "status": "approved",
                 "version": 3, "updated_at": "2026-12-14T09:00:00Z", "owner": "author-sub-1",
                 "comments": [{"by": "reviewer-sub-9", "text": "근거 확인"}]},
                {"id": "cq-02", "question": "재고가 없는 상품의 대체 상품은 무엇인가", "status": "draft",
                 "version": 1, "updated_at": "2026-12-10T09:00:00Z", "owner": "author-sub-2"},
                {"id": "cq-03", "question": "이탈 위험 회원은 누구인가", "status": "approved",
                 "version": 2, "updated_at": "2026-12-15T01:00:00+00:00", "owner": "system"},
            ],
            "metric": [
                {"id": "m-sku-count", "name": "성분별 상품 수", "version": 1,
                 "updated_at": "2026-12-15T00:00:00Z", "owner": "system", "cypher": "MATCH (n) RETURN count(n)"},
                {"id": "m-churn", "name": "이탈 위험 회원 수", "version": 4,
                 "updated_at": "2026-12-13T00:00:00Z", "owner": "author-sub-1"},
                {"id": "m-old", "name": "오래된 지표", "version": 1, "updated_at": "2026-11-01T00:00:00Z"},
                {"id": "m-undated", "name": "수정 시각이 없는 지표"},
            ],
        }
        self.fail: Optional[BaseException] = None

    def list(self, kind: str) -> List[Dict[str, Any]]:
        if self.fail is not None:
            raise self.fail
        return list(self.docs.get(kind, []))


def _no_services(name: str) -> Any:
    raise ImportError(name)


@pytest.fixture
def stores() -> Iterator[SimpleNamespace]:
    """All three stores as fakes that answer. The definitions are read straight
    from the store (no `list_cqs` / `list_metrics` service) unless a test says so."""
    fakes = SimpleNamespace(graph=FakeGraph(), index=FakeIndex(), docs=FakeStore())
    store_contents.reset_cache()
    with patch.object(store_contents, "_cypher", side_effect=lambda q: fakes.graph(q)), \
         patch.object(store_contents.infra_status, "search_client", side_effect=lambda: fakes.index), \
         patch("api.services.store.get_store", side_effect=lambda: fakes.docs), \
         patch.object(store_contents.importlib, "import_module", side_effect=_no_services):
        yield fakes
    store_contents.reset_cache()


# ─── graph ──────────────────────────────────────────────────────────────────


def test_graph_lists_every_registry_class_then_what_else_it_holds(stores) -> None:
    graph = store_contents.collect().graph
    assert graph.error is None

    declared = [spec.label for spec in reg.NODES]
    assert [c.label for c in graph.classes] == declared + ["Ghost"]
    by_label = {c.label: c for c in graph.classes}
    for spec in reg.NODES:
        row = by_label[spec.label]
        assert (row.ko, row.entry) == (spec.ko, bool(spec.entry))
        # Asked and absent is a 0; the graph answered.
        assert row.count == stores.graph.nodes.get(spec.label, 0)
    assert by_label["Product"].sample_id == "SKU-0001"
    assert by_label["Review"].sample_id is None  # counted, no key came back
    ghost = by_label["Ghost"]
    assert (ghost.ko, ghost.entry, ghost.count, ghost.sample_id) == (None, False, 3, None)
    assert graph.nodes == 250 + 500 + 2480 + 3


def test_graph_relationships_carry_the_registry_endpoints(stores) -> None:
    graph = store_contents.collect().graph
    declared = list(dict.fromkeys(edge.rel for edge in reg.EDGES))
    assert [r.rel for r in graph.relationships] == declared + ["HAUNTS"]
    by_rel = {r.rel: r for r in graph.relationships}
    assert (by_rel["CARRIED_BY"].sources, by_rel["CARRIED_BY"].targets) == (["Route", "Shipment"], ["Carrier"])
    assert by_rel["CARRIED_BY"].count == 40
    absent = next(rel for rel in declared if rel not in stores.graph.rels)
    assert by_rel[absent].count == 0
    assert (by_rel["HAUNTS"].sources, by_rel["HAUNTS"].targets, by_rel["HAUNTS"].count) == ([], [], 2)
    assert graph.edges == 250 + 40 + 2


def test_sample_query_names_the_key_of_each_class(stores) -> None:
    store_contents.collect()
    assert stores.graph.queries[:2] == [store_contents._CLASS_COUNTS, store_contents._REL_COUNTS]
    sample_query = stores.graph.queries[2]
    for spec in reg.NODES:
        assert f"WHEN '{spec.label}' THEN n.{spec.key}" in sample_query
    assert "$" not in sample_query  # fixed text: nothing of a request is in it


def test_sample_query_leaves_out_a_name_that_is_not_an_identifier() -> None:
    nodes = [
        SimpleNamespace(label="Product", key="sku_id"),
        SimpleNamespace(label="Bad' OR 1=1", key="x"),
        SimpleNamespace(label="Member", key="id}) DETACH DELETE (n"),
    ]
    query = store_contents._sample_query(nodes)
    assert query is not None and "WHEN 'Product' THEN n.sku_id" in query
    assert "Bad" not in query and "DELETE" not in query
    assert store_contents._sample_query(nodes[1:]) is None


def test_failed_sample_keys_cost_nothing_else(stores) -> None:
    stores.graph.fail["samples"] = ClientError({"Error": {"Code": "MalformedQueryException", "Message": "x"}}, "q")
    graph = store_contents.collect().graph
    assert graph.error is None and graph.nodes == 3233
    assert all(c.sample_id is None for c in graph.classes)


def test_sample_keys_are_not_asked_when_the_graph_answers_slowly(stores) -> None:
    with patch.object(store_contents, "_BUDGET_S", 0):
        graph = store_contents.collect().graph
    assert len(stores.graph.queries) == 2
    assert graph.error is None and graph.nodes == 3233


@pytest.mark.parametrize("failing", ["classes", "rels"])
def test_graph_that_was_not_read_has_a_reason_and_no_figure(stores, failing: str) -> None:
    stores.graph.fail[failing] = _unreachable()
    graph = store_contents.collect().graph
    assert graph.error == "unreachable"
    # No dataset stands in for the graph: nothing is listed, nothing is a zero.
    assert (graph.nodes, graph.edges, graph.classes, graph.relationships) == (None, None, [], [])


def test_graph_denied_is_access_denied(stores) -> None:
    stores.graph.fail["classes"] = ClientError({"Error": {"Code": "AccessDeniedException", "Message": "x"}}, "q")
    assert store_contents.collect().graph.error == "access_denied"


# ─── search index ───────────────────────────────────────────────────────────


def test_search_reports_count_kinds_vector_field_and_samples(stores) -> None:
    search = store_contents.collect().search
    assert search.error is None
    assert search.index == get_settings().opensearch_index
    assert search.documents == 7

    assert [(k.kind, k.count) for k in search.kinds] == [("review", 4), ("product", 2), ("other", 1)]
    assert search.kinds_counted == 7 and search.kinds_error is None

    assert search.vector is not None and search.vector_error is None
    assert search.vector.model_dump() == {
        "field": VECTOR, "dimension": 1536, "method": "hnsw", "space_type": "l2", "engine": "faiss",
    }

    assert search.samples_error is None and len(search.samples) == store_contents.SAMPLES
    # One of each kind first (the ids query), then the first documents.
    assert {s.kind for s in search.samples[:3]} == {"review", "product", "other"}
    by_kind = {s.kind: s for s in reversed(search.samples)}
    assert by_kind["review"].id == "rev_0001"  # a review is named by its own id
    assert by_kind["product"].id == "SKU-0001"
    assert by_kind["other"].id is None
    assert all(s.name is None for s in search.samples)  # the index keeps no name field


def test_sample_text_is_cut_and_on_one_line(stores) -> None:
    samples = store_contents.collect().search.samples
    long = next(s for s in samples if s.id == "rev_0001")
    assert len(long.text) == store_contents.TEXT_CHARS and long.text.endswith("…")
    lotion = next(s for s in samples if s.kind == "product")
    assert lotion.text == "저자극 유아 로션 200ml"


def test_the_vector_never_leaves_the_index(stores) -> None:
    contents = store_contents.collect()
    # Never asked for …
    assert stores.index.bodies, "the index was searched"
    for body in stores.index.bodies:
        assert set(body["_source"]) <= {TEXT, META}
    # … and not in what the page gets: the field is named, its values are not.
    text = json.dumps(contents.model_dump())
    assert "0.1" not in text
    assert text.count(VECTOR) == 1


def test_kinds_are_counted_over_one_bounded_read(stores) -> None:
    store_contents.collect()
    scan = stores.index.bodies[0]
    assert scan == {"size": store_contents.KIND_SCAN, "query": {"match_all": {}}, "_source": [META]}


def test_index_that_was_not_counted_asks_nothing_else(stores) -> None:
    stores.index.fail["count"] = _unreachable()
    search = store_contents.collect().search
    assert search.error == "unreachable"
    assert search.index == get_settings().opensearch_index  # what is known stays
    assert (search.documents, search.kinds_counted, search.vector) == (None, None, None)
    assert search.kinds == [] and search.samples == []
    assert stores.index.bodies == []


def test_search_not_configured_has_its_reason(stores) -> None:
    with patch.object(store_contents.infra_status, "search_client", side_effect=infra_status.Skip("not_configured")):
        search = store_contents.collect().search
    assert search.error == "not_configured" and search.documents is None


def test_kinds_failing_alone(stores) -> None:
    stores.index.fail["kinds"] = type("AuthorizationException", (Exception,), {})("403")
    search = store_contents.collect().search
    assert search.error is None and search.documents == 7
    assert search.kinds == [] and search.kinds_counted is None and search.kinds_error == "access_denied"
    assert search.vector is not None
    # Without the kinds there is no id to ask for: the first documents are the samples.
    assert [s.id for s in search.samples] == ["rev_0001", "rev_0002", "SKU-0001", "rev_0003", "SKU-0002"]
    assert not any("ids" in body["query"] for body in stores.index.bodies)


def test_mapping_failing_alone(stores) -> None:
    stores.index.fail["mapping"] = _unreachable()
    search = store_contents.collect().search
    assert search.vector is None and search.vector_error == "unreachable"
    assert search.kinds_error is None and search.samples_error is None and search.documents == 7


def test_index_without_a_vector_field_is_not_found(stores) -> None:
    del stores.index.mapping[VECTOR]
    search = store_contents.collect().search
    assert search.vector is None and search.vector_error == "not_found"


def test_a_collection_that_refuses_the_ids_query_still_gives_samples(stores) -> None:
    stores.index.fail["ids"] = type("RequestError", (Exception,), {})("ids query not supported")
    search = store_contents.collect().search
    assert search.samples_error is None
    assert [s.id for s in search.samples] == ["rev_0001", "rev_0002", "SKU-0001", "rev_0003", "SKU-0002"]


def test_samples_failing_alone(stores) -> None:
    stores.index.fail["ids"] = _unreachable()
    stores.index.fail["first"] = _unreachable()
    search = store_contents.collect().search
    assert search.samples == [] and search.samples_error == "unreachable"
    assert search.documents == 7 and search.kinds_error is None and search.vector is not None


def test_secondary_reads_are_not_sent_when_the_index_answers_slowly(stores) -> None:
    with patch.object(store_contents, "_BUDGET_S", 0):
        search = store_contents.collect().search
    assert search.error is None and search.documents == 7  # the count is kept
    assert (search.kinds_error, search.vector_error, search.samples_error) == ("unreachable",) * 3
    assert stores.index.bodies == []


def test_fewer_documents_than_samples(stores) -> None:
    stores.index.docs = INDEX_DOCS[:2]
    search = store_contents.collect().search
    assert search.documents == 2 and [s.id for s in search.samples] == ["rev_0001", "rev_0002"]
    assert [(k.kind, k.count) for k in search.kinds] == [("review", 2)]


# ─── document store ─────────────────────────────────────────────────────────


def test_documents_report_kinds_status_and_the_latest_five(stores) -> None:
    documents = store_contents.collect().documents
    assert documents.error is None
    assert documents.store == "postgres"
    assert documents.total == 7
    assert [(k.kind, k.count) for k in documents.kinds] == [("cq", 3), ("metric", 4)]
    # Every review status is listed, a 0 for one no question is in.
    assert documents.cq_status == {"draft": 1, "review": 0, "approved": 2, "retired": 0}
    assert [(d.kind, d.id) for d in documents.recent] == [
        ("cq", "cq-03"), ("metric", "m-sku-count"), ("cq", "cq-01"), ("metric", "m-churn"), ("cq", "cq-02"),
    ]
    first = documents.recent[0]
    assert (first.name, first.version, first.updated_at) == ("이탈 위험 회원은 누구인가", 2, "2026-12-15T01:00:00+00:00")
    assert documents.recent[1].name == "성분별 상품 수"  # a metric is shown by its name


def test_documents_say_nothing_about_authors(stores) -> None:
    text = json.dumps(store_contents.collect().documents.model_dump(), ensure_ascii=False)
    for private in ("author-sub", "reviewer-sub", "owner", "comments", "근거 확인", "MATCH"):
        assert private not in text
    assert set(store_contents.RecentDocument.model_fields) == {"kind", "id", "name", "version", "updated_at"}


def test_memory_backend_is_reported_as_memory(stores) -> None:
    stores.docs.backend = "memory"
    assert store_contents.collect().documents.store == "memory"


def test_a_status_outside_the_four_is_still_counted(stores) -> None:
    stores.docs.docs["cq"].append({"id": "cq-04", "question": "q", "status": "blocked"})
    status = store_contents.collect().documents.cq_status
    assert status == {"draft": 1, "review": 0, "approved": 2, "retired": 0, "blocked": 1}


def test_an_empty_store_is_zero_not_missing(stores) -> None:
    stores.docs.docs = {"cq": [], "metric": []}
    documents = store_contents.collect().documents
    assert documents.error is None and documents.total == 0 and documents.recent == []
    assert [(k.kind, k.count) for k in documents.kinds] == [("cq", 0), ("metric", 0)]


def test_a_database_that_stopped_answering_is_unreachable(stores) -> None:
    stores.docs.fail = StoreUnavailable("connection lost")
    documents = store_contents.collect().documents
    assert documents.error == "unreachable"
    assert (documents.store, documents.total, documents.kinds, documents.cq_status, documents.recent) == (
        None, None, [], {}, [],
    )


def test_definitions_come_from_their_service_when_it_lists_them(stores) -> None:
    services = {
        "api.services.cq": SimpleNamespace(
            list_cqs=lambda: {"items": [{"id": "cq-seeded", "question": "기본 질문", "status": "review"}], "store": "postgres"},
        ),
        "api.services.metrics": SimpleNamespace(list_metrics=lambda: [{"id": "m-seeded", "name": "기본 지표"}]),
    }
    with patch.object(store_contents.importlib, "import_module", side_effect=lambda name: services[name]):
        documents = store_contents.collect().documents
    assert [(k.kind, k.count) for k in documents.kinds] == [("cq", 1), ("metric", 1)]
    assert documents.cq_status["review"] == 1
    assert {d.id for d in documents.recent} == {"cq-seeded", "m-seeded"}


def test_built_in_definitions_are_counted_through_the_real_services() -> None:
    """The coupling to the definition services, on the in-process store: the
    counts are the ones the definition pages list."""
    from api.services import store

    memory = MemoryStore()
    store_contents.reset_cache()
    try:
        with patch.object(store, "_store", memory), patch.object(store, "_next_probe", float("inf")):
            documents = store_contents._documents()
            expected = {
                kind: len(store_contents._definitions(kind, module, lister))
                for kind, _, module, lister in store_contents._DEFINITIONS
            }
    finally:
        store_contents.reset_cache()
    assert documents.error is None and documents.store == "memory"
    assert {k.kind: k.count for k in documents.kinds} == expected
    assert documents.total == sum(expected.values())
    assert all(d.name for d in documents.recent)


# ─── the page ───────────────────────────────────────────────────────────────


def test_each_store_answers_on_its_own(stores) -> None:
    stores.graph.fail["classes"] = _unreachable()
    contents = store_contents.collect()
    assert contents.graph.error == "unreachable"
    assert contents.search.error is None and contents.search.documents == 7
    assert contents.documents.error is None and contents.documents.total == 7


def test_nothing_reachable_is_three_reasons_and_no_zero(stores) -> None:
    stores.graph.fail["classes"] = _unreachable()
    stores.index.fail["count"] = _unreachable()
    stores.docs.fail = StoreUnavailable("down")
    contents = store_contents.collect()
    assert (contents.graph.error, contents.search.error, contents.documents.error) == ("unreachable",) * 3
    figures = [contents.graph.nodes, contents.graph.edges, contents.search.documents, contents.documents.total]
    assert figures == [None] * 4


def test_result_is_kept_for_the_ttl(stores) -> None:
    first = store_contents.collect()
    assert store_contents.collect() is first
    assert stores.graph.queries.count(store_contents._CLASS_COUNTS) == 1
    store_contents.reset_cache()
    assert store_contents.collect() is not first
    assert first.cache_ttl_s == 30


def test_a_slow_store_is_unreachable_and_the_others_stand(stores) -> None:
    answer: Callable[[str], Any] = stores.graph.__call__

    def slow(query: str) -> Any:
        time.sleep(1.0)
        return answer(query)

    with patch.object(store_contents, "_cypher", side_effect=slow), patch.object(store_contents, "_DEADLINE_S", 0.2):
        started = time.monotonic()
        contents = store_contents.collect()
        elapsed = time.monotonic() - started
    assert elapsed < 0.9
    assert contents.graph.error == "unreachable" and contents.graph.nodes is None
    assert contents.search.documents == 7 and contents.documents.total == 7


def test_graph_reads_do_not_retry_and_end_inside_the_deadline() -> None:
    from api import aws_clients

    aws_clients.neptune_status.cache_clear()
    try:
        config = aws_clients.neptune_status().meta.config
    finally:
        aws_clients.neptune_status.cache_clear()
    assert (config.connect_timeout, config.read_timeout) == (2, store_contents._GRAPH_TIMEOUT_S)
    assert config.retries["total_max_attempts"] == 1
    # Two counts and the sample keys, worst case, fit the deadline budget.
    assert 2 * store_contents._GRAPH_TIMEOUT_S <= store_contents._BUDGET_S < store_contents._DEADLINE_S


# ─── the route ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_route_answers_200_with_reasons_when_nothing_is_reachable(client, stores) -> None:
    stores.graph.fail["classes"] = _unreachable()
    stores.index.fail["count"] = _unreachable()
    stores.docs.fail = StoreUnavailable("down")
    resp = await client.get("/api/ops/stores")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"checked_at", "cache_ttl_s", "graph", "search", "documents"}
    assert {body[g]["error"] for g in ("graph", "search", "documents")} == {"unreachable"}
    assert body["graph"]["nodes"] is None and body["search"]["documents"] is None
    assert body["documents"]["total"] is None and body["documents"]["store"] is None


@pytest.mark.asyncio
async def test_route_shape_matches_the_web_contract(client, stores) -> None:
    body = (await client.get("/api/ops/stores")).json()
    # web/lib/ops-client.ts: the keys each group type declares.
    assert set(body["graph"]) == {"nodes", "edges", "classes", "relationships", "error"}
    assert set(body["graph"]["classes"][0]) == {"label", "ko", "entry", "count", "sample_id"}
    assert set(body["graph"]["relationships"][0]) == {"rel", "sources", "targets", "count"}
    assert set(body["search"]) == {
        "index", "documents", "kinds", "kinds_counted", "kinds_error", "vector", "vector_error",
        "samples", "samples_error", "error",
    }
    assert set(body["search"]["kinds"][0]) == {"kind", "count"}
    assert set(body["search"]["vector"]) == {"field", "dimension", "method", "space_type", "engine"}
    assert set(body["search"]["samples"][0]) == {"id", "kind", "name", "text"}
    assert set(body["documents"]) == {"store", "total", "kinds", "cq_status", "recent", "error"}
    assert set(body["documents"]["recent"][0]) == {"kind", "id", "name", "version", "updated_at"}
