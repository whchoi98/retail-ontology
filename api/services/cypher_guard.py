"""Read-only openCypher: the one path a query written outside this codebase
takes to the graph. A user saves it as a metric or a competency question; the
chat agent reaches the same definitions through `metric_run`.

Three steps, each independent of the others:

* `blocked_clause()` — the deterministic refusal of anything that is not a
  plain read (ADR-0019). It is the only wall: the API task role can write to
  Neptune because the loader runs on the same task definition, so there is no
  read-only IAM grant behind it. It is therefore stricter than a deny-list of
  write clauses alone: a query must start with a read clause, may not hold a
  write clause anywhere, may not call a procedure and may not hold a `\\u`
  escape.
* `analyze()` — which classes, relationships and properties the query names,
  and whether `ontology/registry.py` declares them (`ontology/cypher_refs.py`).
  No graph needed.
* `run_readonly()` — refusal, row cap, bounded result, timed.
"""
from __future__ import annotations

import json
import logging
import re
import time
from functools import lru_cache
from typing import Any, Dict, List, Optional

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError, ReadTimeoutError

from api.config import get_settings
from ontology import cypher_refs

log = logging.getLogger("ontology.cypher_guard")

# Write and destructive clauses, plus every procedure call. `\b` boundaries and
# IGNORECASE catch case mixing; `blocked_clause` also runs it over a comment-
# and backtick-stripped copy so `LOAD/**/CSV` or `` CALL `db`.x() `` cannot
# split a clause. No query this demo saves needs CALL, so all of it is refused
# instead of keeping an allow-list of namespaces.
WRITE_PATTERN = re.compile(
    r"\b("
    r"CREATE|DELETE|DETACH\s+DELETE|SET|REMOVE|MERGE|DROP|"
    r"FOREACH|LOAD\s+CSV|USING\s+PERIODIC\s+COMMIT|CALL"
    r")\b",
    re.IGNORECASE,
)
# What a read starts with. Anything else (EXPLAIN, PROFILE, a bare expression)
# is not something a definition needs.
_READ_START = re.compile(r"^\s*(MATCH|OPTIONAL\s+MATCH|WITH|UNWIND|RETURN)\b", re.IGNORECASE)
# Some Cypher parsers decode `\uXXXX` anywhere in the text, which would turn
# `SET` into SET after this check ran. Values belong in parameters.
_UNICODE_ESCAPE = re.compile(r"\\u", re.IGNORECASE)

# Cost cap for reads nobody reviewed. `MATCH (t:Transaction) RETURN t` would
# otherwise pull thousands of nodes into the response, and into the Bedrock
# toolResult when the agent runs a metric.
MAX_ROWS = 100
RESULT_MAX_BYTES = 32_000
# Answers about the caller, not the query: not authenticated, not authorised,
# throttled. The graph was not asked, so these are not a `QueryError`.
_NOT_ASKED = frozenset({401, 403, 408, 429})
# Neptune answered: the query ran out of its own budget.
_QUERY_BUDGET_CODES = frozenset({"TimeLimitExceededException", "MemoryLimitExceededException"})
_TRAILING_LIMIT = re.compile(
    r"\bLIMIT\s+(\d+|\$[A-Za-z_][A-Za-z0-9_]*)\s*$",
    re.IGNORECASE,
)
_CONNECT_TIMEOUT_S = 3
_READ_TIMEOUT_S = 20


class ReadOnlyViolation(ValueError):
    """The query is not a plain read; `clause` names what was refused."""

    def __init__(self, clause: str):
        super().__init__(f"read-only mode: {clause} rejected")
        self.clause = clause


class GraphUnavailable(RuntimeError):
    """Neptune is not reachable or did not answer: no statement about the data."""


class QueryError(RuntimeError):
    """Neptune answered and refused the query (syntax, unknown function, too slow)."""


