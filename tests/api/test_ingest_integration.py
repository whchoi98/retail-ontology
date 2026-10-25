"""/api/ingest/pdf input hardening — size cap, PDF magic, extracted-ID shape."""
from __future__ import annotations

import io
from unittest.mock import MagicMock, patch

import pytest

from api.services import ingest


KEY = "pdf/demo/new_item.pdf"


def _s3(size: int, body: bytes) -> MagicMock:
    client = MagicMock()
    client.head_object.return_value = {"ContentLength": size}
    client.get_object.return_value = {"Body": io.BytesIO(body)}
    return client


@pytest.mark.asyncio
async def test_rejects_oversized_object_before_reading_it(client):
    s3 = _s3(ingest.MAX_PDF_BYTES + 1, b"%PDF-1.7")
    with patch("api.services.ingest.s3", return_value=s3):
        resp = await client.post("/api/ingest/pdf", json={"s3_key": KEY})
    assert resp.status_code == 400
    assert "too large" in resp.json()["detail"]
    s3.get_object.assert_not_called()


@pytest.mark.asyncio
async def test_rejects_non_pdf_body(client):
    with patch("api.services.ingest.s3", return_value=_s3(12, b"<html>hi</html>")):
        resp = await client.post("/api/ingest/pdf", json={"s3_key": KEY})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "object is not a PDF"


@pytest.mark.asyncio
async def test_rejects_malformed_extracted_sku_id(client):
    bad = {"product": {"sku_id": "x}) DETACH DELETE (n", "name_ko": "test"}}
    with patch("api.routers.ingest.ingest.fetch_pdf_text", return_value="text"), \
         patch("api.routers.ingest.ingest.extract_with_claude", return_value=bad), \
         patch("api.services.ingest.neptune.open_cypher") as cypher:
        resp = await client.post("/api/ingest/pdf", json={"s3_key": KEY})
    assert resp.status_code == 400
    cypher.assert_not_called()


def test_merge_skips_malformed_ingredient_ids():
    extracted = {"product": {"sku_id": "prd_9001", "ingredients": [
        {"ingredient_id": "inci:panthenol"}, {"ingredient_id": "../../etc"},
    ]}}
    with patch("api.services.ingest.neptune.open_cypher", return_value=[{"sku_id": "prd_9001"}]) as cypher:
        out = ingest.merge_into_neptune(extracted)
    assert out["merged_edges"] == 1
    iids = [c.kwargs["parameters"].get("iid") for c in cypher.call_args_list]
    assert "../../etc" not in iids
