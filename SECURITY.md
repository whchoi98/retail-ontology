# Security posture — explicit demo trade-offs and production migration plan

This document records security decisions that an automated reviewer (Kiro)
correctly flagged as gaps, with the rationale for the demo posture and the
exact migration path for production cutover.

## 1. CloudFront ↔ ALB unencrypted (HTTP:80)

**Current**: ALB listener is HTTP on port 80. CloudFront origin protocol
policy is `HTTP_ONLY`. Traffic between CF edge POPs and the ALB origin is
not TLS-encrypted.

**Spec reference**: § 5.3 — *"데모 단계는 ALB 리스너 80(HTTP). CloudFront ↔
ALB 구간은 AWS 백본 + Origin Shield(선택)로 보호. 운영 단계는 ACM + ALB
:443으로 격상."*

**Defenses currently in place**:
- ALB Security Group restricts ingress to the AWS-managed CloudFront
  origin-facing prefix list (`com.amazonaws.global.cloudfront.origin-facing`).
  Direct internet→ALB is impossible.
- Org compliance (`Epoxy`) auto-deletes ALB listeners that have any
  `0.0.0.0/0` ingress, enforcing this prefix-list-only posture
  (commit `560844b`: addListener `open: false`).
- API middleware supports `REQUIRE_ORIGIN_AUTH=true` + `ORIGIN_AUTH_SECRET`
  for an additional shared-secret check on every CF→ALB request
  (defense-in-depth even over HTTP).

**Why HTTPS isn't enabled in the demo**:
- ALB HTTPS requires an ACM certificate.
- Public ACM certs require ownership of a domain (DNS validation).
- *.elb.amazonaws.com is AWS-owned, so we can't get a public cert for it.
- Self-signed certs work for ALB but **CloudFront refuses to validate
  self-signed origin certificates** — origin protocol must be HTTPS_ONLY
  with a chain CF accepts.
- ACM Private CA solves this but costs ~$400/mo — disproportionate for
  a demo.

**Production migration**:
1. Acquire/assign a custom domain (e.g., `demo.example.com`).
2. Issue ACM cert in us-east-1 for the CF distribution alias.
3. Issue ACM cert in ap-northeast-2 for the ALB (covering the ALB's
   custom domain entry, e.g., `origin-demo.example.com`).
4. CDK changes:
   - `EdgeStack`: add `aliases` + `certificate` to `cloudfront.Distribution`.
   - `ComputeStack`: add 443 listener with the seoul ACM cert; redirect 80→443.
5. Set `REQUIRE_ORIGIN_AUTH=true` permanently to keep the layered defense.

## 2. Edge-only user auth; API runs in demo public mode

**Current** (code reconciled with the deployed stacks on 2026-10-24, ADR-0015):
- **Lambda@Edge** (`nodejs24.x`) gates every path except the OAuth
  round-trip (`/api/auth/callback`, `/api/auth/logout`), `/_next/static/`,
  `/favicon*` and `/api/health-web`. It verifies the `id_token` /
  `access_token` cookie: RS256 signature against the pool JWKS (cached 1h,
  `alg` pinned), `iss`, `aud`/`client_id`, `exp`/`nbf`. Misses get a 302 to
  the Cognito Hosted UI. Pool and client IDs are literals (ADR-0003).
- **API `AuthMiddleware`** defaults are fail-closed (`DEMO_PUBLIC_MODE`
  and `REQUIRE_ORIGIN_AUTH` must be set explicitly to relax them). The demo
  task definition sets `DEMO_PUBLIC_MODE=true` (no second JWT check at the
  API — the edge is the gate) and `REQUIRE_ORIGIN_AUTH=true`.

**Spec reference**: § 6.1 — *"admin-managed users (`lotte@demo`,
`shinsegae@demo` 등), self-signup off, 그룹: `shopper`/`md`/`admin`"*

**Known gaps** (open):
- No OAuth `state` / PKCE on `/api/auth/login`, the edge redirect or
  `/api/auth/callback` → login CSRF / code injection is possible.
- Enforced API mode reads only `Authorization: Bearer`; the browser holds
  the tokens in cookies, so `DEMO_PUBLIC_MODE=false` alone would lock out
  the web UI.
