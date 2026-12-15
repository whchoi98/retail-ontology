# data/CLAUDE.md — synthetic data + Neptune/OpenSearch loader

## Role

Generates the synthetic Korean Retail/CPG dataset (45 personas — 40 narrative `psn_*` + 5 spine `per_*`, 250 products, 2,480 reviews, 30 manufacturers, 60 brands, 53 categories, 25 concerns, 30 trends, 4 channels, 1,000 members, 4 membership tiers, 20 campaigns, 7,862 transactions, 10,021 touchpoints, **10 industry categories, 10,410 external-spend edges (2026-Q1 + 2025-Q4)**, plus the logistics layer — 51 regions, 30 warehouses, 7 carriers, 76 routes, 2,280 shipments, 12 events, 940 inventory rows) and loads it into Neptune (graph) + OpenSearch (BM25 + KNN). Deterministic — same input always produces same output.

## Layout

- `load.py` — main entry point. CLI flags: `--neptune`, `--opensearch`, `--all`, `--from-s3`. Runs as a one-shot ECS task using the API container image. Loads commerce → membership → external spend → logistics (`_load_logistics`: Region/Channel hydrate → Carrier → Warehouse → Route → Shipment → Event → Inventory → derived AVAILABLE_IN) → standards names (`_load_standards`: Category and Ingredient properties from `ontology/mappings/`). Every statement is a MERGE, or a MATCH followed by SET in `_load_standards` (idempotent, additive — nothing is deleted). See ADR-0016.
- `schemas.py` — Pydantic models for every entity. Phase 1-4: Product, Brand, Manufacturer, Persona, Review, Trend, Concern, Ingredient, Nutrient, Category, Channel. Phase 5 (logistics): Region, Warehouse, Carrier, Route, Shipment, Event, Inventory. Phase 2A (membership): MembershipTier, Member, Campaign, Transaction, Touchpoint. Phase 2A-G: `Member.region_id` (KOSTAT 시도 코드, 페르소나 편향 분포로 결정론 부여 — see `_persona_region_bias` in `synthetic/membership.py`).
- `synthetic/membership.py` — RFM-based churn risk + persona-biased KOSTAT 17-sido distribution. (The narrative→spine `DERIVED_FROM` bridge lives in `load.py`: `_SPINE_KEYWORDS` + a standalone-age pattern, multi-mapping supported — ADR-0005 / ADR-0016.)
- `synthetic/external.py` — Phase 2B external consumption panel. 10 IndustryCategory nodes (8 with GS1 brick OVERLAPS_WITH mapping, 2 deliberate "blind spots" at zero our-share) + per-member quarterly spend edges with `_PERSONA_INDUSTRY_BIAS` multipliers (camper×3.5 outdoor, pregnant×2.5 baby food, sensitive×2.5 skincare, etc.) + per-member growth factor (25% strong / 35% mild / 30% flat / 10% declining) producing both 2026-Q1 and 2025-Q4 snapshots for the Trajectory VIP.
- `synthetic/` — generators that produce the JSON/NDJSON outputs. `logistics.py` is fully deterministic (sha1-based PRNG); commerce generators use Bedrock for narrative fields.
- `public/` — adapters for external standards: `inci.py`, `foodon.py`, `kfda.py`, `beauty_categories.py`. Each reads a CSV/JSON in `ontology/mappings/` and yields domain entities.
- `output/` — generated files. Gitignored (`data/.gitignore`); the source of truth is S3 `ontology-retail-dev-synthetic-data-<account>/data/output/`.

## Conventions

- **Deterministic IDs** — entity IDs are SHA1-derived from canonical fields (e.g. `inci:{slug(name)}`, `sku_<6-char-hash>`). Reproducible across runs.
- **Cypher: keyword-only params** — `neptune_cypher` helper expects positional query + dict params. Match the signature carefully.
- **Property flattening** — Neptune doesn't support nested properties; `_flatten_props` coerces lists to comma-joined strings before MERGE.
- **Channel availability is derived** — `Product-[:AVAILABLE_IN]->Channel` exists when that channel's own RDC / last-mile centre stocks the SKU (`Channel-[:FULFILLED_BY]->Warehouse<-[:HELD_AT]-Inventory-[:OF_SKU]->Product`). There is no hand-kept assignment list (an earlier doc described an `_assign_channels()` helper that never existed in git).
- **Ingredient IDs** — `inci:` IDs pass through `_norm_ingredient_id` (hyphen slug, lower-case) so `_`/`-` spellings from the LLM generators don't split one ingredient into two nodes.
- **Category / Ingredient names** — the commerce steps MERGE these two classes by key only. `_load_standards` runs last and sets their properties from `ontology/mappings/` (GS1 GPC and beauty categories, INCI, FoodOn) with `MATCH … SET n += $p`, so a mapping row that nothing references adds no node. On the 2026-12-13 dataset that names all 53 product categories and 257 of 324 product ingredients; the rest (67 INCI ids that are not in `inci-to-korean.csv`) stay key-only and screens show a readable form of the id. Added 2026-12-13 and not yet run against Neptune: it takes effect on the next load. Region and Channel are hydrated from `regions.json` / `channels.json`.

## Running

```bash
# Local (requires Neptune reachability — VPC peering or SSM port-forward)
source .venv/bin/activate
python -m data.load --neptune --opensearch

# As a one-shot ECS task (recommended — runs inside VPC alongside the API)
aws ecs run-task --cluster ontology-retail-dev-cluster \
  --task-definition ontology-retail-dev-api \
  --overrides '{"containerOverrides":[{"name":"api","command":["python","-m","data.load","--neptune","--opensearch","--from-s3"]}]}'
```

## Adding a new entity type

1. Define the Pydantic model in `schemas.py`.
2. Add a generator under `synthetic/` that yields instances.
3. Wire it into `load.py:load_neptune` with a MERGE Cypher.
4. Update `data/output/<entity>.json` after running once.
5. If the entity needs OpenSearch indexing, also add a doc shape under `index_to_opensearch`.
6. Update `api/routers/objects.py:_TYPE_REGISTRY` so the Object Explorer can browse it.
7. Update `api/routers/ontology.py:_CLASSES` and `_RELATIONS` so the ER diagram shows it.
