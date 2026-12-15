# CLAUDE.md

Project memory for Claude Code. This file is auto-loaded into every session and should describe what this codebase is, how it is organized, and what conventions matter when changing it. Keep it under ~300 lines and update it when architectural decisions change.

## Project

`ontology-retail` is a 30–60 minute proof-of-concept demo for a Korean Retail/CPG knowledge graph that powers thirteen wow scenarios (A–M) on AWS Bedrock + AgentCore + Neptune. It is a multi-runtime monorepo: Python FastAPI backend, Next.js 14 frontend, AWS CDK infrastructure, and a synthetic-data loader that doubles as a one-shot ECS task. A separate `/codegraph` meta page embeds a graphify-generated AST graph (LLM-zero build, communities labelled offline via Bedrock Sonnet — see [scripts/refresh_codegraph.sh](scripts/refresh_codegraph.sh)).

Custom domain: `https://retail-ontology.whchoi.net` (CloudFront + Lambda@Edge cookie auth → Cognito). Demo user: `demo / demo@whchoi.net`.

The five-persona spine (임산부, 4세 아이, 캠퍼, 민감성 피부, 글루텐 알레르기) drives every demo path. Spine personas are stored as `Persona` nodes with `is_spine=true`; the 40 narrative personas (`psn_*`, descriptive Bedrock-narrated profiles) are bridged to spine via `(narrative)-[:DERIVED_FROM]->(spine)` so any persona selection in the UI resolves to spine-linked Members. Scenarios A–L plus the knowledge-graph object explorer must remain coherent for the same persona context.

### Scenarios A–L (current)

A search · B chat · C insights · D persona-match · E safety · F substitute · G price · H logistics · I churn · J acquisition · K tier-up · L coverage map · **M VIP target builder** (외부 소비 패널 × wallet share — 5축 VIP 정의: Opportunity / Loyal / Whale / Cross-category / Trajectory).

## Tech Stack

| Layer | Choice |
|-------|--------|
| Backend runtime | Python 3.12 on Fargate ARM64 |
| Backend framework | FastAPI + Pydantic v2 + uvicorn |
| Frontend runtime | Node.js 24 on Fargate ARM64 |
| Frontend framework | Next.js 14.2.35 App Router (standalone output) + React 18 + Tailwind 3.4 with a replaced palette (graphite `ink`, one `accent`, `ok`/`warn`/`bad`), IBM Plex Sans KR + Mono |
| Graph DB | Amazon Neptune (openCypher endpoint) |
| Search | OpenSearch Serverless (Nori BM25 + Cohere KNN, RRF fusion) |
| Foundation models | Bedrock Sonnet 5.5 for chat/insights, Haiku 5.5 as the lite tier (Knowledge Base generation only), Cohere embed-v4 for vectors (no reranker in ap-northeast-2 — RRF order, reported as `ranked_by`) |
| Memory | AgentCore Memory (short-term session + long-term user namespaces) |
| Sandbox | AgentCore Code Interpreter Firecracker microVM (matplotlib + NanumGothic); the wrapper is `api/services/code_interpreter.py` and no route calls it today |
| Maps | react-simple-maps + d3-geo + Korean sido GeoJSON (KOSTAT 행정구역코드) |
| Auth | Cognito user pool + Lambda@Edge cookie auth at CloudFront |
| Edge | CloudFront distribution → ALB (HTTP origin, SG-locked to CF prefix list) |
| Compute | ECS Fargate ARM64, two-replica services (api + web) |
| IaC | AWS CDK v2 (TypeScript) — six stacks: network, data, compute, ai, edge, observability |

## Project Structure

