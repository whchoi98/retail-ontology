# api/CLAUDE.md — FastAPI backend

## Role

HTTP surface for all thirteen scenarios (A–M) plus the knowledge-graph object explorer, ontology meta views, the definition pages (competency questions, metrics, rules) and the operations console. Runs as `uvicorn api.main:app` on Fargate ARM64. The same image is reused as a one-shot loader via command override, so anything imported by `api.main` must also be importable inside the loader.

## Layout

- `routers/` — one file per API surface area: `acquisition, auth, chat, churn, coverage, cq, health, ingest, insights, logistics, metrics, objects, ontology, ops, persona_match, price, rules, safety, search, substitute, tier_up, vip` (22 routers). Registered in `api/main.py:include_router`.
- **Persona filter convention** — endpoints that filter by an active persona (coverage, churn /map, tier-up /map, **all 5 vip endpoints**) accept either spine (`per_*`) or narrative (`psn_*`) IDs and use the OR pattern `(m)-[:MATCHES_PERSONA]->(:Persona {persona_id: $pid}) OR (m)-[:MATCHES_PERSONA]->(:Persona)<-[:DERIVED_FROM]-(:Persona {persona_id: $pid})`. The narrative→spine bridge lets a UI that lists narrative personas still resolve to spine-linked Members. `/api/personas?segment_eligible=true` returns only spine + bridged narratives so the picker hides personas that would yield 0 results. The shared helper `_persona_filter_fragment()` in `api/routers/vip.py` formalises this pattern.
- **Phase 2B wallet-share queries** (vip.py) — join external panel data with internal Transactions through the OVERLAPS_WITH bridge:
  ```
  MATCH (m:Member)-[hcs:HAS_CATEGORY_SPEND {period: '2026-Q1'}]->(i:IndustryCategory)
  OPTIONAL MATCH (m)-[:MADE]->(:Transaction)-[:OF_PRODUCT]->(:Product)
                  -[:IN_CATEGORY]->(:Category)<-[:OVERLAPS_WITH]-(i)
  ```
  Computes `our_share = our_internal / (our_internal + external)` per (Member, IndustryCategory) — the basis for Opportunity / Loyal / Cross-category VIP cohorts. See ADR-0008.
- `services/` — boto3 / Neptune / OpenSearch / AgentCore wrappers. Each service module owns one external dependency.
- `services/agent.py` — Bedrock Converse tool loop with TOOL_SPECS (`semantic_search`, `kb_lookup`, `neptune_subgraph`, `memory_recall`, `inventory_lookup`, `nearest_warehouses`, `shortest_path`, `metric_search`, `metric_run`; nine tools). The two metric tools take a query or a metric id and parameter values, never Cypher. The chat scenario (B) and the logistics inline panel both stream from `/api/chat`. Each request builds the Converse history from the current message only; earlier turns are stored in AgentCore Memory and reach the model through `memory_recall`.
- **Definitions** (ADR-0019) — `services/cypher_guard.py` (the read-only gateway: `blocked_clause`, `analyze`, `run_readonly`), `services/store.py` (documents in Aurora table `ontology_docs`, in-process fallback, `get_store()`), `services/definitions.py` (actor, ownership, `call()` that maps service errors to 404 / 422 / 409 / 403 / 503), `services/metrics.py`, `services/cq.py`, `services/cq_suggest.py`, `services/rule_check.py`, `services/ontology_schema.py` (registry joined with `data/schemas.py`). The declarations they check against are in `ontology/` (`registry.py`, `cypher_refs.py`, `rules.py`).
- **Ops reads** (ADR-0020) — `services/infra_status.py` (`GET /ops/resources`) and `services/store_contents.py` (`GET /ops/stores`): one read per resource, in parallel under a deadline, cached 30 s per task. A read that failed carries a reason in `error`; a figure that was not read is `None`, never zero.
- `aws_clients.py` — `@lru_cache` factory functions for boto3 clients/sessions. **Always call as functions** (`session().client(...)`, not `session.client(...)`).
- `middleware_auth.py` — Cognito JWT verification (RS256, JWKS TTL cache, constant-time origin token compare).
- `config.py` — Pydantic settings, env-var hydration.
- `Dockerfile` — multi-stage Python 3.12-slim, `linux/arm64` only.

## Conventions

