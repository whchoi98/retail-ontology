"""Run the ontology's rules (`ontology/rules.py`) against the graph.

Each rule's Cypher returns the rows that break it, so a rule passes when the
query comes back empty. The queries go through the read-only gateway like any
other (`cypher_guard.run_readonly`).

When Neptune cannot be asked, every rule is reported as `skipped` and the run
says `graph: "unavailable"`: the API image carries no dataset to fall back on,
and a result never claims more than it checked. (The tests hold the same rules
against the generated dataset, replayed in memory.)
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional

from api.services import cypher_guard
from ontology import rules as rl

log = logging.getLogger("retail.rule_check")

SAMPLE_ROWS = 10
_CACHE_TTL_S = 600

_cache: Dict[str, Any] = {"at": 0.0, "result": None}
_run_lock = threading.Lock()


def describe(rule: rl.Rule) -> Dict[str, Any]:
    return {
        "id": rule.id,
        "kind": rule.kind,
        "title": rule.title,
        "severity": rule.severity,
        "labels": list(rule.labels),
        "rels": list(rule.rels),
        "cypher": rule.cypher,
        "sparql": rule.sparql,
        "shacl": rule.shacl,
    }


def list_rules() -> List[Dict[str, Any]]:
    return [describe(r) for r in rl.rules()]


def _outcome(rule: rl.Rule, rows: List[Any], latency_ms: Optional[int] = None) -> Dict[str, Any]:
    more = len(rows) > rl.VIOLATION_LIMIT
    count = min(len(rows), rl.VIOLATION_LIMIT)
    if count == 0:
        status = "pass"
    else:
        status = "fail" if rule.severity == "violation" else "warn"
    out: Dict[str, Any] = {
        "rule_id": rule.id,
        "status": status,
        "violations": count,
        "more": more,
        "sample": rows[:SAMPLE_ROWS],
    }
    if latency_ms is not None:
        out["latency_ms"] = latency_ms
    return out


def _on_graph(rule: rl.Rule) -> Dict[str, Any]:
    try:
        result = cypher_guard.run_readonly(rule.cypher, max_rows=rl.VIOLATION_LIMIT + 1)
    except cypher_guard.GraphUnavailable:
        raise
    except (cypher_guard.QueryError, cypher_guard.ReadOnlyViolation) as e:
        # This rule, not the run.
        return {"rule_id": rule.id, "status": "error", "violations": 0, "detail": str(e)[:300]}
    return _outcome(rule, result["results"], result["latency_ms"])


def _on_graph_after_probe(rule: rl.Rule) -> Dict[str, Any]:
    """The probe showed the graph answers. A later rule it does not answer (a
    5xx, a dropped connection) is that rule's error: it must not discard the
    others' results."""
    try:
        return _on_graph(rule)
    except cypher_guard.GraphUnavailable as e:
        return {
            "rule_id": rule.id,
            "status": "error",
            "violations": 0,
            "detail": f"그래프가 이 규칙의 질의에 응답하지 못했습니다 ({e})"[:300],
        }


def _skipped(rule: rl.Rule) -> Dict[str, Any]:
    return {
        "rule_id": rule.id,
        "status": "skipped",
        "violations": 0,
        "detail": "그래프에 연결하지 못해 실행하지 않았습니다",
    }


def _summarise(results: List[Dict[str, Any]], graph: str) -> Dict[str, Any]:
    counts = {"pass": 0, "fail": 0, "warn": 0, "skipped": 0, "error": 0}
    for r in results:
        counts[r["status"]] += 1
    return {
        "graph": graph,
        "ran_at": int(time.time()),
        "total": len(results),
        **counts,
        "results": results,
    }


def run_rules() -> Dict[str, Any]:
    """Run every rule now and remember the outcome for `last_run()`."""
    all_rules = rl.rules()
    with _run_lock:
        try:
            # One probe decides whether the rules run; the rest go in parallel.
            first = _on_graph(all_rules[0])
        except cypher_guard.GraphUnavailable as e:
            log.info("rules: graph unavailable (%s), nothing was checked", e)
            result = _summarise([_skipped(r) for r in all_rules], "unavailable")
        else:
            with ThreadPoolExecutor(max_workers=6) as pool:
                rest = list(pool.map(_on_graph_after_probe, all_rules[1:]))
            result = _summarise([first, *rest], "neptune")
        _cache["at"] = time.time()
        _cache["result"] = result
        return result


def last_run() -> Optional[Dict[str, Any]]:
    """The most recent run in this process, if it is younger than the cache
    TTL. Each API task keeps its own."""
    if _cache["result"] is not None and time.time() - _cache["at"] < _CACHE_TTL_S:
        return _cache["result"]
    return None
