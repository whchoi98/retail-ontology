"""Store contents: what GET /api/ops/stores reports.

What the three data stores hold right now: the classes and relationships of
the Neptune graph, the documents of the OpenSearch Serverless index, and the
definitions kept in the Aurora document store. `infra_status` answers "is the
resource up"; this answers "what is in it".

The rules are those of `infra_status`. Each store answers on its own. A read
that failed says why in `error` and leaves its figures empty: a count this
page did not get is `None`, never a zero. The reads run in parallel under one
deadline and the result is kept for `CACHE_TTL_S` per task.

The generated dataset is not in the API image (it is synced from S3 by the
loader task), so nothing stands in for a graph that cannot be asked: the group
shows its reason.

Only names, counts and samples leave this module: no endpoint, DSN or ARN, no
vector, and nothing about who wrote a definition.
"""
from __future__ import annotations

import concurrent.futures
import datetime as _dt
import importlib
import json
import logging
import re
import threading
import time
from collections import Counter
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple, TypeVar

from pydantic import BaseModel

from api import aws_clients
from api.config import get_settings
from api.services import infra_status
from api.services.infra_status import ProbeError

log = logging.getLogger("ontology.store_contents")

CACHE_TTL_S = 30
# All three stores together, inside CloudFront's 30 s origin timeout.
_DEADLINE_S = 12
_SEARCH_TIMEOUT_S = infra_status.SEARCH_TIMEOUT_S
# A secondary read (of the graph or of the index) is sent only while it can
# still end inside the deadline; what was read by then is the answer.
_BUDGET_S = _DEADLINE_S - 1
_GRAPH_TIMEOUT_S = 5  # read timeout of aws_clients.neptune_status()

SAMPLES = 5  # sample documents of the index, recent documents of the store
TEXT_CHARS = 120
NAME_CHARS = 80
# The index holds about 2,700 documents (250 products, 2,480 reviews). Their
# kind is inside a JSON string that is not indexed, so it cannot be aggregated:
# the kinds are counted from one bounded read of that field.
KIND_SCAN = 5000

TEXT_FIELD = "AMAZON_BEDROCK_TEXT_CHUNK"
META_FIELD = "AMAZON_BEDROCK_METADATA"

T = TypeVar("T")


# ─── what the page gets ─────────────────────────────────────────────────────


class ClassCount(BaseModel):
    label: str
    ko: Optional[str] = None  # None: a label the registry does not declare
    entry: bool = False
    count: int
    sample_id: Optional[str] = None


class RelationshipCount(BaseModel):
    rel: str
    # The classes the registry lets it join; empty for a type it does not declare.
    sources: List[str] = []
    targets: List[str] = []
    count: int


class GraphContents(BaseModel):
    nodes: Optional[int] = None
    edges: Optional[int] = None
    classes: List[ClassCount] = []
    relationships: List[RelationshipCount] = []
    error: Optional[ProbeError] = None


class KindCount(BaseModel):
    kind: str
    count: int


class VectorField(BaseModel):
    field: str
    dimension: Optional[int] = None
    method: Optional[str] = None
    space_type: Optional[str] = None
    engine: Optional[str] = None


class SearchSample(BaseModel):
    id: Optional[str] = None  # the business key in the metadata, not the index's `_id`
    kind: Optional[str] = None
    name: Optional[str] = None  # the index keeps no name field; the text starts with it
    text: Optional[str] = None  # at most TEXT_CHARS characters


class SearchContents(BaseModel):
    index: Optional[str] = None
    documents: Optional[int] = None
    # Three more reads of the same index, each with its own reason: the count
    # can answer while the kinds, the mapping or the samples cannot.
    kinds: List[KindCount] = []
    # How many documents the kinds were counted over. Less than `documents`
    # when the index holds more than KIND_SCAN.
    kinds_counted: Optional[int] = None
    kinds_error: Optional[ProbeError] = None
    vector: Optional[VectorField] = None
    vector_error: Optional[ProbeError] = None
    samples: List[SearchSample] = []
    samples_error: Optional[ProbeError] = None
    error: Optional[ProbeError] = None