```
ontology-retail/
├── api/                  Python 3.12 FastAPI backend
│   ├── routers/          Per-scenario endpoints (one file per scenario) + cq, metrics, rules
│   ├── services/         Bedrock / Neptune / OpenSearch / AgentCore wrappers
│   ├── middleware_auth.py Cognito JWT verification
│   ├── aws_clients.py    boto3 client factories (cached)
│   └── Dockerfile        Single image used as both API server and one-shot loader
├── web/                  Next.js 14 App Router frontend
│   ├── app/              Routes for scenarios A–M + objects + ops + meta (schema, cq, metrics, rules, standards, validation) + /codegraph
│   ├── components/       Sidebar, PageHeader, PersonaSwitch, GuidedTour, graph/ (CytoscapeView, SchemaGraph), map/
│   └── lib/              api-client.ts (typed REST + SSE), http.ts + definitions-client.ts + ops-client.ts (JSON requests with typed failures), ontology-meta.ts (class/domain/relation registry), input-limits.ts, use-agent-chat.ts
├── infra-cdk/            AWS CDK v2 infrastructure (TypeScript)
│   ├── bin/              Entry point — instantiates all stacks
│   ├── lib/              network, data, compute, ai, edge, observability
│   └── test/             Jest snapshot tests for all 6 stacks (Template.fromStack)
├── data/                 Synthetic data generator + Neptune/OpenSearch loader
│   ├── load.py           CLI: --neptune --opensearch --from-s3
│   ├── public/           Standards adapters: inci.py, foodon.py, kfda.py, beauty_categories.py
│   └── output/           JSON/NDJSON outputs (also synced to S3)
├── ontology/             Python registry of classes and relations, Cypher reference reader, 68 rules + shapes.ttl (ADR-0019)
│   └── mappings/         Standards CSV/JSON: INCI, FoodOn, GS1↔KFDA
├── tests/                Pytest suite — smoke (router imports) + tests/api/ (httpx integration)
├── docs/                 Architecture, ADRs (decisions/0001-0020), runbooks
├── scripts/              KB index init, Cognito provisioning, eval harness, web design-token scan, git hooks
├── .claude/              Project harness — agents, skills, hooks, commands, settings
│   ├── agents/           code-reviewer.md, security-auditor.md (model: sonnet, structured output)
│   ├── skills/           wow-query-eval.md, cypher-conventions.md
│   ├── hooks/            scrub-secrets.sh (PreToolUse + PostToolUse), changelog-reminder.sh (Stop)
│   ├── commands/         deploy.md, review.md, test-all.md
│   └── settings.json     Project-shared hooks + 60-entry deny list
├── .github/workflows/    CI pipeline — python-ast, tsc-check, cdk-synth+jest, pytest
└── .harness-eval/        Score history + latest report (latest.json drives README badge)
```

## Key Commands

```bash
# Build API image (ARM64) and push
docker build --platform linux/arm64 -f api/Dockerfile -t <ecr>/ontology-retail-dev-api:<tag> .
docker push <ecr>/ontology-retail-dev-api:<tag>

# Build web image
docker build --platform linux/arm64 -f web/Dockerfile -t <ecr>/ontology-retail-dev-web:<tag> .

# Deploy infrastructure
cd infra-cdk && npx cdk deploy --all

# Force ECS rollout (after image push)
aws ecs update-service --cluster ontology-retail-dev-cluster --service ontology-retail-dev-api --force-new-deployment

# Reload synthetic data via one-shot ECS task (uses the API image with overridden command)
aws ecs run-task --cluster ontology-retail-dev-cluster --task-definition ontology-retail-dev-api \
  --overrides '{"containerOverrides":[{"name":"api","command":["python","-m","data.load","--neptune","--opensearch","--from-s3"]}]}'

# Frontend type check + design-token scan (must print 0 finding(s))
cd web && npx tsc --noEmit
python3 scripts/check_web_design_tokens.py

# Wow-query evaluation (live deployed CloudFront — needs DEMO_PUBLIC_MODE or session cookie)
python3 scripts/eval_wow_queries.py

# Offline test surface (run before commit / pushed by CI)
pip install -r api/requirements.txt -r requirements-dev.txt
pytest tests -q                      # 799 tests (6 skip without DOC_STORE_TEST_DSN): smoke, service units, Bedrock request contract, ontology registry + declared schema, Cypher gateway + graph contract, document store, metrics, CQ, rules, ops reads, web design tokens + input limits, API integration
cd infra-cdk && npx jest --ci        # 26 tests: 6 stack snapshots + 20 deployed-state contracts
python -m compileall -q api data scripts ontology   # AST validation (also a CI job)
```

## Conventions

### Code

