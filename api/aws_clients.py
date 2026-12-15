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


# ─── Status reads (ops console: services/infra_status.py, store_contents.py) ──
# One describe call per resource, never retried: a slow AWS API must become
# "no answer" on the page inside the page's own deadline, not a request that
# waits out `_RETRY_CONFIG` (eight attempts, 120 s reads).
_STATUS_CONFIG = Config(
    connect_timeout=2,
    read_timeout=4,
    # `total_max_attempts` counts the first request: 1 is "no retry".
    # (`max_attempts: 1` would be one retry, two requests.)
    retries={"mode": "standard", "total_max_attempts": 1},
)


@lru_cache(maxsize=1)
def ecs_status():
    return session().client("ecs", config=_STATUS_CONFIG)


@lru_cache(maxsize=1)
def rds_status():
    """Management API of both the Aurora and the Neptune cluster (Neptune shares it)."""
    return session().client("rds", config=_STATUS_CONFIG)


@lru_cache(maxsize=1)
def cloudwatch_status():
    return session().client("cloudwatch", config=_STATUS_CONFIG)


@lru_cache(maxsize=1)
def aoss_status():
    return session().client("opensearchserverless", config=_STATUS_CONFIG)


@lru_cache(maxsize=1)
def ssm_status():
    return session().client("ssm", config=_STATUS_CONFIG)


@lru_cache(maxsize=1)
def cloudfront_status():
    """CloudFront is a global service; its API endpoint lives in us-east-1."""
    return session().client("cloudfront", region_name="us-east-1", config=_STATUS_CONFIG)


@lru_cache(maxsize=4)
def cognito_status(region: str):
    return session().client("cognito-idp", region_name=region, config=_STATUS_CONFIG)


@lru_cache(maxsize=1)
def neptune_status():
    """Neptune data plane for the fixed count queries of /ops/stores. The
    scenario client (`services/neptune.py`) keeps botocore's 60 s read and its
    retries; a count that slow is "no answer" on a status page."""
    s = get_settings()
    return session().client(
        "neptunedata",
        endpoint_url=f"https://{s.neptune_endpoint}:{s.neptune_port}",
        config=Config(connect_timeout=2, read_timeout=5, retries={"mode": "standard", "total_max_attempts": 1}),
    )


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
