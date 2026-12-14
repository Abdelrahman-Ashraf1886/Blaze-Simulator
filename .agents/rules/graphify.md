---
trigger: always_on
description: When to use the graphify knowledge graph at graphify-out/ and when to read source directly.
---

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- "Graphify — Graph-Aware Repository Exploration" below decides when to consult the graph. Put those rules in every subagent prompt that explores code.
- Query with `graphify query "<question>"`, `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- Run `graphify update .` after significant structural changes (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.

## Graphify — Graph-Aware Repository Exploration

Use the knowledge graph as the primary navigation layer for non-trivial repository tasks.

### When to consult Graphify first

- Unfamiliar code or architecture.
- Cross-module changes and debugging.
- Dependency and impact analysis.
- Refactoring and architectural decisions.
- Locating unknown implementations, callers, or related tests.

Consult Graphify before broad searches or exploratory file reads in these cases.

### When to bypass Graphify

- The exact file or symbol is already known.
- The change is small, localized, and well understood.
- Editing formatting, comments, or isolated documentation.
- Running known tests or commands.
- Relevant source code is already available in the current context.

### Context efficiency

- Retrieve only task-relevant graph information.
- Never load the entire `graph.json` unnecessarily.
- Avoid redundant queries and file reads.
- Verify graph relationships against actual source code.
- If the graph is stale, incomplete, or unavailable, fall back to targeted source exploration.
- Refresh the graph after significant structural changes.

The graph is a navigation aid, not a replacement for source-code verification.
Optimize for correctness, minimal sufficient context, and efficient execution—not mandatory graph usage.