- **Imports**: prefer relative imports inside `api/` (`from api.services import neptune`) — never circular. Use lazy imports (`from api.routers import logistics as _log` inside a function body) when one router needs another's helpers, to avoid circular imports and keep cold-start small.
- **Cypher**: parameters always passed as keyword `parameters={...}` to `neptune.open_cypher`. Never f-string interpolate user input into Cypher. A query that was not written in this repository (a saved metric, a competency question, a rule) runs only through `api/services/cypher_guard.py:run_readonly`: the API task role can write to Neptune, so that gateway is the only wall (ADR-0019). `tests/test_graph_contract.py` checks every Cypher literal under `api/` against `ontology/registry.py`.
- **boto3 sessions**: `from api.aws_clients import session as boto_session` — `session` is `@lru_cache`-wrapped factory. Call `boto_session()` first, then `.client(...)` on the returned `Session`.
- **SSE event vocabulary**: every streaming endpoint uses the same shape — `{"type": "phase|delta|log|final|result", "data": {...}}`. The web client `streamSSE<T>` helper consumes them generically.
- **F-strings**: never escape quotes inside f-string expressions (`f"...{d[\"k\"]}..."` is a SyntaxError). Extract to a local variable first.
- **Markdown rendering**: chat and insights answers go through `react-markdown` v10 + `remark-gfm` under `.chat-markdown` styles.
- **Web UI**: one design system (ADR-0018) — component classes in `web/app/globals.css`, one `PageHeader` per page, `sku-tag` for entity ids and standard codes, hue only in the graph and the map, a 「중단」 button on every stream, `maxLength` from `web/lib/input-limits.ts`. Rules and the full class list are in [web/CLAUDE.md](web/CLAUDE.md).
- **Agent tools**: TOOL_SPECS in `api/services/agent.py` is the single registration point (nine tools). New tools (e.g. `inventory_lookup`, `nearest_warehouses`, `shortest_path`, `metric_search`, `metric_run`) get a JSON Schema entry and a `_dispatch_tool` branch. Tool calls auto-stream as `log` SSE events and persist into the `_TRACE_BUF` ring buffer.

### Models

- All chat and insights Bedrock Converse calls use Sonnet 5.5 (env var `BEDROCK_CHAT_MODEL_ID=global.anthropic.claude-sonnet-5-5`). Do not silently downgrade them to the lite tier.
- The lite tier is Haiku 5.5 (`BEDROCK_CHAT_MODEL_ID_LITE=global.anthropic.claude-haiku-5-5`), used only by `api/services/kb.py:rag_answer`, which passes the profile id as `modelArn` unwrapped. `tests/test_bedrock_contract.py` fails on any Claude model id other than these two (ADR-0017).
- Build Converse kwargs with `api.aws_clients.converse_params(model_id, max_tokens=..., effort=...)`. Sonnet 5.5 returns `ValidationException` for a non-default `temperature`/`top_p` and for forced `toolChoice` (`tool`/`any`) — use `{"auto": {}}` plus a system-prompt instruction. Thinking is adaptive by default, so read content blocks by type (never `content[0]["text"]`) and size `max_tokens` for thinking. Effort: `medium` for the multi-step tool agent, `low` for single-shot generation/classification.
- Reranker: `BEDROCK_RERANKER_INFERENCE_PROFILE_ARN` points at `cohere.rerank-v3`, which does not exist in ap-northeast-2 (verified 2026-10-24: ResourceNotFound; Seoul offers only `cohere.embed-v4:0`). Search therefore always returns RRF order and says so in the response (`ranked_by: "rrf"`; the stream emits a `rerank` phase only when it ran). `cohere.rerank-v3-5:0` exists in ap-northeast-1 if cross-region reranking is wanted.
- The deployed Knowledge Base rejects `Retrieve` and `RetrieveAndGenerate` with a generic `ValidationException` for every model (checked 2026-12-13: embedding model `cohere.embed-multilingual-v3`, no ingestion jobs). The agent's `kb_lookup` tool returns `status: error` to the model until that is repaired.

### Infrastructure

- All Fargate tasks are ARM64. Building on Intel without `--platform linux/arm64` ships an x86 image that ECS rejects.
- ECS services use `:latest` plus a SHA-pinned tag. For deterministic rollouts pass `-c ontology:apiImageTag=<sha-tag>` (and `webImageTag`) to `cdk deploy` — a task-definition replacement otherwise rolls the service to whatever `:latest` points at. Live-only settings (hand-registered task-def revisions, CLI-added aliases) are invisible to `cdk diff` and get overwritten on the next update; codify them instead (ADR-0015).
- Lambda@Edge must run a supported Node runtime: CloudFront refuses to create or update edge functions on deprecated runtimes.
- Neptune is in private subnets — `dev` EC2 cannot reach it directly. Run loaders as one-shot ECS tasks in the same SG.

