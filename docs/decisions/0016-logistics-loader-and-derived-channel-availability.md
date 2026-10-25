# ADR-0016: Load the logistics layer from the repo and derive channel availability

- Status: Accepted
- Date: 2026-10-24
- Deciders: whchoi98
- Tags: data, ontology, neptune

## Context

`data/load.py` never wrote the logistics layer that Scenario H, Scenario G and the agent's `inventory_lookup` / `nearest_warehouses` / `shortest_path` tools query: Warehouse, Carrier, Route, Shipment, Event, Inventory and 13 relationship types, plus `Product-[:AVAILABLE_IN]->Channel`. `data/CLAUDE.md` described the loader and a `_assign_channels()` helper that do not exist in git history. A reload into a fresh cluster per the runbook therefore produced an empty logistics map and "no stock in any channel" for every price comparison. The same audit found loader data-quality defects: `inci:` IDs split across `_`/`-` spellings, spine personas without `HAS_CONCERN`, and substring keyword bridges ("4세" matching 24세/44세, "아이" matching "아이돌").

## Decision

`load.py` gains `_load_logistics()` that MERGEs the generator outputs (`regions`, `channels`, `carriers`, `warehouses`, `routes`, `shipments`, `events`, `inventory`). Channel availability is **derived** from the graph — a product is `AVAILABLE_IN` a channel when that channel's own RDC/last-mile centre stocks it — rather than reconstructed from the lost rule. Ingredient IDs are normalised to the `data/public/inci.py` slug form, spine personas get their implied `HAS_CONCERN`, and bridge keywords use a standalone-age pattern.

## Alternatives Considered

- **Re-create `_assign_channels()` (sha1 % 100 + domain rules)** — the rules are not recoverable; an invented rule would look authoritative without being so.
- **Leave the layer to out-of-repo scripts** — keeps fresh environments broken and the loader undocumented.

## Consequences

### Positive

- Verified on a local Neo4j harness loaded through the repo loader: every logistics endpoint and agent tool returns data; 197/250 products gain ≥1 channel (balanced across the four channels); persona-match returns results for spine personas; the pregnancy safety lens surfaces 7 violating products instead of 1 (6 had been shown as safe).
- `tests/test_ontology_registry.py` now proves every relationship the API queries is created by the loader.

### Negative

- 53 products are stocked only in manufacturer/3PL centres and show no channel; the validation report says so (`LOADER 197/250 error`) instead of the previous false `220/250`.
- 67 of 122 `inci:` ingredients have no Korean mapping row; curating them is a human-verification task (mappings are v0.1, `verified=N`).

### Neutral

- All statements are MERGE: re-running against a cluster that already has logistics data (e.g. loaded out of band) adds missing edges and updates properties; it deletes nothing.

## Implementation Notes

`data/load.py:_load_logistics`, `_norm_ingredient_id`, spine persona block; `api/routers/logistics.py` uses `w.operator_name_ko` as a label fallback for platform operators that are not Manufacturers. Supersedes the keyword table in ADR-0005.
