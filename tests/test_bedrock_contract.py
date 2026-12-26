"""Bedrock request-shape and agent-loop regressions (5.x model line).

Verified live against Bedrock Converse: Sonnet 5.5 returns a
ValidationException for a non-default `temperature` and for forced
`toolChoice` (`tool` / `any`); Haiku 4.5 rejects `output_config.effort`
(2026-10-24). Haiku 5.5 accepts `effort` and rejects `temperature` the same
way Sonnet 5.5 does (2026-12-13). Sonnet 5.6 rejects the same requests as
Sonnet 5.5 (2026-12-26).
These tests keep every Converse call site inside those limits without AWS,
and keep every Claude model id in the repo on one of the two global inference
profiles in `ALLOWED_CLAUDE_IDS`.
"""
from __future__ import annotations

import ast
import datetime as dt
import json
import pathlib
import re
from unittest.mock import MagicMock, patch

import pytest

from api.aws_clients import converse_params
from api.services import agent

ROOT = pathlib.Path(__file__).resolve().parents[1]


# ─── converse_params ─────────────────────────────────────────────────────

def test_converse_params_sends_effort_and_no_sampling_for_sonnet_56():
    p = converse_params("global.anthropic.claude-sonnet-5-6", max_tokens=1024, effort="medium")
    assert p["inferenceConfig"] == {"maxTokens": 1024}
    assert p["additionalModelRequestFields"] == {"output_config": {"effort": "medium"}}


def test_converse_params_sends_effort_for_haiku_55():
    p = converse_params("global.anthropic.claude-haiku-5-5", max_tokens=1024)
    assert p["inferenceConfig"] == {"maxTokens": 1024}
    assert p["additionalModelRequestFields"] == {"output_config": {"effort": "low"}}


def test_converse_params_omits_effort_for_haiku_45():
    # No call site uses Haiku 4.5 any more; the guard stays for an operator who
    # points BEDROCK_CHAT_MODEL_ID_LITE back at it.
    p = converse_params("global.anthropic." + "claude-haiku-4-5-20251001-v1:0", max_tokens=64)
    assert "additionalModelRequestFields" not in p


# ─── model ids ───────────────────────────────────────────────────────────

ALLOWED_CLAUDE_IDS = {"global.anthropic.claude-sonnet-5-6", "global.anthropic.claude-haiku-5-5"}
_CLAUDE_ID = re.compile(r"[a-z.]*anthropic\.claude-[a-z0-9.:-]+")
MODEL_ID_FILES = [
    *sorted((ROOT / "api").rglob("*.py")),
    *sorted((ROOT / "data").rglob("*.py")),
    *sorted((ROOT / "scripts").glob("*.py")),
    *sorted((ROOT / "scripts").glob("*.sh")),
    *sorted((ROOT / "infra-cdk" / "lib").glob("*.ts")),
    ROOT / ".env.example",
]


def test_every_claude_model_id_is_an_allowed_global_profile():
    """A bare regional id or an older model would silently change cost, limits
    and the request shape (`temperature`, `effort`) of the call that uses it."""
    found = {}
    for path in MODEL_ID_FILES:
        if not path.exists():
            continue
        for model_id in _CLAUDE_ID.findall(path.read_text(encoding="utf-8")):
            found.setdefault(model_id.rstrip(".:"), set()).add(str(path.relative_to(ROOT)))
    assert found, "no Claude model id found — the scan is looking in the wrong place"
    unexpected = {mid: sorted(paths) for mid, paths in found.items() if mid not in ALLOWED_CLAUDE_IDS}
    assert not unexpected, unexpected


def test_model_defaults_are_sonnet_56_and_haiku_55():
    from api.config import Settings

    fields = Settings.model_fields
    assert fields["bedrock_chat_model_id"].default == "global.anthropic.claude-sonnet-5-6"
    assert fields["bedrock_chat_model_id_lite"].default == "global.anthropic.claude-haiku-5-5"


def test_rag_answer_passes_the_lite_profile_id_unwrapped():
    """A `global.` id is an inference profile. Wrapped in a `foundation-model/`
    ARN, RetrieveAndGenerate fails while resolving the profile."""
    from api.services import kb

    runtime = MagicMock()
    runtime.retrieve_and_generate.return_value = {"output": {"text": "ok"}}
    with patch.object(kb, "bedrock_agent_runtime", return_value=runtime):
        kb.rag_answer("민감성 피부용 선크림", session_id="s-1", top_k=3)

    kwargs = runtime.retrieve_and_generate.call_args.kwargs
    cfg = kwargs["retrieveAndGenerateConfiguration"]["knowledgeBaseConfiguration"]
    assert cfg["modelArn"] == kb.get_settings().bedrock_chat_model_id_lite
    assert "foundation-model" not in cfg["modelArn"]
    assert cfg["retrievalConfiguration"]["vectorSearchConfiguration"] == {"numberOfResults": 3}
    assert kwargs["sessionId"] == "s-1"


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


def test_agent_loop_says_so_when_the_model_returns_no_text():
    """A refusal has no text block: the chat must not end on an empty answer."""
    runtime = MagicMock()
    runtime.converse.return_value = {
        "output": {"message": {"role": "assistant", "content": []}}, "stopReason": "refusal"}
    with patch.object(agent, "bedrock_runtime", return_value=runtime), \
         patch.object(agent.guardrails, "apply", side_effect=lambda t, source: (t, False)), \
         patch.object(agent.memory, "save_event"):
        events = list(agent.converse_stream(session_id="sess_test", user_message="hi"))
    delta = next(e for e in events if e["type"] == "delta")
    assert delta["data"]["text"]
    assert events[-1] == {"type": "stop", "data": {"final": delta["data"]["text"]}}


def test_insights_reply_without_text_uses_the_recap():
    from api.routers import insights

    runtime = MagicMock()
    runtime.converse_stream.return_value = {"stream": [
        {"contentBlockDelta": {"delta": {"reasoningContent": {"text": "thinking"}}}},
        {"messageStop": {"stopReason": "refusal"}},
    ]}
    trends = [{"trend": "수분 장벽", "type": "beauty", "fanout": 3, "top_ingredients": ["세라마이드"]}]
    with patch.object(insights, "bedrock_runtime", return_value=runtime):
        text = "".join(insights._bedrock_summarize("요즘 트렌드", 30, trends))
    assert "thinking" not in text
    assert "수분 장벽" in text