### Security

- Origin auth: CloudFront forwards a Secrets-Manager-backed `X-Origin-Auth-Token` header. ALB security group restricts ingress to the AWS-managed `com.amazonaws.global.cloudfront.origin-facing` prefix list.
- Cognito: RS256 JWTs, JWKS cached with TTL, constant-time origin token comparison.
- Bedrock Guardrails apply to the chat message and the chat answer (`services/agent.py`), the search query (`services/search.py`) and the question sent to CQ suggestion (`services/cq_suggest.py`). The insights route calls no guardrail.
- See [SECURITY.md](SECURITY.md) for explicit demo trade-offs and production migration plan.

### Testing & CI

- **Test layout**: `tests/test_smoke.py` (router imports) + `tests/test_service_units.py` + `tests/test_bedrock_contract.py` (Converse request shape, agent memory loop) + `tests/test_ontology_registry.py` (web registry vs API registries, domain colour/shape, loader coverage) + `tests/test_web_design_tokens.py` (token scan must be empty) + `tests/test_web_input_limits.py` (`maxLength` vs Pydantic `max_length`) + `tests/api/` (FastAPI integration with `httpx.AsyncClient`, boto3 mocked at import-site — search, chat, price, ingest, auth middleware, persona-match, insights) + `infra-cdk/test/stacks.test.ts` (snapshots + deployed-state contracts).
- **Env defaults**: `tests/conftest.py` sets dummy values for every `api.config.Settings` field at collection time + `DEMO_PUBLIC_MODE=true` + `REQUIRE_ORIGIN_AUTH=false`. The app defaults are fail-closed (JWT + origin header required); the demo task definition sets both flags explicitly in `compute-stack.ts`.
- **Mocking**: patch at the import-site (`patch("api.routers.search.search.hybrid_search", ...)`), not at the source module. Keeps tests isolated from real AWS.
- **CI gates** (`.github/workflows/ci.yml`): four jobs run on push/PR to `main` with concurrency cancel-in-progress — `python-ast` (compileall), `tsc-check` (matrix [web, infra-cdk]), `cdk-synth` (dummy account; seeds `cdk.context.json` from `infra-cdk/test/ci.context.json` so `Vpc.fromLookup` resolves without credentials, then jest), `pytest`. Actions are the Node 24-based `@v7` majors.
- **Snapshot updates**: after intentional CDK changes run `cd infra-cdk && npx jest -u` and review the diff. Snapshot lives at `infra-cdk/test/__snapshots__/stacks.test.ts.snap` (~7700 lines). Snapshots are not proof of production parity — the deployed-state contract tests and `npx cdk diff --no-change-set` against the live stacks are.
- **Wow-query eval enforcement**: `scripts/eval_wow_queries.py` exits 1 at <85% pass rate (matches threshold in `.claude/commands/test-all.md`). Eval script needs a deployed CloudFront — for offline CI use the pytest suite.

### Harness (.claude/)

- `.claude/settings.json` is project-shared (hooks + 60-entry deny). `.claude/settings.local.json` is personal allow-list (gitignored).
- `scrub-secrets.sh` PreToolUse + PostToolUse hook blocks AKIA/ASIA/JWT/private-key/Slack/GitHub-PAT in tool input/output.
- Both agents pin `model: sonnet` and define explicit `## Output format` (severity taxonomy + finding shape + termination phrase).
- Skills (`wow-query-eval`, `cypher-conventions`) provide project-specific guidance — see their `description` triggers.
- Run `harness-eval:full` (5–10 min) or `harness-eval:standard` (30s) to score the harness against the 12-dimension rubric.

## Auto-Sync Rules

When a session-level decision changes any of the following, update the corresponding doc immediately rather than letting it drift:

