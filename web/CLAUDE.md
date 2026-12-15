# web/CLAUDE.md — Next.js 14 frontend

## Role

Scenario UIs (A–M), knowledge-graph object explorer, ontology meta views (schema, competency questions, metric store, rules, standards, validation), operations console, plus a `/codegraph` meta page embedding the graphify-generated AST graph. App Router + standalone build for ECS Fargate ARM64. Auth is enforced upstream by Lambda@Edge — pages assume `id_token` cookie is already present and valid.

## Layout

- `app/layout.tsx` — the only layout. Sidebar, then `main` with the guide button and the persona switch floating over the right end of the page header row. The `(shopper)` and `(md)` route groups have no layout of their own (they only group `search`, `chat` and `insights`).
- `app/(shopper)/{search,chat}`, `app/(md)/insights`, `app/{match,safety,substitute,price,logistics,churn,acquisition,tier-up,coverage,vip}/` — scenarios A–M.
- `app/objects/[type]/` — object explorer: list, graph and inspector panes for the 22 classes that have a slug (20 in the navigation, `shipment` and `inventory` by URL or neighbour tap). Canvas node ids are business keys (`sku_id`, `concern_id`, …) so a tap fetches detail directly.
- `app/{schema,standards,validation}/` — ontology meta views. `/schema` has three tabs: the class graph, 「클래스와 속성」 and 「관계」; the last two read the declared schema (`GET /api/ontology/properties`) through `components/SchemaViews.tsx`.
- `app/{cq,metrics,rules}/` — the definition pages (ADR-0019): competency questions (register, suggestion, verification runs, review, ontology coverage), the metric store (definition, ontology check, run) and the 68 ontology rules (run on openCypher, shown also as SPARQL and SHACL where a rule has them). Their parts live in `components/{cq,metrics,rules}/`.
- `app/ops/[area]/` — operations console (ingest, guardrail, memory, eval, trace). `app/ops/{architecture,resources,stores}/` — the architecture map with its request flows, the state the AWS resources report, and what the three stores hold (ADR-0020); parts in `components/ops/`. `app/codegraph/` — iframe around `public/codegraph/graph.html`.
- `components/` — `Sidebar`, `SidebarAuth`, `PersonaSwitch`, `GuidedTour`, `CompanyLogo`, `PageHeader`, `KpiStrip`, `MarkdownView`, `LogisticsChatPanel`. Shared by the definition pages: `OntologyCheck` (what a saved query names against the registry, plus `ProblemList` for refused saves), `StoreNotice` (the warning shown while definitions are kept in API task memory), `SchemaViews` (`FieldList`, `ClassTables`, `RelationTable`).
- `components/graph/` — `CytoscapeView` (instance graph), `SchemaGraph` (class graph), `DomainGlyph` (the legend mark).
- `components/map/KoreaMapView.tsx` — react-simple-maps + d3-geo over `public/korea-provinces.json` (KOSTAT 17 sido). Also exports `ScaleLegend`, `MarkerLegend`, `MarkerGlyph`, `fillFor`.
- `lib/ontology-meta.ts` — **the web registry of the ontology**: 25 classes (Korean name, description, icon, count, slug, domain, `nav`), five domains (colour + node shape) and 40 relations. Sidebar, home, object explorer, schema page and both graphs read it; nothing else declares a class.
- `lib/api-client.ts` — typed REST + SSE client, one function per endpoint. Response types mirror the router Pydantic models — update both sides together.
- `lib/http.ts` — JSON requests that fail with a typed `ApiError` (status, `problems` from a 422, `currentVersion` from a 409). `lib/definitions-client.ts` (metrics, competency questions, rules, declared schema) and `lib/ops-client.ts` (`/ops/resources`, `/ops/stores`) are built on it. `failureOf(e)` turns an error into `{ message, problems, conflict, storeDown }` for a page to show.
- `lib/architecture-flow.json` + `lib/architecture-flow.ts` — the components, lines, zones and flows of `/ops/architecture` as data; `components/ops/ArchitectureFlow.tsx` only draws them and `tests/test_architecture_flow.py` checks them.
- `lib/use-agent-chat.ts` — `/api/chat` stream state for the chat page and the logistics panel (`send`, `stop`, `reset`, phases, tool log). `lib/chat-export.ts` — Markdown and PDF export.
- `lib/use-latest-request.ts` — latest-request-wins token for non-streaming fetches. `lib/input-limits.ts` — `maxLength` constants. `lib/format.ts` — number formatting. `lib/graph-layout.ts` — graph layout helpers. `lib/persona-context.tsx` — active persona, localStorage-backed.

