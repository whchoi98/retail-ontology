# API Reference

All endpoints are mounted under `/api` and run on the FastAPI backend (`api/main.py`). CloudFront forwards `/api/*` to the API service via ALB; the rest goes to the Next.js web service.

Authentication: every request must carry the `id_token` cookie set by `/api/auth/callback`. Lambda@Edge enforces this for protected paths and 302-redirects unauthenticated viewers to Cognito Hosted UI.

SSE event vocabulary (shared across `/api/chat`, `/api/search/stream`, `/api/insights/stream`):

```
event: phase
data: {"name": "...", "ms": 123, "detail": "..."}

event: delta
data: {"text": "..."}

event: log
data: {"tool": "...", "input": {...}}

event: result | final | stop
data: {...}
```

## Auth

### `GET /api/auth/login`

302 redirect to Cognito Hosted UI. Used by the sidebar widget for explicit re-login.

### `GET /api/auth/callback?code=...`

OAuth code exchange; sets `id_token`, `access_token`, `refresh_token` HttpOnly cookies; redirects to `/`.

### `GET /api/auth/whoami`

Returns the active user's claims (`email`, `sub`, `username`) by decoding the `id_token` cookie. Returns 401 with `{"authenticated": false}` if no cookie is present. Drives the `SidebarAuth` widget.

### `GET /api/auth/logout`

Clears auth cookies and redirects to Cognito's hosted logout URL, which then bounces back to `/`.

## Scenarios

### `POST /api/search` (Scenario A)

Sync hybrid search with subgraph.

```json
{ "q": "임산부도 안전한 비건 토너", "top_k": 10, "persona": "p_001", "include_subgraph": true }
```

Response: `{ hits: SearchHit[], subgraph: Subgraph, query_echo: string, ranked_by: "rrf" | "rerank" }`.

`ranked_by` says which order `hits` are in. It is `rerank` only when the Bedrock reranker call succeeded; `cohere.rerank-v3` does not exist in ap-northeast-2, so the deployed demo always returns `rrf`. `q` is 1–500 characters.

`subgraph` is the one-hop neighbourhood of the top five hits (`_SUBGRAPH_HOPS = 1` in `api/routers/search.py`). Two hops reached about a thousand nodes on the demo data, through shared categories and concerns. Node ids are Neptune ids; the page finds the hit nodes by `sku_id` and draws only their links to brand, category, ingredient, nutrient, concern, trend and channel nodes.

### `POST /api/search/stream` (Scenario A)

Same input as `/api/search`. Returns SSE with phase events (`guardrail`, `embed`, `knn`, `bm25`, `rrf`, `subgraph`) followed by a `result` event with the full payload, including `ranked_by`. A `rerank` phase is emitted only when the reranker was applied.

### `POST /api/chat` (Scenario B)

```json
{ "session_id": "sess_<uuid>", "message": "임신 6개월…", "actor_id": "p_001" }
```

Returns SSE with `log` (tool calls), `delta` (token text), and `stop` (final assembled answer) events.

### `POST /api/insights` (Scenario C)

```json
{ "q": "지난 4주간 20대 여성에게 검색 빈도가 급증한 성분 Top10", "period_days": 28 }
```

Response: `{ answer_ko: string, chart_spec: ChartSpec, drill_down_subgraph: Subgraph }`. `chart_spec.data` is the trend-to-ingredient count the page draws as a bar list; `drill_down_subgraph` is always empty. `q` is 1–500 characters.

### `POST /api/insights/stream` (Scenario C)

Same input as `/api/insights`. Returns SSE with two phase events (`neptune`, `bedrock`), `delta` events for the Sonnet 5.5 token stream of `answer_ko`, and a `result` event with the full payload. The Code Interpreter is not called on this path.

### `POST /api/persona-match` (Scenario D)

```json
{ "persona_id": "p_001", "top_k": 10 }
```

Returns weighted SKU recommendations with HAS_CONCERN traversal explanations.

### `POST /api/safety-check` (Scenario E)