class RecentDocument(BaseModel):
    kind: str
    id: str
    name: str
    version: Optional[int] = None
    updated_at: Optional[str] = None  # ISO 8601, UTC


Backend = Literal["postgres", "memory"]


class DocumentContents(BaseModel):
    store: Optional[Backend] = None
    total: Optional[int] = None
    kinds: List[KindCount] = []
    cq_status: Dict[str, int] = {}
    recent: List[RecentDocument] = []
    error: Optional[ProbeError] = None


class StoreContents(BaseModel):
    checked_at: str  # ISO 8601, UTC: when the reads ran, not when this copy was served
    cache_ttl_s: int
    graph: GraphContents
    search: SearchContents
    documents: DocumentContents


# ─── a read and its reason ──────────────────────────────────────────────────


def _reason(exc: BaseException) -> str:
    # By name: `api.services.store` is imported only when the documents are read.
    if type(exc).__name__ == "StoreUnavailable":
        return "unreachable"
    return infra_status.reason_of(exc)


def _try(what: str, read: Callable[[], T]) -> Tuple[Optional[T], Optional[str]]:
    """The value `read` returned, or the reason it returned none."""
    try:
        return read(), None
    except Exception as exc:  # noqa: BLE001 — a failed read is a state of the page
        reason = _reason(exc)
        if reason != "not_configured":
            log.warning("store contents: %s failed (%s): %s", what, reason, exc)
        return None, reason


def _cut(text: Any, chars: int) -> Optional[str]:
    if text is None:
        return None
    text = " ".join(str(text).split())
    return text if len(text) <= chars else text[: chars - 1] + "…"


# ─── graph ──────────────────────────────────────────────────────────────────

# The loader gives a node exactly one label.
_CLASS_COUNTS = "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS c"
_REL_COUNTS = "MATCH ()-[r]->() RETURN type(r) AS rel, count(r) AS c"
_IDENT = re.compile(r"^[A-Za-z_]\w*$")


def _sample_query(nodes: Any) -> Optional[str]:
    """One business key per class. Every class has its own key property
    (`sku_id`, `member_id`, …), so the query names each one; the names come
    from the registry, never from a request."""
    whens = " ".join(
        f"WHEN '{n.label}' THEN n.{n.key}"
        for n in nodes
        if _IDENT.match(str(n.label)) and _IDENT.match(str(n.key))
    )
    if not whens:
        return None
    return (
        "MATCH (n) WITH labels(n)[0] AS label, n "
        f"RETURN label, min(CASE label {whens} END) AS sample_id"
    )


def _cypher(query: str) -> List[Dict[str, Any]]:
    """A fixed, read-only query of this module (nothing a caller wrote)."""
    resp = aws_clients.neptune_status().execute_open_cypher_query(openCypherQuery=query)
    return resp.get("results") or []


def _column(rows: List[Dict[str, Any]], key: str, value: str) -> Dict[str, Any]:
    return {str(r[key]): r[value] for r in rows if r.get(key) and r.get(value) is not None}


