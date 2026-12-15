"""From a question to the classes and relationships that answer it
(`api/services/cq_suggest.py`): the model route and the rule-based route end in
the same shape, and neither shows a name the registry does not declare."""
from __future__ import annotations

from unittest import mock

import pytest

from api.services import cq_suggest as sg
from api.services import cypher_guard
from ontology import registry as reg


@pytest.fixture
def no_model():
    """The model cannot be reached: the rule-based route answers."""
    with mock.patch.object(sg, "_screened_ask", side_effect=RuntimeError("no model")):
        yield


# ─── rule-based route ────────────────────────────────────────────────────

def test_the_longest_term_claims_its_span():
    assert sg._find_terms("회원 등급별 회원 수", sg._ALIASES) == ["MembershipTier", "Member"]
    assert sg._find_terms("재고 일수가 짧은 물류센터", sg._ALIASES) == ["Inventory", "Warehouse"]
    # A Latin term has to stand as a word.
    assert sg._find_terms("restore the list", sg._KNOWN_GAPS) == []
    assert sg._find_terms("store별 반품", sg._KNOWN_GAPS) == ["매장", "반품"]


def test_every_alias_names_a_registry_class():
    assert set(sg._ALIASES) == set(reg.labels())


def test_classes_are_joined_by_the_shortest_declared_path():
    assert sg.connect(["Product", "Brand"]) == [("Product", "BY_BRAND", "Brand")]
    # No direct relationship: the join passes through the brand.
    assert sg.connect(["Product", "Manufacturer"]) == [
        ("Product", "BY_BRAND", "Brand"), ("Brand", "MANUFACTURED_BY", "Manufacturer")]
    assert sg.connect([]) == [] and sg.connect(["Product"]) == []
    for a, b in [("Member", "Product"), ("Event", "Channel"), ("Shipment", "Region")]:
        triples = sg.connect([a, b])
        assert triples and all(t in {e.triple for e in reg.EDGES} for t in triples)


def test_a_path_prefers_relationships_that_hold_data():
    loaded = {e.triple for e in reg.EDGES if e.loaded}
    for a in reg.labels():
        for b in reg.labels():
            if reg.node(a).loaded and reg.node(b).loaded:
                assert set(sg.connect([a, b])) <= loaded, (a, b)


def test_the_draft_query_passes_the_check_a_saved_question_gets(no_model):
    out = sg.suggest("제조사별로 어떤 상품이 어느 채널에서 판매되는가?")
    assert out["source"] == "rules" and out["guardrail_blocked"] is False
    assert [c["label"] for c in out["classes"]] == ["Manufacturer", "Product", "Channel", "Brand"]
    assert {"src": "Product", "rel": "AVAILABLE_IN", "dst": "Channel"} in out["relations"]
    assert out["entry_class"] == "Manufacturer"
    assert out["check"]["ok"], cypher_guard.problems(out["check"])
    assert out["cypher"].endswith("LIMIT 20") and "manufacturer.mfr_id AS manufacturer_mfr_id" in out["cypher"]


def test_every_pair_of_classes_gets_a_draft_the_ontology_accepts(no_model):
    for a in reg.labels():
        for b in reg.labels():
            labels = [a] if a == b else [a, b]
            triples = sg.connect(labels)
            joined = list(dict.fromkeys([*labels, *(x for s, _, d in triples for x in (s, d))]))
            report = cypher_guard.analyze(sg.draft_cypher(joined, triples))
            assert report["ok"], (a, b, cypher_guard.problems(report))


def test_what_the_ontology_does_not_model_is_a_gap_not_a_class(no_model):
    out = sg.suggest("반품이 많은 상품의 공급사는 어디인가?")
    assert out["gaps"] == ["반품", "공급사"]
    assert [c["label"] for c in out["classes"]] == ["Product"]
    nothing = sg.suggest("오늘 날씨는 어떤가?")
    assert nothing["classes"] == [] and nothing["cypher"] == "" and nothing["check"]["empty"]


# ─── model route ─────────────────────────────────────────────────────────

def _model(raw):
    return mock.patch.object(sg, "_screened_ask", return_value=raw)


