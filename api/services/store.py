"""Document store for what users define at runtime: competency questions and metrics.

One table, `(kind, id) -> jsonb`, on the Aurora PostgreSQL cluster the data
stack already runs and nothing used until now (ADR-0019). The two API tasks
share it, so a definition saved through one is visible through the other.

Without a reachable database the store is an in-process dict seeded with the
built-in definitions: the pages still render and a definition can be tried out,
but it is lost on restart and not shared between tasks. `backend` says which
one answered. The API passes it on (`store: "postgres" | "memory"`) so the UI
never presents a memory write as saved.

The graph is not written here. Definitions only read it, through the
read-only gateway (`cypher_guard`); the one router that writes to Neptune is
`routers/ingest.py`.
"""
from __future__ import annotations

import copy
import json
import logging
import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from botocore.config import Config

from api.aws_clients import session as boto_session
from api.config import get_settings

log = logging.getLogger("ontology.store")

Doc = Dict[str, Any]
Seed = List[Tuple[str, Doc]]

TABLE = "ontology_docs"
_PROBE_INTERVAL_S = 60.0
_CONNECT_TIMEOUT_S = 5
# Every statement here touches one row or a few dozen. Anything slower is a lock
# held elsewhere or a sick database: fail the request instead of holding the
# process-wide connection.
_SESSION_OPTIONS = "-c statement_timeout=5000 -c lock_timeout=5000"
# The shared boto3 config retries eight times with long timeouts; a page is
# waiting on this read.
_SECRET_CONFIG = Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2, "mode": "standard"})


class StoreUnavailable(RuntimeError):
    """The database was in use and stopped answering. Nothing was written."""


class NotFound(KeyError):
    pass


class AlreadyExists(ValueError):
    pass


