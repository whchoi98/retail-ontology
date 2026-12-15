"""The document store (`api/services/store.py`): one interface, two backends.

The in-process store is always tested. The PostgreSQL store runs the same
contract when `DOC_STORE_TEST_DSN` names a database to use (and `psycopg` is
installed); otherwise those tests skip and say so.
"""
from __future__ import annotations

import os
from typing import Any

import pytest

from api.services import store as st

TEST_DSN = os.environ.get("DOC_STORE_TEST_DSN", "")


def _postgres() -> Any:
    pytest.importorskip("psycopg", reason="psycopg is not installed")
    if not TEST_DSN:
        pytest.skip("DOC_STORE_TEST_DSN is not set: PostgreSQL store not exercised")
    pg = st.PostgresStore(TEST_DSN)
    pg._run(lambda conn: conn.execute(f"DELETE FROM {st.TABLE}"))
    return pg


@pytest.fixture(params=["memory", "postgres"])
def backend(request):
    if request.param == "memory":
        yield st.MemoryStore()
        return
    pg = _postgres()
    yield pg
    pg.close()


def test_create_get_list_delete(backend):
    assert backend.list("metric") == []
    made = backend.create("metric", "b", {"id": "b", "name": "둘"})
    backend.create("metric", "a", {"id": "a", "name": "하나"})
    backend.create("cq", "a", {"id": "a", "question": "다른 종류"})
    assert made == {"id": "b", "name": "둘"}
    assert [d["id"] for d in backend.list("metric")] == ["a", "b"]  # by id
    assert backend.get("metric", "a") == {"id": "a", "name": "하나"}
    assert backend.get("metric", "zzz") is None
    assert backend.delete("metric", "a") is True
    assert backend.delete("metric", "a") is False
    assert [d["id"] for d in backend.list("cq")] == ["a"]  # kinds do not mix


def test_create_refuses_an_id_that_exists(backend):
    backend.create("metric", "a", {"id": "a"})
    with pytest.raises(st.AlreadyExists):
        backend.create("metric", "a", {"id": "a", "name": "again"})
    assert backend.get("metric", "a") == {"id": "a"}


def test_mutate_changes_one_document_or_nothing(backend):
    backend.create("cq", "CQ-0001", {"id": "CQ-0001", "version": 1})
    out = backend.mutate("cq", "CQ-0001", lambda d: {**d, "version": d["version"] + 1})
    assert out["version"] == 2 and backend.get("cq", "CQ-0001")["version"] == 2

    def refuse(doc):
        doc["version"] = 99  # a change to the copy must not leak
        raise st.Forbidden("no")

    with pytest.raises(st.Forbidden):
        backend.mutate("cq", "CQ-0001", refuse)
    assert backend.get("cq", "CQ-0001")["version"] == 2
    with pytest.raises(st.NotFound):
        backend.mutate("cq", "CQ-9999", lambda d: d)


def test_what_is_returned_is_a_copy(backend):
    backend.create("metric", "a", {"id": "a", "params": [{"name": "x"}]})
    got = backend.get("metric", "a")
    got["params"].append({"name": "y"})
    assert backend.get("metric", "a")["params"] == [{"name": "x"}]


def test_seed_is_written_once_per_version_and_keeps_edits(backend):
    seeds = [("a", {"id": "a", "name": "seed"}), ("b", {"id": "b", "name": "seed"})]
    backend.seed("metric", seeds, 1)
    backend.mutate("metric", "a", lambda d: {**d, "name": "edited"})
    backend.delete("metric", "b")
    backend.seed("metric", seeds, 1)  # same version: nothing happens
    assert backend.get("metric", "a")["name"] == "edited" and backend.get("metric", "b") is None
    backend.seed("metric", [*seeds, ("c", {"id": "c", "name": "new"})], 2)
    assert backend.get("metric", "a")["name"] == "edited"  # an existing id is kept
    assert backend.get("metric", "b")["name"] == "seed" and backend.get("metric", "c")["name"] == "new"