- Adding a new scenario (A–Z badge): update sidebar in `web/components/Sidebar.tsx`, add page under `web/app/<slug>/`, add API router under `api/routers/<slug>.py`, register in `api/main.py`, add a typed function + response types in `web/lib/api-client.ts`, add a card to the home page grid in `web/app/page.tsx` (scenarios have no colour of their own; the letter code identifies them), start the page with `<PageHeader code title meta>`, document the route in [docs/api-reference.md](docs/api-reference.md), add a CHANGELOG entry (EN + KR), append a smoke-test parametrize entry in `tests/test_smoke.py`, and add a step to `web/components/GuidedTour.tsx`.
- Adding a new Knowledge Graph node type: add one row to `CLASSES` (and its edges to `RELATIONS`) in `web/lib/ontology-meta.ts` — the sidebar, home page, object explorer, schema page and both graphs read that file — then `_TYPE_REGISTRY` in `api/routers/objects.py`, a `NodeSpec` (and its `EdgeSpec`s) in `ontology/registry.py` — `_CLASSES`/`_RELATIONS` in `api/routers/ontology.py` are read from it (`label`, `ko`, `domain`; no colour) — and (if persistent in synthetic data) `data/schemas.py` + a generator in `data/synthetic/`. **A type missing from one side is invisible to that side's consumer** — e.g., IndustryCategory was registered in only one place through v0.7.0, breaking Object Explorer navigation. `tests/test_ontology_registry.py` compares the web registry with the API registries (plus domain colour/shape uniqueness, node counts and loader coverage of every queried relationship); intentional exceptions go in its allow-lists (ADR-0018).
- Adding a new logo preset: drop SVG into `web/public/logos/<id>.svg`, append to `LOGO_PRESETS` in `web/components/CompanyLogo.tsx`. Default preset can be overridden at build time via `NEXT_PUBLIC_DEFAULT_LOGO_PRESET=<id>` in `web/Dockerfile` or task-def env. Live demo swap is just clicking the logo (localStorage-persisted, no rebuild).
- Refreshing the code-knowledge graph (`/codegraph`): run `./scripts/refresh_codegraph.sh` after non-trivial code changes — this regenerates `web/public/codegraph/{graph.html, graph.json, manifest.json, GRAPH_REPORT.md, community_labels.json, community_meta.json}`. Bedrock Sonnet labels each community in 4-field structured JSON (label / description / key_concepts / top_files); graph.html is patched in-place to show semantic community names instead of "Community NNN".
- Adding or changing an ontology rule: edit `ontology/rules.py`, regenerate `ontology/shapes.ttl` with `python -m ontology.build_shacl`, run `pytest tests/test_rules.py`. Adding a built-in metric or competency question: add the seed in `api/services/metrics.py` / `api/services/cq.py` and bump its seed version; `tests/test_graph_contract.py` checks the seed Cypher against the registry.
- Adding a new agent tool: register in `api/services/agent.py:TOOL_SPECS` (JSON Schema), add a branch to `_dispatch_tool`, and update the system prompt with chaining hints if the tool depends on another (e.g., `semantic_search` → `inventory_lookup`).
- Adding a new domain or alias: update CloudFront alias, ACM cert (us-east-1), Cognito callback URLs (full re-PUT — `update-user-pool-client` clobbers config), API task-def `PUBLIC_DOMAIN` env, and Route53. Lambda@Edge derives `redirect_uri` from the request `Host` header so it adapts automatically.
- Changing an environment variable: update [.env.example](.env.example), CDK task-definition env block in `infra-cdk/lib/compute-stack.ts`, the env section in [README.md](README.md), and the deployment runbook in `docs/runbooks/`.
- Changing IAM scope: update [SECURITY.md](SECURITY.md) and the relevant ADR in `docs/decisions/`.
- Adding an architectural decision: create `docs/decisions/NNNN-<slug>.md` from `.template.md`, link it from the relevant module-level CLAUDE.md "Key Design Decisions" section, and reference it from inline code with `@see ADR-NNNN`.
- Adding a new agent / skill / hook: register in `.claude/settings.json` (hooks only), document the trigger condition in the agent/skill `description` frontmatter, and update this CLAUDE.md "Harness" subsection if the count or pattern changes.
- Adding a new test surface: add the file under `tests/` (smoke) or `tests/api/` (FastAPI integration); env defaults belong in `tests/conftest.py`; wire into `.github/workflows/ci.yml` if it needs a new job.

## Memory References

User-specific memory lives at `~/.claude/projects/-home-ec2-user-my-project-ontology-for-retail/memory/` (see `MEMORY.md` index). Project-specific knowledge belongs in `docs/decisions/` (ADRs) and module-level `CLAUDE.md` files.
