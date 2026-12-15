# ADR-0020: The ops console reads resource state and store contents itself

- Status: Accepted
- Date: 2026-12-15
- Deciders: whchoi98
- Tags: ops, security, infra, web

## Context

The operations console showed ingest counts, guardrail logs, memory, eval results and tool traces. It could not answer the first questions of a demo that misbehaves: are the services running, is the graph cluster up, what do the stores hold. The answers lived in the AWS console, and the architecture was a diagram in `docs/architecture.md` that the pages did not show.

The API task role had no describe permission on the resources it runs on. Adding reads to a web-facing role is an IAM scope change, which this project records ([SECURITY.md](../../SECURITY.md) §4).

## Decision

We add three pages that read state through the API task role with the narrowest grant each read allows, and we report a read that failed as a reason, never as a zero or a healthy state.

- `/ops/resources` (`GET /api/ops/resources`, `api/services/infra_status.py`): the two ECS services, the Neptune and Aurora clusters with their serverless capacity, the OpenSearch Serverless collection, the CloudFront distribution, the Cognito user pool, and the models the API is configured to call. One read per resource, in parallel under a 12 s deadline, cached 30 s per task.
- `/ops/stores` (`GET /api/ops/stores`, `api/services/store_contents.py`): node and relationship counts per class and type in the graph, document kinds and the vector field of the search index, definitions per kind in the document store.
- `/ops/architecture` (`web/lib/architecture-flow.json`): 17 components, 19 connections and 7 request flows. It is static; `tests/test_architecture_flow.py` holds the limits and names it quotes against the code.

Grants on the API task role, all read-only:

| Statement | Action | Resource |
|---|---|---|
| `InfraStatusEcsServices` | `ecs:DescribeServices` | the `api` and `web` service ARNs |
| `InfraStatusDbClusters` | `rds:DescribeDBClusters` | the `neptune` and `aurora` cluster ARNs |
| `InfraStatusSearchCollection` | `aoss:BatchGetCollection` | `*`, condition `aoss:collection` equals the collection name |
| `InfraStatusCapacityMetric` | `cloudwatch:GetMetricData` | `*` (the action has no resource-level permission) |
| `InfraStatusDistribution` | `cloudfront:GetDistribution` | this distribution |
| `InfraStatusUserPool` | `cognito-idp:DescribeUserPool` | this user pool |
| `InfraStatusDistributionIdParam` | `ssm:GetParameter` | `/<project>/<env>/edge/distribution-id` |

The first four are in ComputeStack. The last three are a policy in EdgeStack attached to the role by name, because the distribution and the pool are created after the ALB that ComputeStack owns.

## Alternatives Considered

- **`cloudfront:ListDistributions` to find the distribution** — a list returns every distribution of the account with its origin configuration, other projects' origin header values included. The id is published as an SSM parameter instead and one distribution is read.
- **A separate read-only role or a Lambda behind the API** — cleaner separation, one more component to deploy and secure for seven describe calls.
- **Link to the AWS console** — the audience of the demo is not signed in to the account.
- **Draw the architecture from live state** — the page would be empty or wrong whenever a read fails. The flow is a checked-in description; live state has its own page.
- **Do nothing** — state stays outside the product.

## Consequences

### Positive

- A stopped service, a paused cluster or an empty index is visible in the product, with the time it was read.
- The response carries names and states only: no ARN, no endpoint, nothing from the distribution's origin configuration (which holds the `X-Origin-Auth-Token` value).
- A group that cannot be read says `access_denied`, `not_configured`, `not_found`, `unreachable` or `error`; the others still answer and the request is a 200.

### Negative

- `cloudwatch:GetMetricData` on `*` lets the web-facing role read any metric in the account. The code asks for `ServerlessDatabaseCapacity` of the two clusters only.
- Anyone who passes the edge sees service counts, engine versions and capacity of the demo's resources.
- Each API task keeps its own 30 s cache, so two refreshes can show two read times.

### Neutral

- Deploy order: ComputeStack, then EdgeStack. Until both are deployed the affected groups report `access_denied`.
- No environment variable was added to the task definition; `ONTOLOGY_PROJECT`, `ONTOLOGY_ENV` and `COGNITO_USER_POOL_ID` were already set. `CLOUDFRONT_DISTRIBUTION_ID` is an optional override of the SSM parameter for local runs.
- The reads were tried read-only from the development host against the account (ECS, both clusters, the capacity metric, the collection, the distribution and the pool answered). They were not exercised from the deployed task role, and the graph and index reads need the VPC.

## Implementation Notes

- Files touched: new `api/services/{infra_status,store_contents}.py`, `web/app/ops/{resources,stores,architecture}/page.tsx`, `web/components/ops/{OpsParts,ResourcesView,StoresView,ArchitectureFlow}.tsx`, `web/lib/{ops-client,architecture-flow}.ts`, `web/lib/architecture-flow.json`, `tests/api/test_ops_{resources,stores}.py`, `tests/test_architecture_flow.py`; changed `api/routers/ops.py`, `api/config.py`, `api/aws_clients.py`, `infra-cdk/lib/{compute,edge}-stack.ts`, `infra-cdk/test/stacks.test.ts` and its snapshot.
- botocore's `retries.max_attempts: 1` means one retry, two requests. The status clients use `total_max_attempts`.
- Rollback plan: remove the two routes and the policy statements; nothing else depends on them.

## References

- [SECURITY.md](../../SECURITY.md) §4
- [ADR-0015](0015-cdk-reconciled-with-deployed-state.md) — why live-only IAM changes are codified
- [ADR-0019](0019-definitions-on-a-read-only-gateway.md) — the document store the stores page reads
