# Autonomous Scraper — Overview

> Plan for building an autonomous, self-healing scraper system on FrontBrowser v3.
> Date: 2026-02-22

---

## Problem

Extracting structured data from websites today requires manual script writing for each site. When sites change their layout, scripts break silently and need manual fixing. This is expensive in developer time and brittle in production.

## Solution: Two-Phase Scraper

### Phase 1: Strategy Generation (Expensive, One-time)

An AI agent navigates to the target URL, analyzes the page structure (listing pages, detail pages, pagination patterns), and generates a **strategy** — a reusable Playwright script with embedded `llm.extract()` calls. The strategy is tested, validated, and stored.

The agent also generates a **validation function** that knows how to detect bad output for this specific scraper (e.g., empty arrays, error items, wrong data types).

**Cost**: ~$0.05–0.20 per generation (one Sonnet/GPT-4o call for analysis + reasoning)

### Phase 2: Strategy Execution (Cheap, Repeated)

The stored strategy runs directly — no expensive AI reasoning needed. It calls `llm.extract()` (the single, cached LLM tool) for text→JSON extraction tasks that pure selectors can't handle. Results are cached: identical content + schema + instruction = same output, skipping the LLM entirely.

**Cost**: ~$0.001–0.01 per execution (only cheap GPT-5 Nano calls for extraction, often $0 from cache)

### Phase 3: Auto-Healing (On-Demand)

When a strategy run produces unexpected output (detected by the agent-written validation function, or by schema validation), the system automatically heals:

1. **Quick heal** — Re-analyze the page, patch broken selectors in the strategy
2. **Full regeneration** — If quick heal fails, fall back to Phase 1

**Cost**: Quick heal ~$0.02, Full regeneration ~$0.10–0.20

## Use Case: JobNext

**Input**: `POST /scraper` with URL + prompt

**Output**:
```json
{
  "scraper_id": "scr_k7x9m2p4q1",
  "strategy_id": "str_v3n8f5j2w6",
  "url": "https://company.com/careers",
  "extracted_at": "2026-02-22T10:30:00Z",
  "jobs": [
    {
      "title": "Senior Frontend Developer",
      "company": "TechCorp",
      "location": "Amsterdam, NL",
      "type": "Full-time",
      "salary": "€70,000 - €90,000",
      "description": "We are looking for...",
      "requirements": ["5+ years React", "TypeScript", "GraphQL"],
      "summary": "Senior frontend role at TechCorp Amsterdam, requiring 5+ years React/TS experience.",
      "tags": ["frontend", "react", "typescript", "senior", "amsterdam"],
      "url": "https://company.com/careers/senior-frontend",
      "posted_date": "2026-02-15"
    }
  ],
  "metadata": {
    "total_items": 12,
    "pages_scraped": 3,
    "duration_ms": 45000,
    "llm_calls": 14,
    "cache_hits": 3,
    "estimated_cost_usd": 0.003
  }
}
```

**Flow**:

1. **Create**: `POST /scraper` with:
   ```json
   {
     "url": "https://company.com/careers",
     "prompt": "Extract all job vacancies with title, location, requirements and a 2-paragraph summary",
     "name": "TechCorp Careers"
   }
   ```
   Agent creates + tests strategy → Returns `scraper_id` + `strategy_id`

2. **Run**: `POST /scraper/scr_k7x9m2p4q1/run` → Runs stored strategy → Returns JSON above

3. **Repeat**: Cron job or webhook triggers re-runs. If site layout changes, auto-healing kicks in.

### Identity & Uniqueness

- **Scraper ID** (`scr_` + cryptographically random string) — Safe, non-guessable. Identifies a scraper instance.
- **Strategy ID** (`str_` + cryptographically random string) — Safe, non-guessable. Identifies the generated script.
- **Unique constraint**: `(url, prompt, schema_hash)` per tenant. Only one strategy per unique combination. If you POST with the same url+prompt+schema, it returns the existing scraper instead of creating a duplicate.
- Multiple strategies per URL are allowed (different prompts or schemas = different strategies).

### Smart Link Filtering

The agent understands index→detail page patterns and prefers **URL pattern matching over LLM calls** for gathering links:

- If all detail links follow a pattern (e.g., `company.com/vacature/*`), the strategy uses a URL filter — no LLM needed
- If the page has many unrelated links mixed in, the strategy may use `llm.extract()` on the listing page markdown to identify the correct links
- The agent decides which approach to use based on what it observes during analysis

### Strategy Management

- Strategies are editable via the API (`PUT /scraper/:id/strategy`)
- Admin management page with syntax-highlighted code editor for viewing/editing strategies
- View strategy history (previous versions)

## Design Principles

1. **Execution cost ≈ zero AI** — Second run uses only cheap cached LLM for text extraction, not for navigation/reasoning
2. **Schema-driven** — Output schemas are defined (or inferred) at creation time, enabling validation and healing detection
3. **Single LLM tool** — One `llm.extract()` call does everything (extraction, summarization, tagging), with built-in response caching
4. **Progressive healing** — Try cheap fixes first (selector patching), escalate to full regeneration only when necessary
5. **Agent-written validation** — The agent generates a custom validation function alongside the strategy, knowing exactly what "wrong output" looks like
6. **Reuse existing infrastructure** — Build on FrontBrowser's `scriptRunner`, `contentExtractor`, `sessionManager`, and `modelRouter`
7. **Tenant-isolated** — Each scraper belongs to a tenant, runs in their browser sandbox

## Related Research

- [Agent Architecture Patterns](../../research/agents/02-architecture-patterns.md) — ReAct loop, Orchestrator-Worker
- [Browser Agent Analysis](../../research/agents/03-browser-agents-analysis.md) — Stagehand, Browser-Use patterns
- [Model Routing & Cost](../../research/agents/04-model-routing-cost.md) — Multi-model cost optimization
- [Tool Design](../../research/agents/05-tool-design-browser.md) — Browser tool patterns, accessibility tree
- [FrontBrowser Integration](../../research/agents/06-frontbrowser-integration.md) — Agent integration proposal
- [Chrome Extension Research](../../research/claude-code-chrome-plugin/research/) — Accessibility tree implementation
