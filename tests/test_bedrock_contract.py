"""Bedrock request-shape and agent-loop regressions (Sonnet 5.5 migration).

Verified live on 2026-10-24 against Bedrock Converse: Sonnet 5.5 returns a
ValidationException for a non-default `temperature` and for forced
`toolChoice` (`tool` / `any`); Haiku 4.5 rejects `output_config.effort`.
These tests keep every Converse call site inside those limits without AWS.
"""
from __future__ import annotations

import ast
import datetime as dt
import json
import pathlib
from unittest.mock import MagicMock, patch

import pytest

from api.aws_clients import converse_params
from api.services import agent

ROOT = pathlib.Path(__file__).resolve().parents[1]


# ─── converse_params ─────────────────────────────────────────────────────

def test_converse_params_sends_effort_and_no_sampling_for_sonnet_55():
    p = converse_params("global.anthropic.claude-sonnet-5-5", max_tokens=1024, effort="medium")
    assert p["inferenceConfig"] == {"maxTokens": 1024}
    assert p["additionalModelRequestFields"] == {"output_config": {"effort": "medium"}}


def test_converse_params_omits_effort_for_haiku_45():
    p = converse_params("global.anthropic.claude-haiku-4-5-20251001-v1:0", max_tokens=64)
    assert "additionalModelRequestFields" not in p


def _converse_calls(path: pathlib.Path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and getattr(node.func, "attr", None) in ("converse", "converse_stream"):
            yield node


CALL_SITE_FILES = [
    *sorted((ROOT / "api").rglob("*.py")),
    *sorted((ROOT / "data" / "synthetic").glob("*.py")),
    ROOT / "scripts" / "label_codegraph_communities.py",
]


def _dict_keys(node: ast.AST) -> set:
    if not isinstance(node, ast.Dict):
        return set()
    return {k.value for k in node.keys if isinstance(k, ast.Constant)}


@pytest.mark.parametrize("path", CALL_SITE_FILES, ids=lambda p: str(p.relative_to(ROOT)))
def test_no_converse_call_sends_sampling_params_or_forced_tool_choice(path):
    """Tripwire over dict literals written inside `converse(...)` calls.

    It does not follow kwargs built in a variable or passed via `**`; the
    behavioural tests below assert on the kwargs actually sent.
    """
    for call in _converse_calls(path):
        # Walk the call's AST (not its text) so comments can't trip the check.
        for node in ast.walk(call):
            keys = _dict_keys(node)
            assert not keys & {"temperature", "topP", "topK"}, f"{path}:{call.lineno} sends sampling params"
            if "toolChoice" in keys:
                choice = node.values[[k.value for k in node.keys].index("toolChoice")]
                assert not _dict_keys(choice) & {"tool", "any"}, f"{path}:{call.lineno} forces toolChoice"


# ─── agent loop: memory_recall ───────────────────────────────────────────

def _tool_turn(name: str, tool_input: dict) -> dict:
    return {"output": {"message": {"role": "assistant", "content": [
        {"toolUse": {"toolUseId": "tu_1", "name": name, "input": tool_input}},
    ]}}, "stopReason": "tool_use"}


def _final_turn(text: str) -> dict:
    return {"output": {"message": {"role": "assistant", "content": [{"text": text}]}},
            "stopReason": "end_turn"}


def test_memory_recall_schema_does_not_ask_the_model_for_actor_id():
    spec = next(t["toolSpec"] for t in agent.TOOL_SPECS if t["toolSpec"]["name"] == "memory_recall")
    schema = spec["inputSchema"]["json"]
    assert "actor_id" not in schema["properties"]
    assert schema["required"] == ["query"]


def test_agent_loop_scopes_memory_to_caller_and_sends_plain_json():
    runtime = MagicMock()
    runtime.converse.side_effect = [
        # A model-invented actor_id must be ignored.
        _tool_turn("memory_recall", {"query": "선호", "actor_id": "someone-else"}),
        _final_turn("기억했습니다"),
    ]
    records = [{"content": {"text": "임산부"}, "createdAt": dt.datetime(2026, 10, 1, 9, 0)}]
    with patch.object(agent, "bedrock_runtime", return_value=runtime), \
         patch.object(agent.guardrails, "apply", side_effect=lambda t, source: (t, False)), \
         patch.object(agent.memory, "save_event") as save_event, \
         patch.object(agent.memory, "retrieve_long_term", return_value=records) as recall:
        events = list(agent.converse_stream(session_id="sess_test", user_message="안녕", actor_id="actor-a"))

    recall.assert_called_once_with("actor-a", "선호")
    # The tool result goes back to Converse as a JSON document: datetimes
    # must already be strings (botocore rejects them).
    # `messages` is the live history list, so search it instead of indexing.
    second_call = runtime.converse.call_args_list[1].kwargs
    tool_result = next(
        m["content"][0]["toolResult"] for m in second_call["messages"]
        if m["role"] == "user" and "toolResult" in m["content"][0]
    )
    json.dumps(tool_result)  # raises TypeError if a datetime slipped through
    assert tool_result["content"][0]["json"]["items"][0]["createdAt"] == "2026-10-01 09:00:00"
    # Both turns are stored under the same actor.
    actors = [c.args[1]["actor_id"] for c in save_event.call_args_list]
    assert actors == ["actor-a", "actor-a"]
    assert events[-1] == {"type": "stop", "data": {"final": "기억했습니다"}}


def test_agent_loop_uses_effort_and_no_temperature():
    runtime = MagicMock()
    runtime.converse.return_value = _final_turn("ok")
    with patch.object(agent, "bedrock_runtime", return_value=runtime), \
         patch.object(agent.guardrails, "apply", side_effect=lambda t, source: (t, False)), \
         patch.object(agent.memory, "save_event"):
        list(agent.converse_stream(session_id="sess_test", user_message="hi"))
    kwargs = runtime.converse.call_args.kwargs
    assert "temperature" not in kwargs["inferenceConfig"]
    assert kwargs["additionalModelRequestFields"]["output_config"]["effort"] == "medium"
