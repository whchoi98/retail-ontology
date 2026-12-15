"""GET /api/ops/resources (api/services/infra_status.py).

The page shows what the demo runs on. What these tests pin:

* each group answers on its own, and a failed read carries its reason;
* a figure that was not read is null, never zero;
* only names and states leave the API (no ARN, no endpoint, no origin header);
* the reads are bounded (one deadline) and kept for 30 s.

Every AWS client is a mock: nothing here reaches AWS.
"""
from __future__ import annotations

import datetime as dt
import json
import time
from typing import Any, Dict, Iterator
from unittest.mock import MagicMock, patch

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError

from api.config import get_settings
from api.services import infra_status

PREFIX = "ontology-retail-test"  # ONTOLOGY_PROJECT-ONTOLOGY_ENV from tests/conftest.py
POOL_ID = "ap-northeast-2_TESTPOOL"
ORIGIN_SECRET = "origin-token-that-must-not-leave"


def _client_error(code: str, op: str = "Describe") -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": f"{code} for arn:aws:x:y:000000000000:z"}}, op)


def _unreachable() -> EndpointConnectionError:
    return EndpointConnectionError(endpoint_url="https://service.invalid")


def _ecs() -> MagicMock:
    deployed = dt.datetime(2026, 11, 22, 11, 37, 19, tzinfo=dt.timezone.utc)

    def service(name: str, revision: int) -> Dict[str, Any]:
        td = f"arn:aws:ecs:ap-northeast-2:000000000000:task-definition/{name}:{revision}"
        return {
            "serviceName": name, "status": "ACTIVE", "desiredCount": 2, "runningCount": 2,
            "pendingCount": 0, "taskDefinition": td,
            "deployments": [
                {"status": "ACTIVE", "rolloutState": "COMPLETED", "taskDefinition": td + "-old", "updatedAt": deployed},
                {"status": "PRIMARY", "rolloutState": "IN_PROGRESS", "taskDefinition": td, "updatedAt": deployed},
            ],
        }

    ecs = MagicMock()
    ecs.describe_services.return_value = {
        # Returned out of order: the page lists api first, then web.
        "services": [service(f"{PREFIX}-web", 41), service(f"{PREFIX}-api", 32)],
    }
    return ecs


def _rds() -> MagicMock:
    def describe(DBClusterIdentifier: str) -> Dict[str, Any]:  # noqa: N803 — boto3 kwarg
        neptune = DBClusterIdentifier.endswith("-neptune")
        return {"DBClusters": [{
            "DBClusterIdentifier": DBClusterIdentifier,
            "DBClusterArn": f"arn:aws:rds:ap-northeast-2:000000000000:cluster:{DBClusterIdentifier}",
            "Endpoint": f"{DBClusterIdentifier}.cluster-abc.ap-northeast-2.rds.amazonaws.com",
            "Engine": "neptune" if neptune else "aurora-postgresql",
            "EngineVersion": "1.4.6.3" if neptune else "16.13",
            "Status": "available",
            "ServerlessV2ScalingConfiguration": {"MinCapacity": 1.0 if neptune else 0.5,
                                                 "MaxCapacity": 8.0 if neptune else 2.0},
            "IAMDatabaseAuthenticationEnabled": True,
            "StorageEncrypted": True,
        }]}

    rds = MagicMock()
    rds.describe_db_clusters.side_effect = describe
    return rds


def _cloudwatch() -> MagicMock:
    def metric(**kwargs: Any) -> Dict[str, Any]:
        namespace = kwargs["MetricDataQueries"][0]["MetricStat"]["Metric"]["Namespace"]
        return {"MetricDataResults": [{"Values": [1.5948] if namespace == "AWS/Neptune" else [0.5]}]}

    cw = MagicMock()
    cw.get_metric_data.side_effect = metric
    return cw


def _aoss() -> MagicMock:
    aoss = MagicMock()
    aoss.batch_get_collection.return_value = {"collectionDetails": [{
        "name": f"{PREFIX}-os", "status": "ACTIVE", "type": "VECTORSEARCH", "standbyReplicas": "DISABLED",
        "arn": "arn:aws:aoss:ap-northeast-2:000000000000:collection/abc",
        "collectionEndpoint": "https://abc.ap-northeast-2.aoss.amazonaws.com",
    }]}
    return aoss


def _ssm() -> MagicMock:
    ssm = MagicMock()
    ssm.get_parameter.return_value = {"Parameter": {"Value": "E2TESTDIST"}}
    return ssm


