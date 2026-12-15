"""Infrastructure status: what GET /api/ops/resources reports.

One read per AWS resource the demo runs on: the two ECS services, the Neptune
and the Aurora cluster, the OpenSearch Serverless collection, the CloudFront
distribution and the Cognito user pool. The AI group is the API's own
configuration, not a read.

Each group answers on its own. A read that failed says why in `error` and
leaves its fields empty, so a status this page did not get is never shown as
one it did. The reads run in parallel under one deadline, and the result is
kept for `CACHE_TTL_S` per task, so a refresh button is not a stream of AWS
calls.

Only names and states leave this module: no ARN, no endpoint, and nothing from
the distribution's origin configuration (it holds the X-Origin-Auth-Token
header value).
"""
from __future__ import annotations

import concurrent.futures
import datetime as _dt
import functools
import logging
import re
import threading
import time
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple, TypeVar
from urllib.parse import urlparse

from botocore.exceptions import (
    ClientError,
    HTTPClientError,
    NoCredentialsError,
    PartialCredentialsError,
)
from botocore.exceptions import ConnectionError as BotoConnectionError
from pydantic import BaseModel

from api import aws_clients
from api.config import get_settings

log = logging.getLogger("ontology.infra_status")

CACHE_TTL_S = 30
# All reads together. Each call is bounded on its own (aws_clients._STATUS_CONFIG);
# this keeps the answer inside CloudFront's 30 s origin timeout when several
# are slow at once.
_DEADLINE_S = 12
SEARCH_TIMEOUT_S = 4

# Why a read has no answer. `not_configured`: the API was not told where the
# resource is (no project name, no pool id, no credentials), so nothing was asked.
ProbeError = Literal["access_denied", "not_configured", "not_found", "unreachable", "error"]

T = TypeVar("T")
M = TypeVar("M", bound=BaseModel)


class EcsService(BaseModel):
    name: str
    status: Optional[str] = None
    desired: Optional[int] = None
    running: Optional[int] = None
    pending: Optional[int] = None
    # Of the deployment the service is moving to (the only one once a rollout is complete).
    rollout_state: Optional[str] = None
    task_definition: Optional[str] = None  # family:revision
    deployed_at: Optional[str] = None  # ISO 8601, UTC


class ComputeStatus(BaseModel):
    cluster: Optional[str] = None
    services: List[EcsService] = []
    error: Optional[ProbeError] = None


class ClusterStatus(BaseModel):
    """A serverless database cluster: Neptune (NCU) or Aurora PostgreSQL (ACU)."""

    identifier: Optional[str] = None
    engine: Optional[str] = None
    engine_version: Optional[str] = None
    status: Optional[str] = None
    capacity_unit: Literal["NCU", "ACU"]
    min_capacity: Optional[float] = None
    max_capacity: Optional[float] = None
    # Latest one-minute average from CloudWatch. A second read with its own
    # reason: the cluster can answer while the metric cannot.
    current_capacity: Optional[float] = None
    current_capacity_error: Optional[ProbeError] = None
    iam_auth: Optional[bool] = None
    encrypted: Optional[bool] = None
    error: Optional[ProbeError] = None


class SearchStatus(BaseModel):
    collection: Optional[str] = None
    status: Optional[str] = None
    type: Optional[str] = None
    standby_replicas: Optional[str] = None
    index: Optional[str] = None
    # Read through the collection's data plane, not its control plane: its own reason.
    doc_count: Optional[int] = None
    doc_count_error: Optional[ProbeError] = None
    error: Optional[ProbeError] = None


class EdgeStatus(BaseModel):
    status: Optional[str] = None
    enabled: Optional[bool] = None
    domain_name: Optional[str] = None
    aliases: List[str] = []
    price_class: Optional[str] = None
    http_version: Optional[str] = None
    error: Optional[ProbeError] = None


class AuthStatus(BaseModel):
    pool_id: Optional[str] = None
    pool_name: Optional[str] = None
    estimated_users: Optional[int] = None
    mfa: Optional[str] = None
    error: Optional[ProbeError] = None