def _graph_contents(
    nodes: Dict[str, int], samples: Dict[str, str], rels: Dict[str, int]
) -> GraphContents:
    """One row per registry class and relationship type, then whatever else the
    graph holds. A class the graph was asked about and has none of is a 0."""
    from ontology import registry as reg

    known_labels = {spec.label for spec in reg.NODES}
    classes = [
        ClassCount(
            label=spec.label,
            ko=spec.ko,
            entry=bool(spec.entry),
            count=nodes.get(spec.label, 0),
            sample_id=samples.get(spec.label),
        )
        for spec in reg.NODES
    ]
    classes += [
        ClassCount(label=label, count=count, sample_id=samples.get(label))
        for label, count in nodes.items()
        if label not in known_labels
    ]
    endpoints: Dict[str, Tuple[List[str], List[str]]] = {}
    for edge in reg.EDGES:
        sources, targets = endpoints.setdefault(edge.rel, ([], []))
        if edge.src not in sources:
            sources.append(edge.src)
        if edge.dst not in targets:
            targets.append(edge.dst)
    relationships = [
        RelationshipCount(rel=rel, sources=sources, targets=targets, count=rels.get(rel, 0))
        for rel, (sources, targets) in endpoints.items()
    ]
    relationships += [
        RelationshipCount(rel=rel, count=count) for rel, count in rels.items() if rel not in endpoints
    ]
    return GraphContents(
        nodes=sum(nodes.values()),
        edges=sum(rels.values()),
        classes=classes,
        relationships=relationships,
    )


def _graph() -> GraphContents:
    started = time.monotonic()

    def read() -> GraphContents:
        from ontology import registry as reg

        counted = _cypher(_CLASS_COUNTS)
        related = _cypher(_REL_COUNTS)
        # The sample keys are a third read, worth less than the counts: it is
        # sent only while it can still end in time, and its failure costs nothing else.
        sampled: List[Dict[str, Any]] = []
        query = _sample_query(reg.NODES)
        if query and time.monotonic() - started + _GRAPH_TIMEOUT_S <= _BUDGET_S:
            sampled = _try("graph sample keys", lambda: _cypher(query))[0] or []
        return _graph_contents(
            {k: int(v) for k, v in _column(counted, "label", "c").items()},
            {k: str(v) for k, v in _column(sampled, "label", "sample_id").items()},
            {k: int(v) for k, v in _column(related, "rel", "c").items()},
        )

    contents, reason = _try("graph", read)
    return contents if contents is not None else GraphContents(error=reason)


# ─── search ─────────────────────────────────────────────────────────────────