def _cloudfront() -> MagicMock:
    cf = MagicMock()
    cf.get_distribution.return_value = {"Distribution": {
        "Id": "E2TESTDIST", "ARN": "arn:aws:cloudfront::000000000000:distribution/E2TESTDIST",
        "Status": "Deployed", "DomainName": "d111.cloudfront.net",
        "DistributionConfig": {
            "Enabled": True, "PriceClass": "PriceClass_200", "HttpVersion": "http2and3",
            "Aliases": {"Quantity": 1, "Items": ["retail-ontology.test.invalid"]},
            "Origins": {"Items": [{"DomainName": "internal-alb.invalid", "CustomHeaders": {"Items": [
                {"HeaderName": "X-Origin-Auth-Token", "HeaderValue": ORIGIN_SECRET}]}}]},
        },
    }}
    return cf


def _cognito() -> MagicMock:
    cognito = MagicMock()
    cognito.describe_user_pool.return_value = {"UserPool": {
        "Id": POOL_ID, "Name": f"{PREFIX}-users", "EstimatedNumberOfUsers": 3, "MfaConfiguration": "OPTIONAL",
        "Arn": f"arn:aws:cognito-idp:ap-northeast-2:000000000000:userpool/{POOL_ID}",
    }}
    return cognito


def _search_client(count: int = 2730) -> MagicMock:
    client = MagicMock()
    client.count.return_value = {"count": count}
    return client


@pytest.fixture
def aws() -> Iterator[Dict[str, MagicMock]]:
    """Every status client as a mock that answers, and a pool id in the settings."""
    clients = {
        "ecs": _ecs(), "rds": _rds(), "cloudwatch": _cloudwatch(), "aoss": _aoss(),
        "ssm": _ssm(), "cloudfront": _cloudfront(), "cognito": _cognito(), "search": _search_client(),
    }
    settings = get_settings().model_copy(update={"cognito_user_pool_id": POOL_ID})
    infra_status.reset_cache()
    with patch.object(infra_status, "get_settings", return_value=settings), \
         patch.object(infra_status.aws_clients, "ecs_status", return_value=clients["ecs"]), \
         patch.object(infra_status.aws_clients, "rds_status", return_value=clients["rds"]), \
         patch.object(infra_status.aws_clients, "cloudwatch_status", return_value=clients["cloudwatch"]), \
         patch.object(infra_status.aws_clients, "aoss_status", return_value=clients["aoss"]), \
         patch.object(infra_status.aws_clients, "ssm_status", return_value=clients["ssm"]), \
         patch.object(infra_status.aws_clients, "cloudfront_status", return_value=clients["cloudfront"]), \
         patch.object(infra_status.aws_clients, "cognito_status", return_value=clients["cognito"]) as cognito_factory, \
         patch.object(infra_status, "search_client", return_value=clients["search"]):
        clients["cognito_factory"] = cognito_factory
        yield clients
    infra_status.reset_cache()


# ─── every group answers ────────────────────────────────────────────────────


def test_every_group_reports_names_and_states(aws) -> None:
    status = infra_status.collect()

    assert status.compute.error is None
    assert status.compute.cluster == f"{PREFIX}-cluster"
    assert [s.name for s in status.compute.services] == [f"{PREFIX}-api", f"{PREFIX}-web"]
    api = status.compute.services[0]
    assert (api.status, api.desired, api.running, api.pending) == ("ACTIVE", 2, 2, 0)
    # Of the PRIMARY deployment, and `family:revision` only.
    assert api.rollout_state == "IN_PROGRESS"
    assert api.task_definition == f"{PREFIX}-api:32"
    assert api.deployed_at == "2026-11-22T11:37:19+00:00"

    assert status.graph.identifier == f"{PREFIX}-neptune"
    assert (status.graph.engine, status.graph.status, status.graph.capacity_unit) == ("neptune", "available", "NCU")
    assert (status.graph.min_capacity, status.graph.max_capacity) == (1.0, 8.0)
    assert status.graph.current_capacity == 1.59 and status.graph.current_capacity_error is None
    assert status.documents.identifier == f"{PREFIX}-aurora"
    assert (status.documents.engine, status.documents.capacity_unit) == ("aurora-postgresql", "ACU")
    assert status.documents.current_capacity == 0.5
    assert status.documents.iam_auth is True and status.documents.encrypted is True

    assert status.search.collection == f"{PREFIX}-os"
    assert (status.search.status, status.search.type, status.search.standby_replicas) == ("ACTIVE", "VECTORSEARCH", "DISABLED")
    assert status.search.index == get_settings().opensearch_index
    assert status.search.doc_count == 2730 and status.search.doc_count_error is None

    assert (status.edge.status, status.edge.enabled) == ("Deployed", True)
    assert status.edge.aliases == ["retail-ontology.test.invalid"]
    assert (status.edge.price_class, status.edge.http_version) == ("PriceClass_200", "http2and3")

    assert (status.auth.pool_id, status.auth.pool_name) == (POOL_ID, f"{PREFIX}-users")
    assert (status.auth.estimated_users, status.auth.mfa) == (3, "OPTIONAL")

    assert status.cache_ttl_s == 30
    assert dt.datetime.fromisoformat(status.checked_at).tzinfo is not None


