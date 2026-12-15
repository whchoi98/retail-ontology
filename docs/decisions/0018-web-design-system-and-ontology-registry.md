# ADR-0018: One web design system and one web registry for the ontology

- Status: Accepted
- Date: 2026-12-13
- Deciders: whchoi98
- Tags: web, design, ontology

## Context

Each of the 20 web pages had been styled on its own. An audit on 2026-12-13 with `scripts/check_web_design_tokens.py` counted 651 findings in `web/app`, `web/components` and `web/lib`: a different stock Tailwind hue per scenario (thirteen of them), gradients, uppercase tracked labels, bold headings, emoji in labels, `transition-all`, looping animations and arbitrary text sizes. Pages stacked a global bar on top of their own header. Several screens stated things the code does not do (a multi-turn chat, a Code Interpreter chart on the insights page, "정상 동작 중").

The class metadata was declared separately in the object explorer (`TYPE_META`, `LABEL_TO_SLUG`), the sidebar, the home page and the API (`_CLASSES`, with a colour per class). [ADR-0016](0016-logistics-loader-and-derived-channel-availability.md)'s registry test compared six places and still found drift.

Usability gaps were the same on most pages: a second request raced the first, a running stream could not be stopped, inputs had no length limit although the API rejects long ones with 422, and errors or empty results left a blank panel.

## Decision

We apply one design system to the whole web app, following the unslop method by Damir Sokolovsky (@heydamir), CC BY 4.0, as the sibling manufacturing demo did on the same day. Direction: calm, exact, shelf-tidy. The chrome is one graphite `ink` ramp, one `accent` for selection, links and focus, and `ok` / `warn` / `bad` for states; `theme.colors` replaces the Tailwind palette so a stock colour class compiles to nothing. Hue is spent only on the knowledge graph (five domains told apart by colour and node shape) and the Korea map (one sequential scale, neutral markers that differ by shape). The signature detail is `sku-tag`, a mono chip with a barcode mark, used for entity ids and standard codes only. Every page has one 56px `PageHeader`. `web/lib/ontology-meta.ts` is the single web registry of classes, domains and relations, and the API's `_CLASSES` carries `label`, `ko` and `domain` without a colour.

The same pass adds one set of interaction rules: the latest request wins, a running stream has a 「중단」 button, text inputs take `maxLength` from `web/lib/input-limits.ts`, errors offer 「다시 시도」, empty results say so, and copy states only what the page can verify.

## Alternatives Considered

- **Fix findings page by page and keep the stock palette** — nothing stops the next page from drifting again.
- **Adopt a component library** — a new dependency and a second visual language next to Cytoscape and the map, for a demo with no forms beyond a text input.
- **Keep a colour per scenario as a navigation aid** — thirteen hues left no colour free to mean anything in the graph or on the map; the letter code already identifies a scenario.
- **Upgrade to Tailwind 4 / Next 15 at the same time** — would mix a visual change with a framework migration; left out.

## Consequences

### Positive

- `tests/test_web_design_tokens.py` runs the token scan in CI (0 findings at the time of writing) and `tests/test_web_input_limits.py` ties each `maxLength` to the Pydantic `max_length`.
- A new class is one row in `ontology-meta.ts` plus the API registries; `tests/test_ontology_registry.py` compares the two sides.
- Graph domains and map markers do not rely on hue alone.

### Negative

- Scenario colours are gone; anyone who navigated by colour now reads the letter code.
- Stock palette classes silently produce no CSS. The token scan is the guard; a page written without running it looks unstyled rather than failing the build.
- The pages were checked by type check, production build, token scan and a mock-API browser render, not against the deployed data.

### Neutral

- `/api/ontology/schema` no longer returns `color`. The web was its only consumer.
- `/api/search` and its stream report `ranked_by` (`rrf` or `rerank`) so the page can name the order it shows; the reranker model is not offered in ap-northeast-2.
- The chat still sends one message per request. Replaying earlier turns to the model is a separate change; the copy no longer calls the chat multi-turn.

## Implementation Notes

- Files touched: `web/tailwind.config.ts`, `web/app/globals.css`, `web/app/layout.tsx`, every page under `web/app/`, `web/components/**`, new `web/lib/{ontology-meta,input-limits,use-latest-request,use-agent-chat,chat-export,format,graph-layout}.ts`, `api/routers/{ontology,search,price,safety,insights}.py`, `api/services/search.py`, `scripts/check_web_design_tokens.py`, three test files.
- The route-group layouts `web/app/(md)/layout.tsx` and `web/app/(shopper)/layout.tsx` are removed; `web/app/layout.tsx` is the only layout.
- Rollback plan: revert the branch; the API changes are additive except the dropped `color` field.

## References

- [web/CLAUDE.md](../../web/CLAUDE.md) — tokens, component classes and conventions
- unslop by Damir Sokolovsky (@heydamir), CC BY 4.0
