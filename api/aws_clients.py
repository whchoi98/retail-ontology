"""
boto3 client singletons + secret fetcher.

Single Session shared across clients so credentials/region resolve once.
Clients are thread-safe per boto3 docs as long as not mutated.
"""
from __future__ import annotations

import json
from functools import lru_cache
from typing import Any, Dict

import boto3
from botocore.config import Config
from cachetools import TTLCache

from api.config import get_settings


_RETRY_CONFIG = Config(
    retries={"max_attempts": 8, "mode": "adaptive"},
    read_timeout=120,
    connect_timeout=10,
)


@lru_cache(maxsize=1)
def session() -> boto3.session.Session:
    return boto3.session.Session(region_name=get_settings().aws_region)


@lru_cache(maxsize=1)
def bedrock_runtime():
    return session().client("bedrock-runtime", config=_RETRY_CONFIG)


# Models that reject `output_config.effort` (ValidationException "This model
# does not support the effort parameter"). Sonnet/Opus 4.6+ and the 5.x line
# accept it.
_NO_EFFORT_MODEL_MARKERS = ("claude-haiku-4-5", "claude-3")


def converse_params(model_id: str, *, max_tokens: int, effort: str = "low") -> Dict[str, Any]:
    """Shared `inferenceConfig` / `additionalModelRequestFields` kwargs for Converse.

    No temperature/top_p: Sonnet 5.5 rejects non-default sampling values
    ("`temperature` is deprecated for this model"). Thinking runs adaptively
    by default on 5.5, so `max_tokens` must leave room for it; `effort` is the
    depth control (`low` for single-shot generation/classification, `medium`
    for multi-step tool use).
    """
    params: Dict[str, Any] = {"inferenceConfig": {"maxTokens": max_tokens}}
    if not any(m in model_id for m in _NO_EFFORT_MODEL_MARKERS):
        params["additionalModelRequestFields"] = {"output_config": {"effort": effort}}
    return params


@lru_cache(maxsize=1)
def bedrock_agent_runtime():
    return session().client("bedrock-agent-runtime", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def bedrock_agentcore_control():
    """AgentCore control plane (memory CRUD). Service evolving — may need newer SDK."""
    return session().client("bedrock-agentcore-control", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def bedrock_agentcore():
    """AgentCore data plane (memory ops, agent invoke)."""
    return session().client("bedrock-agentcore", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def secretsmanager():
    return session().client("secretsmanager", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def s3():
    return session().client("s3", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def aoss_serverless():
    return session().client("opensearchserverless", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def cloudwatch():
    return session().client("cloudwatch", config=_RETRY_CONFIG)


@lru_cache(maxsize=1)
def aurora_credentials() -> Dict[str, str]:
    """Fetch and cache Aurora credentials at startup."""
    secret_arn = get_settings().aurora_secret_arn
    resp = secretsmanager().get_secret_value(SecretId=secret_arn)
    return json.loads(resp["SecretString"])


_ORIGIN_SECRET_CACHE: "TTLCache[str, str]" = TTLCache(maxsize=2, ttl=300)


def origin_auth_secret() -> str:
    """Fetch the X-Origin-Auth-Token shared secret with a 5-minute TTL.
    Allows rotation in Secrets Manager to take effect without ECS redeploy.
    Shorter TTL than JWKS (1h) because secret rotation is a security-critical
    operation — minimize stale-secret window."""
    import os
    arn = os.environ.get("ORIGIN_AUTH_SECRET_ARN", "")
    if not arn:
        return ""
    cached = _ORIGIN_SECRET_CACHE.get(arn)
    if cached is not None:
        return cached
    resp = secretsmanager().get_secret_value(SecretId=arn)
    value = resp["SecretString"]
    _ORIGIN_SECRET_CACHE[arn] = value
    return value