```json
{ "profile_id": "pregnant", "q": "토너", "domain": "beauty", "top_k": 10 }
```

Response: `{ profile_id, profile_label, profile_desc, domain, matched_concerns, safe: SafetyProductHit[], violating: SafetyProductHit[], summary_ko, subgraph }`. A product is `violating` when it has an ingredient that a matched concern avoids (`violations` lists the ingredient ids); otherwise it is `safe`. `profile_id` is optional: without it the profile is picked from `q` by keyword, then by the model. `q` is at most 400 characters, `top_k` 1–40.

`subgraph` holds the matched concerns, the listed products and the violating ingredients, with `TARGETS_CONCERN` (product to concern), `HAS_INGREDIENT` (product to violating ingredient) and `AVOIDS_INGREDIENT` (concern to ingredient) edges built from the rows the two queries already return.

### `GET /api/safety/profiles` (Scenario E)

`{ items: [{ id, label, desc }] }` — the profile buttons of the page.

### `POST /api/substitute` (Scenario F)

```json
{ "sku_id": "sku_xxx", "same_brand_ok": false, "top_k": 8 }
```

Returns same-category cross-brand alternatives with price delta.

### `POST /api/price/compare` (Scenario G)

```json
{ "q": "시카 진정 크림", "persona": "p_001", "top_k": 3 }
```

Returns top-K candidates each with a four-channel (CU / 이마트 / 올리브영 / 마컬) price/discount/stock matrix and persona-channel best-of recommendation. `q` is 1–500 characters (422 otherwise).

### Scenario H · Logistics Network

#### `GET /api/logistics/network`

Full logistics network for the Korean map view: 17 sido + 34 sigungu regions, 30 warehouses (mfr/rdc/3pl/lastmile), 7 carriers, 76 routes (lanes).

#### `GET /api/logistics/warehouse/{wh_id}`

Warehouse detail — capacity, cold-chain flag, region label, inbound/outbound routes, recent 30 shipments.

#### `GET /api/logistics/events`

12 events (seasonal/promo/disaster/strike/outage) with affected regions and categories.

#### `GET /api/logistics/status`

KPI summary: active shipments, OTD rate, avg transit hours, exception count, active events, per-carrier breakdown. Drives the KPI strip on `/logistics`.

#### `GET /api/logistics/inventory/wh/{wh_id}?limit=100`

Inventory at one warehouse (default ordered by `on_hand_pallets` desc) with `days_of_cover`, capacity, temperature.

#### `GET /api/logistics/inventory/sku/{sku_id}?limit=50`

Inventory of one SKU across all warehouses — useful for "where do we have the most stock" queries.

#### `POST /api/logistics/nearest`

```json
{ "lat": 37.566, "lng": 126.978, "limit": 8, "types": ["rdc","3pl"], "cold_only": true }
```

Haversine k-NN over warehouses with optional type and cold-chain filters.

#### `GET /api/logistics/shortest-path?from_wh_id=wh_011&to_wh_id=wh_009`

BFS shortest path over Route edges (depth ≤ 4 — sufficient for the 30-warehouse network). Returns hop-by-hop list with route_id, carrier, distance, transit hours.

## Membership / Marketing (Scenarios I·J·K)

### `GET /api/churn/dashboard?top_k=30`

Scenario I — 이탈 위험 진단. Returns:
- `summary`: total members, high-risk count (≥0.7), VIP at-risk count, blended high-risk %, avg recency
- `top_at_risk`: top N members by churn_risk DESC then ltv_krw DESC (defaults to 30, max 100)
- `tier_breakdown`: per-tier rollup (total / at_risk / avg risk / avg LTV)
- `persona_breakdown`: per-persona rollup
- `recommended_winback`: campaigns where `type='winback'` with target personas
- `subgraph`: 10 highest-risk members + their tier + persona nodes (Cytoscape contract)

### `GET /api/churn/map?persona=<id>`

