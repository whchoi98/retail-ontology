---
description: Run the full test surface (TS + Python AST + wow-query eval)
---

Execute the project's test surface in this order, stopping at first failure:

1. **TypeScript type-check and design-token scan** (the scan must print `0 finding(s)`; see web/CLAUDE.md "Design system"):
   ```bash
   (cd web && npx tsc --noEmit) && python3 scripts/check_web_design_tokens.py
   ```

2. **Python syntax** (AST validate every router):
   ```bash
   .venv/bin/python -c "import ast, glob; [ast.parse(open(f).read()) for f in glob.glob('api/routers/*.py')]"
   ```

3. **Wow-query evaluation** (against the deployed API):
   ```bash
   python3 scripts/eval_wow_queries.py
   ```
   Target: pass-rate ≥85%, average latency <2s.

4. **Smoke test** the critical paths via CloudFront:
   ```bash
   curl -fsS https://retail-ontology.whchoi.net/healthz
   curl -fsS -X POST https://retail-ontology.whchoi.net/api/search -H 'content-type: application/json' \
     -d '{"q":"시카 진정 크림","top_k":5}' | jq '.hits | length'
   ```

Report each step's outcome. If anything fails, surface the exact error and propose a fix.