class AiStatus(BaseModel):
    """What the API is configured to call. Nothing here was asked of Bedrock."""

    chat_model: str
    lite_model: str
    embed_model: str
    # The name of the configured reranker profile. Whether that profile exists
    # in the region is not checked here; search reports per request whether a
    # rerank ran (`ranked_by`).
    rerank_model: Optional[str] = None
    guardrail_id: Optional[str] = None
    guardrail_version: Optional[str] = None
    kb_id: Optional[str] = None
    memory_id: Optional[str] = None


class InfraStatus(BaseModel):
    checked_at: str  # ISO 8601, UTC: when the reads ran, not when this copy was served
    cache_ttl_s: int
    compute: ComputeStatus
    graph: ClusterStatus
    documents: ClusterStatus
    search: SearchStatus
    edge: EdgeStatus
    auth: AuthStatus
    ai: AiStatus


class Skip(Exception):
    """A read that knows why it has no answer."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def reason_of(exc: BaseException) -> str:
    """The `ProbeError` for a failed read. Shared with services/store_contents.py."""
    if isinstance(exc, Skip):
        return exc.reason
    if isinstance(exc, ClientError):
        code = str(exc.response.get("Error", {}).get("Code", ""))
        if "AccessDenied" in code or "Unauthorized" in code or code in ("AuthorizationError", "Forbidden"):
            return "access_denied"
        if "NotFound" in code or code.startswith("NoSuch"):
            return "not_found"
        return "error"
    if isinstance(exc, (NoCredentialsError, PartialCredentialsError)):
        return "not_configured"  # a local run without AWS credentials: nothing was asked
    if isinstance(exc, (BotoConnectionError, HTTPClientError)):
        return "unreachable"
    # opensearch-py (the index reads): 401 / 403, 404, transport failures.
    name = type(exc).__name__
    if name in ("AuthorizationException", "AuthenticationException"):
        return "access_denied"
    if name == "NotFoundError":
        return "not_found"
    if name in ("ConnectionError", "ConnectionTimeout", "SSLError"):
        return "unreachable"
    return "error"


def attempt(what: str, read: Callable[[], T]) -> Tuple[Optional[T], Optional[str]]:
    """The value `read` returned, or the reason it returned none."""
    try:
        return read(), None
    except Exception as exc:  # noqa: BLE001 — a failed read is a state of the page
        reason = reason_of(exc)
        if reason != "not_configured":
            log.warning("ops read: %s failed (%s): %s", what, reason, exc)
        return None, reason


def _with(base: M, **fields: Any) -> M:
    return type(base).model_validate({**base.model_dump(), **fields})


def _read(what: str, base: M, read: Callable[[], Dict[str, Any]]) -> M:
    """`base` with the fields `read` returned, or `base` with the reason there are none."""
    fields, reason = attempt(what, read)
    return _with(base, **fields) if fields is not None else _with(base, error=reason)


def iso(when: Optional[_dt.datetime]) -> Optional[str]:
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=_dt.timezone.utc)
    return when.astimezone(_dt.timezone.utc).isoformat(timespec="seconds")


def _prefix() -> str:
    prefix = get_settings().resource_prefix
    if not prefix:
        raise Skip("not_configured")
    return prefix


@functools.lru_cache(maxsize=1)
def search_client() -> Any:
    """opensearch-py for the ops reads: one attempt, `SEARCH_TIMEOUT_S` per request.
    The search path's own client (`services/search.py`) waits up to 60 s and
    retries, which a status page must not."""
    from opensearchpy import AWSV4SignerAuth, OpenSearch, RequestsHttpConnection

    s = get_settings()
    host = urlparse(s.opensearch_endpoint).netloc or s.opensearch_endpoint
    credentials = aws_clients.session().get_credentials()
    if not host or credentials is None:
        raise Skip("not_configured")
    return OpenSearch(
        hosts=[{"host": host, "port": 443}],
        http_auth=AWSV4SignerAuth(credentials, s.aws_region, "aoss"),
        use_ssl=True, verify_certs=True,
        connection_class=RequestsHttpConnection, pool_maxsize=2,
        timeout=SEARCH_TIMEOUT_S, max_retries=0, retry_on_timeout=False,
    )


# ─── compute ────────────────────────────────────────────────────────────────


def _ecs_service(svc: Dict[str, Any]) -> EcsService:
    deployments = svc.get("deployments") or []
    primary = next(
        (d for d in deployments if d.get("status") == "PRIMARY"),
        deployments[0] if deployments else {},
    )
    task_definition = primary.get("taskDefinition") or svc.get("taskDefinition") or ""
    return EcsService(
        name=svc.get("serviceName") or "",
        status=svc.get("status"),
        desired=svc.get("desiredCount"),
        running=svc.get("runningCount"),
        pending=svc.get("pendingCount"),
        rollout_state=primary.get("rolloutState"),
        # The last ARN segment, `family:revision`: no account id leaves the API.
        task_definition=task_definition.rsplit("/", 1)[-1] or None,
        deployed_at=iso(primary.get("updatedAt")),
    )


def _compute() -> ComputeStatus:
    prefix = get_settings().resource_prefix
    if not prefix:
        return ComputeStatus(error="not_configured")
    base = ComputeStatus(cluster=f"{prefix}-cluster")
    names = [f"{prefix}-api", f"{prefix}-web"]

    def read() -> Dict[str, Any]:
        resp = aws_clients.ecs_status().describe_services(cluster=base.cluster, services=names)
        found = {svc.get("serviceName"): svc for svc in resp.get("services") or []}
        if not found:
            raise Skip("not_found")
        return {"services": [_ecs_service(found[name]) for name in names if name in found]}

    return _read("ecs services", base, read)


# ─── databases ──────────────────────────────────────────────────────────────


def _serverless_capacity(namespace: str, cluster_id: str) -> Optional[float]:
    """Latest one-minute average of ServerlessDatabaseCapacity, or None when
    CloudWatch holds no datapoint from the last 15 minutes."""
    end = _dt.datetime.now(_dt.timezone.utc)
    resp = aws_clients.cloudwatch_status().get_metric_data(
        MetricDataQueries=[
            {
                "Id": "capacity",
                "MetricStat": {
                    "Metric": {
                        "Namespace": namespace,
                        "MetricName": "ServerlessDatabaseCapacity",
                        "Dimensions": [{"Name": "DBClusterIdentifier", "Value": cluster_id}],
                    },
                    "Period": 60,
                    "Stat": "Average",
                },
            }
        ],
        StartTime=end - _dt.timedelta(minutes=15),
        EndTime=end,
        ScanBy="TimestampDescending",
    )
    values = (resp.get("MetricDataResults") or [{}])[0].get("Values") or []
    return round(float(values[0]), 2) if values else None


def _cluster(base: ClusterStatus, suffix: str, namespace: str) -> ClusterStatus:
    prefix = get_settings().resource_prefix
    if not prefix:
        return _with(base, error="not_configured")
    cluster_id = f"{prefix}-{suffix}"
    base = _with(base, identifier=cluster_id)

    def read() -> Dict[str, Any]:
        resp = aws_clients.rds_status().describe_db_clusters(DBClusterIdentifier=cluster_id)
        clusters = resp.get("DBClusters") or []
        if not clusters:
            raise Skip("not_found")
        cluster = clusters[0]
        scaling = cluster.get("ServerlessV2ScalingConfiguration") or {}
        return {
            "engine": cluster.get("Engine"),
            "engine_version": cluster.get("EngineVersion"),
            "status": cluster.get("Status"),
            "min_capacity": scaling.get("MinCapacity"),
            "max_capacity": scaling.get("MaxCapacity"),
            "iam_auth": cluster.get("IAMDatabaseAuthenticationEnabled"),
            "encrypted": cluster.get("StorageEncrypted"),
        }

    status = _read(f"{suffix} cluster", base, read)
    if status.error:
        return status
    capacity, capacity_reason = attempt(
        f"{suffix} capacity", lambda: _serverless_capacity(namespace, cluster_id)
    )
    return _with(status, current_capacity=capacity, current_capacity_error=capacity_reason)


def _graph() -> ClusterStatus:
    # Identifiers as infra-cdk/lib/data-stack.ts names them.
    return _cluster(ClusterStatus(capacity_unit="NCU"), "neptune", "AWS/Neptune")


def _documents() -> ClusterStatus:
    return _cluster(ClusterStatus(capacity_unit="ACU"), "aurora", "AWS/RDS")


# ─── search ─────────────────────────────────────────────────────────────────


def _doc_count() -> int:
    s = get_settings()
    counted = search_client().count(index=s.opensearch_index, request_timeout=SEARCH_TIMEOUT_S)
    return int(counted.get("count", 0))


def _search() -> SearchStatus:
    s = get_settings()
    base = SearchStatus(index=s.opensearch_index)
    prefix = s.resource_prefix
    if not prefix:
        status = _with(base, error="not_configured")
    else:
        base = _with(base, collection=f"{prefix}-os")

        def read() -> Dict[str, Any]:
            # By name: the task role's grant is conditioned on `aoss:collection`, the name.
            resp = aws_clients.aoss_status().batch_get_collection(names=[base.collection])
            details = resp.get("collectionDetails") or []
            if not details:
                raise Skip("not_found")
            detail = details[0]
            return {
                "status": detail.get("status"),
                "type": detail.get("type"),
                "standby_replicas": detail.get("standbyReplicas"),
            }

        status = _read("search collection", base, read)
    count, count_reason = attempt("search index count", _doc_count)
    return _with(status, doc_count=count, doc_count_error=count_reason)


# ─── edge and auth ──────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=1)
def _distribution_id() -> str:
    """The distribution's id: the environment, else the parameter EdgeStack
    writes. Kept once read (a failure is not kept)."""
    s = get_settings()
    if s.cloudfront_distribution_id:
        return s.cloudfront_distribution_id
    if not (s.ontology_project and s.ontology_env):
        raise Skip("not_configured")
    name = f"/{s.ontology_project}/{s.ontology_env}/edge/distribution-id"
    return str(aws_clients.ssm_status().get_parameter(Name=name)["Parameter"]["Value"])


def _edge() -> EdgeStatus:
    def read() -> Dict[str, Any]:
        distribution = aws_clients.cloudfront_status().get_distribution(Id=_distribution_id())[
            "Distribution"
        ]
        config = distribution.get("DistributionConfig") or {}
        # Field by field: `config["Origins"]` carries the X-Origin-Auth-Token value.
        return {
            "status": distribution.get("Status"),
            "enabled": config.get("Enabled"),
            "domain_name": distribution.get("DomainName"),
            "aliases": (config.get("Aliases") or {}).get("Items") or [],
            "price_class": config.get("PriceClass"),
            "http_version": config.get("HttpVersion"),
        }

    return _read("cloudfront distribution", EdgeStatus(), read)


_POOL_REGION = re.compile(r"^([a-z]{2}(?:-[a-z]+)+-\d)_")


def _auth() -> AuthStatus:
    s = get_settings()
    base = AuthStatus(pool_id=s.cognito_user_pool_id or None)

    def read() -> Dict[str, Any]:
        if not base.pool_id:
            raise Skip("not_configured")
        # A pool id starts with its region (`ap-northeast-2_…`).
        m = _POOL_REGION.match(base.pool_id)
        client = aws_clients.cognito_status(m.group(1) if m else s.aws_region)
        pool = client.describe_user_pool(UserPoolId=base.pool_id)["UserPool"]
        return {
            "pool_name": pool.get("Name"),
            "estimated_users": pool.get("EstimatedNumberOfUsers"),
            "mfa": pool.get("MfaConfiguration"),
        }

    return _read("cognito user pool", base, read)


# ─── ai ─────────────────────────────────────────────────────────────────────


def _ai() -> AiStatus:
    s = get_settings()
    reranker = s.bedrock_reranker_inference_profile_arn or ""
    return AiStatus(
        chat_model=s.bedrock_chat_model_id,
        lite_model=s.bedrock_chat_model_id_lite,
        embed_model=s.bedrock_embed_model_id,
        # The profile name only: the ARN holds the account id.
        rerank_model=reranker.rsplit("/", 1)[-1] or None,
        guardrail_id=s.bedrock_guardrail_id or None,
        guardrail_version=s.bedrock_guardrail_version or None,
        kb_id=s.bedrock_kb_id or None,
        memory_id=s.agentcore_memory_id or None,
    )


# ─── the page ───────────────────────────────────────────────────────────────

# Field of InfraStatus → its read, and what the field holds when the read gave no answer.
_PROBES: Dict[str, Tuple[Callable[[], BaseModel], Callable[[str], BaseModel]]] = {
    "compute": (_compute, lambda reason: ComputeStatus(error=reason)),
    "graph": (_graph, lambda reason: ClusterStatus(capacity_unit="NCU", error=reason)),
    "documents": (_documents, lambda reason: ClusterStatus(capacity_unit="ACU", error=reason)),
    "search": (_search, lambda reason: SearchStatus(error=reason)),
    "edge": (_edge, lambda reason: EdgeStatus(error=reason)),
    "auth": (_auth, lambda reason: AuthStatus(error=reason)),
}

_pool = concurrent.futures.ThreadPoolExecutor(
    max_workers=len(_PROBES), thread_name_prefix="infra-status"
)
_cache_lock = threading.Lock()
_cache: Optional[Tuple[float, InfraStatus]] = None


def gather(
    probes: Dict[str, Tuple[Callable[[], BaseModel], Callable[[str], BaseModel]]],
    pool: concurrent.futures.Executor,
    deadline_s: float,
    what: str,
) -> Dict[str, BaseModel]:
    """Every probe's group, each read in `pool` and all of them inside `deadline_s`.
    A read that ran out of time is `unreachable`; one that raised is `error`."""
    futures = {name: pool.submit(read) for name, (read, _) in probes.items()}
    deadline = time.monotonic() + deadline_s
    groups: Dict[str, BaseModel] = {}
    for name, future in futures.items():
        empty = probes[name][1]
        try:
            groups[name] = future.result(timeout=max(0.0, deadline - time.monotonic()))
        except concurrent.futures.TimeoutError:
            log.warning("%s: %s gave no answer within %s s", what, name, deadline_s)
            groups[name] = empty("unreachable")
        except Exception:  # noqa: BLE001 — a bug in one read must not take the others with it
            log.exception("%s: %s raised", what, name)
            groups[name] = empty("error")
    return groups


def _collect() -> InfraStatus:
    checked_at = _dt.datetime.now(_dt.timezone.utc)
    groups = gather(_PROBES, _pool, _DEADLINE_S, "infra status")
    return InfraStatus(
        checked_at=iso(checked_at) or "",
        cache_ttl_s=CACHE_TTL_S,
        ai=_ai(),
        **groups,  # type: ignore[arg-type]
    )


def collect() -> InfraStatus:
    """Every group, read now or at most `CACHE_TTL_S` ago. One caller reads; a
    caller that arrives meanwhile waits for that result instead of asking AWS again."""
    global _cache
    with _cache_lock:
        if _cache is not None and time.monotonic() - _cache[0] < CACHE_TTL_S:
            return _cache[1]
        status = _collect()
        _cache = (time.monotonic(), status)
        return status


def reset_cache() -> None:
    """Forget the kept result and the identifiers read once (tests)."""
    global _cache
    with _cache_lock:
        _cache = None
    _distribution_id.cache_clear()
    search_client.cache_clear()