def test_reads_name_this_deployment_only(aws) -> None:
    infra_status.collect()

    aws["ecs"].describe_services.assert_called_once_with(
        cluster=f"{PREFIX}-cluster", services=[f"{PREFIX}-api", f"{PREFIX}-web"],
    )
    asked = sorted(c.kwargs["DBClusterIdentifier"] for c in aws["rds"].describe_db_clusters.call_args_list)
    assert asked == [f"{PREFIX}-aurora", f"{PREFIX}-neptune"]
    aws["aoss"].batch_get_collection.assert_called_once_with(names=[f"{PREFIX}-os"])
    # The distribution is read by its own id: a list would return every
    # distribution of the account, origin headers included.
    aws["ssm"].get_parameter.assert_called_once_with(Name="/ontology-retail/test/edge/distribution-id")
    aws["cloudfront"].get_distribution.assert_called_once_with(Id="E2TESTDIST")
    aws["cloudfront"].list_distributions.assert_not_called()
    # The pool's region is the prefix of its id.
    aws["cognito_factory"].assert_called_once_with("ap-northeast-2")
    aws["cognito"].describe_user_pool.assert_called_once_with(UserPoolId=POOL_ID)


def test_distribution_id_from_the_environment_skips_the_parameter(aws) -> None:
    settings = get_settings().model_copy(update={"cloudfront_distribution_id": "EENVDIST"})
    with patch.object(infra_status, "get_settings", return_value=settings):
        infra_status.collect()
    aws["ssm"].get_parameter.assert_not_called()
    aws["cloudfront"].get_distribution.assert_called_once_with(Id="EENVDIST")


def test_nothing_but_names_and_states_leaves_the_api(aws) -> None:
    text = json.dumps(infra_status.collect().model_dump())
    assert "arn:" not in text
    assert "amazonaws.com" not in text  # no cluster, collection or pool endpoint
    assert ORIGIN_SECRET not in text and "X-Origin-Auth-Token" not in text
    assert "internal-alb" not in text
    assert "000000000000" not in text  # no account id


def test_ai_group_is_configuration_not_a_read(aws) -> None:
    arn = "arn:aws:bedrock:ap-northeast-2:000000000000:inference-profile/cohere.rerank-v3"
    settings = get_settings().model_copy(update={"bedrock_reranker_inference_profile_arn": arn})
    with patch.object(infra_status, "get_settings", return_value=settings):
        ai = infra_status.collect().ai
    s = get_settings()
    assert ai.chat_model == s.bedrock_chat_model_id == "global.anthropic.claude-sonnet-5-5"
    assert ai.lite_model == s.bedrock_chat_model_id_lite == "global.anthropic.claude-haiku-5-5"
    assert ai.embed_model == s.bedrock_embed_model_id
    assert ai.rerank_model == "cohere.rerank-v3"  # the profile name, not the ARN
    assert (ai.guardrail_id, ai.guardrail_version) == (s.bedrock_guardrail_id, s.bedrock_guardrail_version)
    assert (ai.kb_id, ai.memory_id) == (s.bedrock_kb_id, s.agentcore_memory_id)


def test_no_reranker_configured_is_null(aws) -> None:
    assert get_settings().bedrock_reranker_inference_profile_arn is None
    assert infra_status.collect().ai.rerank_model is None


# ─── a group that was not read ──────────────────────────────────────────────


def test_a_denied_read_fails_alone(aws) -> None:
    aws["ecs"].describe_services.side_effect = _client_error("AccessDeniedException")
    status = infra_status.collect()
    assert status.compute.error == "access_denied"
    assert status.compute.services == []
    assert status.compute.cluster == f"{PREFIX}-cluster"  # what is known stays
    for group in (status.graph, status.documents, status.search, status.edge, status.auth):
        assert group.error is None


