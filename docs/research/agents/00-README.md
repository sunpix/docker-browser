# FrontBrowser Agent System — Research Index

> Research conducted: 2026-02-22
> Total: 6 research documents, ~8,500 lines, ~330KB

---

## Documents

| # | File | Lines | Topic |
|---|------|------:|-------|
| 01 | [01-frameworks-landscape.md](./01-frameworks-landscape.md) | 1,218 | TypeScript AI agent frameworks (Vercel AI SDK, Claude SDK, LangGraph, Mastra, OpenAI, Google ADK) |
| 02 | [02-architecture-patterns.md](./02-architecture-patterns.md) | 1,283 | Agent architecture patterns (ReAct, plan-and-execute, orchestrator-worker, handoff, state management) |
| 03 | [03-browser-agents-analysis.md](./03-browser-agents-analysis.md) | 999 | Browser AI agents deep dive (Stagehand, Browser-Use, LaVague, Skyvern, AgentQL, Playwright MCP) |
| 04 | [04-model-routing-cost.md](./04-model-routing-cost.md) | 934 | Model routing strategies, pricing comparison, cost optimization (60-85% savings achievable) |
| 05 | [05-tool-design-browser.md](./05-tool-design-browser.md) | 1,709 | Tool/function-calling design for browser agents, DOM representation, MCP server design |
| 06 | [06-frontbrowser-integration.md](./06-frontbrowser-integration.md) | 2,357 | Concrete integration proposal — new services, endpoints, data flows, implementation roadmap |

---

## Key Recommendations Summary

### Framework: **Vercel AI SDK**
- 2.8M weekly downloads, most mature TypeScript AI framework
- Provider-agnostic: same code works with Claude, GPT, Gemini, local models
- Built-in `generateText()` with `maxSteps` for agent tool loops
- Zod-based tool definitions with automatic validation
- Native streaming support (SSE + React hooks)
- Falls back well to direct Anthropic/OpenAI SDKs for advanced features

### Architecture: **Orchestrator-Worker with ReAct Loop**
- Main agent (orchestrator) uses ReAct pattern: Observe → Think → Act → Observe...
- Sub-agents (workers) handle specialized tasks delegated by the orchestrator
- Model router dispatches each sub-task to the cheapest capable model
- Existing FrontBrowser services (`scriptRunner`, `contentExtractor`, `sessionManager`) become tools

### Agent Pattern: **Accessibility-First Tool-Use Loop**
- Use Chrome Accessibility Tree (via CDP) as primary page representation — 80-90% token reduction vs raw DOM
- 8 core tools handle 90%+ of browser tasks: `navigate`, `click`, `type`, `snapshot`, `extract_content`, `select`, `press_key`, `wait_for`
- Ref-based element identification (integer IDs from accessibility snapshots)
- Skip LLM for deterministic operations (scroll, wait, navigate to URL) — saves ~40% of calls

### Model Routing Strategy
| Task | Model Tier | Examples |
|------|-----------|---------|
| Planning & reasoning | Large (Claude Sonnet/Opus, GPT-4o) | Multi-step task decomposition, script generation |
| Content extraction | Small (Haiku, GPT-4o-mini, GPT-5 Nano) | Summarization, data extraction, classification |
| DOM analysis | Medium (Sonnet, GPT-4o) | Element identification, page understanding |
| Deterministic actions | No LLM | URL navigation, scrolling, waiting, form submit |

### New Services to Build
```
browser/server/services/
├── agentOrchestrator.mjs  — Main Observe-Think-Act loop
├── agentTools.mjs         — Tool definitions (navigate, click, extract, etc.)
├── modelRouter.mjs        — Per-task model selection
└── agentStore.mjs         — SQLite persistence for agent task state
```

### New API Endpoints
```
POST /agent/run          — Start agent task (natural language instruction)
GET  /agent/stream/:id   — SSE stream of agent progress (think/act/observe events)
GET  /agent/status/:id   — Poll task status
POST /agent/chat         — Conversational agent (multi-turn)
```

### Key Cost Numbers
- Claude Haiku: $1.00/$5.00 per MTok (input/output)
- Claude Sonnet: $3.00/$15.00 per MTok
- GPT-5 Nano: $0.05/$0.40 per MTok (50x cheaper than Sonnet on input)
- Prompt caching (Claude): 90% reduction on repeated context
- Model cascading (try cheap first): 26-70% savings on code generation
- Combined strategies: **40-70% total cost savings**

### Dependencies to Add
```json
{
  "ai": "^4.x",
  "@ai-sdk/anthropic": "^1.x",
  "@ai-sdk/openai": "^1.x",
  "zod": "^3.x"
}
```

---

## Implementation Phases

**Phase 1 — Core Agent Loop** (MVP)
- `agentOrchestrator.mjs` with ReAct loop using Vercel AI SDK `generateText({ maxSteps })`
- 8 core browser tools in `agentTools.mjs`
- Accessibility tree snapshot via CDP `Accessibility.getFullAXTree`
- `POST /agent/run` + `GET /agent/stream/:id` endpoints
- Single model (Claude Sonnet or GPT-4o)

**Phase 2 — Model Routing**
- `modelRouter.mjs` with task-based routing (plan → big model, extract → small model)
- Prompt caching for repeated page contexts
- Cost tracking per tenant

**Phase 3 — Advanced Features**
- Multi-turn conversational agent (`POST /agent/chat`)
- Action caching (reuse discovered element refs across similar pages)
- MCP server exposure for external AI clients
- Playwright code generation mode (agent outputs reusable scripts)

**Phase 4 — Sub-Agents**
- Content extraction sub-agent (Haiku/GPT-5 Nano)
- Form-filling sub-agent
- Error recovery sub-agent (analyzes failures, retries with different strategy)
- Parallel fan-out for multi-page tasks
