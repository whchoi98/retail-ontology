# ADR-0015: Reconcile CDK code with the deployed stacks and pin it with contract tests

- Status: Accepted
- Date: 2026-10-24
- Deciders: whchoi98
- Tags: infra-cdk, ci, edge, security

## Context

CI had failed on every push since early May 2026, and the committed CDK code no longer described production. `cdk diff --no-change-set` against the live stacks showed that a deploy from `main` would have:

- **Compute** — replaced the API task definition without `ONTOLOGY_*`, `COGNITO_USER_POOL_ID/CLIENT_ID`, `PUBLIC_DOMAIN` (a required env: the API fails to import without it), `DEMO_PUBLIC_MODE`, `BEDROCK_CHAT_MODEL_ID(_LITE)`, and dropped the `AgentCoreCodeInterpreter` and `OpsGuardrailLogRead` IAM statements.
- **Edge** — destroyed the three SSM parameters ComputeStack reads, and swapped the RS256/JWKS-verifying Lambda@Edge for a structural `exp`-only check.
- **Observability** — destroyed and recreated the CloudTrail trail (L2 `Trail` instead of the ADR-0002 `CfnTrail`).

The snapshots had been generated from an uncommitted working tree, so they encoded the lost state; the restored Observability stack matches them byte for byte. Separately, the CloudFront alias + ACM certificate, the Cognito custom-domain callback/logout URLs, `ALLOW_USER_PASSWORD_AUTH`, and the API's `PUBLIC_DOMAIN=retail-ontology.whchoi.net` were set out of band (CLI / a hand-registered task-definition revision 32), invisible to `cdk diff` but overwritten by the next update to those resources.

## Decision

The CDK code is rebuilt to reproduce the deployed templates, and out-of-band live settings are codified (`ontology:customDomain`, `ontology:customDomainCertId` in `cdk.json`; the certificate ARN is assembled from the deploy account so no account ID is committed). Deploy-time image tags become context (`ontology:apiImageTag` / `ontology:webImageTag`, default `latest`). `infra-cdk/test/stacks.test.ts` gains explicit "deployed-state contract" assertions for each load-bearing piece, so a `jest -u` cannot silently bless a regression. CI seeds `cdk.context.json` from `test/ci.context.json` (dummy account, fake subnet IDs) so `Vpc.fromLookup` synthesizes without credentials.

## Alternatives Considered

- **Regenerate snapshots from the committed code** — would have blessed the outage-causing drift.
- **Unset `importVpcId` in CI** — a new VPC still needs an AZ lookup for an account-pinned stack, and CI would no longer synthesize the production wiring.

## Consequences

### Positive

- `cdk diff` against production now shows only intended changes: API `PUBLIC_DOMAIN` (matches live rev 32) and model ID, the Lambda@Edge public-path narrowing from commit 64fa25a on Node 24, and the codified alias/certificate/Cognito URLs (no functional change).
- Lambda@Edge moves to `nodejs24.x`: CloudFront refuses to create or update edge functions on deprecated runtimes (Node 20, 2026-04-30).

### Negative

- Applying the Compute change replaces the task definition; deploy with `-c ontology:apiImageTag=<sha-tag>` or the service rolls to whatever `:latest` points at (on 2026-10-24 that was `ae4df57`, older than the running `64fa25a`).
- Fresh environments need a bootstrap step: ComputeStack resolves EdgeStack's SSM parameters at deploy time while EdgeStack depends on Compute's ALB, so the three parameters must be seeded before the first Compute deploy (see `infra-cdk/CLAUDE.md`). Existing environments are unaffected.

### Neutral

- `/_next/` → `/_next/static/` at the edge, plus `images.unoptimized` in Next.js, closes the unauthenticated Image Optimization endpoint (Next ≤15.5.27 RCE advisories).

## Implementation Notes

`infra-cdk/lib/{compute,edge,observability}-stack.ts`, `infra-cdk/bin/app.ts`, `infra-cdk/cdk.json`, `infra-cdk/test/{stacks.test.ts,ci.context.json}`, `.github/workflows/ci.yml`. Related: ADR-0002, ADR-0003, ADR-0004, ADR-0012.