@pytest.mark.parametrize("code,reason", [
    ("DBClusterNotFoundFault", "not_found"),
    ("AccessDenied", "access_denied"),
    ("InternalFailure", "error"),
])
def test_cluster_reason_follows_the_error_code(aws, code: str, reason: str) -> None:
    aws["rds"].describe_db_clusters.side_effect = _client_error(code)
    status = infra_status.collect()
    for cluster in (status.graph, status.documents):
        assert cluster.error == reason
        # Not read: null, never a zero.
        assert cluster.status is None and cluster.min_capacity is None and cluster.current_capacity is None
        assert cluster.identifier is not None
    # The capacity metric is not asked for a cluster that did not answer.
    aws["cloudwatch"].get_metric_data.assert_not_called()


def test_missing_services_are_not_found(aws) -> None:
    aws["ecs"].describe_services.return_value = {"services": [], "failures": [{"reason": "MISSING"}]}
    assert infra_status.collect().compute.error == "not_found"


def test_capacity_metric_has_its_own_reason(aws) -> None:
    aws["cloudwatch"].get_metric_data.side_effect = _client_error("AccessDenied")
    status = infra_status.collect()
    assert status.graph.error is None and status.graph.status == "available"
    assert status.graph.current_capacity is None
    assert status.graph.current_capacity_error == "access_denied"


def test_no_recent_datapoint_is_null_without_a_reason(aws) -> None:
    aws["cloudwatch"].get_metric_data.side_effect = None
    aws["cloudwatch"].get_metric_data.return_value = {"MetricDataResults": [{"Values": []}]}
    status = infra_status.collect()
    assert status.graph.current_capacity is None and status.graph.current_capacity_error is None


def test_index_count_has_its_own_reason(aws) -> None:
    aws["search"].count.side_effect = type("AuthorizationException", (Exception,), {})("403")
    status = infra_status.collect()
    assert status.search.error is None and status.search.status == "ACTIVE"
    assert status.search.doc_count is None
    assert status.search.doc_count_error == "access_denied"


def test_collection_denied_still_counts_the_index(aws) -> None:
    aws["aoss"].batch_get_collection.side_effect = _client_error("AccessDeniedException")
    status = infra_status.collect()
    assert status.search.error == "access_denied" and status.search.status is None
    assert status.search.doc_count == 2730


def test_no_pool_id_is_not_configured_and_asks_nothing(aws) -> None:
    with patch.object(infra_status, "get_settings", return_value=get_settings()):
        auth = infra_status.collect().auth
    assert auth.error == "not_configured" and auth.pool_id is None
    aws["cognito"].describe_user_pool.assert_not_called()


def test_no_deployment_name_is_not_configured(aws) -> None:
    settings = get_settings().model_copy(update={"ontology_project": "", "ontology_env": ""})
    with patch.object(infra_status, "get_settings", return_value=settings):
        status = infra_status.collect()
    for group in (status.compute, status.graph, status.documents, status.search, status.edge):
        assert group.error == "not_configured"
    aws["ecs"].describe_services.assert_not_called()
    aws["rds"].describe_db_clusters.assert_not_called()
    aws["ssm"].get_parameter.assert_not_called()
    # The index is configured by its own settings, so it is still counted.
    assert status.search.doc_count == 2730


def test_nothing_reachable_is_six_reasons_and_no_zero(aws) -> None:
    for name, method in [
        ("ecs", "describe_services"), ("rds", "describe_db_clusters"), ("aoss", "batch_get_collection"),
        ("ssm", "get_parameter"), ("cognito", "describe_user_pool"), ("search", "count"),
    ]:
        getattr(aws[name], method).side_effect = _unreachable()
    status = infra_status.collect()

    for group in (status.compute, status.graph, status.documents, status.search, status.edge, status.auth):
        assert group.error == "unreachable"
    assert status.search.doc_count_error == "unreachable"
    figures = [
        status.graph.current_capacity, status.graph.min_capacity, status.documents.current_capacity,
        status.search.doc_count, status.auth.estimated_users, status.edge.enabled,
    ]
    assert figures == [None] * len(figures)
    assert status.compute.services == []
    # The configuration group does not depend on any read.
    assert status.ai.chat_model == get_settings().bedrock_chat_model_id


