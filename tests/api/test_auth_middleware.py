"""AuthMiddleware contract — fail-closed defaults and 401 (not 500) on bad auth.

The suite-wide conftest opts into DEMO_PUBLIC_MODE / disables origin auth, so
these tests flip the env per test with monkeypatch.
"""
from __future__ import annotations

from unittest.mock import patch

import pytest

pytestmark = pytest.mark.asyncio


async def test_missing_bearer_is_401_when_enforced(client, monkeypatch):
    monkeypatch.setenv("DEMO_PUBLIC_MODE", "false")
    resp = await client.get("/api/ontology/schema")
    assert resp.status_code == 401
    assert resp.json()["detail"] == "missing Authorization Bearer"


async def test_unset_demo_flag_enforces_auth(client, monkeypatch):
    monkeypatch.delenv("DEMO_PUBLIC_MODE", raising=False)
    resp = await client.get("/api/ontology/schema")
    assert resp.status_code == 401


async def test_malformed_token_is_401_not_500(client, monkeypatch):
    monkeypatch.setenv("DEMO_PUBLIC_MODE", "false")
    monkeypatch.setenv("COGNITO_USER_POOL_ID", "ap-northeast-2_TEST")
    monkeypatch.setenv("COGNITO_USER_POOL_CLIENT_ID", "testclient")
    resp = await client.get("/api/ontology/schema", headers={"Authorization": "Bearer not-a-jwt"})
    assert resp.status_code == 401
    assert "malformed token" in resp.json()["detail"]


async def test_origin_header_required_by_default(client, monkeypatch):
    monkeypatch.delenv("REQUIRE_ORIGIN_AUTH", raising=False)
    with patch("api.aws_clients.origin_auth_secret", return_value="s3cr3t"):
        denied = await client.get("/api/ontology/schema")
        assert denied.status_code == 403
        monkeypatch.setenv("DEMO_PUBLIC_MODE", "false")
        allowed_origin = await client.get(
            "/api/ontology/schema", headers={"x-origin-auth-token": "s3cr3t"},
        )
        # Origin check passed; the request then stops at the JWT layer.
        assert allowed_origin.status_code == 401


async def test_health_bypasses_auth(client, monkeypatch):
    monkeypatch.delenv("DEMO_PUBLIC_MODE", raising=False)
    monkeypatch.delenv("REQUIRE_ORIGIN_AUTH", raising=False)
    resp = await client.get("/healthz")
    assert resp.status_code == 200


async def test_jwks_outage_is_503_not_500(client, monkeypatch):
    import requests

    from api import middleware_auth

    monkeypatch.setenv("DEMO_PUBLIC_MODE", "false")
    monkeypatch.setenv("COGNITO_USER_POOL_ID", "ap-northeast-2_OUTAGE")
    monkeypatch.setenv("COGNITO_USER_POOL_CLIENT_ID", "testclient")
    # Header with a kid so verification reaches the JWKS fetch.
    token = "eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0.e30.sig"
    with patch.object(middleware_auth.requests, "get", side_effect=requests.ConnectionError("down")):
        resp = await client.get("/api/ontology/schema", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 503
    assert resp.json()["detail"] == "auth backend unavailable"


# ── Memory actor binding (request_actor_id) ─────────────────────────────────

def _enforce_as(monkeypatch, sub: str):
    """Enforced API auth with a token that verifies as `sub`."""
    monkeypatch.setenv("DEMO_PUBLIC_MODE", "false")
    monkeypatch.setenv("COGNITO_USER_POOL_ID", "ap-northeast-2_TEST")
    monkeypatch.setenv("COGNITO_USER_POOL_CLIENT_ID", "testclient")
    return patch("api.middleware_auth._verify_jwt", return_value={"sub": sub})


_BEARER = {"Authorization": "Bearer verified-by-mock"}
_MEMORY_QS = {"session_id": "sess-0001", "actor_id": "bob"}


async def test_enforced_memory_snapshot_ignores_claimed_actor(client, monkeypatch):
    with _enforce_as(monkeypatch, "alice"), \
         patch("api.routers.ops.memory_svc.list_events", return_value=[]) as m:
        resp = await client.get("/api/ops/memory", params=_MEMORY_QS, headers=_BEARER)
    assert resp.status_code == 200
    assert m.call_args.kwargs["actor_id"] == "alice"


async def test_demo_mode_memory_snapshot_uses_claimed_actor(client):
    with patch("api.routers.ops.memory_svc.list_events", return_value=[]) as m:
        resp = await client.get("/api/ops/memory", params=_MEMORY_QS)
    assert resp.status_code == 200
    assert m.call_args.kwargs["actor_id"] == "bob"


async def test_enforced_chat_binds_actor_to_verified_sub(client, monkeypatch):
    seen = {}

    def fake_stream(*, session_id, user_message, actor_id):
        seen["actor_id"] = actor_id
        yield {"type": "stop", "data": {"final": "ok"}}

    body = {"session_id": "sess-0001", "message": "hi", "actor_id": "bob"}
    with _enforce_as(monkeypatch, "alice"), \
         patch("api.routers.chat.agent.converse_stream", side_effect=fake_stream):
        resp = await client.post("/api/chat", json=body, headers=_BEARER)
    assert resp.status_code == 200
    assert seen["actor_id"] == "alice"