- In `DEMO_PUBLIC_MODE` the memory `actor_id` (`/api/chat` body,
  `/api/ops/memory` query) is client-asserted: the API has no principal to
  bind it to, so anyone past the edge who knows a `session_id` + `actor_id`
  can read that session's events, and the operator console's `/ops/trace`
  lists both by design. With enforced auth, `request_actor_id` replaces the
  claim with the verified `sub`. Recall is server-scoped either way; the
  model cannot choose the actor.

**Migration to enforced API auth**:
1. **OAuth hardening**: generate `state` + PKCE verifier in `/api/auth/login`
   and the edge redirect (short-lived HttpOnly cookies), verify `state` and
   send `code_verifier` in `/api/auth/callback`.
2. **API enforced auth**: accept the `id_token` cookie in
   `AuthMiddleware._extract_bearer` (or forward a Bearer header from
   Next.js), then set `DEMO_PUBLIC_MODE=false`. `actor_id` already follows
   the verified `sub` once a principal exists
   (`api/middleware_auth.request_actor_id`). `_verify_jwt` already does full RS256 + JWKS
   verification with PyJWT and returns 401 on failure.
3. Add `token_use` checks (id vs access) on both layers.
4. **Cognito user provisioning script**: `scripts/provision_cognito_users.sh`
   creates `lotte@demo`, `shinsegae@demo`, etc. with temporary passwords,
   adding to `shopper` / `md` groups for scenario routing.

## 3. Other accepted demo trade-offs (P1 backlog)

- **CloudWatch Logs CMK**: removed customer-managed key encryption
  due to cross-stack KMS cycle. Currently AWS-managed CMK
  (commit `9469251`). Production fix: relocate LogGroups to DataStack
  (where the KMS key lives) so the cycle disappears.
- **CloudTrail Bedrock data events**: not enabled. Compliance audit
  trail for Bedrock model invocations is missing. Production fix:
  add `CfnTrail` with EventSelectors for
  `AWS::Bedrock::ModelInvocation` in ObservabilityStack.
- **ALB access logs to S3 with 30-day retention**: not enabled. Production
  fix: `accessLogs.bucket` on ALB construction in ComputeStack pointing
  to a new dedicated S3 bucket in DataStack.
- **AWS Cost Anomaly Detection**: not enabled. Production fix: add
  `CfnCostCategory` + `CfnAnomalyMonitor` in ObservabilityStack.

All four items are tracked in spec § 10/§ 11.2 and are blocked on
nothing technical — they're ~1 hour of CDK work and were deprioritized
behind getting the wow scenarios working end-to-end.

## 4. API task role and Cognito client scope (as deployed)

These match the live stacks (restored into code on 2026-10-24, ADR-0015);
they are listed because they are broader than a production baseline.

- **Bedrock invoke** (`BedrockInvokeModels`): foundation-model ARNs are
  limited to `anthropic.claude-*`, `cohere.embed-*`, `cohere.rerank-*`,
  but inference profiles are `inference-profile/*` in any region, both
  account-scoped and AWS-owned (`arn:aws:bedrock:*::inference-profile/*`),
  because `global.*` system profiles route across regions. Narrowing to
  `inference-profile/global.anthropic.*` + `global.cohere.*` is possible.
- **AgentCore Code Interpreter** (`AgentCoreCodeInterpreter`): Start/Stop/
  Invoke/Get/List session on `Resource: *` — the AWS-managed interpreter
  (`aws.codeinterpreter.v1`) has no account-scoped ARN to pin.
- **Guardrail log read** (`OpsGuardrailLogRead`): `logs:FilterLogEvents` /
  `GetLogEvents` on `/aws/ecs/<project>-<env>/*` only (the API's own logs,
  for `/api/ops/guardrail`).
- **Neptune write/delete from the web-facing API role**: needed by the
  loader, which runs with the API task role. Production fix: a separate
  loader task role.
- **Cognito `ALLOW_USER_PASSWORD_AUTH`** on the app client: enabled out of
  band for CLI `initiate-auth` testing; nothing in the repo uses it. Set
  `authFlows.userPassword: false` in `edge-stack.ts` to drop it.