class Forbidden(PermissionError):
    """The caller may not change this document. Who may is the services' rule
    (`definitions.may_change`); `reason` is the sentence shown to the caller."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class SecretIncomplete(RuntimeError):
    """The cluster secret lacks a field the connection needs. The message names
    the missing fields and nothing else, so it is safe to log."""


def _storable(value: Any) -> Any:
    """`value` without U+0000. jsonb cannot hold it (PostgreSQL refuses the
    whole document), so both backends drop it and store the same thing."""
    if isinstance(value, str):
        return value.replace("\x00", "") if "\x00" in value else value
    if isinstance(value, dict):
        return {_storable(k): _storable(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_storable(v) for v in value]
    return value


class MemoryStore:
    """The same interface as `PostgresStore`, held in this process.

    * `list(kind)`, `get(kind, id)`, `create(kind, id, body)`, `delete(kind, id)`
    * `mutate(kind, id, fn)` — read, change and write one document atomically.
      `fn` gets a copy and returns the new body; raising inside it leaves the
      document untouched.
    * `seed(kind, docs, version)` — insert the built-in documents once per
      `version`. Existing ids are kept, so an edited built-in survives.
    """

    backend = "memory"

    def __init__(self) -> None:
        self._docs: Dict[Tuple[str, str], Doc] = {}
        self._seeded: Dict[str, int] = {}
        self._lock = threading.RLock()
        self.writes = 0  # creates, changes and deletes made here (seeding is not one)

    def list(self, kind: str) -> List[Doc]:
        with self._lock:
            return [copy.deepcopy(v) for (k, _), v in sorted(self._docs.items()) if k == kind]

    def get(self, kind: str, doc_id: str) -> Optional[Doc]:
        with self._lock:
            doc = self._docs.get((kind, doc_id))
            return copy.deepcopy(doc) if doc is not None else None

    def create(self, kind: str, doc_id: str, body: Doc) -> Doc:
        with self._lock:
            if (kind, doc_id) in self._docs:
                raise AlreadyExists(doc_id)
            stored = _storable(copy.deepcopy(body))
            self._docs[(kind, doc_id)] = stored
            self.writes += 1
            return copy.deepcopy(stored)

    def mutate(self, kind: str, doc_id: str, fn: Callable[[Doc], Doc]) -> Doc:
        with self._lock:
            current = self._docs.get((kind, doc_id))
            if current is None:
                raise NotFound(doc_id)
            updated = _storable(fn(copy.deepcopy(current)))
            self._docs[(kind, doc_id)] = copy.deepcopy(updated)
            self.writes += 1
            return updated

    def delete(self, kind: str, doc_id: str) -> bool:
        with self._lock:
            removed = self._docs.pop((kind, doc_id), None) is not None
            self.writes += int(removed)
            return removed

    def seed(self, kind: str, docs: Seed, version: int) -> None:
        with self._lock:
            if self._seeded.get(kind, 0) >= version:
                return
            for doc_id, body in docs:
                self._docs.setdefault((kind, doc_id), copy.deepcopy(body))
            self._seeded[kind] = version


_DDL = f"""
CREATE TABLE IF NOT EXISTS {TABLE} (
    kind        text        NOT NULL,
    id          text        NOT NULL,
    body        jsonb       NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, id)
)
"""
_SEED_KIND = "_seed"


class PostgresStore:
    """One connection per process behind a lock. The routes that use it are
    definition screens and two chat tools, not a hot path. A dropped connection
    is reopened once."""

    backend = "postgres"

    def __init__(self, dsn: str):
        import psycopg  # local import: a missing driver falls back to memory

        self._psycopg = psycopg
        self._dsn = dsn
        self._conn: Any = None
        self._lock = threading.RLock()
        with self._lock:
            conn = self._connection()
            try:
                conn.execute(_DDL)
            except psycopg.errors.UniqueViolation:
                # IF NOT EXISTS is not atomic across sessions: two tasks starting
                # together can both pass the existence check, and the loser's row
                # in pg_type then fails on its unique index. The table is there.
                pass

    def _connection(self) -> Any:
        if self._conn is None or self._conn.closed:
            self._conn = self._psycopg.connect(
                self._dsn,
                autocommit=True,
                connect_timeout=_CONNECT_TIMEOUT_S,
                options=_SESSION_OPTIONS,
            )
        return self._conn

    def close(self) -> None:
        with self._lock:
            self._drop_connection()

    def _drop_connection(self) -> None:
        try:
            if self._conn is not None:
                self._conn.close()
        except Exception:  # noqa: BLE001 — already broken, which is why it is dropped
            pass
        self._conn = None

    def _run(self, work: Callable[[Any], Any]) -> Any:
        lost = (self._psycopg.OperationalError, self._psycopg.InterfaceError)
        # A timeout is not a lost connection (both are OperationalError
        # subclasses, so this is caught first): the session is fine and waiting
        # again would only double the time the caller is held.
        timed_out = (self._psycopg.errors.QueryCanceled, self._psycopg.errors.LockNotAvailable)
        with self._lock:
            for attempt in (1, 2):
                try:
                    return work(self._connection())
                except timed_out as e:
                    raise StoreUnavailable(type(e).__name__) from e
                except lost as e:
                    self._drop_connection()
                    if attempt == 2:
                        raise StoreUnavailable(type(e).__name__) from e
        raise AssertionError("unreachable")

    def _jsonb(self, body: Doc) -> Any:
        return self._psycopg.types.json.Jsonb(body)

    def list(self, kind: str) -> List[Doc]:
        def work(conn: Any) -> List[Doc]:
            cur = conn.execute(f"SELECT body FROM {TABLE} WHERE kind = %s ORDER BY id", (kind,))
            return [row[0] for row in cur.fetchall()]

        return self._run(work)

    def get(self, kind: str, doc_id: str) -> Optional[Doc]:
        def work(conn: Any) -> Optional[Doc]:
            cur = conn.execute(
                f"SELECT body FROM {TABLE} WHERE kind = %s AND id = %s", (kind, doc_id),
            )
            row = cur.fetchone()
            return row[0] if row else None

        return self._run(work)

    def create(self, kind: str, doc_id: str, body: Doc) -> Doc:
        body = _storable(body)

        def work(conn: Any) -> Doc:
            cur = conn.execute(
                f"INSERT INTO {TABLE} (kind, id, body) VALUES (%s, %s, %s) "
                "ON CONFLICT (kind, id) DO NOTHING",
                (kind, doc_id, self._jsonb(body)),
            )
            if cur.rowcount == 0:
                raise AlreadyExists(doc_id)
            return body

        return self._run(work)

    def mutate(self, kind: str, doc_id: str, fn: Callable[[Doc], Doc]) -> Doc:
        def work(conn: Any) -> Doc:
            with conn.transaction():
                cur = conn.execute(
                    f"SELECT body FROM {TABLE} WHERE kind = %s AND id = %s FOR UPDATE",
                    (kind, doc_id),
                )
                row = cur.fetchone()
                if row is None:
                    raise NotFound(doc_id)
                updated = _storable(fn(row[0]))
                conn.execute(
                    f"UPDATE {TABLE} SET body = %s, updated_at = now() WHERE kind = %s AND id = %s",
                    (self._jsonb(updated), kind, doc_id),
                )
                return updated

        return self._run(work)

    def delete(self, kind: str, doc_id: str) -> bool:
        def work(conn: Any) -> bool:
            cur = conn.execute(f"DELETE FROM {TABLE} WHERE kind = %s AND id = %s", (kind, doc_id))
            return cur.rowcount > 0

        return self._run(work)

    def seed(self, kind: str, docs: Seed, version: int) -> None:
        def work(conn: Any) -> None:
            with conn.transaction():
                # The marker row is the lock: of two tasks starting together, the
                # second waits here and then finds the version already recorded.
                conn.execute(
                    f"INSERT INTO {TABLE} (kind, id, body) VALUES (%s, %s, %s) "
                    "ON CONFLICT (kind, id) DO NOTHING",
                    (_SEED_KIND, kind, self._jsonb({"version": 0})),
                )
                cur = conn.execute(
                    f"SELECT body FROM {TABLE} WHERE kind = %s AND id = %s FOR UPDATE",
                    (_SEED_KIND, kind),
                )
                if int(cur.fetchone()[0].get("version", 0)) >= version:
                    return  # leaving the block commits the marker row and frees the lock
                for doc_id, body in docs:
                    conn.execute(
                        f"INSERT INTO {TABLE} (kind, id, body) VALUES (%s, %s, %s) "
                        "ON CONFLICT (kind, id) DO NOTHING",
                        (kind, doc_id, self._jsonb(_storable(body))),
                    )
                conn.execute(
                    f"UPDATE {TABLE} SET body = %s, updated_at = now() WHERE kind = %s AND id = %s",
                    (self._jsonb({"version": version}), _SEED_KIND, kind),
                )

        self._run(work)


def _dsn() -> Optional[str]:
    """Connection string: `DOC_STORE_DSN` (local runs, tests) or the cluster's
    secret. `DOC_STORE_BACKEND=memory` skips the database altogether."""
    if os.environ.get("DOC_STORE_BACKEND", "").lower() == "memory":
        return None
    explicit = os.environ.get("DOC_STORE_DSN", "")
    if explicit:
        return explicit
    settings = get_settings()
    if not settings.aurora_secret_arn:
        return None
    from psycopg.conninfo import make_conninfo

    client = boto_session().client("secretsmanager", config=_SECRET_CONFIG)
    secret = json.loads(client.get_secret_value(SecretId=settings.aurora_secret_arn)["SecretString"])
    missing = [key for key in ("host", "username", "password") if not secret.get(key)]
    if missing:
        raise SecretIncomplete(f"cluster secret has no {', '.join(missing)}")
    return make_conninfo(
        host=secret["host"],
        port=secret.get("port", 5432),
        user=secret["username"],
        password=secret["password"],
        dbname=secret.get("dbname") or settings.aurora_database_name,
        sslmode="require",
    )


_store: Any = None
_next_probe = 0.0
_store_lock = threading.Lock()


def _probe() -> Optional[PostgresStore]:
    """The database store if it answers now; else None, with a log line saying why."""
    try:
        dsn = _dsn()
        return PostgresStore(dsn) if dsn else None
    except Exception as e:  # noqa: BLE001 — any failure means "not now"
        # The message can carry the host name; the type is enough to act on.
        # `SecretIncomplete` only names the fields that are absent, so it is shown.
        reason = type(e).__name__
        if isinstance(e, SecretIncomplete):
            reason = f"{reason}: {e}"
        log.warning("document store: database unreachable (%s), using memory", reason)
        return None


def get_store() -> Any:
    """The database when it answers, else the in-process fallback.

    A failed first connection is retried every `_PROBE_INTERVAL_S`: a task that
    started before the database was reachable moves over on its own, and what
    was written to memory until then is discarded (the web says so while it
    lasts). Once on the database there is no way back to memory: a later outage
    raises `StoreUnavailable` instead of quietly diverging from the other task.
    """
    global _store, _next_probe
    with _store_lock:
        if _store is not None and _store.backend == "postgres":
            return _store
        if _store is not None and time.monotonic() < _next_probe:
            return _store
        _next_probe = time.monotonic() + _PROBE_INTERVAL_S
        if _store is None:
            # Nothing to answer from yet, so callers wait for the first probe: no
            # one writes to a memory store that is about to be replaced.
            _store = _probe() or MemoryStore()
            if _store.backend == "postgres":
                log.info("document store: postgres")
            return _store
        memory = _store
    # A later probe can take seconds (secret read, connect timeout). It runs
    # outside the lock, in the one caller that claimed it; the others keep
    # answering from memory.
    found = _probe()
    if found is None:
        return memory
    with _store_lock:
        current = _store
        if current is not None and current is not memory:
            found.close()  # replaced meanwhile; this connection is not needed
            return current
        discarded = getattr(memory, "writes", 0)
        if discarded:
            log.warning(
                "document store: postgres, %d change(s) made in memory are discarded", discarded,
            )
        else:
            log.info("document store: postgres")
        _store = found
        return found


def reset_store() -> None:
    """Forget the chosen backend (tests; nothing in the API calls this)."""
    global _store, _next_probe
    with _store_lock:
        _store = None
        _next_probe = 0.0
