"""Form `maxLength` values equal the API's `max_length`.

web/lib/input-limits.ts holds the limits the forms apply. If one drifts above
the API's, an over-long value leaves the browser and comes back as a raw 422;
if it drifts below, the form refuses input the API would take.
"""
from __future__ import annotations

import pathlib
import re

import pytest

from api.routers.chat import ChatRequest
from api.routers.cq import CommentRequest, StatusRequest, SuggestRequest
from api.routers.insights import InsightsRequest
from api.routers.price import PriceCompareRequest
from api.routers.safety import SafetyCheckRequest
from api.routers.search import SearchRequest
from api.services.cq import CqInput, Expectation
from api.services.metrics import MetricCreate, MetricInput, MetricParam

ROOT = pathlib.Path(__file__).resolve().parents[1]
LIMITS_TS = (ROOT / "web/lib/input-limits.ts").read_text(encoding="utf-8")
TS_LIMITS = {name: int(value) for name, value in re.findall(r"export const (\w+) = (\d+);", LIMITS_TS)}

# TS constant → (request model, field)
CONTRACT = {
    "CHAT_MESSAGE_MAX": (ChatRequest, "message"),
    "SEARCH_QUERY_MAX": (SearchRequest, "q"),
    "INSIGHTS_QUESTION_MAX": (InsightsRequest, "q"),
    "SAFETY_QUERY_MAX": (SafetyCheckRequest, "q"),
    "PRICE_QUERY_MAX": (PriceCompareRequest, "q"),
    "METRIC_ID_MAX": (MetricCreate, "id"),
    "METRIC_NAME_MAX": (MetricInput, "name"),
    "METRIC_DESCRIPTION_MAX": (MetricInput, "description"),
    "METRIC_UNIT_MAX": (MetricInput, "unit"),
    "METRIC_CYPHER_MAX": (MetricInput, "cypher"),
    "METRIC_PARAM_NAME_MAX": (MetricParam, "name"),
    "METRIC_PARAM_DESCRIPTION_MAX": (MetricParam, "description"),
    "CQ_QUESTION_MAX": (CqInput, "question"),
    "CQ_CYPHER_MAX": (CqInput, "cypher"),
    "CQ_EXPECT_TEXT_MAX": (Expectation, "text"),
    "CQ_COMMENT_MAX": (CommentRequest, "text"),
    "CQ_STATUS_NOTE_MAX": (StatusRequest, "note"),
}


def test_the_suggest_question_shares_the_cq_question_limit():
    """The page sends the question field to `/cq/suggest` as typed."""
    assert _max_length(SuggestRequest, "question") == _max_length(CqInput, "question")


def _max_length(model, field: str) -> int:
    for meta in model.model_fields[field].metadata:
        if getattr(meta, "max_length", None) is not None:
            return meta.max_length
    raise AssertionError(f"{model.__name__}.{field} declares no max_length")


def test_every_ts_limit_has_an_api_field():
    assert set(TS_LIMITS) == set(CONTRACT)


@pytest.mark.parametrize("name", sorted(CONTRACT))
def test_ts_limit_equals_api_max_length(name):
    model, field = CONTRACT[name]
    assert TS_LIMITS[name] == _max_length(model, field)


@pytest.mark.parametrize("name", sorted(CONTRACT))
def test_limit_is_applied_by_a_form(name):
    """A limit nobody imports protects nothing."""
    users = [
        p for p in [*(ROOT / "web/app").rglob("*.tsx"), *(ROOT / "web/components").rglob("*.tsx")]
        if re.search(rf"maxLength=\{{{name}\}}", p.read_text(encoding="utf-8"))
    ]
    assert users, f"{name} is not set as a maxLength anywhere"
