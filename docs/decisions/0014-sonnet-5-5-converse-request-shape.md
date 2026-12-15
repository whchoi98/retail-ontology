# ADR-0014: Sonnet 5.5 for chat/insights with a shared Converse request shape

- Status: Accepted
- Date: 2026-10-24
- Deciders: whchoi98
- Tags: bedrock, models, api

## Context

The project pinned Bedrock Converse calls to Sonnet 4.6 (`global.anthropic.claude-sonnet-4-6`). The owner switched the project to Sonnet 5.5 (`global.anthropic.claude-sonnet-5-5`, ACTIVE in ap-northeast-2). Live probes against Bedrock Converse on 2026-10-24 showed the old request shape breaks on 5.5:

| Request | Sonnet 5.5 |
|---|---|
| `inferenceConfig.temperature = 0.3` | `ValidationException: temperature is deprecated for this model` |
| `toolConfig.toolChoice = {"tool": ...}` | `ValidationException: tool_choice: type "tool" and "any" are not supported` |
| `toolChoice = {"auto": {}}` + instruction | OK (model calls the tool) |
| `additionalModelRequestFields.output_config.effort` | OK (Sonnet 4.6 also accepts it; Haiku 4.5 rejects it) |

Six call sites sent `temperature`, two forced `toolChoice`. Insights and safety catch Bedrock errors and fall back to deterministic text, so a bare model-ID swap would have looked healthy while never calling the model.

## Decision

All Converse calls build their kwargs with `api.aws_clients.converse_params(model_id, max_tokens=..., effort=...)`: no sampling parameters, `output_config.effort` for models that accept it, and `max_tokens` sized for adaptive thinking. Forced tool use becomes `toolChoice: auto` plus a system-prompt instruction, with the existing "no toolUse block" error path kept. Effort is `medium` for the multi-step tool agent and `low` for single-shot generation and classification. Content blocks are read by type, never by position.

## Alternatives Considered

- **Model-ID swap only** — breaks chat, insights, safety NL routing, PDF ingest and the data generators with 400s (insights/safety silently).
- **`thinking: between_tools`** to keep 4.6-like latency — Sonnet 5.5 only (any rollback model would 400); low effort already skips thinking on simple requests.
- **Stay on Sonnet 4.6** — still ACTIVE, but the owner chose 5.5.

## Consequences

### Positive

- `tests/test_bedrock_contract.py` fails CI if any Converse call reintroduces sampling params or forced `toolChoice` (negative control: it flags all six HEAD violations).
- `BEDROCK_CHAT_MODEL_ID` can roll back to Sonnet 4.6 without code changes.

### Negative

- No temperature control: codegraph labels and synthetic data vary more between runs.
- Wow-query pass rate must be re-baselined on 5.5 (`scripts/eval_wow_queries.py`) after deploy.

### Neutral

- The Haiku 4.5 lite model (KB RetrieveAndGenerate only) is unchanged; its code default is corrected to the deployed global profile ID. Superseded on 2026-12-13 by [ADR-0017](0017-haiku-5-5-lite-tier.md): the lite tier is Haiku 5.5, and a rollback now also needs the id allowed in the contract test.

## Implementation Notes

`api/aws_clients.py:converse_params`; call sites in `api/services/agent.py`, `api/routers/insights.py`, `api/routers/safety.py`, `api/services/ingest.py`, `data/synthetic/_bedrock.py`, `scripts/label_codegraph_communities.py`. Model env in `infra-cdk/lib/compute-stack.ts`.