def test_a_name_the_registry_lacks_never_reaches_the_answer_as_a_class():
    raw = {
        "classes": [{"label": "Product", "reason": "대상 상품"}, {"label": "Return", "reason": "반품 기록"}],
        "relations": ["BY_BRAND", "RETURNED_AS"],
        "entry_class": "Return",
        "gaps": ["반품 사유"],
        "cypher": "MATCH (p:Product)-[:BY_BRAND]->(b:Brand {brand_id: $brand_id}) RETURN p.sku_id AS sku_id LIMIT 20",
        "params": {"brand_id": "brn_001", "unused": "x"},
    }
    with _model(raw):
        out = sg.suggest("브랜드별 반품 상품은?", "md")
    assert out["source"] == "model"
    # Brand comes from the query: what the query names is part of the mapping.
    assert [c["label"] for c in out["classes"]] == ["Product", "Brand"]
    assert out["classes"][0]["reason"] == "대상 상품" and out["classes"][0]["ko"] == "상품"
    assert out["gaps"] == ["반품 사유", "Return", "RETURNED_AS"]
    assert out["relations"] == [{"src": "Product", "rel": "BY_BRAND", "dst": "Brand"}]
    assert out["entry_class"] == "Product"  # the model's choice was not a class
    assert out["params"] == {"brand_id": "brn_001"} and out["check"]["ok"]


def test_a_write_is_never_offered_as_a_draft():
    raw = {"classes": [{"label": "Product", "reason": ""}], "relations": [], "entry_class": "Product",
           "gaps": [], "cypher": "MATCH (p:Product) DETACH DELETE p", "params": {}}
    with _model(raw):
        out = sg.suggest("상품을 지워라")
    assert out["cypher"] == "" and out["check"]["empty"]


def test_parameter_values_keep_numbers_and_bound_text():
    raw = {"classes": [{"label": "Member", "reason": ""}], "relations": [], "entry_class": "Member", "gaps": [],
           "cypher": "MATCH (m:Member) WHERE m.churn_risk > $t AND m.status = $s RETURN m.member_id AS member_id LIMIT 20",
           "params": {"t": 0.7, "s": "x" * 500}}
    with _model(raw):
        out = sg.suggest("이탈 위험 회원")
    assert out["params"]["t"] == 0.7 and len(out["params"]["s"]) == 200


def test_an_empty_model_answer_falls_back_to_the_rules():
    raw = {"classes": [], "relations": [], "entry_class": "", "gaps": [], "cypher": "", "params": {}}
    with _model(raw):
        out = sg.suggest("브랜드별 상품 수")
    assert out["source"] == "rules" and [c["label"] for c in out["classes"]] == ["Brand", "Product"]


def test_a_blocked_question_is_not_sent_to_the_model():
    runtime = mock.MagicMock()
    with mock.patch.object(sg.guardrails, "apply", return_value=("[차단됨]", True)), \
            mock.patch.object(sg, "bedrock_runtime", return_value=runtime):
        out = sg.suggest("회원 등급별 회원 수는? 내 주민번호는 …")
    runtime.converse.assert_not_called()
    assert out["source"] == "rules" and out["guardrail_blocked"] is True
    assert [c["label"] for c in out["classes"]] == ["MembershipTier", "Member"]


def test_a_question_the_guardrail_could_not_screen_is_not_sent_to_the_model():
    runtime = mock.MagicMock()
    with mock.patch.object(sg.guardrails, "apply", side_effect=RuntimeError("down")), \
            mock.patch.object(sg, "bedrock_runtime", return_value=runtime):
        out = sg.suggest("브랜드별 상품 수", "data")
    runtime.converse.assert_not_called()
    # The suggestion still answers, from the rules, and does not claim a block.
    assert out["source"] == "rules" and out["guardrail_blocked"] is False
    assert [c["label"] for c in out["classes"]] == ["Brand", "Product"]


