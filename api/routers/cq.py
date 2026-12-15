"""Competency questions: define, share, verify (`api/services/cq.py`), and the
suggestion that maps a question onto the ontology (`api/services/cq_suggest.py`).
"""
from __future__ import annotations

from typing import Any, Dict, Literal, Optional

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi import Path as PathParam
from pydantic import BaseModel, Field

from api.services import cq as svc
from api.services import cq_suggest
from api.services import definitions as defs

router = APIRouter(tags=["cq"])

_ID = PathParam(pattern=svc.ID_PATTERN)
_WHAT = "역량 질문"


class SuggestRequest(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    role: Optional[svc.Role] = None


class StatusRequest(BaseModel):
    to: Literal["draft", "review", "approved", "retired"]
    note: str = Field("", max_length=300)


class CommentRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1000)


@router.get("/cq")
def list_cqs() -> Dict[str, Any]:
    items = defs.call(svc.list_cqs, what=_WHAT)
    return {"cqs": items, "count": len(items), "store": svc.backend()}


@router.post("/cq", status_code=201)
def create_cq(request: Request, body: svc.CqInput = Body(...)) -> Dict[str, Any]:
    return defs.call(svc.create_cq, body, defs.actor_of(request), what=_WHAT)


@router.post("/cq/suggest")
def suggest_mapping(body: SuggestRequest = Body(...)) -> Dict[str, Any]:
    """Classes, relationships, gaps and a draft query for a question. Nothing is stored."""
    return cq_suggest.suggest(body.question, body.role)


@router.get("/cq/coverage")
def coverage() -> Dict[str, Any]:
    return defs.call(svc.coverage, what=_WHAT)


@router.post("/cq/run-all")
def run_all(request: Request) -> Dict[str, Any]:
    return defs.call(svc.run_all, defs.actor_of(request), what=_WHAT)


@router.get("/cq/{cq_id}")
def get_cq(cq_id: str = _ID) -> Dict[str, Any]:
    return defs.call(svc.get_cq, cq_id, what=_WHAT)


@router.put("/cq/{cq_id}")
def update_cq(
    request: Request, cq_id: str = _ID, body: svc.CqUpdate = Body(...),
) -> Dict[str, Any]:
    return defs.call(svc.update_cq, cq_id, body, defs.actor_of(request), what=_WHAT)


@router.delete("/cq/{cq_id}")
def delete_cq(request: Request, cq_id: str = _ID) -> Dict[str, bool]:
    if not defs.call(svc.delete_cq, cq_id, defs.actor_of(request), what=_WHAT):
        raise HTTPException(404, {"message": "없는 역량 질문입니다"})
    return {"deleted": True}


@router.post("/cq/{cq_id}/status")
def set_status(
    request: Request, cq_id: str = _ID, body: StatusRequest = Body(...),
) -> Dict[str, Any]:
    return defs.call(svc.set_status, cq_id, body.to, defs.actor_of(request), body.note, what=_WHAT)


@router.post("/cq/{cq_id}/comments")
def add_comment(
    request: Request, cq_id: str = _ID, body: CommentRequest = Body(...),
) -> Dict[str, Any]:
    return defs.call(svc.add_comment, cq_id, body.text, defs.actor_of(request), what=_WHAT)


@router.post("/cq/{cq_id}/run")
def run_cq(request: Request, cq_id: str = _ID) -> Dict[str, Any]:
    return defs.call(svc.run_cq, cq_id, defs.actor_of(request), what=_WHAT)
