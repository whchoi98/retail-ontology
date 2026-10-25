"""
Scenario C wow corner: PDF upload → Claude structured extraction → Neptune.

Flow (spec § 7.3 LLM 자동 추출 코너):
  1. MD uploads PDF (e.g., new product spec sheet) to UploadsBucket
  2. We parse PDF with pdfplumber to text
  3. Claude tool-use produces ontology-shaped JSON (Product/Ingredient/...)
  4. We MERGE into Neptune (idempotent on sku_id)
  5. KB sync triggers (separate job) for new docs
"""
from __future__ import annotations

import io
import json
import re
from typing import Any, Dict, List

from api.aws_clients import bedrock_runtime, converse_params, s3
from api.config import get_settings
from api.services import neptune

EXTRACTION_TOOL = {
    "toolSpec": {
        "name": "save_extracted",
        "description": "Save the structured product entities extracted from the PDF.",
        "inputSchema": {"json": {
            "type": "object",
            "required": ["product"],
            "properties": {
                "product": {
                    "type": "object",
                    "required": ["sku_id", "name_ko", "domain", "brand_id"],
                    "properties": {
                        "sku_id": {"type": "string"},
                        "name_ko": {"type": "string"},
                        "name_en": {"type": "string"},
                        "domain": {"type": "string", "enum": ["grocery", "beauty"]},
                        "gs1_brick_code": {"type": "string"},
                        "brand_id": {"type": "string"},
                        "ingredients": {
                            "type": "array",
                            "items": {"type": "object",
                                      "properties": {"ingredient_id": {"type": "string"},
                                                     "amount_note_ko": {"type": "string"}}},
                        },
                        "nutrients": {
                            "type": "array",
                            "items": {"type": "object",
                                      "properties": {"nutrient_id": {"type": "string"},
                                                     "value": {"type": "number"},
                                                     "per_100g_or_ml": {"type": "boolean"}}},
                        },
                        "claims_ko": {"type": "array", "items": {"type": "string"}},
                        "description_ko": {"type": "string"},
                    },
                },
            },
        }},
    }
}


MAX_PDF_BYTES = 10 * 1024 * 1024
# IDs the LLM extracts are written to Neptune as MERGE keys; keep them to the
# shapes the synthetic data uses (prd_0001, brd_x, inci:centella-asiatica-extract).
_GRAPH_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_:\-]{0,63}$")


class IngestRejected(ValueError):
    """Input the endpoint refuses (maps to HTTP 400)."""


def fetch_pdf_text(bucket: str, key: str) -> str:
    """Pull a PDF from S3 and extract plain text with pdfplumber.

    Size is checked with HEAD before the body is read into memory (2 GiB task),
    and the body must carry the `%PDF-` magic.
    """
    size = int(s3().head_object(Bucket=bucket, Key=key).get("ContentLength") or 0)
    if size > MAX_PDF_BYTES:
        raise IngestRejected(f"PDF too large ({size} bytes > {MAX_PDF_BYTES})")
    body = s3().get_object(Bucket=bucket, Key=key)["Body"].read(MAX_PDF_BYTES + 1)
    if not body.startswith(b"%PDF-"):
        raise IngestRejected("object is not a PDF")
    import pdfplumber  # type: ignore  # in api/requirements.txt
    text_parts: List[str] = []
    with pdfplumber.open(io.BytesIO(body)) as pdf:
        for page in pdf.pages:
            t = page.extract_text() or ""
            if t.strip():
                text_parts.append(t)
    return "\n\n".join(text_parts)


def extract_with_claude(text: str) -> Dict[str, Any]:
    """Tool-use extraction → ontology-shaped JSON dict."""
    s = get_settings()
    resp = bedrock_runtime().converse(
        modelId=s.bedrock_chat_model_id,
        system=[{"text":
            "당신은 한국 retail/CPG 신상품 PDF에서 제품 정보를 온톨로지 스키마에 맞게 "
            "추출합니다. 결과는 반드시 save_extracted 도구 호출로만 반환하세요. "
            "모르는 필드는 누락하고, 추정하지 마세요."}],
        messages=[{"role": "user", "content": [{"text": text[:30000]}]}],
        # Forced toolChoice ("tool"/"any") is rejected by Sonnet 5.5; "auto" +
        # the system instruction above, with the no-tool case raised below.
        toolConfig={"tools": [EXTRACTION_TOOL], "toolChoice": {"auto": {}}},
        **converse_params(s.bedrock_chat_model_id, max_tokens=8192, effort="low"),
    )
    blocks = resp["output"]["message"]["content"]
    for b in blocks:
        if "toolUse" in b:
            return b["toolUse"]["input"]
    raise RuntimeError("extraction did not return structured output")


def merge_into_neptune(extracted: Dict[str, Any]) -> Dict[str, Any]:
    """
    MERGE the extracted product into Neptune (upsert).
    Returns {"sku_id": ..., "merged_nodes": N, "merged_edges": M}.
    """
    p = extracted["product"]
    sku_id = str(p.get("sku_id") or "")
    if not _GRAPH_ID.match(sku_id):
        raise IngestRejected(f"invalid sku_id from extraction: {sku_id[:80]!r}")
    if p.get("brand_id") and not _GRAPH_ID.match(str(p["brand_id"])):
        raise IngestRejected("invalid brand_id from extraction")
    cypher = """
        MERGE (prod:Product {sku_id: $sku_id})
          ON CREATE SET prod += $props
          ON MATCH SET prod += $props
        WITH prod
        OPTIONAL MATCH (b:Brand {brand_id: $brand_id})
        FOREACH (_ IN CASE WHEN b IS NULL THEN [] ELSE [1] END |
            MERGE (prod)-[:BY_BRAND]->(b))
        RETURN prod.sku_id AS sku_id
    """
    props = {k: p.get(k) for k in
             ("name_ko", "name_en", "domain", "gs1_brick_code", "description_ko") if p.get(k)}
    rows = neptune.open_cypher(cypher, parameters={
        "sku_id": sku_id, "brand_id": p.get("brand_id"), "props": props,
    })
    edges_added = 0
    for ing in p.get("ingredients", []) or []:
        if not _GRAPH_ID.match(str(ing.get("ingredient_id") or "")):
            continue  # skip malformed IDs rather than MERGE them into the graph
        neptune.open_cypher(
            "MATCH (prod:Product {sku_id: $sku_id}), (i:Ingredient {ingredient_id: $iid}) "
            "MERGE (prod)-[:HAS_INGREDIENT]->(i) RETURN i.ingredient_id",
            parameters={"sku_id": sku_id, "iid": ing["ingredient_id"]},
        )
        edges_added += 1
    return {"sku_id": sku_id, "merged_nodes": len(rows), "merged_edges": edges_added}