def test_a_failed_parameter_read_is_retried_next_time(aws) -> None:
    aws["ssm"].get_parameter.side_effect = _client_error("ParameterNotFound")
    assert infra_status.collect().edge.error == "not_found"
    aws["ssm"].get_parameter.side_effect = None
    infra_status._cache = None  # a later request, past the 30 s
    assert infra_status.collect().edge.error is None


# ─── bounds ─────────────────────────────────────────────────────────────────


def test_result_is_kept_for_the_ttl(aws) -> None:
    first = infra_status.collect()
    second = infra_status.collect()
    assert second is first
    assert aws["ecs"].describe_services.call_count == 1
    infra_status.reset_cache()
    assert infra_status.collect() is not first
    assert aws["ecs"].describe_services.call_count == 2


def test_a_slow_read_is_unreachable_and_the_others_stand(aws) -> None:
    def slow(**_: Any) -> Dict[str, Any]:
        time.sleep(1.0)
        return {"services": []}

    aws["ecs"].describe_services.side_effect = slow
    with patch.object(infra_status, "_DEADLINE_S", 0.2):
        started = time.monotonic()
        status = infra_status.collect()
        elapsed = time.monotonic() - started
    assert elapsed < 0.9
    assert status.compute.error == "unreachable"
    assert status.graph.error is None and status.edge.error is None


def test_a_bug_in_one_read_is_an_error_group(aws) -> None:
    probes = dict(infra_status._PROBES)
    probes["edge"] = (MagicMock(side_effect=RuntimeError("bug")), probes["edge"][1])
    with patch.object(infra_status, "_PROBES", probes):
        status = infra_status.collect()
    assert status.edge.error == "error"
    assert status.compute.error is None


def test_status_clients_do_not_retry() -> None:
    from api import aws_clients

    # As botocore resolved it on a real client: `max_attempts: 1` would read
    # as one retry (two requests), which no longer fits the deadline.
    aws_clients.ecs_status.cache_clear()
    try:
        config = aws_clients.ecs_status().meta.config
    finally:
        aws_clients.ecs_status.cache_clear()
    assert (config.connect_timeout, config.read_timeout) == (2, 4)
    assert config.retries["total_max_attempts"] == 1
    # The slowest group makes two requests one after another (parameter then
    # distribution, cluster then metric): they fit the deadline without a retry.
    assert 2 * (config.connect_timeout + config.read_timeout) <= infra_status._DEADLINE_S


# ─── the route ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_route_answers_200_with_reasons_when_nothing_is_reachable(client, aws) -> None:
    for name, method in [
        ("ecs", "describe_services"), ("rds", "describe_db_clusters"), ("aoss", "batch_get_collection"),
        ("ssm", "get_parameter"), ("cognito", "describe_user_pool"), ("search", "count"),
    ]:
        getattr(aws[name], method).side_effect = _unreachable()
    resp = await client.get("/api/ops/resources")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"checked_at", "cache_ttl_s", "compute", "graph", "documents", "search", "edge", "auth", "ai"}
    assert {body[g]["error"] for g in ("compute", "graph", "documents", "search", "edge", "auth")} == {"unreachable"}
    assert body["graph"]["current_capacity"] is None and body["search"]["doc_count"] is None


@pytest.mark.asyncio
async def test_route_shape_matches_the_web_contract(client, aws) -> None:
    body = (await client.get("/api/ops/resources")).json()
    # web/lib/ops-client.ts: the keys each group type declares.
    assert set(body["compute"]) == {"cluster", "services", "error"}
    assert set(body["compute"]["services"][0]) == {
        "name", "status", "desired", "running", "pending", "rollout_state", "task_definition", "deployed_at",
    }
    assert set(body["graph"]) == set(body["documents"]) == {
        "identifier", "engine", "engine_version", "status", "capacity_unit", "min_capacity", "max_capacity",
        "current_capacity", "current_capacity_error", "iam_auth", "encrypted", "error",
    }
    assert set(body["search"]) == {
        "collection", "status", "type", "standby_replicas", "index", "doc_count", "doc_count_error", "error",
    }
    assert set(body["edge"]) == {"status", "enabled", "domain_name", "aliases", "price_class", "http_version", "error"}
    assert set(body["auth"]) == {"pool_id", "pool_name", "estimated_users", "mfa", "error"}
    assert set(body["ai"]) == {
        "chat_model", "lite_model", "embed_model", "rerank_model", "guardrail_id", "guardrail_version",
        "kb_id", "memory_id",
    }
