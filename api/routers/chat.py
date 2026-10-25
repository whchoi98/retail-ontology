"""Scenario B — POST /api/chat (SSE stream)."""
from __future__ import annotations

import json
import logging
from typing import Optional

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api.middleware_auth import request_actor_id
from api.services import agent

router = APIRouter(tags=["chat"])
logger = logging.getLogger(__name__)


class ChatRequest(BaseModel):
    session_id: str = Field(min_length=4, max_length=128)
    message: str = Field(min_length=1, max_length=4000)
    actor_id: Optional[str] = "anonymous"


@router.post("/chat")
def chat_endpoint(req: ChatRequest, request: Request):
    actor_id = request_actor_id(request, req.actor_id)

    def frame(event_type: str, data: dict) -> str:
        return f"event: {event_type}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

    def stream():
        try:
            for event in agent.converse_stream(
                session_id=req.session_id,
                user_message=req.message,
                actor_id=actor_id,
            ):
                yield frame(event["type"], event["data"])
        except Exception as exc:  # noqa: BLE001
            # Without a terminal event the chat UI waits forever; surface the
            # failure through the existing `stop` contract instead.
            logger.exception("chat stream failed")
            yield frame("stop", {"final": f"[오류] 응답 생성 중 문제가 발생했습니다 ({type(exc).__name__})"})

    return StreamingResponse(stream(), media_type="text/event-stream")