## Design system

Applied 2026-12-13 with unslop by Damir Sokolovsky (@heydamir), CC BY 4.0. Direction: calm, exact, shelf-tidy; the chrome stays grey and the hue goes to the knowledge graph and the Korea map.

- **Tokens** (`tailwind.config.ts`, mirrored as CSS variables in `app/globals.css`): one graphite `ink` ramp (975 sidebar and canvas, 950 page, 900 card, 800 raised, 700 hairline; text 100 / 400 / 500), one `accent` (selection, links, focus ring — never a surface or a button fill), `ok` / `warn` / `bad` only where colour carries a state. `theme.colors` **replaces** the Tailwind palette, so `text-emerald-400` compiles to nothing.
- **Type**: IBM Plex Sans KR + IBM Plex Mono via `next/font`, weights 400 and 500. Sentence case, no uppercase tracking, no italic. Sizes from the Tailwind scale plus `text-2xs` (11px); no arbitrary `text-[13px]`.
- **Component classes** (`globals.css`): `btn` (+ `btn-sm`, `btn-primary`, `btn-secondary`, `btn-ghost`, `btn-danger`), `field` (+ `field-sm`), `card`, `label`, `tag`, `sku-tag`, `badge` (+ `-ok`, `-warn`, `-bad`), `chip` (+ `chip-inline`), `seg`, `notice` (+ `-warn`, `-bad`), `table` (+ `.num`), `meter`, `live-dot`, `pop-in`, `graph-box`. Use these before writing utilities; table cells are matched with `:where()` so a utility on a `td` still wins.
- **`sku-tag`** is the signature detail: a mono chip with a five-bar barcode mark. Only entity ids and standard codes (`sku_id`, `member_id`, INCI, GS1 GPC, KFDA) get it. Counts and plain meta are mono text.
- **Page header**: every page renders one `<PageHeader code title meta>` (56px). `title` is the sidebar label, `meta` is one mono line naming what the page runs on. The root layout floats the guide and persona switch over its right end (`pr-[22rem]` is reserved), so do not add a second bar.
- **Graph encoding**: a node's colour and shape come from its domain in `ontology-meta.ts` (catalog round-rectangle, standards hexagon, shopper triangle, membership ellipse, logistics diamond), so the five domains stay apart without relying on hue. `CytoscapeView` takes `graph`, `anchorIds`, `onNodeTap(id, label)`, `height`, `detail`, `hint`, `legendBy`. `anchorIds` are canvas node ids: the object explorer's are business keys, but subgraphs built by `neptune.subgraph_for_skus` (search) carry Neptune ids, so find the anchor nodes by property (`sku_id`, `member_id`) and pass their `data.id`.
- **Graph labels**: a node shows its name (`NAME_KEYS`), else a readable form of its business key (`KEY_BY_CLASS`; `inci:titanium-dioxide` reads "Titanium Dioxide"), else a shortened id. In the stacked layout a label is cut to two lines at spaces (`cellLabel`), because cytoscape cannot limit the line count. Do not ask cytoscape for a bounding box inside `arrange()` before the label classes are set: it caches label bounds and the centre label is drawn clipped.
- **Map encoding**: region fill is one sequential scale (`scale: 'value' | 'risk'`), markers are neutral and differ by shape (manufacturer square, RDC circle, 3PL diamond, last-mile small circle; cold chain hollow), highlighted lanes are the lightest lines. Selection is a light outline. An empty region is one step lighter than a hairline and region borders are the card colour, so the land reads against the card. The projection constants in `KoreaMapView.tsx` are fitted to the bounds of `public/korea-provinces.json` (백령도 to 울릉도); recompute them if that file changes.
- **Motion**: `transition-colors` and friends only, no `transition-all`, no `animate-*`. `live-dot` marks a stream that is running; `pop-in` is the one entrance.
- **Enforcement**: `python3 scripts/check_web_design_tokens.py` (also `tests/test_web_design_tokens.py`) fails on stock palette classes, gradients, uppercase or tracking, weights above medium, italic, catch-all transitions, `animate-*`, arbitrary text sizes, `dark:` and emoji in `app/`, `components/` and `lib/`.

## Conventions