- **Resource state reads** (added 2026-12-15, [ADR-0020](docs/decisions/0020-ops-console-reads-resource-state.md)),
  for `/api/ops/resources` and `/api/ops/stores`. All read-only:
  `ecs:DescribeServices` on the two service ARNs, `rds:DescribeDBClusters`
  on the Neptune and Aurora cluster ARNs, `aoss:BatchGetCollection` on `*`
  with the collection name as a condition, `cloudfront:GetDistribution` on
  this distribution (never `ListDistributions`, which returns every
  distribution's origin headers), `cognito-idp:DescribeUserPool` on this
  pool, `ssm:GetParameter` on the distribution-id parameter, and
  `cloudwatch:GetMetricData` on `*` (the action has no resource-level
  permission, so the role can read any metric in the account; the code asks
  for `ServerlessDatabaseCapacity` of the two clusters). The responses carry
  names and states only: no ARN, no endpoint, nothing from the origin
  configuration.
- **Aurora master secret**: the document store (§5) connects with the
  cluster's master secret, which the role could already read. Production
  fix: a database user limited to the `ontology_docs` table.

## 5. Saved queries run through a read-only gateway (added 2026-12-15)

Competency questions and metrics hold openCypher that a user typed, and the
chat agent can run a stored metric ([ADR-0019](docs/decisions/0019-definitions-on-a-read-only-gateway.md)).

- **The gateway is the only wall.** The API task role can write to and
  delete from Neptune (§4), so IAM does not stop a saved query from writing.
  `api/services/cypher_guard.py:blocked_clause` refuses a query that does
  not start with `MATCH`, `OPTIONAL MATCH`, `WITH`, `UNWIND` or `RETURN`,
  that holds a write clause anywhere (also checked with comments and
  backticks stripped), any `CALL`, or a `\u` escape. Results are capped at
  100 rows and 32 kB. `tests/test_cypher_guard.py` holds the refusals.
  Production fix: a read-only role for this path (needs the loader on its
  own task role first).
- **The agent cannot pass Cypher.** `metric_run` takes a metric id and
  parameter values; values are bound as parameters, never interpolated.
- **Ownership is not enforced in demo mode.** A definition is changed and
  deleted only by the user who created it, and the actor is the verified
  Cognito `sub`. With `DEMO_PUBLIC_MODE=true` the API sees no principal:
  every caller is `anonymous`, so anyone who passes the edge can edit or
  delete any user-created definition. Built-in definitions cannot be
  deleted.
- **The suggestion call** sends the question to Bedrock after a guardrail
  check; a question the guardrail blocked, or could not check, is answered
  by the keyword route and never reaches the model.
- **The document store** keeps definitions, comments and run history in
  Aurora (`ontology_docs`), encrypted with the cluster key, over TLS
  (`sslmode=require`). Run history keeps up to three sample rows per run, so
  it can hold values read from the graph.

## Decision log

| # | Issue | Severity (Kiro) | Demo posture | Migration trigger |
|---|---|---|---|---|
| 1 | CF↔ALB plaintext | HIGH | Accepted, prefix-list-only SG + optional X-Origin-Auth | Custom domain assigned |
| 2 | Edge auth (RS256 cookie verification); no OAuth `state`/PKCE | MED | Edge verification live; login CSRF accepted for demo | Real users / public exposure |
| 3 | API JWT check off (`DEMO_PUBLIC_MODE=true` set explicitly; app default is fail-closed) | MED | Edge is the user gate | Cognito users provisioned + cookie support in middleware |
| 4 | Logs AWS-managed key | MED | Accepted, encryption still active | Production deployment |
| 5 | No CT data events | MED | Accepted, deferred | Compliance audit requirement |
| 6 | No ALB access logs | MED | Accepted, deferred | Forensics need |
| 7 | Task-role wildcards (inference profiles, Code Interpreter `*`, loader write access) | LOW | Accepted, see § 4 | Production deployment |
| 8 | Cognito `ALLOW_USER_PASSWORD_AUTH` | LOW | Accepted (testing convenience) | Real users |
| 9 | Saved queries guarded by a text check only; the API role can write to Neptune | MED | Accepted, see § 5 | Separate loader task role |
| 10 | Definition ownership not enforced under `DEMO_PUBLIC_MODE` | LOW | Accepted, shared demo data | API auth enforced |
| 11 | Document store on the Aurora master secret | LOW | Accepted | Production deployment |
| 12 | `cloudwatch:GetMetricData` on `*` for the status page | LOW | Accepted, read-only | Production deployment |

Tracked: `~/.claude/projects/.../memory/agentcore_gotchas.md` and this file.
