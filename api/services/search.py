"""
Hybrid search: OpenSearch BM25 (Nori) + KNN (Cohere embed), merged by RRF.

Pipeline (spec § 7.1):
  1. Guardrails sweep on the query (PII safety per spec § 10.2)
  2. Embed query (Cohere)
  3. OpenSearch BM25 on Korean text + KNN on the vector field, merged by RRF
  4. Bedrock Rerank top-100 → top-k when a reranker is reachable. The
     configured `cohere.rerank-v3` does not exist in ap-northeast-2, so the
     deployed demo returns RRF order; `info["ranked_by"]` reports which.
"""
from __future__ import annotations

import json
from functools import lru_cache
from typing import Any, Dict, List, Optional, TypedDict
from urllib.parse import urlparse

from opensearchpy import AWSV4SignerAuth, OpenSearch, RequestsHttpConnection

from api.aws_clients import bedrock_runtime, session
from api.config import get_settings
from api.services import embedding, guardrails


class SearchHit(TypedDict):
    sku_id: str
    score: float
    text: str
    metadata: Dict[str, Any]


def hybrid_search(
    query: str,
    *,
    top_k: int = 10,
    candidate_pool: int = 100,
    apply_guardrails: bool = True,
    rerank: bool = True,
    info: Optional[Dict[str, Any]] = None,
) -> List[SearchHit]:
    """BM25 + KNN merged by RRF, then reranked when a reranker is reachable.

    `info`, when given, is filled with `ranked_by`: "rerank" if the Bedrock
    reranker ordered the hits, "rrf" if they are in fusion order (reranker not
    configured, not available in the region, or failed). Callers that show the
    pipeline to a user read it instead of assuming the rerank happened.
    """
    settings = get_settings()
    if info is not None:
        info["ranked_by"] = "rrf"
    if apply_guardrails:
        scrubbed = guardrails.apply_or_none(query, source="INPUT") or query
    else:
        scrubbed = query

    qvec = embedding.embed_query(scrubbed)

    # AOSS rejects OpenSearch's `hybrid` query plugin
    # ('unsupported_operation_exception'). We run match (BM25/Nori) and KNN
    # as separate searches and merge with Reciprocal Rank Fusion (RRF).
    # RRF gives quality close to native hybrid (k≈60 is the standard tuning).
    knn_body = {
        "size": candidate_pool,
        "query": {
            "knn": {
                "bedrock-knowledge-base-default-vector": {
                    "vector": qvec, "k": candidate_pool,
                }
            }
        },
        "_source": ["AMAZON_BEDROCK_TEXT_CHUNK", "AMAZON_BEDROCK_METADATA"],
    }
    bm25_body = {
        "size": candidate_pool,
        "query": {
            "match": {
                "AMAZON_BEDROCK_TEXT_CHUNK": {
                    "query": scrubbed, "analyzer": "korean_nori",
                }
            }
        },
        "_source": ["AMAZON_BEDROCK_TEXT_CHUNK", "AMAZON_BEDROCK_METADATA"],
    }
    client = _os_client()
    knn_raw = client.search(index=settings.opensearch_index, body=knn_body)
    bm25_raw = client.search(index=settings.opensearch_index, body=bm25_body)
    hits_raw = _rrf_merge(knn_raw, bm25_raw, k=60)

    candidates: List[SearchHit] = []
    for h in hits_raw:
        src = h.get("_source", {})
        meta = _parse_metadata(src.get("AMAZON_BEDROCK_METADATA", ""))
        # AOSS doesn't accept custom _id; original SKU/review id is in metadata
        original_id = meta.get("sku_id") or meta.get("review_id") or h.get("_id", "")
        candidates.append(SearchHit(
            sku_id=original_id,
            score=float(h.get("_rrf_score") or h.get("_score", 0.0)),
            text=src.get("AMAZON_BEDROCK_TEXT_CHUNK", ""),
            metadata=meta,
        ))

    if not rerank or not settings.bedrock_reranker_inference_profile_arn or not candidates:
        return candidates[:top_k]

    # Reranker is optional — Cohere rerank-v3 may not be available in all
    # regions/accounts. Fall back to KNN+BM25 RRF order on any error.
    try:
        ranked = _bedrock_rerank(scrubbed, candidates, top_k)
    except Exception:
        return candidates[:top_k]
    if info is not None:
        info["ranked_by"] = "rerank"
    return ranked


def _bedrock_rerank(query: str, candidates: List[SearchHit], top_k: int) -> List[SearchHit]:
    settings = get_settings()
    docs = [{"text": c["text"]} for c in candidates]
    body = {"query": query, "documents": docs, "top_n": top_k}
    resp = bedrock_runtime().invoke_model(
        modelId=settings.bedrock_reranker_inference_profile_arn,
        body=json.dumps(body),
        contentType="application/json",
        accept="application/json",
    )
    payload = json.loads(resp["body"].read())
    out: List[SearchHit] = []
    for r in payload.get("results", []):
        idx = r["index"]
        c = dict(candidates[idx])
        c["score"] = float(r.get("relevance_score", 0.0))
        out.append(c)  # type: ignore[arg-type]
    return out


def _parse_metadata(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw:
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {"_raw": raw}
    return {}


def _rrf_merge(
    *raws: Dict[str, Any], k: int = 60,
) -> List[Dict[str, Any]]:
    """
    Reciprocal Rank Fusion: score(d) = sum_i 1/(k + rank_i(d)).
    Standard k=60 from the original RRF paper. Higher k gives smoother fusion;
    lower k weights top-ranked candidates more heavily.
    """
    scores: Dict[str, float] = {}
    pool: Dict[str, Dict[str, Any]] = {}
    for raw in raws:
        hits = raw.get("hits", {}).get("hits", []) or []
        for rank, h in enumerate(hits):
            hid = h.get("_id", "")
            if not hid:
                continue
            scores[hid] = scores.get(hid, 0.0) + 1.0 / (k + rank + 1)
            pool[hid] = h  # keep one copy per id (last wins; equivalent fields)
    fused = sorted(pool.values(),
                   key=lambda h: scores.get(h.get("_id", ""), 0.0),
                   reverse=True)
    for h in fused:
        h["_rrf_score"] = scores.get(h.get("_id", ""), 0.0)
    return fused


@lru_cache(maxsize=1)
def _os_client() -> OpenSearch:
    """opensearch-py with SigV4 — manual signing via botocore had inconsistent
    header normalization that AOSS rejects with 403 (same issue we hit in
    scripts/create_kb_index.py)."""
    settings = get_settings()
    host = urlparse(settings.opensearch_endpoint).netloc or settings.opensearch_endpoint
    creds = session().get_credentials()
    return OpenSearch(
        hosts=[{"host": host, "port": 443}],
        http_auth=AWSV4SignerAuth(creds, settings.aws_region, "aoss"),
        use_ssl=True, verify_certs=True,
        connection_class=RequestsHttpConnection, pool_maxsize=4,
        timeout=settings.request_timeout_seconds,
    )