def strip_comments(cypher: str, *, drop_backticks: bool = False) -> str:
    """Replace `//` and `/* */` comments with a space, honouring string
    literals and backtick identifiers.

    Cypher treats comments as whitespace, so `LOAD/**/CSV` or
    `CALL/**/db.labels()` execute but slip past a whitespace-only regex. The
    refusal therefore also runs on this normalised form (with backticks dropped
    so `` CALL `db`.labels() `` normalises to `CALL db.labels()`). String
    contents are kept verbatim: a keyword inside a literal stays visible (a
    false positive at worst, never a false negative).
    """
    out: List[str] = []
    i, n = 0, len(cypher)
    quote: Optional[str] = None
    while i < n:
        ch = cypher[i]
        if quote:
            if ch == "\\" and quote != "`" and i + 1 < n:
                out.append(cypher[i: i + 2])
                i += 2
                continue
            if ch == quote:
                quote = None
                if ch == "`" and drop_backticks:
                    i += 1
                    continue
            out.append(ch)
            i += 1
            continue
        if ch in ("'", '"', "`"):
            quote = ch
            if not (ch == "`" and drop_backticks):
                out.append(ch)
            i += 1
            continue
        if cypher.startswith("//", i):
            j = cypher.find("\n", i)
            i = n if j == -1 else j  # keep the newline itself
            out.append(" ")
            continue
        if cypher.startswith("/*", i):
            j = cypher.find("*/", i + 2)
            i = n if j == -1 else j + 2
            out.append(" ")
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def blocked_clause(cypher: str) -> Optional[str]:
    """What makes `cypher` something other than a plain read, upper-cased, or
    None for a read."""
    normalised = strip_comments(cypher, drop_backticks=True)
    m = WRITE_PATTERN.search(cypher) or WRITE_PATTERN.search(normalised)
    if m:
        return " ".join(m.group(0).upper().split())
    if _UNICODE_ESCAPE.search(cypher):
        return "\\u ESCAPE"
    if not _READ_START.match(normalised):
        first = normalised.split()
        return f"{first[0].upper()[:24]} AT START" if first else None
    return None


def cap_rows(cypher: str, limit: int = MAX_ROWS, params: Optional[Dict[str, Any]] = None) -> str:
    """Append `LIMIT <limit>` or clamp a larger trailing LIMIT.

    Expects comment-free input (so the appended clause cannot land inside a
    trailing `//` comment). A trailing `LIMIT $param` becomes a literal: the
    bound value when `params` holds a whole number for it (a metric's "top N"),
    never above the cap; the cap itself otherwise. The param may be reused
    elsewhere, so it is not rewritten. UNION and non-literal limits are still
    bounded by the slice in `truncate_rows`.
    """
    q = cypher.rstrip().rstrip(";").rstrip()
    m = _TRAILING_LIMIT.search(q)
    if not m:
        return f"{q}\nLIMIT {limit}"
    token = m.group(1)
    if token.startswith("$"):
        bound = (params or {}).get(token[1:])
        asked = bound if isinstance(bound, int) and not isinstance(bound, bool) else limit
        return f"{q[:m.start(1)]}{min(max(asked, 0), limit)}{q[m.end(1):]}"
    if int(token) > limit:
        return f"{q[:m.start(1)]}{limit}{q[m.end(1):]}"
    return q


def truncate_rows(
    rows: List[Any], max_rows: int = MAX_ROWS, max_bytes: int = RESULT_MAX_BYTES,
) -> Dict[str, Any]:
    """Bound a result by row count and serialized size, with an explicit marker
    so the reader knows it is looking at a partial answer."""
    total = len(rows)
    kept: List[Any] = []
    used = 0
    truncated = total > max_rows
    for row in rows[:max_rows]:
        size = len(json.dumps(row, ensure_ascii=False, default=str).encode("utf-8")) + 1
        if used + size > max_bytes:
            truncated = True
            break
        kept.append(row)
        used += size
    out: Dict[str, Any] = {"results": kept, "row_count": len(kept)}
    if truncated:
        out["truncated"] = True
        out["rows_returned_by_db"] = total
        out["note"] = (
            f"결과 {total}행 중 {len(kept)}행만 반환했습니다 "
            f"(최대 {max_rows}행, {max_bytes // 1000}KB). "
            "필요한 속성만 RETURN 하거나 집계와 LIMIT으로 범위를 좁혀 다시 실행하세요."
        )
    return out


