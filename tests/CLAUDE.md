# tests/CLAUDE.md — pytest suite

## Role

Offline test surface for the FastAPI backend and for the contracts between the web, the API, the loader and the ontology registry. Four layers:

- **Smoke** (`tests/test_smoke.py`) — every router under `api.routers.*` and the `api.main` app must import cleanly. Catches f-string SyntaxErrors, circular imports, missing `router` exports.
- **Integration** (`tests/api/`) — Pydantic model validation + ASGI-level endpoint tests with `httpx.AsyncClient` and boto3-touching service functions mocked at the import-site. No real AWS calls.
- **Repo contracts** (`tests/test_bedrock_contract.py`, `test_ontology_registry.py`, `test_graph_contract.py`, `test_architecture_flow.py`, `test_web_design_tokens.py`, `test_web_input_limits.py`) — read source files (Python AST, the TypeScript registry, tsx pages, the architecture map) and fail when two sides that must agree drift apart. They need no Node toolchain.
- **Definitions** (`test_cypher_guard.py`, `test_cypher_refs.py`, `test_store.py`, `test_metrics.py`, `test_cq.py`, `test_cq_suggest.py`, `test_rules.py`, `test_ontology_schema.py`) — the read-only gateway, the document store, the metric store, competency questions, the 68 rules and the declared schema (ADR-0019). The graph is a fake client or the loader replay in `loader_graph.py`; the model is a mock.

CDK snapshot tests live separately under `infra-cdk/test/` (Jest), not here.

## Layout