시도(region)별 이탈 위험 집계 — `/churn` 페이지의 *지도 탭* 백엔드. `Member.region_id`가 부여된 회원만 대상으로 17 시도 집계 (`members`, `at_risk` 회원수, `avg_churn_risk`, `avg_ltv_krw`). `persona`로 페르소나 슬라이스로 좁힐 수 있음. 코로플레스 색은 클라이언트가 `avg_churn_risk` 정규화로 결정.

### `GET /api/churn/member/{member_id}`

Scenario I drill-down. Returns the member's RFM, last 10 transactions, last 12 touchpoints, response_rate, persona-aware winback recommendation, and a 1-hop subgraph (member + tier + persona + last 5 tx + last 5 tp).

### `GET /api/acquisition/dashboard`

Scenario J — Campaign × Channel × Persona ROI. Returns:
- `summary`: total acquisition campaigns, total cost, attributed members + LTV, blended ROI, best channel
- `campaigns`: per-acquisition-campaign ROI (cost / attributed LTV from responded touchpoints)
- `channels`: per-channel rollup (kakao / push / email / sms)
- `persona_channel_matrix`: 5×5 cells with response rate per persona × channel, used for the heatmap

Attribution model is single-touch — a touchpoint with `responded=true` counts as attribution. Multi-touch attribution would not earn its keep on a 1k-member PoC.

### `GET /api/tier-up/dashboard?top_k=25`

Scenario K — Silver→Gold lift + upgrade candidates. Returns:
- `summary`: silver / gold cohort sizes, candidates count, avg candidate LTV
- `product_lift`: top N products by per-capita Gold-rate ÷ Silver-rate, half-step Laplace smoothed
- `category_lift`: same for Categories (top 15)
- `upgrade_candidates`: Silver members with LTV ≥ 1.5M, sorted by gap-to-Gold and surfaced with churn_risk + frequency

### `GET /api/tier-up/map?persona=<id>`

시도(region)별 등급 상승 후보 분포 — `/tier-up` 페이지의 *지도 탭* 백엔드. `Member.region_id`가 부여된 회원만 대상으로 17 시도 집계 (`silver_count`, `gold_count`, `candidate_count` = Silver 중 LTV ≥ `CANDIDATE_LTV_FLOOR`(1.5M), `avg_silver_ltv_krw`, `avg_gap_to_gold_krw`). `persona`로 페르소나 슬라이스 좁힘.

## VIP Target Builder (Scenario M)

### `GET /api/vip/opportunity?persona=<id>&share_ceiling=<float>&total_floor_krw=<int>&top_k=<int>`

Wallet-share-aware "Opportunity VIP" identification. Joins three layers:
1. `(Member)-[:HAS_CATEGORY_SPEND]->(IndustryCategory)` — quarterly external spend per industry (Phase 2B).
2. `(Member)-[:MADE]->(Transaction)-[:OF_PRODUCT]->(Product)-[:IN_CATEGORY]->(Category)<-[:OVERLAPS_WITH]-(IndustryCategory)` — internal spend in the same industry, summed via the OVERLAPS_WITH bridge.
3. Persona filter via the spine-or-narrative OR pattern (ADR-0006).

Wallet-share semantics: `total_spend = our_internal + external_amt`; `our_share = our_internal / total_spend`. Returns member-industry rows where `total_spend ≥ total_floor_krw` AND `our_share ≤ share_ceiling`. Ordered by `total_spend DESC, our_share ASC` so the highest-impact growth opportunities surface first.

Returns `{summary, candidates[]}`. Each candidate exposes `our_spend_krw`, `external_spend_krw`, `total_spend_krw`, `our_share` (0..1), `untapped_krw` (= `total - our_internal`, the upside if we captured the rest), and `churn_risk` (carried through for prioritisation).

`summary.sum_untapped_krw` is the headline addressable-revenue KPI; `top_industry_id` highlights the dominant opportunity category in the current filter.

Defaults: `share_ceiling=0.3`, `total_floor_krw=500000`, `top_k=30`.

