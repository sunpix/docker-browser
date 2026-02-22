# Browser Agent — Plan Overview

**Status**: Plan | **Date**: 2026-02-22 | **Depends on**: `snapshotBuilder.ts` (enriched a11y tree)

## Vision

A Claude Code-like autonomous agent running inside FrontBrowser's browser container. Given a natural language instruction, it loops — observe page via accessibility tree, think about what to do, execute browser tools, repeat — until the task is done. No screenshots for v1. Text-only perception via the enriched a11y tree.

## Why This Design

The Claude Chrome extension research confirms: **accessibility tree + ref IDs is the right page representation for LLM agents** — 80-90% smaller than DOM, semantic, and refs enable unambiguous element targeting. Our `snapshotBuilder.ts` already produces this exact format with `[e1]`, `[e2]` refs and `backendNodeId`-based element resolution.

The agent pattern is deliberately simple — a single tool-use loop, not an orchestrator-worker or multi-agent system. Anthropic's own guidance: *"Start with simple prompts, optimize them with comprehensive evaluation, and add multi-step agentic systems only when simpler solutions fall short."*

## Core Architecture

```
POST /agent/run { instruction: "..." }
         │
         ▼
┌─────────────────────────────────┐
│   Agent Loop (Vercel AI SDK)    │
│   generateText({ maxSteps })    │
│                                 │
│   System prompt + instruction   │
│         │                       │
│         ▼                       │
│   ┌───────────┐                 │
│   │ LLM thinks│──► tool_call    │
│   └───────────┘       │         │
│         ▲             ▼         │
│         │    ┌──────────────┐   │
│         │    │ Execute tool │   │
│         │    │ (navigate,   │   │
│         │    │  click, type,│   │
│         │    │  snapshot,   │   │
│         │    │  extract...) │   │
│         │    └──────┬───────┘   │
│         │           │           │
│         └───────────┘           │
│    tool result + new snapshot   │
│                                 │
│   Loop until: LLM returns text  │
│   (no more tool calls = done)   │
└─────────────────────────────────┘
         │
         ▼
SSE stream → client
```

## Key Design Decisions

| Decision | Choice | Why |
|----------|--------|-----|
| **Framework** | Vercel AI SDK (`ai` + `@ai-sdk/anthropic` + `@ai-sdk/openai`) | Provider-agnostic, built-in tool loop via `maxSteps`, Zod schemas, TypeScript-native, streaming support |
| **Page representation** | Enriched a11y tree from `snapshotBuilder.ts` | Already built, 80-90% token reduction, includes clickability detection, viewport filtering, ref system |
| **Element targeting** | Ref IDs (`e1`, `e2`...) resolved via `backendNodeId` → CDP | Unambiguous, compact, already in refMap from snapshots |
| **Tool execution** | CDP-level (Input.dispatchMouseEvent, DOM.focus) | More reliable than Playwright locators for ref-based targeting |
| **Streaming** | SSE via Vercel AI SDK's `streamText()` | One-way server→client, auto-reconnect, works behind proxies |
| **Screenshots** | Not in v1 | A11y tree sufficient for most tasks; vision adds cost + complexity |
| **Model** | Configurable, default Claude Sonnet | Best tool-calling accuracy; user can switch to GPT-4o or cheaper |
| **Persistence** | SQLite for task history + conversation | Reuse existing `better-sqlite3` infrastructure |
| **No new patterns** | No sub-agents, no model routing, no orchestrator | Keep v1 minimal; add complexity only when proven necessary |

## What the Agent Can Do (v1)

- Navigate to URLs
- Read pages via accessibility tree snapshots
- Click buttons, links, checkboxes by ref
- Fill text inputs, textareas by ref
- Select dropdown options by ref
- Press keyboard keys (Enter, Tab, Escape, etc.)
- Scroll pages up/down
- Extract page content (markdown, HTML, JSON, links)
- Wait for content to load
- Go back/forward in browser history

## What It Cannot Do (v1, future)

- See screenshots (no vision)
- Handle file uploads
- Solve CAPTCHAs
- Run custom Playwright scripts (use `/run` for that)
- Multi-tab parallel browsing
- Drag and drop
- Handle authentication flows with 2FA

## Relation to Scraper

The agent is a general-purpose browser automation loop. The scraper (planned separately) is a specialized system that uses a **fixed-step agent** to generate reusable strategies. They share infrastructure:

| Component | Agent | Scraper |
|-----------|-------|---------|
| `snapshotBuilder.ts` | Primary page perception | Page analysis during strategy generation |
| `contentExtractor.ts` | `extract_content` tool | Markdown/atree extraction for LLM |
| `sessionManager.ts` | Per-tenant page access | Per-tenant browser isolation |
| `modelRouter.ts` | Future: model selection | Model routing for cheap extraction |
| `scriptRunner.ts` | Not used directly | Executes generated strategies |

The agent could also be used *to build* scrapers — "go to indeed.com, figure out how job listings are structured, and write a scraping strategy" — but that's a future enhancement.

## Plan Documents

| File | Contents |
|------|----------|
| [01-tools.md](01-tools.md) | Tool definitions — what the agent can do |
| [02-loop.md](02-loop.md) | Agent loop design — how it thinks and acts |
| [03-api.md](03-api.md) | API endpoints and SSE streaming |
| [04-implementation.md](04-implementation.md) | Files to create/modify, dependencies, phasing |

## New Files

```
browser/server/
  services/
    agentLoop.ts          # Core agent loop using Vercel AI SDK
    agentTools.ts         # Tool definitions (Zod schemas + handlers)
    agentStore.ts         # SQLite persistence for tasks
  routes/
    agent.ts              # HTTP + SSE endpoints
```

## Modified Files

```
browser/server/
  services/
    config.ts             # Add agent env vars (ANTHROPIC_API_KEY, AGENT_MODEL, etc.)
    types.ts              # Add AgentTask, AgentStep, AgentEvent types
  index.ts                # Initialize agent store, import agent routes
  package.json            # Add: ai, @ai-sdk/anthropic, @ai-sdk/openai, zod
```

## Estimated Scope

~800-1000 lines of new code across 4 new files + ~50 lines of modifications to existing files.
