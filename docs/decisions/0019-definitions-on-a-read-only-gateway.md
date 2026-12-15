# ADR-0019: Competency questions, metrics and rules on a registry and a read-only gateway

- Status: Accepted
- Date: 2026-12-15
- Deciders: whchoi98
- Tags: ontology, api, security, data

## Context

The demo showed what the graph answers, not what it is meant to answer. Three things were missing: the questions the ontology must be able to answer (competency questions), figures with an agreed formula (metrics), and the constraints the data must hold (rules). The sibling manufacturing demo added all three in its v0.9.0 (2026-12-15); this ADR ports the decisions, not the files.

All three need two things retail did not have. First, one declaration of the ontology that Python can read: classes and relationships were declared in `api/routers/ontology.py`, `web/lib/ontology-meta.ts` and implicitly in `data/load.py`. Second, a way to run a query that nobody in this repository wrote. The API task role holds `neptune-db:WriteDataViaQuery` and `DeleteDataViaQuery`, because the loader runs on the same task definition (SECURITY.md §4), so IAM does not stop a saved query from writing.

The data stack has run an Aurora PostgreSQL Serverless v2 cluster since the first deploy, with the security-group rule, the secret grant and the KMS grant for the API in place, and no code used it.

## Decision

We keep one Python registry (`ontology/registry.py`: 25 `NodeSpec`, 40 `EdgeSpec`) and derive everything else from it. Definitions written at runtime (competency questions, metrics) are stored as documents in the existing Aurora cluster and reach the graph only through `api/services/cypher_guard.py`, which refuses anything that is not a plain read. Rules are code (`ontology/rules.py`) and run through the same gateway as openCypher; the range and cardinality rules are also rendered as SPARQL and SHACL.

The parts:

- **Registry** — `ontology/registry.py` is the declaration; `api/routers/ontology.py` reads its `_CLASSES` and `_RELATIONS` from it, and `GET /api/ontology/properties` joins it with `data/schemas.py` into the declared schema (classes, 196 properties, how the loader stores each field, which relationship a field becomes). `ontology/cypher_refs.py` extracts the labels, relationship types, patterns, properties and parameters a query names.
- **Read-only gateway** — `cypher_guard.blocked_clause()` is the only wall. A query must start with `MATCH`, `OPTIONAL MATCH`, `WITH`, `UNWIND` or `RETURN`; it may not hold a write clause anywhere (also checked on a comment- and backtick-stripped copy), any `CALL`, or a `\u` escape. A keyword inside a string literal is refused too: values belong in parameters. `run_readonly()` caps a result at 100 rows and 32 kB and times the call. `analyze()` is the static check against the registry and needs no graph.
- **Document store** — `api/services/store.py`: one table `ontology_docs (kind, id) -> jsonb`, created on first use, with `statement_timeout` and `lock_timeout` of 5 s. Without a reachable database the store is an in-process dict seeded with the built-in definitions; responses carry `store: "postgres" | "memory"` and the pages say that a memory save is not a save. A task that started on memory moves to the database when it answers (probed every 60 s) and discards its memory writes. Once on the database there is no way back: an outage answers 503.
- **Metrics** — `api/services/metrics.py`, `/api/metrics`: a metric is `{id, name, unit, params, cypher}`, not a stored value. It is stored only if it is a plain read, names nothing the registry lacks and declares exactly the `$params` it uses. Eight are built in. The chat agent gets `metric_search` and `metric_run` (nine tools): it sees the contract, never the Cypher, and cannot pass Cypher of its own.
- **Competency questions** — `api/services/cq.py`, `/api/cq`: question, role (`md`, `marketing`, `logistics`, `safety`, `data`), verification query, expectation (`min_rows`, `max_rows`, `contains`), gaps, status (`draft`, `review`, `approved`, `retired`), comments and the last 20 runs. Approval needs a query that passes the registry check and no failed last run; editing the query of an approved question returns it to review. Ten are built in; `CQ-0010` has no query on purpose and records a gap (returns). `/api/cq/coverage` lists the classes and relationships no question exercises.
- **Suggestion** — `api/services/cq_suggest.py` asks Sonnet 5.5 (`effort: low`, `toolChoice: auto`, one `emit_mapping` call) for the classes, relationships, entry class, gaps and a draft query, after a guardrail check on the question. The tool choice cannot be forced on this model, and at low effort it often reasoned in the reply text and wrote the call there (two of three live calls on 2026-12-15 came back without a `toolUse` block), so the tool input starts with an `analysis` field to reason in, and a reply without the call is sent back once with a request for the call. On a model failure, a 25 s timeout, two replies without the call, a guardrail intervention or a guardrail check that could not be made the keyword route answers and the response says `source: "rules"`; in the last two cases the model is not called. The lite tier stays Knowledge-Base-only ([ADR-0017](0017-haiku-5-5-lite-tier.md)).
- **Rules** — `ontology/rules.py`: 68 rules (36 relationship ranges, 26 cardinalities, 2 schema, 4 business). `/api/rules/run` runs the openCypher form. The 62 range and cardinality rules also carry SPARQL and SHACL (`ontology/shapes.ttl`, generated by `python -m ontology.build_shacl`); these are renderings: no RDF store is deployed and neither is executed. The schema and business rules are openCypher only.
- **Ownership** — a definition a user created is changed and deleted only by that user; a built-in one is never deleted and may be edited by anyone, versioned and attributed. The actor is the verified Cognito `sub` when the API enforces auth.

