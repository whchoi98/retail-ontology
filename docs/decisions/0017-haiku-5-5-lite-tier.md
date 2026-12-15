# ADR-0017: Haiku 5.5 for the lite tier, and only Claude 5.5 model ids in the repo

- Status: Accepted
- Date: 2026-12-13
- Deciders: whchoi98
- Tags: bedrock, models, api

## Context

[ADR-0014](0014-sonnet-5-5-converse-request-shape.md) moved every Converse call to Sonnet 5.5 and left one older model in place: `BEDROCK_CHAT_MODEL_ID_LITE`, Haiku 4.5, used as the generation model of the Knowledge Base `RetrieveAndGenerate` helper (`api/services/kb.py:rag_answer`). The sibling manufacturing demo moved its lite tier to Haiku 5.5 on 2026-12-13 and this repo follows it.

Live probes against Bedrock in ap-northeast-2 on 2026-12-13:

| Request | Result |
|---|---|
| Converse, `global.anthropic.claude-haiku-5-5`, `output_config.effort = low` | OK (`end_turn`) |
| Same with `inferenceConfig.temperature = 0` | `ValidationException: temperature is deprecated for this model` |
| `RetrieveAndGenerate`, `modelArn` wrapped as `arn:aws:bedrock:<region>::foundation-model/global.anthropic…` | `ValidationException` raised while resolving the inference profile |
| `RetrieveAndGenerate`, bare profile id or profile ARN, Haiku 5.5 / Sonnet 5.5 / Haiku 4.5 | generic `ValidationException: Invalid input or configuration provided` for every model |
| `Retrieve` (default and HYBRID) on the same Knowledge Base | the same generic `ValidationException` |

The last two rows fail before the model is reached and fail the same way for the model that was deployed before this change. The Knowledge Base is ACTIVE, is configured with the `cohere.embed-multilingual-v3` embedding model and has no ingestion jobs. The IAM statement `BedrockInvokeModels` already allows `anthropic.claude-*` foundation models and `inference-profile/*`, so the new id needs no IAM change.

## Decision

The lite tier is `global.anthropic.claude-haiku-5-5` in `api/config.py` and in the task definition env (`infra-cdk/lib/compute-stack.ts`). `rag_answer` passes the profile id as `modelArn` without wrapping it in a `foundation-model/` ARN. `converse_params` sends `output_config.effort` for Haiku 5.5 and keeps omitting it for Haiku 4.5. `tests/test_bedrock_contract.py` scans `api`, `data`, `scripts`, `infra-cdk/lib` and `.env.example` and fails on any Claude model id other than the two 5.5 global profiles.

## Alternatives Considered

- **Keep Haiku 4.5** — works today, but leaves one model on the older request shape and the two demos on different tiers.
- **Use Sonnet 5.5 for Knowledge Base generation too** — one model fewer, at a higher price per answer for a helper that no router calls.
- **Remove the lite tier** — `rag_answer` has no caller, but the env var is part of the deployed-state contract; removing it is a separate clean-up.

## Consequences

### Positive

- Every Claude call in the repo is on the 5.5 family and one request shape (no `temperature`, effort set).
- A stray older model id fails CI instead of reaching a deploy.

### Negative

- `rag_answer` with Haiku 5.5 is not verified end to end: the Knowledge Base rejects `RetrieveAndGenerate` and `Retrieve` for every model in the deployed account. The test pins the request shape only.
- Rolling a model back now needs the id added to `ALLOWED_CLAUDE_IDS` in the contract test as well as the env change. ADR-0014's note that a rollback needs no code change no longer holds.

### Neutral

- The agent's `kb_lookup` tool calls `Retrieve` (HYBRID) and so very likely fails the same way in the deployed account. The agent catches tool errors and returns them to the model as `status: error`, so the chat keeps working without Knowledge Base passages. This predates the change and is not fixed here.

## Implementation Notes

- Files touched: `api/config.py`, `api/services/kb.py`, `infra-cdk/lib/compute-stack.ts`, `infra-cdk/test/stacks.test.ts` (+ snapshot), `tests/test_bedrock_contract.py`, `.env.example`, `README.md`.
- Migration steps: `cdk deploy` of the compute stack registers a new task-definition revision with the new env value. Not deployed as of this ADR.
- Rollback plan: set `BEDROCK_CHAT_MODEL_ID_LITE` back, add the id to `ALLOWED_CLAUDE_IDS`, update the snapshot.
- Follow-up: repair the Knowledge Base (embedding model, first ingestion job), then re-run `RetrieveAndGenerate` with Haiku 5.5 and `kb_lookup` from the chat.

## References

- [ADR-0014](0014-sonnet-5-5-converse-request-shape.md) — Sonnet 5.5 request shape
- [ADR-0015](0015-cdk-reconciled-with-deployed-state.md) — deployed-state contract tests
