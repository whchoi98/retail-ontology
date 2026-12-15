"""Scenario A — POST /api/search (+ /api/search/stream SSE variant)."""
from __future__ import annotations

import json
import time
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.services import neptune, search

router = APIRouter(tags=["search"])


# The result graph is the top hits and what they connect to directly. Two
# hops reach every product that shares a channel or a category with a hit
# (about a thousand nodes on the synthetic dataset), which nobody can read.
_SUBGRAPH_HOPS = 1


class SearchRequest(BaseModel):
    q: str = Field(min_length=1, max_length=500, description="자연어 검색어")
    persona: Optional[str] = None
    top_k: int = Field(default=10, ge=1, le=50)
    include_subgraph: bool = True


class SearchHitOut(BaseModel):
    sku_id: str
    score: float
    text: str
    metadata: Dict[str, Any]


class SearchResponse(BaseModel):
    hits: List[SearchHitOut]
    subgraph: Dict[str, Any]
    query_echo: str
    # "rerank" when the Bedrock reranker ordered the hits, "rrf" when they are
    # in fusion order (no reranker in the region, or it failed).
    ranked_by: Literal["rrf", "rerank"] = "rrf"


@router.post("/search", response_model=SearchResponse)
def search_endpoint(req: SearchRequest) -> SearchResponse:
    info: Dict[str, Any] = {}
    hits = search.hybrid_search(req.q, top_k=req.top_k, info=info)
    subgraph: Dict[str, Any] = {"nodes": [], "edges": []}
    if req.include_subgraph and hits:
        try:
            subgraph = neptune.subgraph_for_skus([h["sku_id"] for h in hits[:5]], hops=_SUBGRAPH_HOPS)
        except Exception:  # noqa: BLE001
            subgraph = {"nodes": [], "edges": [], "_error": "subgraph_unavailable"}
    return SearchResponse(
        hits=[SearchHitOut(**h) for h in hits],
        subgraph=subgraph,
        query_echo=req.q,
        ranked_by=_ranked_by(info),
    )


def _ranked_by(info: Dict[str, Any]) -> str:
    """What `hybrid_search` reported; fusion order unless it says otherwise."""
    return "rerank" if info.get("ranked_by") == "rerank" else "rrf"


def _sse(event: str, data: Dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/search/stream")
def search_stream(req: SearchRequest) -> StreamingResponse:
    """SSE variant — emits phase events for BM25/KNN/RRF progress plus a final
    `result` event with the same shape as POST /search.
    Web client `streamSSE<SearchResponse>` consumes the result event.
    Phases are estimated from a single hybrid_search() call (no per-stage
    instrumentation in services/search.py); the demo uses the breakdown
    purely as a visible progress indicator. The `rerank` phase is emitted only
    when the reranker actually ordered the hits — never as a label for a step
    that fell back to RRF order."""
    def stream():
        t0 = time.perf_counter()
        yield _sse("phase", {"name": "bm25", "detail": "Nori 한글 BM25"})
        yield _sse("phase", {"name": "knn", "detail": "Cohere embed-v4 KNN"})
        info: Dict[str, Any] = {}
        try:
            hits = search.hybrid_search(req.q, top_k=req.top_k, info=info)
        except Exception as exc:  # noqa: BLE001
            yield _sse("phase", {"name": "error", "detail": str(exc)[:200]})
            yield _sse("result", {
                "hits": [], "subgraph": {"nodes": [], "edges": []},
                "query_echo": req.q, "ranked_by": "rrf",
            })
            return
        elapsed = int((time.perf_counter() - t0) * 1000)
        ranked_by = _ranked_by(info)
        yield _sse("phase", {"name": "rrf", "ms": elapsed, "detail": "RRF 융합"})
        if ranked_by == "rerank":
            yield _sse("phase", {"name": "rerank", "detail": "Bedrock 재순위화"})
        subgraph: Dict[str, Any] = {"nodes": [], "edges": []}
        if req.include_subgraph and hits:
            try:
                subgraph = neptune.subgraph_for_skus([h["sku_id"] for h in hits[:5]], hops=_SUBGRAPH_HOPS)
            except Exception:  # noqa: BLE001
                subgraph = {"nodes": [], "edges": [], "_error": "subgraph_unavailable"}
        yield _sse("result", {
            "hits": hits,
            "subgraph": subgraph,
            "query_echo": req.q,
            "ranked_by": ranked_by,
        })

    return StreamingResponse(stream(), media_type="text/event-stream")