- `conftest.py` — sets dummy env vars (`AWS_REGION`, `NEPTUNE_ENDPOINT`, `OPENSEARCH_*`, `BEDROCK_*`, `AGENTCORE_MEMORY_ID`, S3 buckets, `ONTOLOGY_*`, `COGNITO_USER_POOL_CLIENT_ID`, `PUBLIC_DOMAIN`, the Aurora secret) so `api.config.Settings()` validates. Also sets `DEMO_PUBLIC_MODE=true` and `REQUIRE_ORIGIN_AUTH=false` to bypass auth middleware, and `DOC_STORE_BACKEND=memory` so no test looks for a database. The `fresh_store` fixture gives one test an empty in-process document store; the metric and CQ services seed it on first use.
- `loader_graph.py` — not a test: replays the statements of `data/load.py` into an in-memory graph. A statement of a shape it does not know raises `UnknownStatement`, so a loader change fails the replay instead of dropping edges.
- `test_smoke.py` — 24 tests: parametrized router import (22 routers; `metrics`, `cq` and `rules` came with ADR-0019) + `api.main.app` instantiation + `get_settings()`.
- `api/conftest.py` — async `client` fixture using `httpx.ASGITransport` (no port binding, no real network).
- `api/test_models.py` — Pydantic validation for `SearchRequest` / `SearchResponse` (required fields, bounds, defaults).
- `api/test_health.py` — `/healthz` returns 200; unknown route 404.
- `api/test_search_integration.py` — `/api/search` 422 on bad payload; happy path with mocked `hybrid_search` + `subgraph_for_skus` (called with `hops=1`); subgraph failure isolation (200 with `_error`, not 500).
- `api/test_safety_integration.py` — `/api/safety-check` with two mocked Cypher results: the subgraph holds the concern, the products and the violating ingredient, joined by `TARGETS_CONCERN`, `HAS_INGREDIENT` and `AVOIDS_INGREDIENT` edges.
- `test_service_units.py` — pure functions without AWS: `data.load._flatten_props`, `data.load._load_standards` (MATCH-only statements, Korean category names, ingredient ids in loader form; `neptune_cypher` patched), `_rrf_merge`, agent tool dispatch.
- `api/test_auth_middleware.py` — fail-closed defaults (unset `DEMO_PUBLIC_MODE` enforces JWT, unset `REQUIRE_ORIGIN_AUTH` enforces the origin header), 401 (not 500) for missing/malformed tokens, 503 on JWKS outage, and memory `actor_id` bound to the verified `sub` on `/chat` + `/ops/memory` (claim kept in demo mode).
- `api/test_chat_price_integration.py` — chat SSE always ends with `stop` even when the agent raises; `/api/price/compare` returns each SKU once and answers 422 to an empty or over-long `q` without calling search.
- `api/test_ingest_integration.py` — PDF ingest size cap (HEAD before read), `%PDF-` check, extracted-ID validation.
- `test_bedrock_contract.py` — AST scan of every Converse call site (no `temperature`/`topP`, no forced `toolChoice`), `converse_params` (effort sent for Sonnet 5.5 and Haiku 5.5, omitted for Haiku 4.5), agent memory loop (caller-scoped recall, JSON-safe tool results), a scan of `api`, `data`, `scripts`, `infra-cdk/lib` and `.env.example` that allows only the two 5.5 global profile ids (`ALLOWED_CLAUDE_IDS`), the model defaults, and the `rag_answer` request shape (lite profile id passed as `modelArn` unwrapped).
- `test_ontology_registry.py` — parses `web/lib/ontology-meta.ts` and compares it with the API: slugs vs `_TYPE_REGISTRY`, classes / Korean names / domains vs `_CLASSES`, relations vs `_RELATIONS`, no `color` on the API side, domain colour and shape uniqueness, `nav` flags vs the allow-lists (`SCHEMA_ONLY`, `HIDDEN_FROM_NAV`), Sidebar and home using `NAV_CLASSES` with no literal `/objects/<slug>`, every queried relationship created by the loader, and class counts vs `data/output/` (skips when absent; `UNCOUNTED` lists classes without a file).
- `test_web_design_tokens.py` — runs `scripts/check_web_design_tokens.py` over `web/app`, `web/components`, `web/lib` and expects no finding; self-tests that each of the eleven rules still matches (palette colour, gradient, uppercase or tracked label, weight above medium, italic, catch-all transition, looping animation, arbitrary text size, `dark:`, the `Sparkles` icon, emoji) and that token classes pass; checks that `theme.colors` (not `theme.extend.colors`) holds the palette.
- `test_web_input_limits.py` — each constant in `web/lib/input-limits.ts` equals the Pydantic `max_length` of its request model (chat, search, insights, safety, price, metrics, competency questions) and is used as a `maxLength={…}` in some tsx file; the CQ suggestion question shares the CQ question limit.
- `test_cypher_guard.py` — the read-only gateway: write clauses, `CALL` (procedures and subqueries), `LOAD CSV`, `EXPLAIN` / `PROFILE`, a clause split by a comment, a backtick-quoted procedure namespace and a `\u` escape are refused, and a clause keyword inside a string literal is refused by design (values belong in parameters); the row cap and the truncation mark; the registry check (`analyze`); one attempt with short timeouts. Every way around the check that was thought of has a test, because the API task role can write to Neptune.
- `test_cypher_refs.py` — `ontology/cypher_refs.py`: the labels, relationship types, patterns, properties and parameters a query names, read without a parser.
- `test_graph_contract.py` — collects every Cypher string under `api/` by AST (literals, f-strings, concatenations) and holds it against `ontology/registry.py`: declared labels and relationship types, declared directions, properties the loader writes. The seeded metrics, the seeded competency questions and the rules get the same check.
- `test_ontology_schema.py` — `GET /api/ontology/properties`: runs the real loader (with `neptune_cypher` patched) over one generated record per class and compares what reached the graph with the storage the document states (`node`, `node_joined`, `edge`, `dropped`).
- `test_store.py` — one contract for the two document-store backends: ids, versions, a stale save refused, seeding once per seed version. The PostgreSQL half runs only with `DOC_STORE_TEST_DSN` (6 tests skip without it).
- `test_metrics.py`, `test_cq.py`, `test_cq_suggest.py` — metric definitions (only the stored Cypher runs, parameters typed and bounded, the agent tools get no Cypher); competency questions (status workflow, verification against the expectation, comments, coverage); suggestion (the model route and the keyword route return the same shape, and neither returns a name the registry does not declare).
- `test_rules.py` — each of the 68 rules three ways: its Cypher passes the gateway and the registry check, its in-memory form catches a planted violation, and the rule is held against the loader replay of the generated dataset. Also `ontology/shapes.ttl` is what `python -m ontology.build_shacl` writes, and a graph that cannot be reached gives 68 `skipped`, never a pass.
- `test_architecture_flow.py` — `web/lib/architecture-flow.json` checked like data: structure (every line, flow and step names declared components), geometry (no overlap, right-angled lines that end on their components), copy (files, pages and API routes exist) and the limits a step quotes read from the code that enforces them.
- `api/test_definitions_integration.py` — the HTTP surface of `/api/metrics`, `/api/cq`, `/api/rules` and `/api/ontology/properties`, including what `web/lib/http.ts` reads from a failed save: 422 `problems`, 409 `current_version`, 403 `message`.
- `api/test_ops_resources.py`, `api/test_ops_stores.py` — `GET /api/ops/resources` and `GET /api/ops/stores` with every AWS client mocked: each group answers on its own, a figure that was not read is null and never zero, no ARN, endpoint, origin header or vector leaves the API, one deadline, results kept for 30 s (ADR-0020).
- `api/test_chat_integration.py`, `api/test_insights_integration.py`, `api/test_persona_match_integration.py` — the chat stream, the insights stream and persona match with their services mocked.