### `GET /api/vip/whale?persona=<id>&ltv_floor_krw=<int>&top_k=<int>`

Internal Whale VIP — `tier="VIP"` AND `ltv_krw ≥ ltv_floor_krw` (default 5,000,000). Persona-aware via the spine-or-narrative OR pattern. Returns `summary` (sum_ltv_krw, avg_recency_days, high_risk_count for retention prioritisation) + `candidates[]` with monetary, frequency, recency, churn_risk per Member.

Defaults: `ltv_floor_krw=5000000`, `top_k=50`.

### `GET /api/vip/loyal?persona=<id>&share_floor=<float>&total_floor_krw=<int>&top_k=<int>`

Loyal VIP — Opportunity's symmetric mirror: members where `our_share ≥ share_floor` AND `total_spend ≥ total_floor_krw` per (Member, IndustryCategory). Surfaces categories where we hold majority share — defensive marketing target.

**Defaults tuned for the synthetic distribution** (`ae4df57`): `share_floor=0.5`, `total_floor_krw=300000`. The original 0.7 / 1M defaults yielded 0 candidates because the synthetic data has median wallet share ≈ 0% and p90 ≈ 26%. The slider lets the user dial up to 0.95 for stricter "dominant share" selection.

Returns `summary.sum_protected_krw` (our_internal at risk if we lose share) + ranked candidates.

### `GET /api/vip/cross-category?persona=<id>&external_floor_krw=<int>&top_k=<int>`

Cross-category VIP — members who buy in *exactly 1 distinct internal Category* (`distinct_internal_cats=1`) AND have `external_floor_krw`+ external spend in *non-overlapping* industries. Up-sell / cross-sell candidates — tells you which industry to extend each member into.

Returns `summary.top_target_industry_ko` (most-common expansion target across the cohort) + ranked candidates with `internal_industry_ko` (our 1 category) and `target_industry_ko` (the external opportunity).

Default: `external_floor_krw=500000`, `top_k=50`.

### `GET /api/vip/trajectory?persona=<id>&growth_floor=<float>&exclude_tier_vip=<bool>&top_k=<int>`

Trajectory VIP — members whose Q1/Q0 spend growth ratio ≥ `growth_floor` (default 1.2 = +20% growth) AND `tier ≠ VIP` (so the cohort is *future* VIPs, not current ones). Joins `[:HAS_CATEGORY_SPEND {period: "2026-Q1"}]` and `{period: "2025-Q4"}` edges.

Synthetic data ships per-member growth factors: 25% strong (≥1.5×) / 35% mild (1.18×–1.54×) / 30% flat / 10% declining. At default threshold, the cohort is ~437 distinct members.

Returns `summary.avg_growth_ratio` + `top_industry_ko` (where growth concentrates) + candidates with `q0_amount_krw`, `q1_amount_krw`, `growth_ratio`.

Defaults: `growth_floor=1.2`, `exclude_tier_vip=true`, `top_k=50`.

## Coverage Map (Scenario L)

### `GET /api/coverage/dashboard?persona=<id>&dimension=<count|churn|ltv|uncov>&radius_km=<int>`

Scenario L — 회원의 시도(sido)별 분포와 Warehouse 마커를 한국 지도에 겹쳐
"내 페르소나 회원 중 N km 안에 거점이 없는 비율"이라는 단일 KPI를 노출.

Query 파라미터:
- `persona` (optional) — 페르소나 ID(`per_pregnant` 등). 미지정 시 전체 회원 1,000명 대상.
- `dimension` (default `count`) — 코로플레스 색 결정용 클라이언트 힌트 (`count` 회원 수 / `churn` 평균 이탈위험 / `ltv` 평균 LTV / `uncov` 미도달 비율). 응답에는 4개 차원 원본 수치가 모두 들어 있어 토글 시 재호출 불필요.
- `radius_km` (default 80, range 10–300) — 도달권 임계.