def test_a_nul_character_is_dropped_before_storing(backend):
    """jsonb cannot hold U+0000; both backends store the same text."""
    backend.create("cq", "CQ-0001", {"id": "CQ-0001", "question": "a\u0000b", "gaps": ["x\u0000"]})
    assert backend.get("cq", "CQ-0001") == {"id": "CQ-0001", "question": "ab", "gaps": ["x"]}


def test_memory_counts_writes_but_not_seeding():
    mem = st.MemoryStore()
    mem.seed("metric", [("a", {"id": "a"})], 1)
    assert mem.writes == 0
    mem.create("metric", "b", {"id": "b"})
    mem.mutate("metric", "b", lambda d: d)
    mem.delete("metric", "b")
    mem.delete("metric", "b")  # nothing removed
    assert mem.writes == 3


# ─── which backend answers ───────────────────────────────────────────────

class _FakePostgres:
    backend = "postgres"
    closed = False

    def close(self) -> None:
        self.closed = True


@pytest.fixture
def chooser(monkeypatch):
    st.reset_store()
    yield monkeypatch
    st.reset_store()


def test_memory_is_forced_by_the_environment(chooser):
    chooser.setenv("DOC_STORE_BACKEND", "memory")
    chooser.setenv("DOC_STORE_DSN", "postgresql://ignored")
    assert st._dsn() is None
    assert st.get_store().backend == "memory"


def test_a_database_that_does_not_answer_means_memory_and_a_later_probe(chooser):
    found = []
    chooser.setattr(st, "_probe", lambda: found[0] if found else None)
    first = st.get_store()
    assert first.backend == "memory"
    first.create("metric", "typed_while_offline", {"id": "typed_while_offline"})
    assert st.get_store() is first  # inside the probe interval: no new attempt

    found.append(_FakePostgres())
    chooser.setattr(st, "_next_probe", 0.0)
    assert st.get_store() is found[0]  # moved over; what was in memory is not carried


def test_there_is_no_way_back_from_the_database(chooser):
    pg = _FakePostgres()
    chooser.setattr(st, "_probe", lambda: pg)
    assert st.get_store() is pg
    chooser.setattr(st, "_probe", lambda: None)  # the database stops answering
    chooser.setattr(st, "_next_probe", 0.0)
    assert st.get_store() is pg  # still the database: its calls raise StoreUnavailable


def test_an_incomplete_secret_is_a_reason_not_a_crash(chooser, caplog):
    def broken():
        raise st.SecretIncomplete("cluster secret has no host")

    chooser.setattr(st, "_dsn", broken)
    with caplog.at_level("WARNING"):
        assert st._probe() is None
    assert "cluster secret has no host" in caplog.text


def test_the_connection_string_is_built_from_the_cluster_secret(chooser):
    pytest.importorskip("psycopg", reason="psycopg is not installed")
    import json
    from unittest import mock

    chooser.delenv("DOC_STORE_BACKEND", raising=False)
    chooser.delenv("DOC_STORE_DSN", raising=False)
    client = mock.MagicMock()
    client.get_secret_value.return_value = {"SecretString": json.dumps(
        {"host": "db.invalid", "port": 5432, "username": "u", "password": "p w", "dbname": "ontology"})}
    session = mock.MagicMock()
    session.client.return_value = client
    with mock.patch.object(st, "boto_session", return_value=session):
        dsn = st._dsn()
    assert "host=db.invalid" in dsn and "dbname=ontology" in dsn and "sslmode=require" in dsn
    client.get_secret_value.return_value = {"SecretString": json.dumps({"host": "db.invalid"})}
    with mock.patch.object(st, "boto_session", return_value=session), pytest.raises(st.SecretIncomplete) as e:
        st._dsn()
    assert "username" in str(e.value) and "password" in str(e.value)
