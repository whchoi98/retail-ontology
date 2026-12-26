# Changelog

[![English](https://img.shields.io/badge/lang-English-blue.svg)](#english)
[![한국어](https://img.shields.io/badge/lang-한국어-red.svg)](#한국어)

---

# English

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed — Next.js 16.5.3, React 19.3 (2026-12-26)
- Upgrade the web app from Next.js 14.2.35, which has critical advisories without a 14.x fix, and from React 18.3. The dynamic pages read `useParams()` instead of the `params` prop (a Promise in Next.js 16), and `web/middleware.ts` is now `web/proxy.ts` with the same matcher and Cache-Control headers.
- `react-simple-maps` 3 does not support React 19, so it moves to 5.1. Version 5 takes one plain `style`; `KoreaMapView` switches the hover and pressed styles itself.
- Remove the `lint` script: Next.js 16 has no `next lint`, and the repo has no ESLint config. `npm audit --omit=dev` goes from 3 findings to 0.

### Changed — Sonnet 5.6 (2026-12-26)
- Chat, insights, safety routing, PDF ingest, CQ suggestion, the data generators and the codegraph labeller use `global.anthropic.claude-sonnet-5-6` (config default, task definition, scripts). The request shape of [ADR-0014](docs/decisions/0014-sonnet-5-5-converse-request-shape.md) is unchanged: Sonnet 5.6 rejects the same parameters as Sonnet 5.5.
- A reply without a text block no longer ends on an empty answer: the chat says the model gave no answer, and insights falls back to the deterministic recap.

### Added — Definitions on a read-only gateway, ontology rules, ops console (2026-12-15)
- **One Python registry of the ontology** ([ADR-0019](docs/decisions/0019-definitions-on-a-read-only-gateway.md)): `ontology/registry.py` declares the 25 classes and 38 relationship types (Korean name, domain, record model, the record field each relationship comes from). `_CLASSES` and `_RELATIONS` in `api/routers/ontology.py` are read from it. `GET /api/ontology/properties` joins it with `data/schemas.py` and states, for each of the 196 record fields, whether the loader keeps it on the node, joins a list into one property, turns it into relationships or drops it. `/schema` has three tabs: the graph, 「클래스와 속성」 and 「관계」.
- **Read-only Cypher gateway**: a query that was not written in this repository (a saved metric, a competency question, a rule) reaches Neptune only through `api/services/cypher_guard.py:run_readonly`. It refuses write clauses, `CALL`, `LOAD CSV`, `EXPLAIN` / `PROFILE` and `\u` escapes, also when a comment or backticks split the clause; it caps a result at 100 rows and 32 kB and makes one attempt (3 s connect, 20 s read). The API task role can write to Neptune because the loader shares the task definition, so this check is the only wall (SECURITY.md §5).
- **Metric store** (`/metrics`, `/api/metrics`): a metric is a stored definition (id, name, unit, search keywords, Cypher, typed parameters), not a stored value, and every run asks the graph. Eight built-in metrics. A definition is checked against the registry before it is saved (unknown class, relationship, direction or property is a 422 with reasons). The agent gains `metric_search` and `metric_run` (nine tools); it receives name, description, unit and parameters and never Cypher.
- **Competency questions** (`/cq`, `/api/cq`): ten built-in questions with the role that asks them, a verification query and an expectation (at least N rows, at most N rows, or a value that contains a text). Status moves draft → review → approved, or retired; review and approval need a verification query, and approval also needs the registry check to pass and a last run that is neither a failure nor an error. The last 20 runs are kept with three sample rows each, plus comments. 「제안 받기」 turns a question into classes, relationships, concepts the ontology lacks and a draft query (Sonnet 5.5 at `effort: low`; the question passes the input guardrail first, and when the guardrail intervenes or cannot be asked the model is not called; a rule-based route answers then and whenever the model is unavailable; neither route returns a name the registry does not declare). The coverage tab counts which classes and relationship types no question exercises.
- **Ontology rules** (`/rules`, `/api/rules`): 68 rules declared once in `ontology/rules.py` (36 range, 26 cardinality, 2 schema, 4 business). openCypher is what runs, through the gateway. The 62 range and cardinality rules also carry a SPARQL and a SHACL rendering (`ontology/shapes.ttl`, written by `python -m ontology.build_shacl`); no RDF store is deployed, so nothing executes them. A graph that cannot be reached gives 68 `skipped`, never a pass. On the generated dataset, replayed through the loader: 64 pass, 4 warnings (53 products without a sales channel, 11 campaigns without a target persona, 1 persona without a concern, 4 products that carry an ingredient their target concern avoids).
- **Document store**: `api/services/store.py` keeps metrics and competency questions in the Aurora PostgreSQL cluster that was deployed and unused (table `ontology_docs`, created on first use; a save carries the version it read and a stale save is a 409). Without a reachable database the store is an in-process dict and the pages say so in a notice; a probe every 60 s moves to PostgreSQL when it answers, and what was written to memory is discarded. Once on PostgreSQL, an outage is a 503 and nothing falls back to memory. New dependency `psycopg[binary]`; no CDK change was needed for the connection (ingress, secret and KMS grants already existed).
- **Ops console** ([ADR-0020](docs/decisions/0020-ops-console-reads-resource-state.md)): `/ops/resources` (`GET /api/ops/resources`) shows what the ECS services, the Neptune and Aurora clusters, the OpenSearch Serverless collection, the CloudFront distribution and the Cognito user pool report now, plus the model and guardrail settings of the task; only names and states leave the API. `/ops/stores` (`GET /api/ops/stores`) shows nodes per class and edges per relationship type against the registry (a label the registry lacks is marked), the search index's document count, kinds and vector field, and definitions per kind. `/ops/architecture` draws 17 components, 19 lines and 7 request flows from `web/lib/architecture-flow.json`. Both reads have one 12 s deadline, are kept for 30 s, and each group fails on its own with a reason; a figure that was not read is shown as missing, never as 0.
- **IAM, read-only**: ComputeStack adds `ecs:DescribeServices` (the two services), `rds:DescribeDBClusters` (the two clusters), `aoss:BatchGetCollection` (conditioned on the collection name) and `cloudwatch:GetMetricData` (on `*`: the action has no resource-level permission) to the API task role. EdgeStack attaches `cloudfront:GetDistribution`, `cognito-idp:DescribeUserPool` and one `ssm:GetParameter` to the same role and publishes `/<project>/<env>/edge/distribution-id`. Deploy ComputeStack, then EdgeStack ([runbook §9](docs/runbooks/deploy-production.md)).
- **Web**: sidebar entries for 역량 질문, 지표 저장소, 온톨로지 규칙, 아키텍처와 동작 방식, 인프라 자원 상태 and 데이터 저장소. The new pages follow ADR-0018: one `PageHeader`, component classes, a refused save listed with its reasons, a stale save offered a reload, and a run the graph could not answer shown as 「검증하지 못함」 or 「건너뜀」. Twelve new input limits are contract-tested against the Pydantic models.
- **Tests**: pytest 194 → 799 (6 skip without `DOC_STORE_TEST_DSN`). New: the gateway, `ontology/cypher_refs.py`, the document store (one contract for both backends), metrics, competency questions, suggestion, the rules (Cypher, in-memory form and the loader replay in `tests/loader_graph.py`), the declared schema against what the loader writes, `tests/test_graph_contract.py` (every Cypher string under `api/` against the registry), the architecture map, and the HTTP surface of the new routes. jest 21 → 26. CI `compileall` includes `ontology`.

### Fixed (2026-12-15)
- **VIP candidates had no persona**: five queries in `api/routers/vip.py` returned `m.persona_id`, a node property the loader does not write (it turns that field into `MATCHES_PERSONA`). They now read the persona through `OPTIONAL MATCH (m)-[:MATCHES_PERSONA]->(per:Persona)`. Found by `tests/test_graph_contract.py`; not run against Neptune.
- **Docs matched to the code**: Bedrock Guardrails apply to the chat message and answer, the search query and the question sent to CQ suggestion; the insights and safety routes call none. `api/services/code_interpreter.py` is a wrapper that no route calls. README, CLAUDE.md and `docs/architecture.md` said otherwise. The README test section, `docs/onboarding.md` and `tests/CLAUDE.md` carry the current counts.
- **CQ suggestion fell back to the rules on the deployed model**: Sonnet 5.5 at `effort: low` often reasoned in the reply text and wrote the `emit_mapping` call inside it, so Converse returned `stopReason: tool_use` with no `toolUse` block (two of three live calls) and the rule-based route answered. The tool input now starts with an `analysis` field to reason in, and a reply without the call is sent back once with a request for the call. Live from the dev host after the change: 10 of 10 questions were answered by the model route. The mocked client could not show this.

### Known issues (2026-12-15)
- Deployed on 2026-12-15 as new task-definition revisions (the two images, and the two model ids on the API). `cdk deploy` was not run: it asks for a confirmation of the IAM changes at a terminal. Until it is, the IAM statements above are not on the task role, `/ops/resources` reports `access_denied` for the ECS, database, search-collection, CloudFront and Cognito reads, and the CloudFormation templates still describe the deployment of April 2026 ([runbook §9](docs/runbooks/deploy-production.md)).
- Checked in the deployed VPC with the task role (a one-shot task, 2026-12-15): the document store is on Aurora PostgreSQL with the 8 metrics and 10 questions seeded; the 68 rules ran on Neptune (65 pass, 3 warnings, no error); 8 competency questions pass, CQ-0003 fails and CQ-0010 has no verification query; the four metrics without a required parameter return rows. Not run there: the five VIP queries and the new routes over HTTP. The SPARQL and SHACL renderings are executed by nothing.
- The deployed graph is not the loader replay. It was loaded in May 2026, before the loader changes of 2026-10-25, and was not reloaded: it gives 3 warnings where the replay gives 4 (11 campaigns without a target persona, 6 personas without a concern, 1 product with an ingredient its concern avoids; every product has a sales channel).
- CQ-0003 (status `review`) asserts that no product carries an ingredient its target concern avoids. Four products in the generated dataset do, and one on the deployed graph, so its verification fails until the data or the question changes.
- Under `DEMO_PUBLIC_MODE=true` every caller is `anonymous`, so the rule that only the creator changes or deletes a definition does not separate users in the demo.
- The Knowledge Base issue of 2026-12-13 is unchanged.

### Changed — Web UI redesign, Haiku 5.5 lite tier, usability (2026-12-13)
- **One design system for all 20 pages** ([ADR-0018](docs/decisions/0018-web-design-system-and-ontology-registry.md)), applied with unslop by Damir Sokolovsky (@heydamir), CC BY 4.0. The chrome is one graphite `ink` ramp, one `accent` (selection, links, focus) and `ok` / `warn` / `bad`; `theme.colors` replaces the Tailwind palette. Thirteen per-scenario hues, gradients, uppercase tracked labels, bold headings, emoji labels, `transition-all` and looping animations are gone (651 findings of `scripts/check_web_design_tokens.py` before, 0 after). Type is IBM Plex Sans KR + IBM Plex Mono at weights 400 and 500. Every page has one 56px `PageHeader`; the guide button and persona switch sit in the same row.
- **Hue only where it means something**: the knowledge graph draws the five domains (catalog, standards, shopper, membership, logistics) with a colour and a node shape each; the Korea map uses one sequential fill scale and neutral markers that differ by shape (manufacturer, RDC, 3PL, last-mile; cold chain hollow). Entity ids and standard codes are set as `sku-tag`, a mono chip with a barcode mark.
- **Lite model on Haiku 5.5** ([ADR-0017](docs/decisions/0017-haiku-5-5-lite-tier.md)): `BEDROCK_CHAT_MODEL_ID_LITE` moves from Haiku 4.5 to `global.anthropic.claude-haiku-5-5` (config default + task-definition env). Checked live on Bedrock: Converse with `effort: low` works, `temperature` is rejected. Every other Claude call was already on Sonnet 5.5; the contract test now fails on any other Claude model id in the repo.
- **Usability, on every scenario page**: the latest request wins (a late answer is dropped or its stream aborted); a running stream has a 「중단」 button; text inputs carry the API's length limit (`web/lib/input-limits.ts`, contract-tested against the Pydantic models); errors show a notice with 「다시 시도」; empty results say so. The chat and the logistics assistant share `useAgentChat` (stop, new conversation, kept partial answer on error, Markdown and PDF export). Maps: marker and carrier selection highlight their lanes, sliders are debounced, switching a dimension no longer refetches.
- **Search says how it ranked**: `/api/search` and `/api/search/stream` return `ranked_by` (`rrf` or `rerank`); the stream emits the `rerank` phase only when the reranker ran. The page no longer claims a reranking step that never happens in ap-northeast-2.
- **Copy matches behaviour**: the chat is no longer called multi-turn (each request sends one message; earlier turns come back through `memory_recall`), the insights page no longer mentions a Code Interpreter chart or a drill-down graph, logistics shows 「배송 완료율」 for delivered share, the guardrail log no longer states "정상 동작 중". API strings shown in the UI (safety profiles, insights prompt format, validation check names) are plain Korean sentences.
- **One web registry for the ontology**: `web/lib/ontology-meta.ts` (25 classes, five domains, 40 relations) feeds the sidebar, home, object explorer, schema page and both graphs. `/api/ontology/schema` classes carry `label`, `ko`, `domain` and no `color`. The object explorer is a three-pane view (list, graph, inspector); the schema page reads live Neptune counts and falls back to dataset counts.
- `/api/price/compare` validates `q` (1–500 characters, 422 otherwise). The route-group layouts `web/app/(md)/layout.tsx` and `web/app/(shopper)/layout.tsx` are removed.
- **Graphs that can be read**: the search graph is the one-hop neighbourhood of the top five hits, drawn as hit to brand, category, ingredient, concern and channel (the API asked for two hops, about a thousand nodes on the demo data, and the page found no anchor because it compared `sku_id` with Neptune ids). `/api/safety-check` returns edges with its subgraph (`TARGETS_CONCERN`, `HAS_INGREDIENT`, `AVOIDS_INGREDIENT`); it had none, so the page drew loose dots. A node without a name shows its business key in readable form instead of a fragment of the database id. The churn member graph anchors on the member only (transactions and touchpoints also carry `member_id`). A cytoscape bounding-box call that clipped the centre label on the home and schema graphs is gone, and labels under nodes take at most two lines, broken at spaces.
- **Category and ingredient names in the graph**: `data/load.py:_load_standards` sets the properties of `Category` and `Ingredient` nodes from `ontology/mappings/` (GS1 GPC and beauty categories, INCI, FoodOn). They were key-only stubs, so the tier-up category list and every graph showed codes. It uses `MATCH … SET`, so node counts do not change; on the current dataset it names all 53 product categories and 257 of 324 product ingredients. It takes effect on the next data load and has not been run against Neptune.
- **Map**: the projection is fitted to the bounds of the 17 sido, markers are larger, an empty region is lighter than the card and region borders are the card colour. On the logistics page the count of sites and lanes shown moved to the filter row, so the legend row keeps one line when a selection adds an entry.
- **Smaller fixes**: the sidebar scrolls its active row into view (object and pipeline pages opened with it hidden); the memory log shows 「사용자」 and 「에이전트」 for the upper-case roles AgentCore stores; Korean text wraps at spaces (`word-break: keep-all`) and numeric table cells do not wrap; a long id in a `sku-tag` ends in "…"; the tier-up category list has Gold and Silver buyer columns; validation bars end on one line; `SidebarAuth` reads `NEXT_PUBLIC_API_BASE_URL` like the API client (`.env.example` and `docs/onboarding.md` named a variable no code read). `docs/api-reference.md` documents `/api/safety-check` (it described a path and a response that do not exist).
- **Tests**: pytest 179 → 194 (`tests/test_web_design_tokens.py`, `tests/test_web_input_limits.py`, a rewritten `tests/test_ontology_registry.py`, model-id and `rag_answer` contracts, price bounds, `tests/api/test_safety_integration.py`, `_load_standards` units, search `hops=1`); jest 21 with one snapshot line changed.

### Known issues (2026-12-13)
- The deployed Bedrock Knowledge Base rejects `Retrieve` and `RetrieveAndGenerate` with a generic `ValidationException` for every model, including the one deployed before this change (embedding model `cohere.embed-multilingual-v3`, no ingestion jobs). The agent's `kb_lookup` tool therefore returns an error to the model, and `rag_answer` on Haiku 5.5 is verified by request shape only.
- Deployed on 2026-12-15 with the entry above: images and the lite model id by task-definition revision, `cdk deploy` still to run.

### Fixed — CI, builds and infrastructure drift (2026-10-24)
- **CI green again** (red on every push since 2026-05): web `package.json` now declares `lucide-react` / `react-simple-maps` (+ types) that 23 files import; 83 TypeScript errors fixed by replacing `any` response aliases in `web/lib/api-client.ts` with types mirroring the router Pydantic models (three list endpoints were declared as arrays but return `{items}`); `next build` type-checks again (`ignoreBuildErrors` removed); CDK synth runs without credentials via `infra-cdk/test/ci.context.json`; GitHub Actions bumped to Node 24-based `@v7`.
- **Reproducible images**: new root `.dockerignore` — `COPY web/. ./` had been overwriting the `npm ci` tree with the host's `node_modules` (~1 GB context), and secrets/`.env*` are now excluded.
- **CDK matches production** ([ADR-0015](docs/decisions/0015-cdk-reconciled-with-deployed-state.md)): restored the API env (`PUBLIC_DOMAIN`, Cognito IDs, model IDs, `DEMO_PUBLIC_MODE`), the Code Interpreter / guardrail-log IAM, the EdgeStack SSM parameters, the RS256-verifying Lambda@Edge and the L1 CloudTrail — a deploy from `main` would have removed all of them. Codified the out-of-band custom domain (CloudFront alias + ACM, Cognito URLs). New deployed-state contract tests; image tags configurable via `-c ontology:apiImageTag`.
- Lambda@Edge on `nodejs24.x` (Node 20 deprecated; CloudFront blocks edge-function updates on deprecated runtimes); public paths anchored and narrowed to `/_next/static/`.

### Changed — Sonnet 5.5 ([ADR-0014](docs/decisions/0014-sonnet-5-5-converse-request-shape.md))
- Chat, insights, safety NL routing, PDF ingest, data generators and the codegraph labeller use `global.anthropic.claude-sonnet-5-5`. Requests go through `api.aws_clients.converse_params`: no `temperature`, `toolChoice: auto` instead of forced tools, `output_config.effort` (`medium` agent / `low` single-shot). Verified live on Bedrock; `tests/test_bedrock_contract.py` guards the request shape.

### Security
- Auth middleware defaults are fail-closed (`DEMO_PUBLIC_MODE`, `REQUIRE_ORIGIN_AUTH`); the demo task definition sets them explicitly. Bad tokens return 401 instead of 500; Secrets Manager / JWKS fetches moved off the event loop.
- Next.js 14.2.15 → 14.2.35 (middleware auth bypass, RSC DoS fixes) and `images.unoptimized` (Image Optimization RCE advisories have no 14.x fix); jsPDF 2.5 → 4.2.1; transitive audit fixes. Web image on `node:24-alpine`.
- PDF ingest: 10 MB cap via HEAD, `%PDF-` check, extracted IDs validated before MERGE.
- Memory `actor_id` on `/api/chat` and `/api/ops/memory` follows the verified Cognito `sub` when API auth is enforced, so a client-supplied id cannot read another user's events. Demo mode keeps the client-asserted id (SECURITY.md §2).

### Fixed — API correctness (verified on a local Neo4j graph loaded by `data/load.py`)
- Acquisition channel ROI was ~100× too low (kakao `sent` 173,535 vs 1,520; `cost` 27.3억 vs 2,500만) — row fan-out before `sum()`; per-campaign LTV deduped values instead of members.
- VIP Opportunity double-counted pairs (missing `period: '2026-Q1'`).
- Safety lens hid violating products behind `LIMIT 80`; tier-up summary counted 20 instead of 102 candidates; validation reported INCI/GS1 `0/0 ok` and channel coverage `220/250` when it was `0/250`; Concern ranking used a non-existent `ADDRESSED_BY`.
- Object Explorer neighbour taps always 404'd (canvas used Neptune `~id`); now business keys.
- Chat memory: `memory_recall` no longer trusts a model-supplied `actor_id`; datetime fields no longer break the next Converse call; assistant turns stored under the caller; `/ops/memory` passes the required `actorId`; chat stream always ends with a `stop` event; `/price/compare` returns each SKU once; `/ops/cost` flags failed queries instead of reporting $0.

### Added — Ontology / loader ([ADR-0016](docs/decisions/0016-logistics-loader-and-derived-channel-availability.md))
- `data/load.py` loads the logistics layer (Region/Channel hydrate, Warehouse, Carrier, Route, Shipment, Event, Inventory + 13 relationship types) and derives `Product-[:AVAILABLE_IN]->Channel` from channel-operated stock (197/250 products).
- `inci:` ID normalisation (23 split ingredients merged — pregnancy lens now flags 7 products, was 1), spine `HAS_CONCERN` edges, false-positive-free narrative→spine bridges.
- `tests/test_ontology_registry.py` enforces the six-spot type registration rule, colour consistency, loader coverage of every queried relationship and home-page counts. Fixed drift: Inventory TYPE_META, Manufacturer/Review/IndustryCategory colours, persona (45) / region (51) counts.

### Added — Code Knowledge Graph (codegraph)
- New `/codegraph` page (Sidebar 메타 section) embedding the `graphify`-generated AST graph as a static iframe. **No LLM at build time** — graphify is an AST-only third-party skill, fully offline. Bundle ships in `web/public/codegraph/` (`graph.html` 1.3MB, `graph.json` 1.2MB, `manifest.json` 28KB, `GRAPH_REPORT.md` 44KB). Current snapshot: **1,751 nodes, 2,217 edges, 159 communities, 151 source files**.
- Fullscreen toggle (ESC to exit), per-node click-through into the graphify viewer, side links to raw `graph.html` / `graph.json` / `GRAPH_REPORT.md` for deeper exploration.
- 4-field per-community metadata via Bedrock Sonnet 4.6 (`scripts/label_codegraph_communities.py`): label / description / key_concepts / top_files. Stored in `community_meta.json` sidecar; `graph.html` patched in-place to display semantic labels (1,751 occurrences). Click-to-expand detail card in the page side-panel.
- Refresh workflow: `./scripts/refresh_codegraph.sh` (graphify update → bundle copy → Bedrock label → graph.html patch, ~3 min). Documented in [docs/runbooks/codegraph-refresh.md](docs/runbooks/codegraph-refresh.md).

### Documentation — Round 3 sync after Scenario M + v0.7.0 + codegraph
- All 7 CLAUDE.md files refreshed: scenario count `A–L` → `A–M`, router count 18→19 (`vip` added), entity counts include Phase 2B (10 IndustryCategory + 10,410 HAS_CATEGORY_SPEND + 43 OVERLAPS_WITH).
- `docs/architecture.md` gains §External Consumption (Phase 2B — Scenario M / VIP) and §Code Knowledge Graph (`/codegraph` — meta) subsections (EN + KR).
- `docs/api-reference.md` documents 4 missing VIP endpoints (whale / loyal / cross-category / trajectory) including the Loyal threshold-tuning history (commit `ae4df57`).
- `docs/membership.md` change-history table + 3 new rows (Phase 2B, Phase 2B 확장, codegraph meta).
- `README.md` features list expanded to 13 scenarios + codegraph meta + sidebar logo (EN + KR halves).
- New ADRs: 0008 (wallet-share VIP framework), 0009 (Phase 2B data model — IndustryCategory + OVERLAPS_WITH bridge), 0010 (codegraph community labelling via direct Bedrock), 0011 (sidebar configurable logo).
- New runbook: `codegraph-refresh.md`. `reload-synthetic-data.md` gains Phase 2B verification queries (HAS_CATEGORY_SPEND count = 10,410 etc.).
- IndustryCategory was registered in only 1 of 6 mandated locations through v0.7.0; round 3 closes the gap — `objects.py:_TYPE_REGISTRY`, `ontology.py:_CLASSES`/`_RELATIONS`, `web/app/objects/[type]/page.tsx:TYPE_META + LABEL_TO_SLUG`, and Sidebar 객체 탐색 all updated. Auto-sync rule in root CLAUDE.md strengthened to call out the 6-spot rule explicitly.

## [0.7.0] — 2026-05-08

3 commits expanding the project surface from 12 → 13 scenarios:
**Scenario M (VIP Target Builder)** with the Phase 2B external-consumption layer
plus 4 follow-up tabs landing the full 5-axis VIP matrix. Sidebar version
bumped `v0.5.0` → `v0.7.0`. New configurable company-logo button at sidebar
top, defaulting to AWS, click-cycles through presets for live demo swap.

### Added — Sidebar company logo (configurable, demo-friendly)
- New `web/components/CompanyLogo.tsx` button at sidebar top-right next to the version pill. **Default = AWS** (per `NEXT_PUBLIC_DEFAULT_LOGO_PRESET`, falls back to `aws`). Clicking cycles through 4 bundled presets (AWS / Demo Blue / Retail Demo Emerald / CPG Demo Violet) and persists the selection in `localStorage` (key `ontology-retail.company-logo`) — no rebuild needed for live demo swap.
- Adding a custom brand: drop your SVG into `web/public/logos/<id>.svg`, register the preset in `LOGO_PRESETS` in `CompanyLogo.tsx`. To make it the *default*, set `NEXT_PUBLIC_DEFAULT_LOGO_PRESET=<id>` in the web task-definition env block. See `web/public/logos/README.md`.

### Added — Scenario M tabs 2–5 (Loyal / Whale / Cross-category / Trajectory)
- **`GET /api/vip/whale`** — internal `tier=VIP` + `LTV ≥ ltv_floor_krw` (defaults 5M). Persona-aware. Lists Whale candidates with monetary, frequency, recency, churn_risk for retention prioritisation.
- **`GET /api/vip/loyal`** — Opportunity's mirror: `our_share ≥ share_floor` AND `total_spend ≥ total_floor_krw` per (Member, IndustryCategory). Defaults tuned to `share_floor=0.5` + `total_floor_krw=300_000` after the synthetic distribution analysis (median wallet share ≈ 0%, p90 ≈ 26%; the original 0.7/1M default produced 0 candidates — `ae4df57`). Surfaces members where we hold majority share — defensive marketing target. Slider lets the user dial up to 0.95 for stricter "dominant share" selection.
- **`GET /api/vip/cross-category`** — single-category internal buyers (`distinct_internal_cats=1`) whose external spend in *non-overlapping* industries exceeds `external_floor_krw`. Up-sell / cross-sell candidates: tells you which industry to extend each member into.
- **`GET /api/vip/trajectory`** — Q1/Q0 growth ratio ≥ `growth_floor` (default 1.2), `tier ≠ VIP`. Identifies "future VIPs" — members whose external + internal spend is rising fastest, ideal for early-upgrade campaigns.
- Phase 2B data layer extended: `external_spend.json` now contains both 2026-Q1 and 2025-Q4 periods (10,410 rows total = 2 × 5,205) — prior-quarter snapshot enables the Trajectory growth ratio. Per-member growth factor distribution: 25% strong (q1/q0 ≥ 1.5×) / 35% mild (1.18×–1.54×) / 30% flat / 10% declining.
- Scenario M page: 4 stub tabs replaced with full implementations sharing a generic `CandidatesTable<T>` component, `SliderControl`, `KpiCard`, and persona context. All 5 tabs respect the active PersonaSwitch persona.

### Added — Scenario M (VIP Target Builder + external consumption layer)
- New **Phase 2B external-consumption layer** in the synthetic data + graph: `IndustryCategory` nodes (10 industry-level categories — 스킨케어 / 메이크업 / 바디·선케어 / 음료·티 / 건강기능식품 / 영유아 식품 / 캠핑·BBQ 식품 / 일반 식료품 / 생활용품 / 캠핑 장비), `(IndustryCategory)-[:OVERLAPS_WITH]->(Category)` mapping to existing GS1 bricks (43 edges), and `(Member)-[:HAS_CATEGORY_SPEND {amount_krw, period}]->(IndustryCategory)` quarterly spend edges (10,410 = Q1 5,205 + Q4 5,205, persona-biased).
- New **`GET /api/vip/opportunity`** endpoint — wallet-share-aware "Opportunity VIP" identification. Joins external panel data with internal Transactions via the OVERLAPS_WITH bridge to compute `our_share = our_internal / (our_internal + external)` per (Member, IndustryCategory). Filters on `share_ceiling` + `total_floor_krw` + persona; returns ranked candidates with `untapped_krw` upside.
- New **Scenario M page (`/vip`)** with 5-tab structure — all 5 tabs (Opportunity / Loyal / Whale / Cross-category / Trajectory) fully implemented as of this release.
- `data/synthetic/external.py` — deterministic generator (SHA1 PRNG), persona × industry multipliers (camper×3.5 outdoor, pregnant×2.5 baby food, sensitive_skin×2.5 skincare, etc.).

### Changed
- Sidebar version `v0.5.0` → `v0.7.0`. `web/package.json` version field bumped to match.
- Sidebar header layout reflows to fit the new CompanyLogo button: `flex items-center justify-between` with truncating title block on the left.

### Documentation
- All seven CLAUDE.md files refreshed: scenario count `A–H` → `A–L`, router count `14` → `18`, entity counts include the membership layer (1,000 members + 4 tiers + 20 campaigns + 7,862 transactions + 10,021 touchpoints + 5 spine personas / 45 total).
- `docs/architecture.md` gains a Membership & Marketing layer section (EN + KR halves).
- `docs/api-reference.md` documents `GET /api/personas?segment_eligible=true`.
- `docs/membership.md` documents the `(narrative)-[:DERIVED_FROM]->(spine)` bridge in §2.2 and the new Phase 2A-G+ change-history row.
- `README.md` features list expanded to 12 scenarios (EN + KR).
- New ADRs: 0005 (narrative→spine keyword bridge), 0006 (persona spine/narrative coexistence), 0007 (member region distribution).
- New runbooks: `deploy-production.md`, `reload-synthetic-data.md`, `ecr-auth-refresh.md`, `incident-loader-rollback.md` (`docs/runbooks/` was previously empty).
- `tests/test_smoke.py` parametrize expanded from 15 to 18 routers (added `acquisition`, `churn`, `tier_up`).

## [0.5.0] — 2026-05-08

7 commits + AWS deploy (api task-def revision 28, web revision 28). Scenario surface
expanded 11 → 12 with the new map-based hub L. Membership data model gains a geographic
dimension and a narrative↔spine bridge that fixes a class of pre-existing persona-filter
bugs across scenarios I/J/K. Sidebar version bumped from `v0.2.0` → `v0.5.0`.

### Added — Scenario L (member-warehouse coverage hub)
- **Scenario L — Coverage Map** (회원-거점 커버리지). Persona-filtered choropleth of member distribution by 시도 + Warehouse markers + 4-dimension toggle (member count / avg churn / avg LTV / uncovered share) + radius slider. Single KPI "회원 중 N km 안에 거점 없는 비율" — the hub scenario that bridges membership · logistics · persona on one screen.
- `Member.region_id` + `(Member)-[:LIVES_IN]->(Region)` edge. Persona-biased KOSTAT 17-sido distribution: 임산부 → 수도권, 캠퍼 → 강원/경상, 4세맘 → 경기 신도시, 민감성피부 → 도시, 글루텐알레르기 → 균등. Camper persona over-indexes 강원 1.8× vs the overall average.
- `GET /api/coverage/dashboard?persona=&dimension=&radius_km=` — persona filter, all 4 dimensions in one response (no re-fetch on toggle), haversine-based reachability judgment.
- Map tabs on `/churn` and `/tier-up`. New `GET /api/churn/map?persona=` (per-region avg churn risk + at-risk count) and `GET /api/tier-up/map?persona=` (per-region Silver/Gold/candidate density + Gold-threshold gap) endpoints back them.

### Added — Persona spine ↔ narrative bridge
- 5-spine `Persona` nodes (`per_pregnant`, `per_kid_4yo_mom`, `per_camper`, `per_sensitive_skin`, `per_gluten_allergy`) MERGE'd at the head of `load_membership` with `is_spine=true`. Coexists non-destructively with the 40 narrative `psn_*` nodes — total Persona count 45.
- `(narrative:Persona)-[:DERIVED_FROM]->(spine:Persona)` keyword-bridge edges (10 edges from 9 narratives, multi-mapping supported — e.g. `psn_002` "워킹맘 (4세 글루텐알레르기)" links to both `per_kid_4yo_mom` and `per_gluten_allergy`).
- `GET /api/personas?segment_eligible=true` — filters to spine + bridged narratives only (~14 personas). Each item exposes `is_spine`, `is_bridged`, `bridge_targets` so the client can group / badge.

### Changed
- Scenario cards 11 → 12. Sidebar / home / guided-tour auto-synced per CLAUDE.md auto-sync rules.
- PersonaSwitch widget now calls `listPersonas` with `segment_eligible: true`, groups items as **5-spine 페르소나** (top, with SPINE badge) and **Narrative (bridged)**. Picking any visible persona is guaranteed to return non-zero members in map endpoints.
- Coverage / churn /map / tier-up /map routers use `MATCH (m:Member)-[:LIVES_IN]->(r:Region)` traversal (LIVES_IN edge as authoritative source for region) instead of property lookup, plus OR-pattern `(m)→spine OR (m)→spine←DERIVED_FROM←narrative` to accept both ID schemes.
- Sidebar version `v0.2.0` → `v0.5.0`. `web/package.json` version field bumped to match.
- `docs/membership.md` §8 "회원 위치 없음" limitation resolved; Phase 2A-G entry added to change history.

### Fixed
- `/coverage`, `/churn /map`, `/tier-up /map` returning **500 MalformedQueryException** under `?persona=` — Neptune's openCypher engine rejects the `EXISTS { MATCH ... }` subquery form. Switched to pattern-expression form `(m)-[:R]->(...)` (universally supported).
- All persona-filter queries returning **0 members** even when MATCHES_PERSONA edges should exist — root cause was the synthetic data using `per_*` IDs but `personas.ndjson` shipping only the 40 narrative `psn_*` nodes, so the loader's `MATCH (per:Persona {persona_id: $pid})` silently created 0 edges. Resolved by the spine MERGE + DERIVED_FROM bridge above.
- "**선택하면 회원수 0**" UX failure when picking any narrative persona on Coverage/Churn map/Tier-up map — narratives now resolve to one or more spines via DERIVED_FROM, and unmappable narratives are hidden from the picker via `segment_eligible=true`.

## [0.2.0] — 2026-05-01

22 commits over 24 hours — Phase 1 (graph density toggle) + Phase 2 (membership/marketing
layer with Scenarios I/J/K) + post-launch corrections (Sidebar wiring, Bedrock toolResult
shape fix, AgentCore Memory wire format, Cognito redirect_uri, ECR image push pipeline).
Sidebar version bumped from `v0.1` → `v0.2.0`.

### Added — Scenarios I·J·K (membership / marketing)
- Scenario I (`/churn` + `/api/churn/*`): RFM-based churn risk dashboard with per-tier / per-persona breakdowns, top-30 at-risk list, member drill-down (last txns + touchpoints + winback recommendation), Cytoscape 1-hop graph
- Scenario J (`/acquisition` + `/api/acquisition/dashboard`): per-campaign + per-channel ROI rollup with single-touch attribution, plus persona × channel response-rate heatmap
- Scenario K (`/tier-up` + `/api/tier-up/dashboard`): Silver→Gold cohort lift on products + categories with Laplace smoothing, plus upgrade-candidate list (Silver, LTV ≥1.5M)
- Three sidebar entries (badges I/J/K), three GuidedTour steps, three new API client functions

### Added — Membership data layer
- 5 new node types (`Member`, `MembershipTier`, `Campaign`, `Transaction`, `Touchpoint`) with 8 new edges (`BELONGS_TO`, `MATCHES_PERSONA`, `PREFERS_CHANNEL`, `MADE`, `OF_PRODUCT`, `HAS_TOUCHPOINT`, `FROM_CAMPAIGN`, `TARGETS`)
- `data/synthetic/membership.py` generates 1,000 members + 20 campaigns + ~7.8k transactions + ~10k touchpoints fully deterministically (SHA1 PRNG). First 3 members are reserved real-name fixtures (홍길동 / 김영희 / 최우형) for demo NL queries
- RFM-derived `churn_risk` and persona-tier correlations (임산부·아이맘 → high LTV, 캠퍼 → seasonal Silver)
- Loader wired into `data/load.py:load_neptune`; `_TYPE_REGISTRY` (objects router), `_CLASSES` + `_RELATIONS` (ontology router), `TYPE_META` (object explorer page), and Sidebar 객체 탐색 section all updated for the 5 new types

### Added — Agent capabilities
- 3 logistics tools in `api/services/agent.py:TOOL_SPECS`: `nearest_warehouses` (region_name → lat/lng resolution + haversine ranking + cold-only filter), `shortest_path` (Korean name → wh_id resolve + BFS over Route edges, max 4 hops), `inventory_lookup` (by wh_id or sku_id)
- 17-city Korean centroid map embedded in agent.py for instant region_name → coords resolution
- `agent.recent_traces()` 200-entry ring buffer + `_push_trace` from `converse_stream` tool dispatch — fixes prior 500 on `/api/ops/trace`

### Added — UX / streaming
- Density toggle (조밀 / 보통 / 넓게) on `CytoscapeView` — canvas-overlay button driving cose layout `nodeRepulsion` / `idealEdgeLength` / `gravity` for all 6 pages using the component
- Live phase strip on Search (BM25 / KNN / RRF / Bedrock rerank), Insights (Neptune / Sonnet 4.6), Chat (guardrail / memory / bedrock / tool:* / guardrail-out) — color-coded chips render incrementally as SSE phase events arrive
- 10 persona-tagged suggestion chips on chat empty state — auto-send on click, color-coded by persona (임산부/4세 아이/캠퍼/민감성/글루텐/계절성/멤버십)
- Chat conversation export — MD download (Blob, role headers + body + tool-call appendix) and PDF download (jsPDF + html2canvas, off-screen render at 760px → A4 paginated, lazy-imported ~250KB only on click)
- react-markdown v10 + remark-gfm rendering for chat / insights answers under shared `.chat-markdown` styles in globals.css; new `MarkdownView` component
- 11 scenario cards on home dashboard (A–K, color-coded) + Knowledge Graph object section (5 group sub-grids: 상거래 / 라이프스타일 / 리뷰·채널 / 물류·이벤트 / 멤버십)

### Added — API endpoints
- `GET /api/auth/login` (Cognito Hosted UI redirect helper) and `GET /api/auth/whoami` (id_token decode → claims)
- `POST /api/search/stream` and `POST /api/insights/stream` SSE variants emitting `phase` / `delta` / `result` events; `/api/insights/stream` now drives Bedrock Sonnet 4.6 `converse_stream` for live token streaming + 3-section MD-style answer
- 6 routers wired into `api/main.py` that lived as untracked working-tree code: `logistics, ops, persona_match, price, safety, substitute` — full scenario surface now reachable

### Changed — Layout / wiring
- Restored `516c38e`-era 4/28 dashboard layout via `tailwind.config.ts` `ink-50..950` + `accent-100..700` palette restore + Sidebar wiring in `app/layout.tsx` (left rail + main pane + top-right PersonaSwitch / GuidedTour widgets)
- Object Explorer collapsible inspector + breadcrumb header — graph canvas grows to ~95% width when 속성 접기 toggled; per-label sampling in detail Cypher (15 each / label) so Channel 1-hop shows Member + Product + Warehouse instead of Member-only top-60
- Object Explorer node tap → cross-type detail load via `LABEL_TO_SLUG` mapping; works for any 1-hop neighbour without URL navigation
- Object Explorer Transaction / Touchpoint friendly labels — synthesised from ts/amount/sku/channel/responded so the list shows `2026-04-15 · 35,000원 · sku_xxx` instead of opaque `tx_000123`
- Chat input form moved to TOP of section (matches search / insights pattern)

### Fixed
- Bedrock Converse `toolResult.content[].json` — array results from `semantic_search` / `kb_lookup` now wrapped as `{items, count}` so the model receives the data instead of throwing `ValidationException` mid-turn (was the actual root cause of "tool log only, no answer text")
- AgentCore Memory `create_event` wire format — `actorId` (not snake_case), `eventTimestamp` (UTC datetime), `payload` as list of conversational blocks. Failures swallowed so chat survives memory outages
- `/api/auth/callback` Host header dependency removed — CloudFront `Managed-AllViewerExceptHostHeader` policy strips Host before reaching ALB, so `redirect_uri` is now derived from the `PUBLIC_DOMAIN` env (infra-controlled) instead of the request Host
- `/api/objects/*` and `/api/ontology/*` routers were tracked but never wired into `main.py` → 404 on production. Added explicit `app.include_router()` calls
- API container Dockerfile missing `COPY ontology /app/ontology` — `_MAPPINGS_DIR` was nonexistent inside the container, causing `/api/ontology/standards` to return `[]` and `/api/ontology/validation` to flag every standard as 0% covered
- `data/load.py` was using `Optional[str]` without `from typing import Optional`. Caught by Kiro review-gate (PEP 563 saved it at runtime, but adding the import for static-checker correctness)
- `web/lib/api-client.ts` `personaMatch` / `substitute` / `priceCompare` passthroughs took a single `body` arg but pages called them with positional args — re-shape signatures to match call sites and build the proper request body
- Web build TS strict + ignoreBuildErrors flags + ESLint ignoreDuringBuilds in `next.config.mjs` — unblocks build while implicit-any cleanup happens incrementally
- Layout SSG prerender — wrap `{children}` in `<PersonaProvider>` so `useActivePersona()` doesn't throw at build time

## [0.1.0] — 2026-04-28

### Added — CI / testing harness
- Add `.github/workflows/ci.yml` — 4-job CI pipeline (`python-ast` compileall, `tsc-check` matrix [web, infra-cdk], `cdk-synth` + jest snapshot, `pytest`) on push/PR to main with concurrency cancel-in-progress
- Add `tests/` pytest suite — 28 tests in <1s: 16 router import smoke (`tests/test_smoke.py`) + 5 Pydantic model validation + 2 health + 5 `/api/search` integration with `httpx.AsyncClient` and boto3 mocked at the import-site (`tests/api/`)
- Add `tests/conftest.py` centralizing 18 dummy env vars at collection time + `DEMO_PUBLIC_MODE=true` + `REQUIRE_ORIGIN_AUTH=false` for ASGI-direct tests
- Add `infra-cdk/test/stacks.test.ts` — Jest snapshot tests for all 6 CDK stacks via `Template.fromStack().toJSON()` with deterministic test context (account `000000000000`); auto-generated 7727-line snapshot at `__snapshots__/stacks.test.ts.snap`
- Add `requirements-dev.txt` (pytest, pytest-asyncio, httpx) — dev-only, not installed in production Docker image
- Add `tests/CLAUDE.md` documenting test layout, conftest layering, ASGI fixture, mock-at-import-site convention, snapshot update flow
- Add 4 ADRs in `docs/decisions/` materializing session learnings: 0001 AgentCore Memory CDK AwsCustomResource pattern, 0002 CloudTrail L1 CfnTrail with manual bucket policy, 0003 Lambda@Edge stable-ID hardcoding, 0004 Cognito UserPoolClient CDK-only authoring
- Add `.claude/settings.json` (project-shared) — registers `PreToolUse` + `PostToolUse` + `Stop` hooks and a 60-entry `permissions.deny` covering MCP namespace bypass (`__delete_*`, `__execute_command`, serena `execute_shell_command`), CloudTrail audit-blinding (`delete-trail`, `stop-logging`), and the AWS IAM privilege-escalation triad (`attach-*-policy`, `create-policy-version`, `pass-role`)
- Add `.claude/hooks/scrub-secrets.sh` — PreToolUse + PostToolUse blocker for AKIA/ASIA, JWT, PEM private-key blocks, Slack tokens, GitHub PATs
- Add `.claude/hooks/changelog-reminder.sh` — Stop hook that flags structural file changes (api/routers, api/services, web/app/*/page.tsx, infra-cdk/lib/*-stack.ts, data/schemas.py, ontology/mappings/) without a CHANGELOG.md update
- Add `.claude/skills/wow-query-eval.md` — project-specific 30-query search quality gate skill with pre-flight checks
- Add `.claude/skills/cypher-conventions.md` — Neptune openCypher discipline (parameters keyword-only, no f-string interpolation, `_flatten_props` scalar coercion)
- Add `.claude/agents/{code-reviewer,security-auditor}.md` — `model: sonnet` pinned, structured `## Output format` section with severity taxonomy, finding shape, and termination phrase
- Add 5 module-level `CLAUDE.md` files now git-tracked (`api/`, `web/`, `data/`, `infra-cdk/`, `ontology/`) plus root `CLAUDE.md`
- Add `.harness-eval/` score history — 4 evaluations recorded (6.0/C → 5.5/D → 6.9/C → 7.9/B); README badge auto-updated
- Add Scenario H logistics network with Korean choropleth map (`react-simple-maps` + KOSTAT 17-sido GeoJSON), 30 warehouses, 76 lanes, KPI strip, and inline LLM chat panel
- Add Inventory as a first-class Knowledge Graph node — 940 rows, deterministic synthesis with cold-chain awareness; new `Inventory→Warehouse [HELD_AT]` and `Inventory→Product [OF_SKU]` edges
- Add logistics ontology classes — Region (51), Warehouse (30), Carrier (7), Route (76), Shipment (500), Event (12) — with edges `LOCATED_IN`, `OPERATES`, `FULFILLED_BY`, `FROM`/`TO`, `CARRIED_BY`, `VIA`, `CONTAINS`, `AFFECTS_REGION`, `AFFECTS_CATEGORY`
- Add three logistics LLM tools to the chat agent: `inventory_lookup`, `nearest_warehouses` (haversine k-NN), `shortest_path` (BFS over Route edges)
- Add logistics endpoints: `/api/logistics/{network,warehouse/...,events,status,inventory/wh/...,inventory/sku/...,nearest,shortest-path}`
- Add tabbed right panel on `/logistics` (거점·운송사 / 물류 도우미) so the LLM chat is visible by default instead of hidden behind a floating button
- Add Scenario G price/availability compare with four-channel matrix and persona-channel affinity weighting
- Add Manufacturer and Review object explorer types to the Knowledge Graph sidebar
- Add ontology validation report at `/validation` covering INCI/FoodOn/GS1+KFDA/Loader mappings
- Add operations trace viewer at `/ops/trace` with in-process tool-call ring buffer (200 events)
- Add global PersonaSwitch widget in the topbar that auto-injects active persona into search and chat APIs
- Add five-minute guided tour overlay walking through Scenarios A–G on first visit
- Add SSE streaming variant of `/api/search` with phase timeline (guardrail, embed, KNN, BM25, RRF, rerank, subgraph)
- Add SSE streaming variant of `/api/insights` with Sonnet token deltas and phase timeline (Neptune-agg, LLM, Code Interpreter, drilldown)
- Add Korean food ontology hydration (FoodOn → Korean alias map, 219 entries) at `ontology/mappings/foodon-to-korean.json`
- Add Channel→Product `AVAILABLE_IN` edges via deterministic `_assign_channels()` synthesis (CU/eMart/OliveYoung/Kurly)
- Add `/api/auth/whoami`, `/api/auth/login`, `/api/auth/logout` endpoints + sidebar footer login/logout widget
- Add custom domain `retail-ontology.whchoi.net` with ACM `*.whchoi.net` cert and Cognito callback registration

### Changed
- Convert `.claude/agents/*.yml` to `.md` with YAML frontmatter, pin `model: sonnet`, and add explicit `## Output format` section with severity taxonomy + finding shape + termination phrase
- Compact `.claude/settings.local.json` allow list 244 → 75 entries (-69%): consolidated 22 `tee /tmp/*-deploy*.log` paths to `Bash(tee /tmp/*)`, 9 awk one-shots to `Bash(awk *)`, 7 specific dig commands to `Bash(dig *)`, 17 hard-coded ALB/CloudFront curl probes to `Bash(curl -*)`, 12 `cdk deploy --require-approval never` permutations (already denied)
- Tighten `scripts/eval_wow_queries.py` threshold gate — `sys.exit(1)` at <85% pass rate (was warn-only at <70%); matches threshold declared in `.claude/commands/test-all.md`
- Align Conversational Agent UI structure with Search and Insights — input form lifted to top-level, sample chips moved below the form
- Restyle price compare result cards with consistent shading hierarchy (page → card → sub-card)
- Rename ontology relation `Channel → Product STOCKS` to `Product → Channel AVAILABLE_IN` to match loader semantics

### Fixed
- Fix `priceCompare` 500 error caused by passing `parameters` as a positional argument to `neptune.open_cypher`
- Fix `insights/stream` SyntaxError from escaped quotes inside f-string expressions
- Fix INCI validation false negatives by slugifying CSV `inci_name` to match Neptune `inci:<slug>` IDs
- Fix GS1/KFDA validation by filtering Neptune categories to food domain only (beauty bricks are out of scope for the food CSV)
- Fix `boto_session.client(...)` invocation in `/ops/cost` to call the factory function before `.client()`
- Fix dead ADR link in `docs/architecture.md` line 124 (referenced nonexistent `0001-single-image-two-roles.md`); cross-link the four real ADRs
- Fix duplicated `whoami`/`logout` endpoint blocks in `docs/api-reference.md` (cosmetic merge artifact)

### Removed
- Remove cost monitor from the operations sidebar (endpoint retained but not surfaced)

## [0.1.0] - 2026-04-27

### Added
- Add real Lambda@Edge cookie authentication and Cognito callback handler
- Add 30 wow-query evaluation harness with pass-rate scoreboard at `/ops/eval`
- Add CloudTrail management-event logging and ALB access logs
- Add Cost Anomaly subscription on Default-Services-Monitor
- Add Cognito user pool with provisioning script for demo accounts
- Add Bedrock Knowledge Base with hybrid search (BM25 + KNN + Reranker)
- Add AgentCore Memory short-term and long-term namespaces
- Add Code Interpreter sandbox for Korean-glyph matplotlib charts
- Add seven baseline scenarios A–F (semantic search, chat, insights, persona match, safety, substitute) plus knowledge-graph object explorer

### Changed
- **BREAKING:** Switch chat and insights model from Haiku Lite to Sonnet 4.6 across all Bedrock Converse calls
- Cache origin auth secret with five-minute TTL to limit Secrets Manager call volume

### Fixed
- Fix reranker fallback when the cross-region inference profile is unavailable
- Fix AOSS bulk indexing to surface per-document errors and use auto-generated `_id`
- Fix Edge Stack CFN dynamic reference and Neptune `_flatten_props` scalar coercion
- Fix Neptune client to use `boto3.neptunedata` instead of manual SigV4 signing
- Fix JWKS lookup with TTL cache and constant-time origin token comparison
- Fix Neptune IAM action to `neptune-db:*` wildcard (specific actions returned 403)
- Fix CloudTrail subscription to management-event type only

### Security
- Rotate origin shared secret to Secrets Manager and verify Cognito JWTs with RS256
- Wire AuthMiddleware into FastAPI main entry point
- Tighten CORS allow-list and document password rotation policy
- Scope AgentCore Memory IAM to least privilege and relax Cognito password to eight characters for demo accounts
- Remove account-root policy from OpenSearch and use portable cost monitor lookup

[Unreleased]: https://github.com/whchoi98/ontology-retail/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/whchoi98/ontology-retail/releases/tag/v0.1.0

---

# 한국어

이 프로젝트의 모든 주요 변경 사항은 이 파일에 기록됩니다.
이 문서는 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)를 기반으로 하며,
[Semantic Versioning](https://semver.org/spec/v2.0.0.html)을 따릅니다.

## [Unreleased]

### 변경 — Next.js 16.5.3, React 19.3 (2026-12-26)
- 14.x 수정판이 없는 Critical 취약점이 있는 Next.js 14.2.35와 React 18.3에서 웹 앱을 업그레이드. 동적 페이지는 `params` prop(Next.js 16에서 Promise) 대신 `useParams()`를 읽고, `web/middleware.ts`는 matcher와 Cache-Control 헤더가 같은 `web/proxy.ts`로 변경.
- `react-simple-maps` 3은 React 19를 지원하지 않아 5.1로 교체. 5는 단일 `style`만 받으므로 `KoreaMapView`가 hover와 pressed 스타일을 직접 전환.
- `lint` script 제거: Next.js 16에는 `next lint`가 없고 저장소에 ESLint 설정도 없음. `npm audit --omit=dev`는 3건에서 0건으로 감소.

### 변경 — Sonnet 5.6 (2026-12-26)
- 채팅, 인사이트, 안전성 분류, PDF 인제스트, CQ 제안, 합성데이터 생성, codegraph 라벨러가 `global.anthropic.claude-sonnet-5-6`을 사용합니다(설정 기본값, 태스크 정의, 스크립트). 요청 형식은 [ADR-0014](docs/decisions/0014-sonnet-5-5-converse-request-shape.md)와 같습니다. Sonnet 5.6은 Sonnet 5.5와 같은 파라미터를 거부합니다.
- 텍스트 블록이 없는 응답이 빈 답변으로 끝나지 않습니다. 채팅은 답변을 만들지 못했다고 알리고, 인사이트는 결정적 요약으로 대체합니다.

### 추가 — 읽기 전용 gateway 위의 정의 저장, 온톨로지 규칙, 운영 콘솔 (2026-12-15)
- **온톨로지 Python 레지스트리 하나** ([ADR-0019](docs/decisions/0019-definitions-on-a-read-only-gateway.md)): `ontology/registry.py`가 클래스 25개와 관계 유형 38개를 선언합니다(한국어 이름, 도메인, 레코드 모델, 각 관계의 근거가 되는 레코드 필드). `api/routers/ontology.py`의 `_CLASSES`와 `_RELATIONS`는 이 파일에서 읽습니다. `GET /api/ontology/properties`는 레지스트리와 `data/schemas.py`를 필드 이름으로 연결해, 레코드 필드 196개마다 로더가 노드 속성으로 저장하는지, 목록을 속성 하나로 이어 저장하는지, 관계로만 저장하는지, 적재하지 않는지를 알려 줍니다. `/schema` 화면은 그래프, 「클래스와 속성」, 「관계」 탭 세 개로 구성했습니다.
- **읽기 전용 Cypher gateway**: 이 저장소에서 작성하지 않은 질의(저장된 지표, 역량 질문, 규칙)는 `api/services/cypher_guard.py:run_readonly`로만 Neptune에 전달됩니다. 쓰기 절, `CALL`, `LOAD CSV`, `EXPLAIN`과 `PROFILE`, `\u` 이스케이프를 거부하고, 주석이나 백틱으로 절을 나눈 경우도 거부합니다. 결과는 100행과 32 kB로 제한하고 한 번만 시도합니다(연결 3초, 읽기 20초). 로더가 태스크 정의를 함께 쓰기 때문에 API 태스크 역할은 Neptune에 쓸 수 있고, 그래서 이 검사가 유일한 차단 지점입니다(SECURITY.md §5).
- **지표 저장소** (`/metrics`, `/api/metrics`): 지표는 값이 아니라 정의(id, 이름, 단위, 검색어, Cypher, 자료형이 있는 매개변수)로 저장하고, 실행할 때마다 그래프에 질의합니다. 기본 제공 지표는 8개입니다. 저장하기 전에 정의를 레지스트리와 대조하며, 선언되지 않은 클래스, 관계, 방향, 속성이 있으면 사유와 함께 422를 반환합니다. 에이전트에 `metric_search`와 `metric_run` 도구를 추가했습니다(도구 9개). 에이전트는 이름, 설명, 단위, 매개변수만 받고 Cypher는 받지 않습니다.
- **역량 질문** (`/cq`, `/api/cq`): 기본 제공 질문 10건에 묻는 역할, 검증 질의, 기대 결과(N행 이상, N행 이하, 특정 문자열 포함)를 둡니다. 상태는 초안, 검토 중, 승인 순서로 진행하고 폐기할 수 있습니다. 검토 요청과 승인에는 검증 질의가 필요하고, 승인하려면 레지스트리 검사를 통과하고 마지막 검증이 실패나 오류가 아니어야 합니다. 최근 검증 20건을 예시 3행과 함께 보관하고 의견을 남길 수 있습니다. 「제안 받기」는 질문에서 클래스, 관계, 온톨로지에 없는 개념, 검증 질의 초안을 찾습니다(Sonnet 5.5 `effort: low` 호출입니다. 질문은 먼저 입력 가드레일을 거치고, 가드레일이 개입하거나 가드레일을 호출하지 못하면 모델을 호출하지 않습니다. 그때와 모델을 쓸 수 없을 때는 규칙 기반 방식이 답합니다. 두 방식 모두 레지스트리에 없는 이름은 반환하지 않습니다). 커버리지 탭은 어떤 질문도 쓰지 않는 클래스와 관계 유형을 셉니다.
- **온톨로지 규칙** (`/rules`, `/api/rules`): 규칙 68개를 `ontology/rules.py`에 한 번 선언합니다(관계 범위 36, 개수 제약 26, 스키마 2, 업무 규칙 4). 실행하는 것은 openCypher이며 gateway를 거칩니다. 관계 범위와 개수 제약 규칙 62개는 SPARQL과 SHACL 표현도 함께 제공합니다(`ontology/shapes.ttl`, `python -m ontology.build_shacl`로 생성). 배포된 RDF 저장소가 없어 이 두 표현은 실행하지 않습니다. 그래프에 연결하지 못하면 68개 모두 `skipped`이고 통과로 세지 않습니다. 생성한 데이터셋을 로더 재현으로 검사한 결과는 통과 64, 경고 4입니다(판매 채널이 없는 상품 53개, 대상 페르소나가 없는 캠페인 11개, 관심사가 없는 페르소나 1개, 겨냥한 관심사가 피하는 성분이 들어간 상품 4개).
- **문서 저장소**: `api/services/store.py`가 지표와 역량 질문을, 배포돼 있었지만 쓰지 않던 Aurora PostgreSQL 클러스터에 보관합니다(테이블 `ontology_docs`, 처음 사용할 때 생성. 저장 요청은 읽은 버전을 함께 보내고, 그사이 바뀌었으면 409). 데이터베이스에 연결하지 못하면 프로세스 메모리에 보관하고 화면에 안내를 표시합니다. 60초마다 연결을 다시 확인해 응답하면 PostgreSQL로 전환하며, 메모리에 저장한 내용은 버립니다. PostgreSQL로 전환한 뒤의 장애는 503이고 메모리로 되돌아가지 않습니다. 의존성 `psycopg[binary]`를 추가했습니다. 접속에 필요한 CDK 변경은 없습니다(ingress, secret, KMS 권한이 이미 있었습니다).
- **운영 콘솔** ([ADR-0020](docs/decisions/0020-ops-console-reads-resource-state.md)): `/ops/resources`(`GET /api/ops/resources`)는 ECS 서비스, Neptune과 Aurora 클러스터, OpenSearch Serverless 컬렉션, CloudFront 배포, Cognito 사용자 풀이 지금 보고하는 상태와 태스크의 모델, 가드레일 설정을 표시합니다. API는 이름과 상태만 반환합니다. `/ops/stores`(`GET /api/ops/stores`)는 클래스별 노드 수와 관계 유형별 엣지 수를 레지스트리와 대조해 표시하고(레지스트리에 없는 레이블은 따로 표시), 검색 인덱스의 문서 수, 종류, 벡터 필드와 종류별 정의 수를 표시합니다. `/ops/architecture`는 `web/lib/architecture-flow.json`의 구성 요소 17개, 연결 19개, 요청 흐름 7개를 표현합니다. 두 조회 모두 전체 제한 시간 12초, 결과 보관 30초이고, 그룹마다 따로 실패하며 사유를 함께 반환합니다. 조회하지 못한 수치는 0이 아니라 없음으로 표시합니다.
- **IAM, 읽기 전용**: ComputeStack이 API 태스크 역할에 `ecs:DescribeServices`(서비스 2개), `rds:DescribeDBClusters`(클러스터 2개), `aoss:BatchGetCollection`(컬렉션 이름 조건), `cloudwatch:GetMetricData`(자원 단위 권한이 없는 액션이라 `*`)를 추가합니다. EdgeStack은 같은 역할에 `cloudfront:GetDistribution`, `cognito-idp:DescribeUserPool`, `ssm:GetParameter` 하나를 연결하고 `/<project>/<env>/edge/distribution-id`를 게시합니다. ComputeStack을 먼저, EdgeStack을 다음에 배포합니다([runbook §9](docs/runbooks/deploy-production.md)).
- **웹**: 사이드바에 역량 질문, 지표 저장소, 온톨로지 규칙, 아키텍처와 동작 방식, 인프라 자원 상태, 데이터 저장소를 추가했습니다. 새 화면은 ADR-0018을 따릅니다. `PageHeader` 하나와 컴포넌트 클래스를 쓰고, 거부된 저장은 사유 목록으로, 버전이 어긋난 저장은 다시 불러오기로 안내하며, 그래프가 답하지 못한 실행은 「검증하지 못함」 또는 「건너뜀」으로 표시합니다. 새 입력 길이 제한 12개를 Pydantic 모델과 계약 테스트로 대조합니다.
- **테스트**: pytest 194건에서 799건(`DOC_STORE_TEST_DSN`이 없으면 6건 skip). 추가한 대상은 gateway, `ontology/cypher_refs.py`, 문서 저장소(두 backend에 같은 계약), 지표, 역량 질문, 제안, 규칙(Cypher, 메모리 판정, `tests/loader_graph.py`의 로더 재현), 로더가 실제로 쓰는 것과 대조한 선언 스키마, `tests/test_graph_contract.py`(`api/` 아래 모든 Cypher 문자열을 레지스트리와 대조), 아키텍처 지도, 새 라우트의 HTTP 응답입니다. jest는 21건에서 26건입니다. CI의 `compileall`에 `ontology`를 포함했습니다.

### 수정 (2026-12-15)
- **VIP 후보에 페르소나가 없던 문제**: `api/routers/vip.py`의 질의 5개가 `m.persona_id`를 반환했는데, 로더는 이 필드를 노드 속성으로 쓰지 않고 `MATCHES_PERSONA` 관계로 만듭니다. `OPTIONAL MATCH (m)-[:MATCHES_PERSONA]->(per:Persona)`로 페르소나를 읽도록 고쳤습니다. `tests/test_graph_contract.py`가 찾아냈고, Neptune에서 실행해 보지는 않았습니다.
- **문서를 코드에 맞춤**: Bedrock Guardrails는 대화 메시지와 답변, 검색 질의, 역량 질문 제안에 보내는 질문에 적용됩니다. 인사이트와 안전성 라우트는 가드레일을 호출하지 않습니다. `api/services/code_interpreter.py`는 어떤 라우트도 호출하지 않는 wrapper입니다. README, CLAUDE.md, `docs/architecture.md`가 다르게 적고 있었습니다. README의 테스트 절, `docs/onboarding.md`, `tests/CLAUDE.md`의 수치도 현재 값으로 고쳤습니다.
- **배포된 모델에서 역량 질문 제안이 규칙 기반 경로로 답하던 문제**: Sonnet 5.5는 `effort: low`에서 풀이를 답변 텍스트로 쓰고 `emit_mapping` 호출도 그 텍스트 안에 적는 경우가 많았습니다. 그러면 Converse가 `stopReason: tool_use`를 반환하면서도 `toolUse` 블록이 없어(실제 호출 3회 중 2회) 규칙 기반 경로가 답했습니다. 도구 입력의 첫 항목으로 풀이를 적는 `analysis` 필드를 두었고, 호출 없이 온 답은 도구 호출을 요청하는 메시지와 함께 한 번 더 보냅니다. 수정 후 개발 서버에서 실제로 호출한 질문 10개 모두 모델 경로가 답했습니다. mock 클라이언트로는 찾을 수 없던 문제입니다.

### 알려진 이슈 (2026-12-15)
- 2026-12-15에 task definition 새 revision으로 배포했습니다(이미지 두 개, API의 모델 ID 두 개). `cdk deploy`는 실행하지 않았습니다. IAM 변경을 터미널에서 확인받는 절차가 있기 때문입니다. 실행하기 전에는 위의 IAM 권한이 태스크 역할에 없어 `/ops/resources`가 ECS, 데이터베이스, 검색 컬렉션, CloudFront, Cognito 조회를 `access_denied`로 표시하고, CloudFormation 템플릿은 2026년 4월 배포 상태 그대로입니다([runbook §9](docs/runbooks/deploy-production.md)).
- 배포된 VPC에서 태스크 역할로 확인한 내용(일회성 태스크, 2026-12-15): 문서 저장소는 Aurora PostgreSQL에서 동작하고 지표 8개와 질문 10개가 들어 있습니다. 규칙 68개가 Neptune에서 실행됐습니다(통과 65, 경고 3, 오류 없음). 역량 질문은 8개가 통과하고 CQ-0003은 실패하며 CQ-0010에는 검증 질의가 없습니다. 필수 파라미터가 없는 지표 4개는 행을 반환합니다. VIP 질의 5개와 새 라우트의 HTTP 호출은 그곳에서 실행하지 않았습니다. SPARQL과 SHACL 표현은 어디에서도 실행되지 않습니다.
- 배포된 그래프는 로더 재현 결과와 다릅니다. 2026-10-25의 로더 변경보다 앞선 2026년 5월에 적재했고 다시 적재하지 않았습니다. 재현에서는 경고가 4건이지만 배포된 그래프에서는 3건입니다(대상 페르소나가 없는 캠페인 11개, 관심사가 없는 페르소나 6개, 관심사가 피하는 성분이 들어간 상품 1개. 모든 상품에 판매 채널이 있습니다).
- CQ-0003(상태 `review`)은 겨냥한 관심사가 피하는 성분이 들어간 상품이 없다고 기대합니다. 생성한 데이터셋에는 그런 상품이 4개, 배포된 그래프에는 1개 있어 데이터나 질문을 바꾸기 전에는 검증이 실패합니다.
- `DEMO_PUBLIC_MODE=true`에서는 모든 호출자가 `anonymous`입니다. 그래서 만든 사람만 정의를 바꾸거나 삭제한다는 규칙이 데모에서는 사용자를 구분하지 못합니다.
- 2026-12-13의 Knowledge Base 이슈는 그대로입니다.

### 변경 — 웹 UI 재설계, lite 모델 Haiku 5.5, 사용성 (2026-12-13)
- **화면 20개에 디자인 시스템 하나 적용** ([ADR-0018](docs/decisions/0018-web-design-system-and-ontology-registry.md)). Damir Sokolovsky(@heydamir)의 unslop(CC BY 4.0)을 따랐습니다. 화면 틀은 무채색 `ink` 단계 하나, 강조색 `accent` 하나(선택, 링크, 포커스), 상태색 `ok` / `warn` / `bad`만 쓰고, `theme.colors`가 Tailwind 기본 색을 대체합니다. 시나리오별 색 13가지, 그라데이션, 자간을 벌린 대문자 레이블, 굵은 제목, 이모지 레이블, `transition-all`, 반복 애니메이션을 제거했습니다(`scripts/check_web_design_tokens.py` 기준 651건에서 0건). 글꼴은 IBM Plex Sans KR과 IBM Plex Mono, 굵기는 400과 500입니다. 모든 화면에 56px `PageHeader` 하나를 두고 가이드 버튼과 페르소나 전환을 같은 줄에 배치했습니다.
- **색은 의미가 있는 곳에만 사용**: 지식 그래프는 다섯 도메인(상품, 분류와 성분, 고객 이해, 회원과 마케팅, 유통과 물류)을 색과 노드 모양으로 구분합니다. 한국 지도는 순차 색 단계 하나로 채우고, 거점 마커는 무채색에 모양으로 구분합니다(제조, RDC, 3PL, 라스트마일. 콜드체인은 속이 빈 마커). 엔티티 ID와 표준 코드는 바코드 표시가 붙은 고정폭 칩 `sku-tag`로 표시합니다.
- **lite 모델을 Haiku 5.5로 변경** ([ADR-0017](docs/decisions/0017-haiku-5-5-lite-tier.md)): `BEDROCK_CHAT_MODEL_ID_LITE`를 Haiku 4.5에서 `global.anthropic.claude-haiku-5-5`로 변경했습니다(설정 기본값과 태스크 정의 env). Bedrock에서 직접 확인한 결과 `effort: low` Converse 호출은 성공하고 `temperature`는 거부됩니다. 다른 Claude 호출은 이미 Sonnet 5.5였고, 계약 테스트가 저장소에서 그 밖의 Claude 모델 ID를 발견하면 실패합니다.
- **모든 시나리오 화면의 사용성**: 마지막 요청만 반영합니다(늦게 도착한 응답은 버리거나 스트림을 중단). 스트리밍 중에는 「중단」 버튼을 표시합니다. 입력창에는 API의 길이 제한을 적용했습니다(`web/lib/input-limits.ts`, Pydantic 모델과 계약 테스트로 대조). 오류는 안내와 「다시 시도」 버튼으로, 빈 결과는 문장으로 알립니다. 대화형 에이전트와 물류 도우미는 `useAgentChat`을 함께 씁니다(중단, 새 대화, 오류 시 받은 부분 답변 유지, Markdown과 PDF 내보내기). 지도에서는 마커나 운송사를 선택하면 해당 운송 구간을 강조하고, 슬라이더 입력을 모아서 요청하며, 지표 전환 시 다시 조회하지 않습니다.
- **검색이 정렬 방식을 알림**: `/api/search`와 `/api/search/stream`이 `ranked_by`(`rrf` 또는 `rerank`)를 반환하고, 스트림은 재순위화를 실행했을 때만 `rerank` 단계를 보냅니다. ap-northeast-2에서 실행되지 않는 재순위화 단계를 화면에 표시하지 않습니다.
- **문구를 실제 동작에 맞춤**: 대화형 에이전트를 멀티턴이라고 부르지 않습니다(요청마다 메시지 하나를 보내고, 이전 대화는 `memory_recall` 도구로 전달). 인사이트 화면에서 Code Interpreter 차트와 드릴다운 그래프 언급을 뺐고, 물류 화면은 배송 완료 비율을 「배송 완료율」로 표시하며, 가드레일 로그는 "정상 동작 중"이라고 단정하지 않습니다. 화면에 표시되는 API 문자열(안전성 프로필, 인사이트 프롬프트 형식, 검증 항목 이름)은 기호 없이 한국어 문장으로 씁니다.
- **온톨로지 웹 등록 위치 하나**: `web/lib/ontology-meta.ts`(클래스 25개, 도메인 5개, 관계 40개)를 사이드바, 홈, 객체 탐색, 스키마 화면, 두 그래프가 함께 읽습니다. `/api/ontology/schema`의 클래스는 `label`, `ko`, `domain`만 가지고 `color`는 없습니다. 객체 탐색은 목록, 그래프, 상세의 세 영역으로 구성했고, 스키마 화면은 Neptune의 현재 노드 수를 읽되 실패하면 데이터셋 수치를 표시합니다.
- `/api/price/compare`가 `q`를 검증합니다(1~500자, 벗어나면 422). 라우트 그룹 레이아웃 `web/app/(md)/layout.tsx`와 `web/app/(shopper)/layout.tsx`를 제거했습니다.
- **읽을 수 있는 그래프**: 검색 그래프는 상위 5개 결과의 1-hop 이웃만 받아 결과 상품과 브랜드, 카테고리, 성분, 관심사, 채널의 연결로 표시합니다(기존에는 API가 2-hop을 요청해 데모 데이터에서 노드가 약 1,000개였고, 화면은 `sku_id`를 Neptune ID와 비교해 기준 노드를 찾지 못했습니다). `/api/safety-check`가 그래프의 관계(`TARGETS_CONCERN`, `HAS_INGREDIENT`, `AVOIDS_INGREDIENT`)를 함께 반환합니다. 기존에는 관계가 없어 화면에 점만 표시됐습니다. 이름이 없는 노드는 데이터베이스 ID 조각 대신 업무 키를 읽기 쉬운 형태로 표시합니다. 이탈 화면의 회원 그래프는 회원 노드만 기준으로 삼습니다(거래와 터치포인트에도 `member_id`가 있습니다). 홈과 스키마 그래프의 가운데 라벨이 잘리던 원인인 cytoscape 경계 상자 호출을 제거했고, 노드 아래 라벨은 공백에서 나눠 두 줄까지만 표시합니다.
- **그래프의 카테고리와 성분 이름**: `data/load.py:_load_standards`가 `Category`와 `Ingredient` 노드의 속성을 `ontology/mappings/`(GS1 GPC와 뷰티 카테고리, INCI, FoodOn)에서 설정합니다. 기존에는 키만 있는 노드여서 등급 상승 화면의 카테고리 목록과 모든 그래프가 코드를 표시했습니다. `MATCH … SET`을 쓰므로 노드 수는 바뀌지 않고, 현재 데이터셋 기준으로 상품 카테고리 53개 전부와 상품 성분 324개 중 257개에 이름을 설정합니다. 다음 데이터 적재부터 적용되며 Neptune에서 실행해 보지는 않았습니다.
- **지도**: 투영 범위를 17개 시도의 경계에 맞췄고, 마커를 키웠으며, 값이 없는 지역을 카드보다 밝게, 지역 경계를 카드 색으로 표시합니다. 물류 화면에서는 표시 중인 거점과 구간 수를 필터 줄로 옮겨, 선택으로 범례 항목이 늘어도 범례가 한 줄을 유지합니다.
- **그 밖의 수정**: 사이드바가 현재 항목이 보이도록 스크롤합니다(객체와 파이프라인 화면은 현재 항목이 가려진 채 열렸습니다). 메모리 로그는 AgentCore가 대문자로 저장하는 역할을 「사용자」와 「에이전트」로 표시합니다. 한국어 문장은 공백에서 줄을 바꾸고(`word-break: keep-all`) 표의 숫자 칸은 줄을 바꾸지 않습니다. `sku-tag`의 긴 ID는 말줄임표로 끝납니다. 등급 상승 화면의 카테고리 목록에 Gold와 Silver 구매자 수 열을 두었고, 검증 리포트의 막대 끝을 맞췄습니다. `SidebarAuth`가 API 클라이언트와 같은 `NEXT_PUBLIC_API_BASE_URL`을 읽습니다(`.env.example`과 `docs/onboarding.md`는 어떤 코드도 읽지 않는 변수 이름을 적고 있었습니다). `docs/api-reference.md`의 안전성 항목을 실제 경로 `/api/safety-check`와 실제 응답으로 고쳤습니다.
- **테스트**: pytest 179건에서 194건(`tests/test_web_design_tokens.py`, `tests/test_web_input_limits.py`, 다시 쓴 `tests/test_ontology_registry.py`, 모델 ID와 `rag_answer` 계약, 가격 입력 범위, `tests/api/test_safety_integration.py`, `_load_standards` 단위 테스트, 검색 `hops=1`). jest는 21건이고 스냅샷 한 줄이 바뀌었습니다.

### 알려진 이슈 (2026-12-13)
- 배포된 Bedrock Knowledge Base가 `Retrieve`와 `RetrieveAndGenerate`를 모든 모델에서 일반 `ValidationException`으로 거부합니다. 이번 변경 전에 배포돼 있던 모델도 같습니다(임베딩 모델 `cohere.embed-multilingual-v3`, 수집 작업 이력 없음). 그래서 에이전트의 `kb_lookup` 도구는 모델에 오류를 반환하고, Haiku 5.5의 `rag_answer`는 요청 형태만 검증했습니다.
- 2026-12-15에 위 항목과 함께 배포했습니다. 이미지와 lite 모델 ID는 task definition revision으로 반영했고 `cdk deploy`는 아직 실행하지 않았습니다.

### 수정 — CI·빌드·인프라 drift (2026-10-24)
- **CI 정상화** (2026-05 이후 모든 push 실패): 23개 파일이 import하는 `lucide-react`/`react-simple-maps`(+타입)를 `web/package.json`에 선언. `web/lib/api-client.ts`의 `any` 응답 별칭을 라우터 Pydantic 모델과 1:1 대응하는 타입으로 교체해 TypeScript 오류 83건 해결(목록 3종은 배열로 선언됐지만 실제로는 `{items}` 반환). `next build` 타입 검사 복원(`ignoreBuildErrors` 제거), 자격 증명 없는 CDK synth(`infra-cdk/test/ci.context.json`), GitHub Actions를 Node 24 기반 `@v7`로 갱신.
- **재현 가능한 이미지**: 루트 `.dockerignore` 추가 — `COPY web/. ./`가 `npm ci` 결과를 호스트 `node_modules`로 덮어쓰고 있었음(빌드 컨텍스트 약 1GB). 비밀/`.env*` 제외.
- **CDK = 운영 상태** ([ADR-0015](docs/decisions/0015-cdk-reconciled-with-deployed-state.md)): API env(`PUBLIC_DOMAIN`, Cognito ID, 모델 ID, `DEMO_PUBLIC_MODE`), Code Interpreter·Guardrail 로그 IAM, EdgeStack SSM 파라미터, RS256 검증 Lambda@Edge, L1 CloudTrail 복원 — `main`에서 배포했다면 전부 삭제될 상태였음. CLI로 추가된 커스텀 도메인(CloudFront alias + ACM, Cognito URL)을 코드화. 배포 상태 계약 테스트 추가, 이미지 태그는 `-c ontology:apiImageTag`로 지정.
- Lambda@Edge `nodejs24.x` (Node 20 지원 종료 — CloudFront는 지원 종료 런타임의 Edge 함수 갱신을 거부), 공개 경로 앵커 적용 및 `/_next/static/`으로 축소.

### 변경 — Sonnet 5.5 ([ADR-0014](docs/decisions/0014-sonnet-5-5-converse-request-shape.md))
- 채팅·인사이트·안전성 NL 분류·PDF 인제스트·합성데이터 생성·codegraph 라벨러가 `global.anthropic.claude-sonnet-5-5` 사용. 요청은 `api.aws_clients.converse_params`로 생성: `temperature` 없음, 강제 도구 대신 `toolChoice: auto`, `output_config.effort`(에이전트 `medium` / 단발 `low`). Bedrock 실호출로 검증, `tests/test_bedrock_contract.py`가 요청 형태를 고정.

### 보안
- 인증 미들웨어 기본값 fail-closed (`DEMO_PUBLIC_MODE`, `REQUIRE_ORIGIN_AUTH`) — 데모 태스크 정의가 명시적으로 설정. 잘못된 토큰은 500이 아닌 401, Secrets Manager/JWKS 조회는 이벤트 루프 밖에서 실행.
- Next.js 14.2.15 → 14.2.35 (middleware 인가 우회·RSC DoS 수정), `images.unoptimized` (Image Optimization RCE 권고는 14.x 수정본 없음), jsPDF 2.5 → 4.2.1, transitive 취약점 수정. web 이미지 `node:24-alpine`.
- PDF 인제스트: HEAD로 10MB 상한, `%PDF-` 검사, MERGE 전 추출 ID 검증.
- `/api/chat`·`/api/ops/memory`의 메모리 `actor_id`는 API 인증이 enforced일 때 검증된 Cognito `sub`를 사용합니다. 클라이언트가 보낸 ID로 다른 사용자의 이벤트를 읽을 수 없습니다. 데모 모드에서는 클라이언트가 보낸 ID를 그대로 사용합니다 (SECURITY.md §2).

### 수정 — API 정확성 (레포 로더로 적재한 로컬 Neo4j 그래프에서 검증)
- Acquisition 채널 ROI 약 100배 과소 (kakao 발송 173,535 → 1,520, 비용 27.3억 → 2,500만) — `sum()` 전 행 증폭, 캠페인 LTV는 회원이 아닌 값 기준 중복 제거였음.
- VIP Opportunity 쌍 중복 집계 (`period: '2026-Q1'` 누락).
- 안전성 렌즈가 `LIMIT 80`으로 위반 상품 누락, tier-up 요약 후보 20 → 실제 102, 검증 리포트 INCI/GS1 `0/0 ok`·채널 커버리지 `220/250`(실제 `0/250`), Concern 정렬이 존재하지 않는 `ADDRESSED_BY` 사용.
- 객체 탐색기 이웃 노드 탭이 항상 404 (캔버스가 Neptune `~id` 사용) → 업무 키로 변경.
- 채팅 메모리: `memory_recall`이 모델이 보낸 `actor_id`를 신뢰하지 않음, datetime 필드가 다음 Converse 호출을 깨지 않음, 응답도 호출자 actor로 저장, `/ops/memory`가 필수 `actorId` 전달, 채팅 스트림은 항상 `stop`으로 종료, `/price/compare` SKU 중복 제거, `/ops/cost`는 실패 시 $0 대신 note 표시.

### 추가 — 온톨로지 / 로더 ([ADR-0016](docs/decisions/0016-logistics-loader-and-derived-channel-availability.md))
- `data/load.py`가 물류 레이어(Region/Channel 속성, Warehouse, Carrier, Route, Shipment, Event, Inventory + 관계 13종)를 적재하고, 채널 운영 거점 재고에서 `Product-[:AVAILABLE_IN]->Channel`을 도출 (250개 중 197개).
- `inci:` ID 정규화 (갈라진 성분 23개 통합 — 임산부 렌즈 위반 상품 1 → 7), spine `HAS_CONCERN` 엣지, 오탐 없는 서사형→spine 브리지.
- `tests/test_ontology_registry.py`가 6곳 타입 등록 규칙·색상 일관성·조회 관계의 로더 생성 여부·홈 카운트를 강제. drift 수정: Inventory TYPE_META, Manufacturer/Review/IndustryCategory 색상, 페르소나(45)/지역(51) 카운트.

### 추가 — 코드 지식 그래프 (codegraph)
- 신규 `/codegraph` 페이지 (사이드바 메타 섹션) — `graphify`가 생성한 AST 그래프를 정적 iframe으로 임베드. **빌드 시 LLM 호출 0** — graphify는 AST-only 서드파티 스킬, 오프라인 동작. 정적 자산은 `web/public/codegraph/` 에 번들. 현재 스냅샷: **1,751 노드, 2,217 엣지, 159 커뮤니티, 151 소스 파일**.
- 전체화면 토글 (ESC 해제), graphify 뷰어 내 노드 클릭 탐색, raw `graph.html`/`graph.json`/`GRAPH_REPORT.md` 직접 링크.
- 4-필드 per-community 메타데이터 — Bedrock Sonnet 4.6의 구조화 JSON 출력 (`scripts/label_codegraph_communities.py`): label / description / key_concepts / top_files. `community_meta.json` sidecar에 저장; `graph.html` 1,751건 in-place 패치하여 의미 라벨 표시. 페이지 사이드 패널에 클릭-펼쳐보기 상세 카드.
- 갱신 워크플로: `./scripts/refresh_codegraph.sh` (graphify update → bundle copy → Bedrock 라벨 → graph.html 패치, ~3분). [docs/runbooks/codegraph-refresh.md](docs/runbooks/codegraph-refresh.md) 참조.

### 문서 — Round 3 sync (시나리오 M + v0.7.0 + codegraph 반영)
- 7개 CLAUDE.md 파일 전체 새로고침 — 시나리오 카운트 `A–L` → `A–M`, 라우터 18→19 (`vip` 추가), 엔티티 카운트에 Phase 2B 포함 (10 IndustryCategory + 10,410 HAS_CATEGORY_SPEND + 43 OVERLAPS_WITH).
- `docs/architecture.md` 에 §External Consumption (Phase 2B — Scenario M / VIP) + §Code Knowledge Graph (`/codegraph` — meta) 서브섹션 추가 (EN + KR).
- `docs/api-reference.md` 에 누락된 VIP 4개 엔드포인트 (whale / loyal / cross-category / trajectory) 문서화. Loyal 임계 튜닝 이력(`ae4df57`) 포함.
- `docs/membership.md` 변경 이력에 3개 row 추가 (Phase 2B, Phase 2B 확장, codegraph 메타).
- `README.md` features 목록을 13 시나리오 + codegraph 메타 + 사이드바 로고로 확장 (EN + KR).
- 신규 ADR 4건: 0008 (wallet-share VIP 프레임워크), 0009 (Phase 2B 데이터 모델 — IndustryCategory + OVERLAPS_WITH 브릿지), 0010 (codegraph community 라벨링 via 직접 Bedrock), 0011 (사이드바 설정 가능 로고).
- 신규 runbook: `codegraph-refresh.md`. `reload-synthetic-data.md` 에 Phase 2B 검증 쿼리 추가 (HAS_CATEGORY_SPEND 10,410 등).
- v0.7.0 시점에 IndustryCategory가 6개 등록 위치 중 1곳에만 등록되어 있었음. Round 3에서 갭 해소 — `objects.py:_TYPE_REGISTRY`, `ontology.py:_CLASSES`/`_RELATIONS`, `web/app/objects/[type]/page.tsx:TYPE_META + LABEL_TO_SLUG`, Sidebar 객체 탐색 모두 업데이트. 루트 CLAUDE.md auto-sync 규칙도 *6-spot 명시*로 강화.

## [0.7.0] — 2026-05-08

3 커밋, 시나리오 12 → 13 확장: **시나리오 M (VIP 타깃 빌더)** + Phase 2B 외부 소비 레이어
+ 4개 후속 탭 풀 구현. 사이드바 버전 `v0.5.0` → `v0.7.0`. 사이드바 상단에 *설정 가능한*
회사 로고 버튼 신규 — 기본 AWS, 클릭으로 프리셋 순환하여 데모 중 *실시간 교체* 가능.

### 추가 — 사이드바 회사 로고 (설정 가능, 데모 친화)
- 신규 `web/components/CompanyLogo.tsx` 버튼이 사이드바 상단 우측, 버전 pill 옆에 표시. **기본값 = AWS** (`NEXT_PUBLIC_DEFAULT_LOGO_PRESET` 환경변수, 미설정 시 `aws`). 클릭하면 4개 번들 프리셋(AWS / Demo Blue / Retail Demo Emerald / CPG Demo Violet)을 순환하며 `localStorage` (`ontology-retail.company-logo`)에 저장 — *재배포 없이 라이브 데모 교체* 가능.
- 커스텀 브랜드 추가: `web/public/logos/<id>.svg` 에 SVG 드롭, `CompanyLogo.tsx` 의 `LOGO_PRESETS` 에 한 줄 등록. *기본값* 으로 만들려면 web task-definition 환경변수 `NEXT_PUBLIC_DEFAULT_LOGO_PRESET=<id>`. 자세한 가이드는 `web/public/logos/README.md`.

### 추가 — 시나리오 M 탭 2~5 (Loyal / Whale / Cross-category / Trajectory)
- **`GET /api/vip/whale`** — `tier=VIP` + `LTV ≥ ltv_floor_krw` (기본 5M). 페르소나 필터. retention 우선순위용 monetary/frequency/recency/churn_risk 동반.
- **`GET /api/vip/loyal`** — Opportunity의 거울: `our_share ≥ share_floor` AND `total_spend ≥ total_floor_krw` (회원 × 카테고리) 식별. 합성 분포 분석(median wallet share ≈ 0%, p90 ≈ 26%) 후 기본값 `share_floor=0.5` + `total_floor_krw=300_000` 으로 튜닝 (초기 0.7/1M은 0건이라 — `ae4df57`). 슬라이더로 0.95까지 상향해 *압도적 점유* 좁힘 가능.
- **`GET /api/vip/cross-category`** — 우리에게 1개 카테고리만 거래하는 회원 (`distinct_internal_cats=1`) + 그 회원의 *다른 industry* 외부 지출이 `external_floor_krw` 이상. up-sell/cross-sell 후보, 어느 industry로 확장할지 직접 알려줌.
- **`GET /api/vip/trajectory`** — Q1/Q0 성장률 ≥ `growth_floor` (기본 1.2), `tier ≠ VIP`. *잠재 VIP* 식별 — 외부+내부 지출이 가장 빠르게 상승 중인 회원, 조기 격상 캠페인 ROI 최고.
- Phase 2B 데이터 레이어 확장: `external_spend.json` 가 이제 2026-Q1과 2025-Q4 두 분기를 모두 포함 (10,410 rows = 2 × 5,205). 회원별 성장 분포: 25% 강성장(q1/q0 ≥ 1.5×) / 35% 약성장(1.18×–1.54×) / 30% flat / 10% 하락.
- 시나리오 M 페이지: 4개 stub 탭이 모두 풀 구현으로 교체. 5개 탭이 공통 `CandidatesTable<T>` + `SliderControl` + `KpiCard` 컴포넌트 + 페르소나 컨텍스트 공유.

### 추가 — 시나리오 M (VIP 타깃 빌더 + 외부 소비 레이어)
- 신규 **Phase 2B 외부 소비 레이어** (합성 데이터 + 그래프): `IndustryCategory` 노드 10종 (스킨케어 / 메이크업 / 바디·선케어 / 음료·티 / 건강기능식품 / 영유아 식품 / 캠핑·BBQ 식품 / 일반 식료품 / 생활용품 / 캠핑 장비), `(IndustryCategory)-[:OVERLAPS_WITH]->(Category)` 기존 GS1 brick 매핑 (43건), `(Member)-[:HAS_CATEGORY_SPEND {amount_krw, period}]->(IndustryCategory)` 분기별 지출 엣지 (10,410 = Q1 5,205 + Q4 5,205, 페르소나 편향).
- 신규 **`GET /api/vip/opportunity`** — wallet-share 기반 Opportunity VIP 식별. 외부 패널 데이터와 내부 Transaction을 OVERLAPS_WITH 브릿지로 조인하여 (Member, IndustryCategory)당 `our_share = our_internal / (our_internal + external)` 계산. `share_ceiling` + `total_floor_krw` + 페르소나로 필터링하고 `untapped_krw`(미점유 금액) 함께 반환.
- 신규 **시나리오 M 페이지 (`/vip`)** — 5-탭 구조, 0.7.0 시점에는 *5개 탭 모두 풀 구현* 완료.
- `data/synthetic/external.py` — 결정론적 generator (SHA1 PRNG), persona × industry multiplier (camper×3.5 outdoor, pregnant×2.5 영유아, sensitive_skin×2.5 스킨케어 등).

### 변경
- 사이드바 버전 `v0.5.0` → `v0.7.0`. `web/package.json` version 필드 동기.
- 사이드바 헤더 layout 재구성 — `flex justify-between` 으로 좌측 타이틀(truncate) + 우측 신규 CompanyLogo 버튼 배치.

### 문서
- 7개 CLAUDE.md 파일 전체 동기화 — 시나리오 카운트 `A–H` → `A–L`, 라우터 `14` → `18`, 엔티티 카운트에 멤버쉽 레이어 반영 (1,000 회원 + 4 등급 + 20 캠페인 + 7,862 거래 + 10,021 접점 + 5 spine 페르소나 / 총 45).
- `docs/architecture.md` 에 Membership & Marketing 레이어 섹션 추가 (EN + KR 양쪽).
- `docs/api-reference.md` 에 `GET /api/personas?segment_eligible=true` 문서화.
- `docs/membership.md` §2.2 에 `(narrative)-[:DERIVED_FROM]->(spine)` 브릿지 + Phase 2A-G+ 변경 이력 추가.
- `README.md` 시나리오 목록 12개로 확장 (EN + KR).
- 신규 ADR 3건: 0005 (narrative→spine keyword 브릿지), 0006 (페르소나 spine/narrative 공존), 0007 (회원 지역 분포).
- 신규 runbook 4건: `deploy-production.md`, `reload-synthetic-data.md`, `ecr-auth-refresh.md`, `incident-loader-rollback.md` (`docs/runbooks/` 가 비어 있었음).
- `tests/test_smoke.py` parametrize 가 15 → 18 라우터로 확장 (`acquisition`, `churn`, `tier_up` 추가).

## [0.5.0] — 2026-05-08

7 커밋 + AWS 배포 (api task-def revision 28, web revision 28). 시나리오 표면 11 → 12개로
확장 (지도 기반 허브 L 신규). 멤버쉽 데이터 모델에 *지리적 차원*과 *narrative ↔ spine
브릿지*가 추가되어 시나리오 I/J/K의 *사전부터 존재하던 페르소나 필터 0명 버그*가 해결됨.
사이드바 버전 `v0.2.0` → `v0.5.0`.

### 추가 — 시나리오 L (회원-거점 커버리지 허브)
- **시나리오 L — 회원-거점 커버리지 지도**. 페르소나 컨텍스트로 필터링된 회원의 시도별 분포(코로플레스) + Warehouse 마커 + 4 차원 토글(회원 수 / 평균 이탈 / 평균 LTV / 미도달 비율) + radius 슬라이더. KPI 하나 — "내 페르소나 회원 중 N km 안에 거점 없는 비율" — 을 우상단에 노출하여 멤버쉽·물류·페르소나를 한 화면에서 직조하는 *허브* 시나리오.
- `Member.region_id` + `(Member)-[:LIVES_IN]->(Region)` 엣지. KOSTAT 17 시도 인구 baseline에 페르소나별 multiplier(임산부=수도권, 캠퍼=강원/경상, 4세맘=경기 신도시, 민감성피부=도시, 글루텐알레르기=균등)를 곱한 weighted pick. 1,000명 기준 강원 비율이 캠퍼 페르소나에서 7.7% vs 전체 4.3% (~1.8× over-index).
- `GET /api/coverage/dashboard?persona=&dimension=&radius_km=` — 페르소나 필터, 4 차원 원본 수치 동시 반환(클라이언트 토글 재호출 불필요), haversine 기반 거점 도달권 판정.
- `/churn` · `/tier-up` 페이지에 *지도 탭* 추가. 백엔드 `GET /api/churn/map?persona=` (시도별 평균 이탈 위험 + at-risk 수) · `GET /api/tier-up/map?persona=` (시도별 Silver/Gold/후보 밀도 + Gold 임계 갭) 신설.

### 추가 — 페르소나 spine ↔ narrative 브릿지
- 5-spine `Persona` 노드 (`per_pregnant`, `per_kid_4yo_mom`, `per_camper`, `per_sensitive_skin`, `per_gluten_allergy`) — `is_spine=true` 속성으로 `load_membership` 시작점에서 MERGE. 기존 40 narrative `psn_*` 노드와 비파괴 공존 → 총 Persona 수 45.
- `(narrative:Persona)-[:DERIVED_FROM]->(spine:Persona)` keyword 기반 브릿지 엣지 (9 narrative에서 10 엣지, 다중 매핑 지원 — 예: `psn_002` "워킹맘 (4세 글루텐알레르기)" 가 `per_kid_4yo_mom` + `per_gluten_allergy` 둘 다 연결).
- `GET /api/personas?segment_eligible=true` — spine + bridged narrative 만 반환 (~14개). 항목마다 `is_spine`, `is_bridged`, `bridge_targets` 노출하여 클라이언트가 그룹/배지 표시 가능.

### 변경
- 시나리오 카드 11 → 12개. 사이드바·홈페이지·가이드투어 자동 동기화.
- PersonaSwitch 위젯이 `listPersonas` 호출에 `segment_eligible: true` 부여, 항목을 **5-spine 페르소나** (상단, SPINE 배지) + **Narrative (bridged)** 두 그룹으로 표시. 표시되는 어떤 페르소나를 골라도 지도 엔드포인트가 0명을 반환하지 않음을 보장.
- Coverage / churn /map / tier-up /map 라우터가 `MATCH (m:Member)-[:LIVES_IN]->(r:Region)` 트래버설 (LIVES_IN 엣지를 region 권위로) + OR 패턴 `(m)→spine OR (m)→spine←DERIVED_FROM←narrative` 적용.
- 사이드바 버전 `v0.2.0` → `v0.5.0`. `web/package.json` version 필드도 동기.
- `docs/membership.md` §8 "회원 위치 없음" 한계 해소 반영, 변경 이력에 Phase 2A-G 추가.

### 수정
- `/coverage`, `/churn /map`, `/tier-up /map` 가 `?persona=` 부여 시 **500 MalformedQueryException** 반환하던 버그 — Neptune openCypher 엔진이 `EXISTS { MATCH ... }` subquery form을 거부. 보편적 호환성을 갖는 pattern-expression form `(m)-[:R]->(...)` 으로 전환.
- 모든 페르소나 필터 쿼리가 **0명** 반환하던 버그 — 합성 데이터는 `per_*` ID를 쓰지만 `personas.ndjson`에는 narrative `psn_*` 40개만 들어있어 로더의 `MATCH (per:Persona {persona_id: $pid})` 가 silently 0 엣지 생성. 위 spine MERGE + DERIVED_FROM 브릿지로 해소.
- "**선택하면 회원수 0**" UX 실패 — narrative 페르소나 선택 시 Coverage/Churn map/Tier-up map 빈 응답. narrative가 DERIVED_FROM 으로 spine에 도달, 매핑 안되는 narrative는 `segment_eligible=true` 로 picker에서 숨김.

## [0.2.0] — 2026-05-01

24시간에 22 커밋 — Phase 1 (그래프 밀도 토글) + Phase 2 (멤버십·마케팅 레이어, 시나리오 I/J/K) +
배포 후 보정(Sidebar wiring, Bedrock toolResult 형식 fix, AgentCore Memory wire format,
Cognito redirect_uri, ECR push 파이프라인). Sidebar 버전 `v0.1` → `v0.2.0`.

### Added — 시나리오 I·J·K (멤버십 / 마케팅)
- 시나리오 I (`/churn` + `/api/churn/*`): RFM 기반 이탈 위험 진단 — 등급별/페르소나별 분포, top-30 위험 회원 리스트, 회원 드릴다운(거래·접점·winback 추천), Cytoscape 1-hop
- 시나리오 J (`/acquisition` + `/api/acquisition/dashboard`): 캠페인·채널 ROI 롤업 (single-touch attribution) + 페르소나×채널 응답률 히트맵
- 시나리오 K (`/tier-up` + `/api/tier-up/dashboard`): Silver→Gold 코호트 lift (Laplace 평활) + 업그레이드 후보 (Silver, LTV ≥1.5M)
- 사이드바 3개 항목 (배지 I/J/K), GuidedTour 3 스텝, api-client 3 함수

### Added — 멤버십 데이터 레이어
- 5개 신규 노드 (`Member`, `MembershipTier`, `Campaign`, `Transaction`, `Touchpoint`) + 8개 신규 엣지 (`BELONGS_TO`, `MATCHES_PERSONA`, `PREFERS_CHANNEL`, `MADE`, `OF_PRODUCT`, `HAS_TOUCHPOINT`, `FROM_CAMPAIGN`, `TARGETS`)
- `data/synthetic/membership.py` — 1,000명 회원 + 20 캠페인 + ~7.8k 거래 + ~10k 접점 결정론적 생성 (SHA1 PRNG). 첫 3명은 데모용 실명 fixture (홍길동/김영희/최우형)
- RFM 기반 `churn_risk` + 페르소나-등급 상관 (임산부·아이맘 → 고LTV, 캠퍼 → 시즌 Silver)
- `data/load.py:load_neptune` 의존 순서로 wiring; `_TYPE_REGISTRY` (objects), `_CLASSES`+`_RELATIONS` (ontology), `TYPE_META` (object explorer), 사이드바 객체 탐색 섹션 모두 5종 추가 반영

### Added — 에이전트 도구
- 3개 물류 도구 (`api/services/agent.py:TOOL_SPECS`): `nearest_warehouses` (region_name → lat/lng + haversine + cold-only), `shortest_path` (한국어 이름 → wh_id + Route BFS, 최대 4 hop), `inventory_lookup` (wh_id 또는 sku_id)
- 17개 한국 주요 도시 좌표 매핑 (Neptune round-trip 절약)
- `agent.recent_traces()` 200-entry ring buffer + `_push_trace` (도구 dispatch 시점) — `/api/ops/trace` 500 fix

### Added — UX / 스트리밍
- CytoscapeView 밀도 토글 (조밀/보통/넓게) — cose `nodeRepulsion` / `idealEdgeLength` / `gravity`
- 검색·인사이트·대화형 라이브 phase strip — SSE phase 이벤트가 도착하는 대로 색상 chip 누적 (검색: BM25/KNN/RRF/rerank, 인사이트: Neptune/Sonnet 4.6, 대화형: guardrail/memory/bedrock/tool:*/guardrail-out)
- 대화형 빈 상태에 10개 페르소나 태그 추천 풍선말 — 클릭 즉시 전송, 페르소나별 색상 (임산부/4세 아이/캠퍼/민감성/글루텐/계절성/멤버십)
- 대화 기록 export — MD 다운로드 (Blob, 메시지별 role 헤더 + 본문 + 도구호출 부록) + PDF 다운로드 (jsPDF + html2canvas, 760px 오프스크린 → A4 페이지네이션, lazy import ~250KB)
- react-markdown v10 + remark-gfm 렌더링 (chat / insights), 공유 `MarkdownView` 컴포넌트, `.chat-markdown` 스타일 globals.css에 통합
- 홈 대시보드 11개 시나리오 카드 (A–K, 색상 구분) + Knowledge Graph 객체 5 group 서브그리드 (상거래·라이프스타일·리뷰·물류·**멤버십**)

### Added — API 엔드포인트
- `GET /api/auth/login` (Cognito Hosted UI redirect helper) + `GET /api/auth/whoami` (id_token decode → claims)
- `POST /api/search/stream` + `POST /api/insights/stream` SSE — `phase`/`delta`/`result` 이벤트. insights는 Sonnet 4.6 `converse_stream` 직접 호출 (3-section MD 답변)
- working tree에만 있던 6개 라우터를 `api/main.py`에 등록: `logistics, ops, persona_match, price, safety, substitute`

### Changed — Layout / wiring
- `516c38e`(4/28) 시점 대시보드 레이아웃 복원 — `tailwind.config.ts`의 `ink-50..950` + `accent-100..700` 팔레트 복원 + `app/layout.tsx`에 Sidebar wiring (좌 rail + 메인 + 우상단 PersonaSwitch/GuidedTour)
- 객체 탐색 collapsible inspector + breadcrumb — 속성 접기 시 그래프 폭 ~95%, 라벨별 sampling Cypher (각 15)로 Channel 1-hop이 Member-only가 아닌 Member+Product+Warehouse 모두 표시
- 객체 탐색 그래프 노드 탭 → cross-type detail 로드 (`LABEL_TO_SLUG` 매핑)
- 거래/접점 친화 라벨 — `2026-04-15 · 35,000원 · sku_xxx`로 표시 (opaque ID 대체)
- 대화형 입력 form 상단 배치 (검색·인사이트와 동일 패턴)

### Fixed
- Bedrock Converse `toolResult.content[].json` — `semantic_search` / `kb_lookup`이 list를 반환하면 ValidationException 발생 → `{items, count}`로 wrap (도구 호출만 보이고 결과 미출력 issue의 진짜 원인)
- AgentCore Memory `create_event` wire format — `actorId` (snake_case 아닌), `eventTimestamp` (UTC datetime), `payload` list of conversational blocks. 실패는 swallow하여 chat 생존
- `/api/auth/callback` Host 헤더 의존성 제거 — CloudFront `Managed-AllViewerExceptHostHeader`가 Host strip → `PUBLIC_DOMAIN` env로 redirect_uri 직접 구성
- `/api/objects/*`, `/api/ontology/*` 라우터 `main.py` 등록 누락 fix (production 404)
- API 컨테이너에 `COPY ontology /app/ontology` 추가 — `/api/ontology/standards` 빈 배열 / validation 0% 커버리지 fix
- `data/load.py` `Optional` 타입 import 누락 (PEP 563 덕에 런타임 무해, 정적 검사 fix)
- `web/lib/api-client.ts` `personaMatch`/`substitute`/`priceCompare` positional args 시그니처 매칭 + 본문 빌드
- next.config.mjs에 `typescript.ignoreBuildErrors` + `eslint.ignoreDuringBuilds` (PoC 빌드 unblock)
- 루트 layout SSG prerender — `<PersonaProvider>`로 children 감싸기

## [0.1.0] — 2026-04-28

### Added — CI / 테스트 하니스
- `.github/workflows/ci.yml` 4-job CI 파이프라인 추가 — `python-ast` (compileall), `tsc-check` 매트릭스 [web, infra-cdk], `cdk-synth` + jest 스냅샷, `pytest`. push/PR 트리거 + concurrency cancel-in-progress
- `tests/` pytest 스위트 추가 — 28 tests / <1초: 16 라우터 import smoke (`tests/test_smoke.py`) + 5 Pydantic 모델 검증 + 2 health + 5 `/api/search` 통합 (httpx.AsyncClient + boto3 import-site mock)
- `tests/conftest.py` — collection 시점에 18개 더미 env 설정 + `DEMO_PUBLIC_MODE=true` + `REQUIRE_ORIGIN_AUTH=false`로 ASGI-direct 테스트 가능
- `infra-cdk/test/stacks.test.ts` — 6 CDK 스택 Jest 스냅샷 테스트 (`Template.fromStack().toJSON()`), 결정적 테스트 컨텍스트(account `000000000000`); 7727줄 자동생성 스냅샷
- `requirements-dev.txt` — pytest, pytest-asyncio, httpx (CI 전용, 프로덕션 Docker 이미지에는 미설치)
- `tests/CLAUDE.md` — 테스트 레이아웃, conftest 계층, ASGI fixture, mock-at-import-site 규칙, 스냅샷 업데이트 흐름 문서화
- `docs/decisions/` ADR 4건 추가 — 0001 AgentCore Memory CDK AwsCustomResource, 0002 CloudTrail L1 CfnTrail + manual bucket policy, 0003 Lambda@Edge stable-ID hardcode, 0004 Cognito UserPoolClient CDK-only
- `.claude/settings.json` (프로젝트 공유) — `PreToolUse` + `PostToolUse` + `Stop` 후크 등록 + 60-entry `permissions.deny` (MCP namespace bypass, CloudTrail audit-blinding, AWS IAM 권한 상승 triad 차단)
- `.claude/hooks/scrub-secrets.sh` — Pre/PostToolUse에서 AKIA/ASIA, JWT, PEM private key, Slack token, GitHub PAT 차단
- `.claude/hooks/changelog-reminder.sh` — Stop 시점에 구조적 파일 변경(api/routers, infra-cdk/lib 등)이 있는데 CHANGELOG가 안 바뀌면 알림
- `.claude/skills/{wow-query-eval,cypher-conventions}.md` — 프로젝트 특화 skill 2종
- `.claude/agents/{code-reviewer,security-auditor}.md` — `model: sonnet` 고정, severity taxonomy + finding shape + termination phrase 명시한 `## Output format` 섹션
- 5개 모듈 `CLAUDE.md` git-tracked (api/, web/, data/, infra-cdk/, ontology/) + 루트 `CLAUDE.md`
- `.harness-eval/` 점수 history — 4회 평가 기록 (6.0/C → 5.5/D → 6.9/C → 7.9/B); README 배지 자동 갱신
- 시나리오 H 물류 네트워크 추가 — 한국 시도 choropleth 지도(`react-simple-maps` + KOSTAT 17 시도 GeoJSON), 30 거점, 76 lane, KPI 스트립, 인라인 LLM 챗 패널
- Inventory를 first-class 지식그래프 노드로 추가 — 940 row, cold-chain 인지 결정적 합성, `Inventory→Warehouse [HELD_AT]` + `Inventory→Product [OF_SKU]` 엣지
- 물류 온톨로지 클래스 추가 — Region (51), Warehouse (30), Carrier (7), Route (76), Shipment (500), Event (12) + 엣지 `LOCATED_IN`, `OPERATES`, `FULFILLED_BY`, `FROM`/`TO`, `CARRIED_BY`, `VIA`, `CONTAINS`, `AFFECTS_REGION`, `AFFECTS_CATEGORY`
- 채팅 에이전트에 물류 LLM 도구 3종 추가 — `inventory_lookup`, `nearest_warehouses` (haversine k-NN), `shortest_path` (Route 엣지 위 BFS)
- 물류 엔드포인트 추가 — `/api/logistics/{network,warehouse/...,events,status,inventory/wh/...,inventory/sku/...,nearest,shortest-path}`
- `/logistics` 우측 패널을 탭(거점·운송사 / 물류 도우미)으로 재구성 — LLM 챗을 floating에서 always-visible 인라인으로 전환
- 시나리오 G 가격·가용성 비교 추가 — 4채널 매트릭스 + 페르소나-채널 친화도 가중치
- 지식그래프 사이드바에 Manufacturer, Review 객체 탐색 타입 추가
- `/validation` 매핑 검증 리포트 추가 — INCI/FoodOn/GS1+KFDA/Loader 커버리지
- `/ops/trace` 운영 트레이스 뷰어 추가 — in-process 도구 호출 ring buffer 200건
- 우상단 PersonaSwitch 전역 위젯 추가 — 활성 페르소나를 search/chat API에 자동 주입
- 첫 방문 시 자동 노출되는 5분 가이드 투어 오버레이 추가 — 시나리오 A–G 안내
- `/api/search`의 SSE 스트리밍 변형 추가 — phase 타임라인(guardrail, embed, KNN, BM25, RRF, rerank, subgraph)
- `/api/insights`의 SSE 스트리밍 변형 추가 — Sonnet 토큰 delta + phase 타임라인(Neptune-agg, LLM, Code Interpreter, drilldown)
- 한국 식품 온톨로지 보충 — `ontology/mappings/foodon-to-korean.json` 219건 한글 별칭
- 결정적 `_assign_channels()` 합성으로 Channel→Product `AVAILABLE_IN` 엣지 적재 (CU/이마트/올리브영/마컬)
- `/api/auth/whoami`, `/api/auth/login`, `/api/auth/logout` 엔드포인트 + 사이드바 하단 로그인/아웃 위젯 추가
- 커스텀 도메인 `retail-ontology.whchoi.net` 연결 — ACM `*.whchoi.net` 인증서, Cognito 콜백 등록

### Changed
- `.claude/agents/*.yml` → `.md` 변환 + YAML frontmatter, `model: sonnet` 고정, severity taxonomy + finding shape + termination phrase 포함된 `## Output format` 섹션 추가
- `.claude/settings.local.json` allow list 244 → 75 (-69%) 컴팩션 — `tee /tmp/*-deploy*.log` 22개 → `Bash(tee /tmp/*)`, awk 1회성 9개 → `Bash(awk *)`, dig 7개 → `Bash(dig *)`, 하드코딩 ALB/CloudFront curl 17개 → `Bash(curl -*)`, `cdk deploy --require-approval never` 12개 (이미 deny 처리)
- `scripts/eval_wow_queries.py` 임계값 게이트 강화 — <85% pass-rate에서 `sys.exit(1)` (이전: <70%에서 warn-only); `.claude/commands/test-all.md`의 임계값과 일치
- 대화형 에이전트 UI 구조를 의미 검색·MD 인사이트와 통일 — 입력 폼을 최상단으로, 샘플 풍선을 폼 하단으로 이동
- 가격 비교 결과 카드 음영 계층 정리 (페이지 → 카드 → 서브카드)
- 온톨로지 관계 `Channel → Product STOCKS`를 로더 의미에 맞게 `Product → Channel AVAILABLE_IN`로 변경

### Fixed
- `neptune.open_cypher`에 `parameters`를 positional로 넘겨 발생한 priceCompare 500 오류 수정
- `insights/stream` f-string 표현식 내부 escaped 따옴표 SyntaxError 수정
- INCI 검증 false-negative 수정 — CSV `inci_name`을 slug 변환해 Neptune `inci:<slug>` ID와 동일 형식으로 비교
- GS1/KFDA 검증을 식품 도메인 카테고리만 검사하도록 필터 추가 (뷰티 brick은 식품 CSV 범위 외)
- `/ops/cost`의 `boto_session.client(...)` 호출을 `boto_session().client(...)`로 수정
- `docs/architecture.md` 124 라인 dead ADR link 수정 (존재하지 않는 `0001-single-image-two-roles.md` 참조 제거); 실제 4개 ADR 교차 링크 추가
- `docs/api-reference.md` `whoami`/`logout` 중복 블록 제거 (병합 잔재)

### Removed
- 운영 사이드바에서 비용 모니터 제거 (endpoint는 유지하되 노출하지 않음)

## [0.1.0] - 2026-04-27

### Added
- 실제 Lambda@Edge 쿠키 인증 및 Cognito 콜백 핸들러 추가
- `/ops/eval`에 30개 wow 쿼리 평가 하네스와 pass-rate 스코어보드 추가
- CloudTrail 관리 이벤트 로깅과 ALB 액세스 로그 추가
- Default-Services-Monitor에 Cost Anomaly 구독 추가
- 데모 계정 프로비저닝 스크립트와 함께 Cognito 사용자 풀 추가
- 하이브리드 검색(BM25 + KNN + Reranker)을 갖춘 Bedrock Knowledge Base 추가
- AgentCore Memory short-term, long-term 네임스페이스 추가
- 한글 폰트 matplotlib 차트를 위한 Code Interpreter 샌드박스 추가
- 시나리오 A–F(의미 검색, 채팅, 인사이트, 페르소나 매칭, 안전성, 대체재) 베이스라인 7종 + 지식그래프 객체 탐색기 추가

### Changed
- **BREAKING:** 모든 Bedrock Converse 호출의 채팅·인사이트 모델을 Haiku Lite에서 Sonnet 4.6으로 변경
- Secrets Manager 호출량 절감을 위해 origin auth secret을 5분 TTL로 캐시

### Fixed
- 리랭커 cross-region inference profile 비가용 시 fallback 처리 수정
- AOSS bulk indexing이 문서별 오류를 표면화하고 자동 생성 `_id`를 사용하도록 수정
- Edge Stack CFN dynamic reference 및 Neptune `_flatten_props` 스칼라 강제 변환 수정
- Neptune 클라이언트를 수동 SigV4 서명 대신 `boto3.neptunedata`로 변경
- JWKS 조회에 TTL 캐시 적용 및 origin 토큰을 상수 시간 비교로 수정
- Neptune IAM 액션을 `neptune-db:*` 와일드카드로 수정 (개별 액션은 403 반환)
- CloudTrail 구독을 management 이벤트 타입에 한정하도록 수정

### Security
- Origin 공유 비밀을 Secrets Manager로 회전하고 Cognito JWT는 RS256으로 검증
- AuthMiddleware를 FastAPI 메인 엔트리에 연결
- CORS 허용 목록 강화 및 비밀번호 회전 정책 문서화
- AgentCore Memory IAM을 최소 권한으로 좁히고 데모 계정 Cognito 비밀번호를 8자로 완화
- OpenSearch에서 계정 root 정책 제거 및 portable cost monitor 조회로 변경

[Unreleased]: https://github.com/whchoi98/ontology-retail/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/whchoi98/ontology-retail/releases/tag/v0.1.0
