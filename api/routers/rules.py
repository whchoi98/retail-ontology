"""Ontology rules: the checks declared in `ontology/rules.py`, each with its
openCypher, SPARQL and SHACL form, and the result of running them.
"""
from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter

from api.services import rule_check

router = APIRouter(tags=["rules"])


@router.get("/rules")
def list_rules() -> Dict[str, Any]:
    items = rule_check.list_rules()
    return {"rules": items, "count": len(items), "last_run": rule_check.last_run()}


@router.post("/rules/run")
def run_rules() -> Dict[str, Any]:
    return rule_check.run_rules()