응답:
- `summary`: total_members, covered_members, uncovered_members, coverage_pct, top_uncovered_region_*, persona meta
- `regions[]`: 17 시도 각각에 대해 region_code, name_ko, lat/lng, members, avg_churn_risk, avg_ltv_krw, tier_mix, nearest_warehouse_id/_km, covered
- `warehouses[]`: warehouse_id, name_ko, type, region_code, lat/lng

Coverage 판정은 시도 centroid → 가장 가까운 Warehouse haversine 거리 ≤ `radius_km`. Region centroid는 그래프 측 `r.lat`/`r.lng`가 있으면 사용, 없으면 in-code fallback dict (logistics-load 갭에 견고).

선행 조건: PR1에서 추가된 `Member.region_id` + `(Member)-[:LIVES_IN]->(Region)` 엣지가 적재되어 있어야 함. 없으면 전체 회원이 0명으로 집계됨.

## Knowledge Graph Object Explorer

### `GET /api/objects/{type}?limit=30`

Type slugs: `product`, `ingredient`, `concern`, `trend`, `brand`, `category`, `persona`, `channel`, `manufacturer`, `review`, `member`, `tier`, `campaign`, `transaction`, `touchpoint`.

Returns ranked list (per-type ordering — products by ingredient count, manufacturers by SKU count, reviews by helpful_count, etc.).

### `GET /api/objects/{type}/{id}`

Returns a single object's full properties + 1-hop subgraph (capped at 60 neighbors for high-fanout types like Channel).

## Ontology

### `GET /api/ontology/schema`

Returns the 25 classes as `{label, ko, domain}` (`domain` is one of `catalog`, `standards`, `shopper`, `membership`, `logistics`), the 40 relations, live Neptune node/edge counts and the applied standards. Colours and node shapes are not in the response: the web derives them from the domain in `web/lib/ontology-meta.ts`. The `/schema` page draws its graph from that registry and uses this endpoint for the live counts, falling back to the dataset counts when it fails.

### `GET /api/ontology/properties`

The declared schema: `ontology/registry.py` joined with `data/schemas.py`. It reads no database.