## Conventions

- **Env defaults at root conftest, not at fixture time**. Pydantic Settings reads the env on first import — `os.environ.setdefault(...)` at the top of `tests/conftest.py` runs before any `api.*` import during pytest collection.
- **Mock at the import-site**, not the source. `api.routers.search` does `from api.services import search`, so the test patches `api.routers.search.search.hybrid_search`, not `api.services.search.hybrid_search`. Patching the source module leaves the router holding a stale reference.
- **`httpx.AsyncClient(transport=ASGITransport(app))`** — no port binding, no uvicorn process, async by default. Matches FastAPI's modern test pattern. Don't use `TestClient` (sync wrapper) for new tests.
- **Filename suffix `_integration` for HTTP-layer tests** — satisfies the harness-eval `prod-e2e-tests` glob (`tests/**/*{e2e,integration,integ}*`) and signals to readers that the test exercises the full app stack.
- **Run from project root**, not from `tests/` — pytest discovers `conftest.py` upward from the test file, but `import api.routers.search` only resolves when CWD is the project root.

## Running

```bash
# Install dev deps (one-time)
pip install -r api/requirements.txt -r requirements-dev.txt

# Run all tests (799; 6 skip without DOC_STORE_TEST_DSN)
pytest tests -q

# Include the PostgreSQL store contract (any empty database will do)
DOC_STORE_TEST_DSN=postgresql://postgres:<password>@127.0.0.1:5432/postgres pytest tests/test_store.py -q

# On this dev host the system python3 has no API deps; use the repo venv
.venv/bin/python -m pytest tests -q

# Run a specific subset
pytest tests/test_smoke.py -q
pytest tests/api/test_search_integration.py -q

# Run with verbose failure output
pytest tests -v --tb=short
```

CI runs `pytest tests -q` as the fourth job in `.github/workflows/ci.yml` after `python-ast`, `tsc-check`, and `cdk-synth+jest`. Local pre-commit doesn't run pytest yet (gap noted by harness-eval design-evaluator) — opt in manually via the test-all.md command or just run pytest before pushing.

## Adding a new test

1. **Pydantic model test**: drop into `tests/api/test_models.py`. Construct with valid data; assert defaults and validation errors. No fixtures needed.
2. **Endpoint integration test**: create `tests/api/test_<router>_integration.py`. Use the `client` fixture from `api/conftest.py`. Patch service-layer calls at `api.routers.<router>.<service>.<func>`. Test 422 on bad payload + happy path + at least one error-isolation case.
3. **Import smoke**: usually automatic — `tests/test_smoke.py` already parametrizes over the 22 router names. If a new router is added, append it to the list.
4. **New Cypher in a router**: nothing to add. `test_graph_contract.py` finds it; if it fails, the query names a label, a direction or a property that `ontology/registry.py` does not declare or the loader does not write.
5. **New rule, metric seed or CQ seed**: see "When you change the registry or a rule" in [ontology/CLAUDE.md](../ontology/CLAUDE.md).

## Gotchas

- `pytest tests` (no `-q`) prints the env-var setup as deprecation warnings on Python 3.12 — harmless, but `-q` suppresses for cleaner output.
- The repo venv on the dev host is Python 3.9 and the image is 3.12, so code under `api/`, `ontology/` and `tests/` uses `Optional` / `List` / `Dict`, not `X | Y` or `list[str]` in annotations that are evaluated.
- `data/output/*.json` is gitignored. Without it the dataset halves of `test_rules.py`, `test_ontology_schema.py` and `test_ontology_registry.py` skip, so CI checks the rules against planted violations only. Generate the dataset before changing a rule or the loader.
- The smoke tests will fail if a router adds a top-level `_required_env(...)` call for a new env var that `tests/conftest.py` doesn't stub. Add the stub when introducing such patterns; see the `ONTOLOGY_PROJECT` / `COGNITO_USER_POOL_CLIENT_ID` precedent.
- `httpx>=0.27` is required for `ASGITransport`; older versions used a different API. Pinned in `requirements-dev.txt`.
- The mocked `hybrid_search` and `subgraph_for_skus` return literal dicts — they bypass Pydantic validation on the response side. If `SearchResponse` field names change, update the fake dicts too.