- **Cypher params**: pass as `parameters={...}` keyword argument to `neptune.open_cypher`. Positional 2nd arg is a TypeError (the function signature has `*` between query and parameters).
- **F-strings**: never escape quotes inside expressions (`f"...{d[\"k\"]}..."` is a SyntaxError). Extract a local variable first.
- **boto3 sessions**: `from api.aws_clients import session as boto_session` then `boto_session().client("ce", region_name="us-east-1")`.
- **SSE events**: every streaming endpoint must yield `{"type": "<phase|delta|log|final|result>", "data": {...}}`. The web client `streamSSE<T>` consumes this shape generically.
- **Bedrock model**: chat and insights both use `s.bedrock_chat_model_id` (Sonnet 5.5). Never silently downgrade them to the lite tier. Build Converse kwargs with `converse_params(...)` from `api/aws_clients.py` — no `temperature`, no forced `toolChoice` (ADR-0014). The lite tier `s.bedrock_chat_model_id_lite` is Haiku 5.5 and only `services/kb.py:rag_answer` uses it, passing the profile id as `modelArn` unwrapped (ADR-0017).
- **Search ranking**: `services/search.py:hybrid_search(..., info=...)` reports the order it returned in `info["ranked_by"]` (`rrf`, or `rerank` only after the reranker call succeeded). The router copies it into `SearchResponse.ranked_by` and the stream emits a `rerank` phase only when it ran.
- **Scenario subgraphs**: a `subgraph` in a response is what the page draws, so keep it small and connected. Search asks `neptune.subgraph_for_skus(..., hops=_SUBGRAPH_HOPS)` for one hop around the top five hits (two hops reached about a thousand nodes). Safety builds its edges (`TARGETS_CONCERN`, `HAS_INGREDIENT`, `AVOIDS_INGREDIENT`) from the rows it already has; a subgraph with nodes and no edges draws as loose dots.
- **Input bounds**: every free-text request field has a Pydantic `max_length` (chat 4000, search 500, insights 500, safety 400, price 500; the metric and CQ fields are listed in `web/lib/input-limits.ts`). The web mirrors them in `web/lib/input-limits.ts`; `tests/test_web_input_limits.py` compares the two, so change both sides together.
- **Ontology registry**: `ontology/registry.py` is the Python declaration (25 `NodeSpec`, 40 `EdgeSpec`). `_CLASSES` and `_RELATIONS` in `routers/ontology.py` are read from it and carry `label`, `ko`, `domain` (one of `catalog`, `standards`, `shopper`, `membership`, `logistics`) and no colour. It must list the same classes as `web/lib/ontology-meta.ts` (`tests/test_ontology_registry.py`).
- **Cypher against the registry**: every Cypher literal under `api/` is checked by `tests/test_graph_contract.py` (labels, relationship types, directions and properties the registry declares). A query that reads a property the loader does not write fails there, not in the demo.
- **Queries nobody here wrote** (a saved metric, a competency question, a rule) run only through `cypher_guard.run_readonly`. Never pass one to `neptune.open_cypher`: the API task role can write to Neptune, so the gateway is the only wall (SECURITY.md §5). Values go in `parameters`, also for the gateway.
- **Python 3.9 on the dev host**: the image is 3.12 but the repo venv is 3.9, so models and runtime-evaluated annotations use `Optional` / `List` / `Dict` / `Union`, not `X | Y`.
- **Strings shown in the UI** (summaries, phase details, profile descriptions): plain Korean sentences, no arrows, middots or slashes standing in for a relation.
- **Auth middleware**: defaults are fail-closed; return `JSONResponse` (never raise `HTTPException`) from `BaseHTTPMiddleware`, and run blocking I/O via `run_in_threadpool`. Routers that touch AgentCore Memory take the actor from `request_actor_id(request, claimed)` — the verified `sub` when auth is enforced, never a client-supplied id.
- **Guardrails**: `guardrails.apply` on the chat message and the chat answer (`services/agent.py`), on the search query (`services/search.py`) and on the question sent to CQ suggestion (`services/cq_suggest.py`). The insights route calls no guardrail. A guardrail call that fails is not swallowed: the chat stream ends with its `stop` event carrying an error text, `/api/search` fails and its stream emits an `error` phase with no hits, and CQ suggestion answers from its rule-based route without calling the model.
- **Tool dispatch in agent.py**: tool calls are also recorded in `_TRACE_BUF` (in-process ring buffer for `/ops/trace`).

## Adding a new scenario

1. Create `api/routers/<slug>.py` with a `router = APIRouter(tags=["<slug>"])`.
2. Add `app.include_router(<slug>.router, prefix="/api")` in `api/main.py`.
3. Define request/response Pydantic models inline.
4. If invoking Bedrock, use `from api.aws_clients import bedrock_runtime` and the `s.bedrock_chat_model_id` model.
5. Document the route in `docs/api-reference.md`.
6. If long-running, also add an SSE streaming variant `/<slug>/stream` using the shared event vocabulary.

## Testing

Three layers, fastest first:

```bash
# 1. AST validation — single router (sub-second)
python3 -c "import ast; ast.parse(open('api/routers/<file>.py').read())"

# 2. Pytest offline suite — smoke imports, service units, Bedrock request contract, ontology registry and schema, read-only gateway, document store, metrics, competency questions, rules on the replayed dataset, graph contract, web design tokens and input limits, API integration with mocked services
pytest tests -q

# 3. Live wow-query eval against deployed CloudFront (target ≥85%, sys.exit(1) below)
python3 scripts/eval_wow_queries.py
```

CI runs steps 1+2 on every push/PR (`.github/workflows/ci.yml`). Step 3 requires a deployed environment with `DEMO_PUBLIC_MODE=true` or a session cookie — see `.claude/skills/wow-query-eval.md`.

Adding a router test: create `tests/api/test_<router>_integration.py`, use the `client` fixture from `tests/api/conftest.py`, patch service-layer calls at `api.routers.<router>.<service>.<func>`. See `tests/CLAUDE.md` for conventions.

Local uvicorn run (`uvicorn api.main:app --reload`) requires VPN/SSM into the VPC for Neptune + AOSS reachability — most demo work is done against the deployed instance.