- `class_count`, `property_count`, `relation_type_count`, `relation_count`, `entry_count`
- `classes[]`: `label`, `ko`, `domain`, `entry`, `loaded` (false: declared, the loader writes no node), `key`, `name_field`, `source`, `fields[]` — `name`, `type`, `values` (an enumerated field), `required`, `default`, `identifier`, `storage` (`node`, `node_joined`, `edge`, `dropped`), `added_by_loader`, `note`, `refs[]` (`rel`, `target`, `outgoing`, `loaded`)
- `relations[]`: `rel`, `sources`, `targets`, `props`, `loaded`, `pairs[]` — `source`, `target`, and either `record` + `field` (the field that holds the other end's id) or `derived` (how the loader makes it)

### `GET /api/ontology/standards`

Lists bundled mapping CSVs (`gs1-gpc-to-kfda-food.csv`, `inci-to-korean.csv`) with row counts.

### `GET /api/ontology/standards/{filename}?limit=500`

Returns columns + rows of the given CSV for the table browser.

### `GET /api/ontology/validation`

Coverage report — runs four checks (INCI, FoodOn, GS1↔KFDA, Channel-loader) and returns per-check `expected/covered/missing/severity` payload.

## Definitions (ADR-0019)

Competency questions and metrics are stored documents; rules are code. Every query here runs through the read-only gateway (`api/services/cypher_guard.py`): at most 100 rows and 32 kB.

Shared answers: `404 {detail: {message}}`; `422 {detail: {problems: [...]}}` when a definition is not a plain read, names something the ontology does not declare, or breaks a workflow rule; `409 {detail: {message, current_version}}` when someone else saved first; `403 {detail: {message}}` when the caller does not own the definition; `503 {detail: {message}}` when the document store stopped answering (nothing was written). List responses carry `store: "postgres" | "memory"`; a memory store is per task and lost on restart.

`check` on a metric, a competency question and a suggestion is the static registry check: `ok`, `empty`, `read_only`, `blocked_clause`, `labels`, `rels`, `params`, `unknown_labels`, `unknown_rels`, `bad_patterns`, `unknown_props`, `unknown_rel_props`, `not_loaded`.

### `GET /api/metrics`

`{metrics, count, store}`. A metric: `id`, `name`, `description`, `unit`, `cypher`, `params[]` (`name`, `type` of `string | integer | number`, `required`, `default`, `description`, `example`), `keywords`, `version`, `owner`, `builtin`, `created_at`, `updated_at`, `check`.

### `POST /api/metrics`

Body: `id` (`^[a-z][a-z0-9_]{2,47}$`), `name` (1–80), `description` (≤500), `unit` (≤40), `cypher` (1–4000), `params` (≤8), `keywords` (≤12, each ≤40). 201 with the stored metric. The declared params must be exactly the `$params` the query uses.

### `POST /api/metrics/validate`

Same body without `id`. `{ok, problems, check}`; nothing is stored.

### `GET | PUT | DELETE /api/metrics/{metric_id}`

`PUT` takes the body of `POST` without `id`, plus `version` (the version the edit started from). `DELETE` answers `{deleted: true}`; a built-in metric cannot be deleted.

### `POST /api/metrics/{metric_id}/run`

Body: `{params: {name: value}}` (≤8). Returns `metric_id`, `name`, `unit`, `version`, `params` (as bound), `columns`, `rows`, `row_count`, `status`. `status` is `ok` (plus `truncated`, `latency_ms`), `graph_unavailable` (plus `note`; no figure was computed) or `query_error` (plus `error`). A missing or mistyped parameter is a 422.

### `GET /api/cq`

`{cqs, count, store}`. A competency question: `id` (`CQ-NNNN`), `question`, `role` (`md | marketing | logistics | safety | data`), `cypher`, `params`, `expectation` (`kind` of `min_rows | max_rows | contains`, `value`, `text`), `gaps`, `status` (`draft | review | approved | retired`), `version`, `owner`, `builtin`, `comments[]`, `runs[]` (newest first, at most 20), `last_run`, `check`.

### `POST /api/cq`

Body: `question` (1–500), `role`, `cypher` (≤4000, may be empty), `params` (≤8), `expectation`, `gaps` (≤12, each ≤80). 201; the id is allocated by the API.

### `POST /api/cq/suggest`

Body: `{question (1–500), role}`. Returns `source` (`model` or `rules`), `guardrail_blocked`, `classes[]` (`label`, `ko`, `domain`, `entry`, `loaded`, `reason`), `relations[]` (`src`, `rel`, `dst`), `entry_class`, `gaps`, `cypher` (a draft), `params`, `check`. Nothing is stored. `source: "rules"` means the keyword route answered: the model failed, took longer than 25 s, replied twice without the tool call, or the guardrail stepped in or could not be asked.

### `GET /api/cq/coverage`

`cq_count`, `classes[]` and `relations[]` with the ids of the questions that exercise each (`cqs`), `gaps[]` (`name`, `cqs`), `classes_covered`, `classes_total`, `relations_covered`, `relations_total`. Retired questions are not counted.

### `POST /api/cq/run-all`

Verifies every question that is not retired. `{total, pass, fail, skipped, error, cqs}`.

### `GET | PUT | DELETE /api/cq/{cq_id}`

`PUT` takes the body of `POST` plus `version`. Changing the query, params or expectation drops the run history; an approved question whose query changed returns to `review`.

### `POST /api/cq/{cq_id}/status`

Body: `{to, note (≤300)}`. Allowed: `draft` to `review` or `retired`; `review` to `approved`, `draft` or `retired`; `approved` to `review` or `retired`; `retired` to `draft`. `review` and `approved` need a query; `approved` also needs a passing registry check and a last run that did not fail.

### `POST /api/cq/{cq_id}/comments`

Body: `{text (1–1000)}`. Returns the question; at most 200 comments are kept.

### `POST /api/cq/{cq_id}/run`

Verifies one question and stores the run. A run: `at`, `by`, `status` (`pass | fail | skipped | error`), `stage` (`ontology` or `data`), `detail`, and for a run that reached the graph `row_count`, `latency_ms`, `sample` (≤3 rows). `skipped` means nothing could be concluded (no query, or the graph did not answer); it is not a pass.

### `GET /api/rules`

`{rules, count, last_run}`. A rule: `id`, `kind` (`range | cardinality | schema | custom`), `title`, `severity` (`violation | warning`), `labels`, `rels`, `cypher`, `sparql`, `shacl`. Only `cypher` runs; the other two are renderings and are null for the schema and business rules. `last_run` is this task's most recent run within 10 minutes, or null.

### `POST /api/rules/run`

Runs all 68 rules. `graph` (`neptune` or `unavailable`), `ran_at` (Unix seconds), `total`, `pass`, `fail`, `warn`, `skipped`, `error`, `results[]` — `rule_id`, `status`, `violations` (capped at 50, `more` says the cap was hit), `sample` (≤10 rows), `detail`, `latency_ms`. With `graph: "unavailable"` every rule is `skipped`: nothing was checked.

## Operations

### `GET /api/ops/resources`

State of the ECS services, the Neptune and Aurora clusters, the OpenSearch Serverless collection, the CloudFront distribution and the Cognito user pool, plus the models the API is configured to call (ADR-0020). Each group answers on its own: one that could not be read carries `error` (`access_denied | not_configured | not_found | unreachable | error`) and empty fields, and the request is still a 200. Read at most once per 30 s per task (`checked_at`, `cache_ttl_s`). Names and states only: no ARN, no endpoint.

### `GET /api/ops/stores`

What the three data stores hold: node counts per class and edge counts per relationship type in the graph, document kinds and the vector field of the search index with a few sample documents, definitions per kind in the document store with competency questions per status. Same rules as `/api/ops/resources`; a figure that was not read is null, never zero.

### `GET /api/ops/ingest`

Neptune node/edge counts by label + OpenSearch document count.

### `GET /api/ops/guardrail?minutes=60&limit=40`

Recent CloudWatch log events tagged with `guardrail`.

### `GET /api/ops/memory?session_id=<id>&top_k=30`

AgentCore Memory short-term events for a given session, or empty snapshot keyed to the configured memory store if no session is provided.

### `GET /api/ops/eval?run=true|false`

30-query wow-search evaluation. Returns pass-rate and per-query result. `run=true` invokes a fresh batch (~30s); `run=false` returns the cached run (10-minute TTL).

### `GET /api/ops/trace?limit=50&session_id=<optional>`

In-process tool-call ring buffer (200 entries per API instance). Optional `session_id` filter.

### `GET /api/ops/cost?days=7`

Cost Explorer daily spend split by Bedrock / Neptune / OpenSearch with sparkline points. Returns an empty-shell + note if Cost Explorer is unavailable.

## Persona

### `GET /api/personas?limit=50&segment_eligible=<bool>`

Persona listing for client pickers.

- Default (`segment_eligible=false` or omitted) — returns all 45 personas (40 narrative `psn_*` + 5 spine `per_*`). Used by `/match` (scenario D).
- `segment_eligible=true` — returns only personas that yield non-zero Members on segment-scenario filters: `is_spine=true` OR has outgoing `(p)-[:DERIVED_FROM]->(:Persona)` edge. ~14 items. Used by the global PersonaSwitch widget so the picker hides personas that would always return 0 on Coverage / Churn /map / Tier-up /map.

Each item exposes `is_spine` (boolean), `is_bridged` (boolean), `bridge_targets[]` (which spine IDs this narrative bridges to), `concern_count`, plus standard fields. See [ADR-0005](decisions/0005-narrative-spine-keyword-bridge.md) and [ADR-0006](decisions/0006-persona-spine-coexistence.md) for the bifurcated persona model.

## Health

### `GET /healthz`

Always-200 liveness probe consumed by ALB target-group health checks.