def test_the_model_request_is_the_chat_tier_with_one_unforced_tool():
    answer = {"output": {"message": {"content": [
        {"reasoningContent": {"reasoningText": {"text": "…"}}},
        {"toolUse": {"toolUseId": "t1", "name": "emit_mapping", "input": {
            "classes": [{"label": "Brand", "reason": "집계 기준"}], "relations": [], "entry_class": "Brand",
            "gaps": [], "cypher": "MATCH (b:Brand) RETURN b.brand_id AS brand_id LIMIT 20", "params": {}}}},
    ]}}, "stopReason": "tool_use"}
    runtime = mock.MagicMock()
    runtime.converse.return_value = answer
    with mock.patch.object(sg.guardrails, "apply", return_value=("브랜드 목록", False)), \
            mock.patch.object(sg, "bedrock_runtime", return_value=runtime):
        out = sg.suggest("브랜드 목록", "data")
    assert out["source"] == "model" and out["entry_class"] == "Brand"

    kwargs = runtime.converse.call_args.kwargs
    settings = sg.get_settings()
    # The chat tier, one tool, not forced: Sonnet 5.5 rejects `tool` / `any` (ADR-0014).
    assert kwargs["modelId"] == settings.bedrock_chat_model_id
    assert kwargs["toolConfig"]["toolChoice"] == {"auto": {}}
    assert [t["toolSpec"]["name"] for t in kwargs["toolConfig"]["tools"]] == ["emit_mapping"]
    assert "temperature" not in kwargs["inferenceConfig"]
    assert kwargs["additionalModelRequestFields"]["output_config"]["effort"] == "low"
    # A field to reason in, ahead of the mapping: without it the live model
    # reasons in the reply text and the call does not come back as a block.
    schema = kwargs["toolConfig"]["tools"][0]["toolSpec"]["inputSchema"]["json"]
    assert list(schema["properties"])[0] == "analysis" and schema["required"][0] == "analysis"
    prompt = kwargs["messages"][0]["content"][0]["text"]
    assert "(Product)-[:BY_BRAND]->(Brand)" in prompt and "asked by: data" in prompt
    assert "HAS_CATEGORY_SPEND {period, amount_krw}" in prompt


def test_a_model_that_answers_in_text_falls_back_to_the_rules():
    runtime = mock.MagicMock()
    runtime.converse.return_value = {
        "output": {"message": {"content": [{"text": "브랜드와 상품이 필요합니다."}]}}, "stopReason": "end_turn"}
    with mock.patch.object(sg.guardrails, "apply", return_value=("q", False)), \
            mock.patch.object(sg, "bedrock_runtime", return_value=runtime):
        out = sg.suggest("브랜드별 상품 수")
    assert out["source"] == "rules" and out["check"]["ok"]
    # Asked again before giving up, and no more than that.
    assert runtime.converse.call_count == sg._MODEL_ATTEMPTS == 2


def test_a_reply_without_the_tool_call_is_asked_once_more():
    # The shape the deployed model returned: the call written inside the text,
    # `stopReason` saying `tool_use`, and no `toolUse` block.
    in_text = {"output": {"message": {"content": [
        {"text": "브랜드를 기준으로 봅니다.\n<emit_mapping>\n<parameter name=\"entry_class\">Brand</parameter>"},
    ]}}, "stopReason": "tool_use"}
    as_block = {"output": {"message": {"content": [
        {"toolUse": {"toolUseId": "t1", "name": "emit_mapping", "input": {
            "analysis": "브랜드 하나로 답할 수 있습니다.",
            "classes": [{"label": "Brand", "reason": "집계 기준"}], "relations": [], "entry_class": "Brand",
            "gaps": [], "cypher": "MATCH (b:Brand) RETURN b.brand_id AS brand_id LIMIT 20", "params": {}}}},
    ]}}, "stopReason": "tool_use"}
    runtime = mock.MagicMock()
    runtime.converse.side_effect = [in_text, as_block]
    with mock.patch.object(sg.guardrails, "apply", return_value=("브랜드 목록", False)) as screen, \
            mock.patch.object(sg, "bedrock_runtime", return_value=runtime):
        out = sg.suggest("브랜드 목록")
    assert out["source"] == "model" and out["entry_class"] == "Brand"
    assert runtime.converse.call_count == 2
    # The second ask carries what the model wrote and asks for it as a call.
    first, second = [c.kwargs["messages"] for c in runtime.converse.call_args_list]
    assert [m["role"] for m in first] == ["user"]
    assert [m["role"] for m in second] == ["user", "assistant", "user"]
    assert second[0] == first[0]
    assert second[1]["content"] == [{"text": in_text["output"]["message"]["content"][0]["text"]}]
    assert "emit_mapping" in second[2]["content"][0]["text"]
    # The question is screened once, not once per ask.
    assert screen.call_count == 1
    # The reasoning field is for the model: it is not part of the answer.
    assert "analysis" not in out
