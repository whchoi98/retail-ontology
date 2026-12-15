"""Metric store: define, change, delete and run named metrics
(`api/services/metrics.py`).

A definition that is not a plain read, or that names something the ontology
does not declare, is refused with 422 and the list of reasons. Running a metric
never answers 500 for a missing graph: `status: graph_unavailable` says no
figure was computed.
"""
from __future__ import annotations

from typing import Any, Dict, Union

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi import Path as PathParam
from pydantic import BaseModel, Field

from api.services import cypher_guard
from api.services import definitions as defs
from api.services import metrics as svc

router = APIRouter(tags=["metrics"])

_ID = PathParam(pattern=svc.ID_PATTERN)
_WHAT = "지표"


class MetricRunRequest(BaseModel):
    params: Dict[str, Union[str, int, float]] = Field(default_factory=dict, max_length=8)


@router.get("/metrics")
def list_metrics() -> Dict[str, Any]:
    items = defs.call(svc.list_metrics, what=_WHAT)
    return {"metrics": items, "count": len(items), "store": svc.backend()}


@router.post("/metrics", status_code=201)
def create_metric(request: Request, body: svc.MetricCreate = Body(...)) -> Dict[str, Any]:
    return defs.call(svc.create_metric, body, defs.actor_of(request), what=_WHAT)


@router.post("/metrics/validate")
def validate_metric(body: svc.MetricInput = Body(...)) -> Dict[str, Any]:
    """Check a definition without storing it."""
    issues = svc.problems(body)
    return {"ok": not issues, "problems": issues, "check": cypher_guard.analyze(body.cypher)}


@router.get("/metrics/{metric_id}")
def get_metric(metric_id: str = _ID) -> Dict[str, Any]:
    return defs.call(svc.get_metric, metric_id, what=_WHAT)


@router.put("/metrics/{metric_id}")
def update_metric(
    request: Request, metric_id: str = _ID, body: svc.MetricUpdate = Body(...),
) -> Dict[str, Any]:
    return defs.call(svc.update_metric, metric_id, body, defs.actor_of(request), what=_WHAT)


@router.delete("/metrics/{metric_id}")
def delete_metric(request: Request, metric_id: str = _ID) -> Dict[str, bool]:
    if not defs.call(svc.delete_metric, metric_id, defs.actor_of(request), what=_WHAT):
        raise HTTPException(404, {"message": "없는 지표입니다"})
    return {"deleted": True}


@router.post("/metrics/{metric_id}/run")
def run_metric(
    metric_id: str = _ID, body: MetricRunRequest = Body(default_factory=MetricRunRequest),
) -> Dict[str, Any]:
    return defs.call(svc.run_metric, metric_id, body.params, what=_WHAT)
