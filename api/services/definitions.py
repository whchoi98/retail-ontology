"""What the metric store and the competency questions share: who is asking,
who may change a definition, and the errors a save can end in (ADR-0019).

Ownership is the only rule there is, because this API has no role model:

* a definition a user created is changed and deleted only by that user;
* a seeded definition is never deleted (the seed is written once per version
  and would not come back) and may be edited by anyone, with the edit
  versioned and attributed.

The actor is the verified Cognito `sub` when the API enforces auth. The
deployed demo runs with `DEMO_PUBLIC_MODE=true`: the edge is the gate and the
API sees no principal, so every caller is `anonymous` and all definitions are
shared (SECURITY.md).
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Dict, List

from fastapi import HTTPException, Request

from api.middleware_auth import request_actor_id
from api.services.store import Forbidden, NotFound, StoreUnavailable

Doc = Dict[str, Any]
ANONYMOUS = "anonymous"


class InvalidDefinition(ValueError):
    """The definition cannot be stored or run; `problems` lists every reason."""

    def __init__(self, problems: List[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


class VersionConflict(RuntimeError):
    """Someone else saved first; `current` is the stored version."""

    def __init__(self, current: int):
        super().__init__(f"version is now {current}")
        self.current = current


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def actor_of(request: Request) -> str:
    """The caller as stored on a definition. Never a client-supplied id."""
    return request_actor_id(request, None)


def owned_by_someone_else(doc: Doc, actor: str) -> bool:
    owner = doc.get("owner")
    return not doc.get("builtin") and bool(owner) and owner != actor


def call(fn: Callable[..., Any], *args: Any, what: str) -> Any:
    """Run a service function and turn its failures into the HTTP answers the
    web client reads (`web/lib/http.ts`): 404, 422 with `problems`, 409 with
    `current_version`, 403 with the reason, 503 when the database stopped."""
    try:
        return fn(*args)
    except NotFound:
        raise HTTPException(404, {"message": f"없는 {what}입니다"}) from None
    except InvalidDefinition as e:
        raise HTTPException(422, {"problems": e.problems}) from None
    except VersionConflict as e:
        raise HTTPException(409, {
            "message": "다른 사람이 먼저 저장했습니다. 다시 불러온 뒤 수정하세요",
            "current_version": e.current,
        }) from None
    except Forbidden as e:
        raise HTTPException(403, {"message": e.reason}) from None
    except StoreUnavailable:
        raise HTTPException(503, {"message": "정의 저장소가 응답하지 않습니다. 저장된 것은 없습니다"}) from None