def analyze(cypher: str) -> Dict[str, Any]:
    """Static report on a query: is it a read, what does it name, does the
    registry declare those names. JSON-able; `ok` is true only for a read whose
    every label, relationship, direction and property is declared."""
    from api.services import ontology_schema  # pydantic models: import on first use

    text = (cypher or "").strip()
    refs = cypher_refs.parse(strip_comments(text))
    found = cypher_refs.check(refs, ontology_schema.queryable_properties())
    clause = blocked_clause(text) if text else None
    return {
        "ok": bool(text) and clause is None and found.ok,
        "empty": not text,
        "read_only": clause is None,
        "blocked_clause": clause,
        "labels": sorted(refs.labels),
        "rels": sorted(refs.rels),
        "params": cypher_refs.params(text),
        "unknown_labels": found.unknown_labels,
        "unknown_rels": found.unknown_rels,
        "bad_patterns": found.bad_patterns,
        "unknown_props": found.unknown_props,
        "unknown_rel_props": found.unknown_rel_props,
        "not_loaded": found.not_loaded,
    }


def problems(report: Dict[str, Any]) -> List[str]:
    """The sentences shown for a query that `analyze()` did not pass."""
    out: List[str] = []
    if report["empty"]:
        return ["Cypher가 비어 있습니다"]
    if report["blocked_clause"]:
        out.append(f"읽기 전용 질의만 저장하고 실행합니다: {report['blocked_clause']} 사용 불가")
    for name in report["unknown_labels"]:
        out.append(f"온톨로지에 없는 클래스: {name}")
    for name in report["unknown_rels"]:
        out.append(f"온톨로지에 없는 관계: {name}")
    for pattern in report["bad_patterns"]:
        out.append(f"온톨로지에 없는 방향 또는 조합: {pattern}")
    for name in report["unknown_props"]:
        out.append(f"노드에 없는 속성: {name}")
    for name in report["unknown_rel_props"]:
        out.append(f"관계에 없는 속성: {name}")
    return out


@lru_cache(maxsize=1)
def _client():
    """A Neptune client that gives up early: a saved query is run from a page a
    person is looking at, and from a chat tool with its own budget."""
    s = get_settings()
    return boto3.client(
        "neptunedata",
        region_name=s.aws_region,
        endpoint_url=f"https://{s.neptune_endpoint}:{s.neptune_port}",
        config=Config(
            connect_timeout=_CONNECT_TIMEOUT_S,
            read_timeout=_READ_TIMEOUT_S,
            retries={"total_max_attempts": 1, "mode": "standard"},
        ),
    )


def run_readonly(
    cypher: str, params: Optional[Dict[str, Any]] = None, *, max_rows: int = MAX_ROWS,
) -> Dict[str, Any]:
    """Run a read against Neptune: `{results, row_count, latency_ms, truncated?}`.

    Raises `ReadOnlyViolation` before anything is sent, `GraphUnavailable` when
    the graph cannot be asked, `QueryError` when it refuses the query.
    """
    text = (cypher or "").strip()
    if not text:
        raise QueryError("empty cypher")
    clause = blocked_clause(text)
    if clause:
        log.warning("refused clause %r in cypher=%r", clause, text[:200])
        raise ReadOnlyViolation(clause)
    # Comments are whitespace in Cypher, so executing the stripped form is
    # semantically identical and lets `cap_rows` append safely.
    capped = cap_rows(strip_comments(text), max_rows, params)
    kwargs: Dict[str, Any] = {"openCypherQuery": capped}
    if params:
        kwargs["parameters"] = json.dumps(params, ensure_ascii=False, default=str)
    t0 = time.perf_counter()
    try:
        rows = _client().execute_open_cypher_query(**kwargs).get("results", []) or []
    except ClientError as e:
        meta = e.response.get("ResponseMetadata", {})
        status = int(meta.get("HTTPStatusCode") or 0)
        code = str(e.response.get("Error", {}).get("Code") or "")
        if code in _QUERY_BUDGET_CODES or (400 <= status < 500 and status not in _NOT_ASKED):
            detail = str(e.response.get("Error", {}).get("Message") or code)[:300]
            raise QueryError(detail) from e
        raise GraphUnavailable(code or f"neptune {status}") from e
    except ReadTimeoutError as e:
        # The connection was made and the answer did not come: the query is slow.
        raise QueryError(f"{_READ_TIMEOUT_S}초 안에 끝나지 않았습니다") from e
    except BotoCoreError as e:
        # No credentials, no route to the endpoint, connect timeout.
        raise GraphUnavailable(type(e).__name__) from e
    out = truncate_rows(rows, max_rows)
    out["latency_ms"] = int((time.perf_counter() - t0) * 1000)
    return out
