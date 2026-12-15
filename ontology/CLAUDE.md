# ontology/CLAUDE.md — registry, rules and standards mappings

## Role

Two things live here, both bundled into the API container (`COPY ontology /app/ontology`):

- **The Python declaration of the ontology** (ADR-0019): what classes and relationships exist, how a query is checked against them, and the rules the data must hold. `ontology` is an importable package.
- **External-standard mapping files** used by `data/load.py` to hydrate Korean labels and category codes onto synthetic entities, so the loader has them offline.

## Layout

- `registry.py` — 25 `NodeSpec` (label, Korean name, domain, key, name field, `entry`, `loaded`, which fields become edges) and 40 `EdgeSpec` (source, relationship, target, `loaded`, relationship properties, the record field or derivation it comes from). Helpers: `labels()`, `rel_types()`, `node()`, `edges_of()`, `edge_props()`, `entry_labels()`, `classes()`, `relations()`. `api/routers/ontology.py`, `api/services/ontology_schema.py`, `cypher_refs.py` and `rules.py` read it.
- `cypher_refs.py` — what a Cypher text names: labels, relationship types, `(Src)-[:REL]->(Dst)` patterns, `var.property` reads, `$params`. Regular expressions, no Cypher engine: an unlabeled or undirected pattern is skipped, never guessed at. `check()` compares the result with the registry.
- `rules.py` — 68 rules: one range rule per loaded relationship type (36), 26 cardinalities, 2 schema rules, 4 business rules. Each `Rule` carries its openCypher (what runs) and an `evaluate` function used by the offline tests on the replayed dataset; the range and cardinality rules also carry SPARQL and SHACL text.
- `build_shacl.py` — `python -m ontology.build_shacl` writes `shapes.ttl`; `--check` fails when the file is stale, `--sparql` prints the SPARQL forms.
- `shapes.ttl` — generated. 62 shapes (range and cardinality rules). No RDF store is deployed; it is a rendering.
- `mappings/inci-to-korean.csv` — INCI cosmetic ingredient names → Korean labels, function, regulatory class, concerns. ~600+ rows.
- `mappings/gs1-gpc-to-kfda-food.csv` — GS1 GPC brick codes (8-digit) → 식약처 식품 카테고리 path → Korean retail category. Food domain only; beauty bricks are out of scope for the food adapter.
- `mappings/foodon-to-korean.json` — FoodOn IDs (`foodon:NNNNNNN`) → `{name_ko, name_en}`. 219 entries covering all food ingredients referenced by the synthetic product feed.
- `mappings/korea-regions.csv` — KOSTAT 행정구역코드 (17 광역시도 + 34 주요 시군구) with `lat`, `lng`, `population`. Consumed by `data/synthetic/logistics.py:load_regions()` and joined to `Warehouse.region_code` at load time.

## Conventions

- **CSV column names are canonical** — never rename a column without updating every consumer (`data/public/*.py`, `api/routers/ontology.py:validation_report`).
- **Slugification rules** — INCI ingredients become Neptune IDs via `inci:{lowercase().replace(' ','-').replace('/','-').replace(',','').replace('(','').replace(')','')}`. The validation report mirrors this slugification when comparing CSV ↔ Neptune.
- **JSON over CSV for sparse maps** — FoodOn was added as JSON because most entries don't need every column; CSV would have many empty cells.
- **Don't add a non-standard field** — if a mapping needs a Korean-only column (e.g., 시카케어 분류), add it to a new CSV for the Korean adapter rather than polluting the global standard CSV.

## When you change the registry or a rule

1. A new class or relationship: add the `NodeSpec` / `EdgeSpec`, then the web row in `web/lib/ontology-meta.ts` and `_TYPE_REGISTRY` in `api/routers/objects.py` (`tests/test_ontology_registry.py` compares them). Set `loaded=False` until `data/load.py` writes it.
2. A rule: add it in `rules.py`, run `python -m ontology.build_shacl`, then `pytest tests/test_rules.py` (it replays the loader and holds every rule against `data/output/`).
3. A range rule exists only for relationship types the loader writes; a declared type with no data (`HAS_NUTRIENT`, `PROMOTES`) has none.

## When you change a mapping

1. Run the validation report after `data/load.py --neptune` to confirm coverage stays ≥95%.
2. Update `ontology/mappings/README.md` (if added) noting the new field/row count.
3. Bump CHANGELOG.md `Added` or `Changed` entry.