## Alternatives Considered

- **A read-only IAM role for definitions** — the right second wall. It needs a second task role or a second service, because Neptune IAM is per principal and the loader shares this task definition. Deferred; listed as a follow-up.
- **Parse openCypher properly instead of pattern checks** — no maintained Python parser for the Neptune dialect. The checks are conservative instead: they refuse some valid reads (a write keyword inside a string literal) and accept no write.
- **Store definitions in Neptune** — the graph would then be written by the API on every save, which is what the gateway exists to prevent.
- **DynamoDB or S3 for definitions** — new resources and grants for a few dozen documents, while a provisioned PostgreSQL cluster sat unused.
- **A dedicated least-privilege database user** — correct for production. The demo connects with the cluster's master secret, because creating a role needs a one-off migration step that the stack does not have.
- **Haiku 5.5 for suggestion** — cheaper, but it would widen the lite tier beyond Knowledge Base generation, which ADR-0017 and the contract test fix.
- **Deploy an RDF store to run SPARQL and SHACL** — a second database to keep in step with Neptune for a rendering. The rules run as openCypher; the other two forms show what the same rule looks like in each language.
- **Do nothing** — the demo keeps answering questions nobody wrote down and the formulas stay in router code.

## Consequences

### Positive

- A query that names a class, relationship, direction or property the ontology does not declare is caught before it runs. `tests/test_graph_contract.py` applies the same check to 119 Cypher literals in the API and found five VIP queries reading `Member.persona_id`, a property the loader never writes; they now traverse `MATCHES_PERSONA`.
- `tests/loader_graph.py` replays `data/load.py` into an in-memory graph, so the rules are held against the generated dataset offline (all 68 run; the warnings they report are listed in the CHANGELOG).
- The two API tasks share definitions, and a concurrent edit is refused with the stored version instead of being overwritten.

### Negative

- The gateway is the only thing between a saved query and a write. A bypass in `blocked_clause()` is a write to the graph with the API role.
- Under `DEMO_PUBLIC_MODE=true` every caller is `anonymous`, so the ownership rule separates nobody: anyone who passes the edge can edit or delete any user-created definition.
- The API connects to Aurora with the master secret.
- A suggestion costs one Sonnet 5.5 call; a metric run by the agent puts up to 32 kB of rows into the next model turn.
- Rules without a reachable graph report `skipped`, never `pass`. The API image holds no dataset, so there is no offline answer in production.

### Neutral

- `psycopg[binary]` is a new API dependency. No environment variable is required: the store reads `AURORA_SECRET_ARN`, which the task definition already sets. `DOC_STORE_BACKEND=memory` and `DOC_STORE_DSN` exist for tests and local runs.
- `GET /api/ontology/schema` is unchanged; the declared schema is a new endpoint.
- Nothing here was run against the deployed Neptune or Aurora. The store was exercised against a local PostgreSQL 16 container.

## Implementation Notes

- Files touched: new `ontology/{__init__,registry,cypher_refs,rules,build_shacl}.py`, `ontology/shapes.ttl`, `api/services/{cypher_guard,store,definitions,metrics,cq,cq_suggest,rule_check,ontology_schema}.py`, `api/routers/{metrics,cq,rules}.py`, `web/app/{cq,metrics,rules}/`, `web/components/{OntologyCheck,StoreNotice,SchemaViews}.tsx`, `web/lib/{http,definitions-client}.ts`; changed `api/main.py`, `api/routers/{ontology,vip}.py`, `api/services/agent.py`, `api/requirements.txt`, `web/app/schema/page.tsx`, `web/components/Sidebar.tsx`, `web/lib/input-limits.ts`.
- After a rule change run `python -m ontology.build_shacl`; `tests/test_rules.py` fails when `shapes.ttl` is stale.
- Follow-ups: a separate task role for the loader so the API role can drop Neptune write and delete; a least-privilege database user; enforce API auth so ownership means something.
- Rollback plan: remove the three routers from `api/main.py` and the two agent tools. The table can stay; nothing else reads it.

## References

- [SECURITY.md](../../SECURITY.md) §4 and §5
- [ADR-0014](0014-sonnet-5-5-converse-request-shape.md) — Converse request shape used by the suggestion call
- [ADR-0020](0020-ops-console-reads-resource-state.md) — the ops console pages added with this change