def _metadata(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _kind_of(meta: Dict[str, Any]) -> str:
    """`product` / `review` as the loader writes them (data/load.py); `other`
    for a document without a kind (a Knowledge Base chunk, for one)."""
    return str(meta.get("type") or "other")


def _kinds(client: Any, index: str) -> Tuple[List[KindCount], int, List[str]]:
    """Documents per kind over at most KIND_SCAN documents, how many were
    counted, and the `_id` of one document of each kind (largest kind first)."""
    body = {"size": KIND_SCAN, "query": {"match_all": {}}, "_source": [META_FIELD]}
    found = client.search(index=index, body=body, request_timeout=_SEARCH_TIMEOUT_S)
    hits = found["hits"]["hits"]
    counts: Counter = Counter()
    first: Dict[str, str] = {}
    for hit in hits:
        kind = _kind_of(_metadata((hit.get("_source") or {}).get(META_FIELD)))
        counts[kind] += 1
        if hit.get("_id"):
            first.setdefault(kind, str(hit["_id"]))
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return (
        [KindCount(kind=kind, count=count) for kind, count in ordered],
        len(hits),
        [first[kind] for kind, _ in ordered if kind in first],
    )


def _vector_field(client: Any, index: str) -> VectorField:
    mapping = client.indices.get_mapping(index=index, request_timeout=_SEARCH_TIMEOUT_S)
    for body in mapping.values():
        for name, prop in ((body.get("mappings") or {}).get("properties") or {}).items():
            if prop.get("type") == "knn_vector":
                method = prop.get("method") or {}
                return VectorField(
                    field=name,
                    dimension=prop.get("dimension"),
                    method=method.get("name"),
                    space_type=method.get("space_type"),
                    engine=method.get("engine"),
                )
    raise infra_status.Skip("not_found")


def _samples(client: Any, index: str, ids: List[str], in_time: Callable[[], bool]) -> List[SearchSample]:
    """One document of each kind when the kinds were read, then the first few
    documents up to SAMPLES. Only the text and the metadata are asked for: the
    vector never leaves the index."""

    def hits(query: Dict[str, Any], size: int) -> List[Dict[str, Any]]:
        body = {"size": size, "query": query, "_source": [TEXT_FIELD, META_FIELD]}
        return client.search(index=index, body=body, request_timeout=_SEARCH_TIMEOUT_S)["hits"]["hits"]

    picked: List[Dict[str, Any]] = []
    if ids:
        # By `_id`; a collection that refuses the query still gets the first documents below.
        picked = _try("search index samples by id", lambda: hits({"ids": {"values": ids[:SAMPLES]}}, SAMPLES))[0] or []
    if len(picked) < SAMPLES and (not picked or in_time()):
        seen = {hit.get("_id") for hit in picked}
        more = hits({"match_all": {}}, SAMPLES)
        picked += [hit for hit in more if hit.get("_id") not in seen]
    out: List[SearchSample] = []
    for hit in picked[:SAMPLES]:
        src = hit.get("_source") or {}
        meta = _metadata(src.get(META_FIELD))
        kind = _kind_of(meta)
        key = meta.get("review_id") if kind == "review" else meta.get("sku_id")
        out.append(SearchSample(
            id=_cut(key, NAME_CHARS),
            kind=kind,
            text=_cut(src.get(TEXT_FIELD), TEXT_CHARS),
        ))
    return out


def _search() -> SearchContents:
    index = get_settings().opensearch_index
    base = SearchContents(index=index)
    started = time.monotonic()

    def in_time() -> bool:
        return time.monotonic() - started + _SEARCH_TIMEOUT_S <= _BUDGET_S

    def read(what: str, ask: Callable[[], T]) -> Tuple[Optional[T], Optional[str]]:
        """A secondary read, or `unreachable` when the index answers too slowly
        for one more request: the group would be cut at the deadline and lose
        its count."""
        if not in_time():
            log.warning("store contents: %s not asked, the index answers too slowly", what)
            return None, "unreachable"
        return _try(what, ask)

    def count() -> Tuple[Any, int]:
        client = infra_status.search_client()
        return client, int(client.count(index=index, request_timeout=_SEARCH_TIMEOUT_S)["count"])

    counted, reason = _try("search index count", count)
    if counted is None:
        return base.model_copy(update={"error": reason})
    client, documents = counted
    kinds, kinds_error = read("search index kinds", lambda: _kinds(client, index))
    kind_counts, kinds_counted, sample_ids = kinds if kinds is not None else ([], None, [])
    vector, vector_error = read("search index mapping", lambda: _vector_field(client, index))
    samples, samples_error = read(
        "search index samples", lambda: _samples(client, index, sample_ids, in_time)
    )
    return base.model_copy(
        update={
            "documents": documents,
            "kinds": kind_counts,
            "kinds_counted": kinds_counted,
            "kinds_error": kinds_error,
            "vector": vector,
            "vector_error": vector_error,
            "samples": samples or [],
            "samples_error": samples_error,
        }
    )


# ─── documents ──────────────────────────────────────────────────────────────

_CQ_STATUSES = ("draft", "review", "approved", "retired")
# kind → the field shown as its name, and the service function that lists it.
_DEFINITIONS: Tuple[Tuple[str, str, str, str], ...] = (
    ("cq", "question", "api.services.cq", "list_cqs"),
    ("metric", "name", "api.services.metrics", "list_metrics"),
)


def _when(doc: Dict[str, Any]) -> _dt.datetime:
    try:
        when = _dt.datetime.fromisoformat(str(doc.get("updated_at")).replace("Z", "+00:00"))
    except ValueError:
        return _dt.datetime.min.replace(tzinfo=_dt.timezone.utc)
    return when if when.tzinfo else when.replace(tzinfo=_dt.timezone.utc)


def _definitions(kind: str, module: str, lister: str) -> List[Dict[str, Any]]:
    """The documents of one kind. Through its service when the service lists
    them (it seeds the built-in definitions first, so the counts are the ones
    the definition pages show), else straight from the store."""
    from api.services import store

    try:
        listed = getattr(importlib.import_module(module), lister, None)
    except ImportError:
        listed = None
    docs = listed() if callable(listed) else store.get_store().list(kind)
    if isinstance(docs, dict):  # a service that answers `{items: […], store: …}`
        docs = docs.get("items") or []
    return [doc for doc in docs if isinstance(doc, dict)]


def _documents() -> DocumentContents:
    def read() -> DocumentContents:
        from api.services import store

        kinds = {kind: (_definitions(kind, module, lister), name) for kind, name, module, lister in _DEFINITIONS}
        backend = store.get_store().backend
        status = Counter(str(doc.get("status") or "") for doc in kinds["cq"][0])
        rows = [
            (_when(doc), kind, str(doc.get("id") or ""), doc, name)
            for kind, (docs, name) in kinds.items()
            for doc in docs
        ]
        rows.sort(key=lambda r: (r[1], r[2]))  # a stable order among equal times
        rows.sort(key=lambda r: r[0], reverse=True)
        return DocumentContents(
            store=backend,  # checked by the model: postgres | memory
            total=len(rows),
            kinds=[KindCount(kind=kind, count=len(docs)) for kind, (docs, _) in kinds.items()],
            cq_status={
                **{s: status.get(s, 0) for s in _CQ_STATUSES},
                **{s: n for s, n in status.items() if s and s not in _CQ_STATUSES},
            },
            # Field by field: authors, owners and comments stay in the store.
            recent=[
                RecentDocument(
                    kind=kind,
                    id=doc_id,
                    name=_cut(doc.get(name), NAME_CHARS) or "",
                    version=doc.get("version") if isinstance(doc.get("version"), int) else None,
                    updated_at=str(doc["updated_at"]) if doc.get("updated_at") else None,
                )
                for _, kind, doc_id, doc, name in rows[:SAMPLES]
            ],
        )

    contents, reason = _try("document store", read)
    return contents if contents is not None else DocumentContents(error=reason)


# ─── the page ───────────────────────────────────────────────────────────────

# Field of StoreContents → its read, and what the field holds when the read gave nothing.
_PROBES: Dict[str, Tuple[Callable[[], BaseModel], Callable[[str], BaseModel]]] = {
    "graph": (_graph, lambda reason: GraphContents(error=reason)),
    "search": (
        _search,
        lambda reason: SearchContents(index=get_settings().opensearch_index, error=reason),
    ),
    "documents": (_documents, lambda reason: DocumentContents(error=reason)),
}

_pool = concurrent.futures.ThreadPoolExecutor(
    max_workers=len(_PROBES), thread_name_prefix="store-contents"
)
_cache_lock = threading.Lock()
_cache: Optional[Tuple[float, StoreContents]] = None


def _collect() -> StoreContents:
    checked_at = _dt.datetime.now(_dt.timezone.utc)
    groups = infra_status.gather(_PROBES, _pool, _DEADLINE_S, "store contents")
    return StoreContents(
        checked_at=infra_status.iso(checked_at) or "",
        cache_ttl_s=CACHE_TTL_S,
        **groups,  # type: ignore[arg-type]
    )


def collect() -> StoreContents:
    """Every store, read now or at most `CACHE_TTL_S` ago. One caller reads; a
    caller that arrives meanwhile waits for that result instead of asking the
    stores again."""
    global _cache
    with _cache_lock:
        if _cache is not None and time.monotonic() - _cache[0] < CACHE_TTL_S:
            return _cache[1]
        contents = _collect()
        _cache = (time.monotonic(), contents)
        return contents


def reset_cache() -> None:
    """Forget the kept result (tests)."""
    global _cache
    with _cache_lock:
        _cache = None