- **Requests**: a newer request replaces an older one. Streams hold an `AbortController` and abort the previous run; plain fetches use `useLatestRequest()` and drop a late answer. A running stream shows a 「중단」 button in place of submit (give the two buttons different `key`s so focus does not jump).
- **Input limits**: every text input that reaches the API has `maxLength` from `lib/input-limits.ts` (the metric and competency-question fields included). `tests/test_web_input_limits.py` checks each constant against the Pydantic `max_length` and that some page uses it.
- **Definition pages** (`/cq`, `/metrics`, `/rules`): a meta page has no letter, so `<PageHeader title meta>` without `code`. A refused save (422) lists the API's `problems` under the page's own title; a stale save (409) offers 「다시 불러오기」 and says the draft is dropped; a store outage (503) says nothing was saved. An edit sends the `version` it opened with. A run the graph could not answer reads 「검증하지 못함」 or 「건너뜀」 and is never counted as a pass. On `/metrics` the read view and the edit form are separate; on `/cq` opening another question with unsaved changes asks first.
- **States**: an error is `notice notice-bad` with a 「다시 시도」 button; an empty result says so in words. A stream that ends without its `result` or `stop` event is an error, not an empty answer.
- **Persona**: `useActivePersona()` returns `{ active, setActive, ownSwitches }`. The context follows `storage` events from other tabs; `ownSwitches` counts only switches made in this tab. The switch lists spine personas and the narratives bridged to them (`segment_eligible`). It reaches the API from price, the churn and tier-up maps, coverage, VIP and the logistics chat panel (as `actor_id`); search and the main chat page do not send it. `/match` loads its own 40-narrative list.
- **Chat**: each `/api/chat` call sends the current message only. Earlier turns live in AgentCore Memory and reach the model through the `memory_recall` tool, so do not describe the chat as carrying the conversation.
- **Text wrapping**: `body` has `word-break: keep-all`, so Korean wraps at spaces. A numeric table cell (`.num`) never wraps; put a unit in the same cell as its number. `sku-tag` is an inline-block that ends in "…" when its box is narrower than the id.
- **Sidebar**: the list scrolls its active row into view on navigation and again when the account block below it changes height.
- **Copy**: Korean, sentence case, no exclamation marks, no trailing period on labels. A figure says what it counts; text that the page cannot verify (uptime, "정상 동작 중", model versions it does not read) is left out.
- **Markdown**: chat and insights answers go through `MarkdownView` (`react-markdown` v10 + `remark-gfm`) under `.chat-markdown`; links open in a new tab.
- **SSE**: `api.streamSSE<T>` or the scenario wrappers (`api.searchStream`, `api.insightsStream`, `api.chatStream`).
- **Sample chips**: `onClick={() => { setQ(s); run(s); }}` — pass the value to the runner, do not rely on state set then call.
- **Logo**: `CompanyLogo` cycles the presets in `public/logos/` on click (localStorage `ontology-retail.company-logo`); default via `NEXT_PUBLIC_DEFAULT_LOGO_PRESET`. See [public/logos/README.md](public/logos/README.md).

## Adding a new scenario

1. Create `app/<slug>/page.tsx` (`'use client'`) starting with `<PageHeader code="N" title="…" meta="…" />`.
2. Add the API client function and types in `lib/api-client.ts`; add an input limit to `lib/input-limits.ts` if the page has a text input.
3. Add the sidebar entry in `components/Sidebar.tsx`, the home card in `app/page.tsx` and a step in `components/GuidedTour.tsx`. Scenarios have no colour of their own; the letter code is the identifier.
4. Run the checks below.

## Adding a class

Add one row to `CLASSES` (and its relations to `RELATIONS`) in `lib/ontology-meta.ts`, then the API side: a `NodeSpec` (and its `EdgeSpec`s) in `ontology/registry.py`, which `_CLASSES` / `_RELATIONS` in `api/routers/ontology.py` are read from, and `_TYPE_REGISTRY` in `api/routers/objects.py`. `tests/test_ontology_registry.py` compares the two.

## Checks

```bash
cd web && npx tsc --noEmit                        # next build type-checks too
python3 scripts/check_web_design_tokens.py        # from the repo root; must print 0 finding(s)
cd web && npx next build                          # not while `next dev` is using .next
```

The image installs only what `package-lock.json` lists (`.dockerignore` keeps the host `node_modules` out), so every import must be a declared dependency. The repo has no ESLint config.
